// Calls of the evaluation core (L005-eval): arguments left to right, a
// special builtin given the call itself, a builtin or function called once
// per tuple of argument values, an output argument matched against the
// result, and builtin errors set aside for the strict switch.

import { treeNodeAt } from '../../compiler/modules.js';
import { catalogueEntry } from '../../core/catalogue.js';
import { CODES, InternalError, RegoError, regoError } from '../../core/errors.js';
import { evaluate, match } from '../../core/eval.js';
import { builtinOf, ruleOf, specialOf } from '../../core/registry.js';

// evalArgs(terms, env): every [values, env] of the argument terms, left to
// right.
export function* evalArgs(terms, env, from = 0, values = []) {
  if (from === terms.length) {
    yield [values, env];
    return;
  }
  for (const [value, next] of evaluate(terms[from], env)) {
    yield* evalArgs(terms, next, from + 1, [...values, value]);
  }
}

function isBuiltinError(err) {
  return err instanceof RegoError
    && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
}

// The results of one builtin call; a builtin error leaves the call undefined
// and is set aside in ctx.builtinErrors, whatever the strict switch says.
function* builtinResults(impl, name, values, env) {
  const ctx = env.ctx;
  let iterator;
  try {
    const made = impl.fn !== undefined
      ? [impl.fn(values, { name, ctx })]
      : impl.relation(values, { name, ctx });
    iterator = made[Symbol.iterator]();
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    ctx.builtinErrors.push(err);
    return;
  }
  for (;;) {
    let step;
    try {
      step = iterator.next();
    } catch (err) {
      if (!isBuiltinError(err)) throw err;
      ctx.builtinErrors.push(err);
      return;
    }
    if (step.done) return;
    if (step.value !== undefined) yield step.value;
  }
}

function* withOutput(results, output, env) {
  for (const result of results) {
    if (output === null) {
      yield [result, env];
    } else {
      for (const next of match(output, result, env)) yield [true, next];
    }
  }
}

function splitOutput(call, arity) {
  if (call.args.length === arity) return { inputs: call.args, output: null };
  if (call.args.length === arity + 1) {
    return { inputs: call.args.slice(0, arity), output: call.args[arity] };
  }
  return null;
}

function overrideOf(env, key) {
  const overrides = env.ctx.overrides;
  return overrides instanceof Map ? overrides.get(key) : undefined;
}

function* evalBuiltin(call, name, env) {
  const special = specialOf(name);
  if (special !== undefined) {
    for (const next of special(call, env)) yield [true, next];
    return;
  }
  const impl = builtinOf(name);
  if (impl === undefined) throw new InternalError(`no builtin ${name}`);
  const parts = splitOutput(call, catalogueEntry(name).arity);
  if (parts === null) {
    throw regoError(CODES.type, `function ${name} has arity ${catalogueEntry(name).arity}, got ${call.args.length}`);
  }
  const replaced = overrideOf(env, name);
  for (const [values, next] of evalArgs(parts.inputs, env)) {
    const results = replaced !== undefined
      ? [replaced]
      : builtinResults(impl, name, values, next);
    yield* withOutput(results, parts.output, next);
  }
}

function functionArity(ruleSet) {
  const rule = ruleSet.rules[0] ?? ruleSet.default;
  return rule?.args?.length ?? 0;
}

function* evalFunction(call, ruleSet, env) {
  const parts = splitOutput(call, functionArity(ruleSet));
  if (parts === null) {
    throw regoError(CODES.type, `function has arity ${functionArity(ruleSet)}, got ${call.args.length}`);
  }
  const evaluator = ruleOf('function');
  for (const [values, next] of evalArgs(parts.inputs, env)) {
    const results = typeof evaluator === 'function'
      ? evaluator(ruleSet, values, next)
      : evaluator.call(ruleSet, values, next);
    yield* withOutput(results, parts.output, next);
  }
}

function fnName(fn) {
  const parts = [fn.head.kind === 'Var' ? fn.head.name : fn.head.text];
  for (const seg of fn.path) parts.push(seg.kind === 'Scalar' ? String(seg.value) : seg.text);
  return parts.join('.');
}

// A call whose target the compiler could not resolve statically: a function
// reached through a variable segment of a data ref, or an undefined function.
function* evalDynamic(call, env) {
  const fn = call.fn;
  if (fn.head.kind === 'Var' && fn.head.name === 'data') {
    for (const [keys, next] of evalArgs(fn.path, env)) {
      const node = treeNodeAt(env.ctx.program.tree, keys);
      if (node?.rules?.kind === 'function') yield* evalFunction(call, node.rules, next);
    }
    return;
  }
  throw regoError(CODES.type, `undefined function ${fnName(fn)}`);
}

export function* evalCall(call, env) {
  const target = call.target;
  if (target === null || target === undefined) {
    yield* evalDynamic(call, env);
  } else if (target.kind === 'builtin') {
    yield* evalBuiltin(call, target.name, env);
  } else {
    const node = treeNodeAt(env.ctx.program.tree, target.path);
    if (node?.rules === null || node?.rules === undefined) {
      throw new InternalError('call target is not a function');
    }
    yield* evalFunction(call, node.rules, env);
  }
}

// Whether a call term's displayed value is `true` rather than its result: a
// call given an output argument.
export function callHasOutput(call, env) {
  const target = call.target;
  if (target === null || target === undefined) return false;
  if (target.kind === 'builtin') {
    return specialOf(target.name) === undefined
      && call.args.length === catalogueEntry(target.name).arity + 1;
  }
  const node = treeNodeAt(env.ctx.program.tree, target.path);
  return node?.rules !== null && node?.rules !== undefined && call.args.length === functionArity(node.rules) + 1;
}
