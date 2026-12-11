// L001-api: rego({modules, data, input, query, strict}) answers what
// `opa eval --format json` answers for OPA v1.23.0: the result set as its
// canonical JSON text, or a thrown RegoError with OPA's code and message.

import './modules.js';
import { compileProgram } from './core/compile.js';
import { Context, Env } from './core/env.js';
import { evalBody } from './core/eval.js';
import { parseJSON } from './core/json.js';
import { EMPTY_OBJECT } from './core/value.js';
import { exprCaptureName } from './eval/eval.js';
import { parseModule, parseQuery } from './parser/parser.js';
import { resultSet } from './result.js';

export { RegoError } from './core/errors.js';

// The variables the query names, whose bindings a result row shows: never a
// `_`, a comprehension's or `every`'s own variables, or the root documents
// unless the query declares them itself.
function queryVars(body) {
  const names = new Set();
  const declaredRoots = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node === null || typeof node !== 'object' || typeof node.kind !== 'string') return;
    if (node.kind.endsWith('Compr')) return;
    if (node.kind === 'Every') {
      walk(node.domain);
      return;
    }
    if (node.kind === 'Var') names.add(node.name);
    if (node.kind === 'Call' && node.infix === ':=') {
      const lhs = node.args[0];
      if (lhs.kind === 'Var' && (lhs.name === 'data' || lhs.name === 'input')) {
        declaredRoots.add(lhs.name);
      }
    }
    for (const [field, value] of Object.entries(node)) {
      if (field === 'target' || (field === 'value' && node.kind === 'Scalar')) continue;
      if (field === 'with') {
        for (const modifier of value) walk(modifier.value);
      } else {
        walk(value);
      }
    }
  };
  walk(body);
  for (const name of [...names]) {
    if (/^_\$[0-9]+$/.test(name)) names.delete(name);
    if ((name === 'data' || name === 'input') && !declaredRoots.has(name)) names.delete(name);
  }
  return [...names];
}

function rowOf(body, vars, env) {
  const expressions = body.map((literal) => {
    const shown = env.lookup(exprCaptureName(literal));
    return { text: literal.text, value: shown === undefined ? true : shown };
  });
  const bindings = new Map();
  for (const name of vars) {
    const value = env.lookup(name);
    if (value !== undefined) bindings.set(name, value);
  }
  return { expressions, bindings };
}

export function rego({ modules = [], data, input, query, strict = false }) {
  const parsedModules = modules.map((text, index) => parseModule(text, index));
  const body = parseQuery(query);
  const program = compileProgram(parsedModules, body);
  const ctx = new Context({
    program,
    data: data === undefined ? EMPTY_OBJECT : parseJSON(data),
    input: input === undefined ? undefined : parseJSON(input),
    strict: strict === true,
  });
  const vars = queryVars(body);
  const rows = [];
  try {
    for (const env of evalBody(body, Env.of(ctx))) rows.push(rowOf(body, vars, env));
  } catch (err) {
    if (ctx.strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];
    throw err;
  }
  if (ctx.strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];
  return resultSet(rows);
}
