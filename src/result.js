// L006-result: the result set as canonical JSON text. A row is
// {expressions: [{text, value}], bindings} with bindings a Map of name to
// value (or absent); the text has object keys in code point order, numbers as
// their exact text, and rows sorted by their canonical texts.

import { RegoNumber } from './core/number.js';
import { RegoObject, RegoSet, compareStrings } from './core/value.js';

// The JSON object key of a Rego object key: a string as itself, any other
// value as the JSON text of the key, as OPA's ast.JSON writes it.
function keyText(key) {
  return typeof key === 'string' ? key : jsonOf(key);
}

function objectText(value) {
  const byKey = new Map();
  for (const [key, entry] of value.entries()) byKey.set(keyText(key), entry);
  const keys = [...byKey.keys()].sort(compareStrings);
  const parts = keys.map((key) => `${JSON.stringify(key)}:${jsonOf(byKey.get(key))}`);
  return `{${parts.join(',')}}`;
}

// jsonOf(value): the canonical JSON text of the Rego value `value`. A set is
// an array in compare() order, as OPA writes one.
export function jsonOf(value) {
  if (value === null || value === true || value === false) return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof RegoNumber) return value.text;
  if (Array.isArray(value)) return `[${value.map(jsonOf).join(',')}]`;
  if (value instanceof RegoSet) return `[${value.values().map(jsonOf).join(',')}]`;
  if (value instanceof RegoObject) return objectText(value);
  throw new Error('result: not a Rego value');
}

function bindingsText(bindings) {
  const entries = bindings instanceof Map ? [...bindings] : Object.entries(bindings ?? {});
  if (entries.length === 0) return null;
  entries.sort((a, b) => compareStrings(a[0], b[0]));
  const parts = entries.map(([name, value]) => `${JSON.stringify(name)}:${jsonOf(value)}`);
  return `{${parts.join(',')}}`;
}

function rowText(row) {
  const exprs = row.expressions.map(
    (expr) => `{"text":${JSON.stringify(expr.text)},"value":${jsonOf(expr.value)}}`,
  );
  const bindings = bindingsText(row.bindings);
  const head = bindings === null ? '' : `"bindings":${bindings},`;
  return `{${head}"expressions":[${exprs.join(',')}]}`;
}

// resultSet(rows): the canonical JSON text of the result set of `rows`.
export function resultSet(rows) {
  const texts = rows.map(rowText).sort(compareStrings);
  return `[${texts.join(',')}]`;
}
