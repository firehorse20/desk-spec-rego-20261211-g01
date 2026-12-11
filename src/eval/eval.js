// L005-eval: the evaluation core. Scalars, variables, refs into input, base
// data and rules, calls with their output argument, builtin errors strict
// and not, and plain expressions. A plain expression that holds also binds
// its displayed value under a hidden name, so the public API can build the
// result row's expressions from the envs the query body yields.

import { evaluate } from '../core/eval.js';
import { defineMatch, defineNode } from '../core/registry.js';
import { equal, holds } from '../core/value.js';
import { callHasOutput, evalArgs, evalCall } from './eval/calls.js';
import { dataAt, walkData, walkValue } from './eval/refs.js';

export { dataAt, evalArgs };

const captures = new WeakMap();
let captureCount = 0;

// The hidden env name an Expr literal binds its displayed value under.
export function exprCaptureName(literal) {
  if (!captures.has(literal)) captures.set(literal, `\u0000expr${captureCount++}`);
  return captures.get(literal);
}

function* evalScalar(term, env) {
  yield [term.value, env];
}

function* evalVar(term, env) {
  const value = env.lookup(term.name);
  if (value !== undefined) yield [value, env];
}

function* evalRef(term, env) {
  const head = term.head;
  if (head.kind === 'Var' && head.name === 'data' && !env.isBound('data')) {
    yield* walkData(term.path, env);
    return;
  }
  if (head.kind === 'Var' && head.name === 'input' && !env.isBound('input')) {
    if (env.ctx.input !== undefined) yield* walkValue(env.ctx.input, term.path, env);
    return;
  }
  if (head.kind === 'Var') {
    const value = env.lookup(head.name);
    if (value !== undefined) yield* walkValue(value, term.path, env);
    return;
  }
  for (const [value, next] of evaluate(head, env)) yield* walkValue(value, term.path, next);
}

function* evalExpr(literal, env) {
  for (const [value, next] of evaluate(literal.term, env)) {
    if (!holds(value) && literal.captureFalse !== true) continue;
    const shown = literal.term.kind === 'Call' && callHasOutput(literal.term, next) ? true : value;
    yield next.bind(exprCaptureName(literal), shown);
  }
}

function* matchVar(term, value, env) {
  const bound = env.lookup(term.name);
  if (bound === undefined) yield env.bind(term.name, value);
  else if (equal(bound, value)) yield env;
}

defineNode('Scalar', evalScalar);
defineNode('Var', evalVar);
defineNode('Ref', evalRef);
defineNode('Call', evalCall);
defineNode('Expr', evalExpr);
defineMatch('Var', matchVar);
