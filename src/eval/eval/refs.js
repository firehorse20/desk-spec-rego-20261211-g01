// Ref walking of the evaluation core (L005-eval): a value is indexed as OPA's
// ast.Value Get indexes it, the base document under `data` as OPA's store
// reads a path, and the rule tree segment by segment between them.

import { childKeyOf } from '../../compiler/modules.js';
import { evaluate } from '../../core/eval.js';
import { isInteger, num } from '../../core/number.js';
import { hookOf, ruleOf } from '../../core/registry.js';
import { EMPTY_OBJECT, RegoObject, RegoSet, objectOf } from '../../core/value.js';

function arrayIndex(key) {
  if (typeof key !== 'object' || key === null || typeof key.text !== 'string') return -1;
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(key.text) || !isInteger(key)) return -1;
  const whole = key.text.split('.')[0];
  if (whole.replace('-', '').length > 15) return -1;
  return Number(whole);
}

// The value of `container[key]` for a program value, or undefined.
export function lookupValue(container, key) {
  if (container instanceof RegoObject) return container.get(key);
  if (Array.isArray(container)) {
    const index = arrayIndex(key);
    return index >= 0 && index < container.length ? container[index] : undefined;
  }
  if (container instanceof RegoSet) return container.has(key) ? key : undefined;
  return undefined;
}

function entriesOf(value) {
  if (value instanceof RegoObject) return value.entries();
  if (Array.isArray(value)) return value.map((entry, i) => [num(i), entry]);
  if (value instanceof RegoSet) return value.values().map((entry) => [entry, entry]);
  return [];
}

// Walk `path` (terms) into a program value, binding unbound variable
// segments to each key in turn.
export function* walkValue(value, path, env, from = 0) {
  if (from === path.length) {
    yield [value, env];
    return;
  }
  const seg = path[from];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    for (const [key, entry] of entriesOf(value)) {
      yield* walkValue(entry, path, env.bind(seg.name, key), from + 1);
    }
    return;
  }
  for (const [key, next] of evaluate(seg, env)) {
    const entry = lookupValue(value, key);
    if (entry !== undefined) yield* walkValue(entry, path, next, from + 1);
  }
}

function storeIndex(key) {
  const text = typeof key === 'string' ? key : key?.text;
  if (typeof text !== 'string' || !/^[+-]?[0-9]+$/.test(text)) return -1;
  if (text.replace(/^[+-]/, '').length > 15) return -1;
  return Number(text);
}

// The value of `container[key]` in the base document, or undefined: an array
// index may be "1" or "01", a number finds the object key of its text, and a
// boolean or null key finds nothing.
export function storeLookup(container, key) {
  if (container instanceof RegoObject) {
    if (typeof key === 'string') return container.get(key);
    if (key !== null && typeof key === 'object' && typeof key.text === 'string') {
      return container.get(key.text);
    }
    return undefined;
  }
  if (Array.isArray(container)) {
    const index = storeIndex(key);
    return index >= 0 && index < container.length ? container[index] : undefined;
  }
  return undefined;
}

function* walkStore(base, path, env, from) {
  if (base === undefined) return;
  if (from === path.length) {
    yield [base, env];
    return;
  }
  const seg = path[from];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    for (const [key, entry] of entriesOf(base)) {
      yield* walkStore(entry, path, env.bind(seg.name, key), from + 1);
    }
    return;
  }
  for (const [key, next] of evaluate(seg, env)) {
    yield* walkStore(storeLookup(base, key), path, next, from + 1);
  }
}

function ruleValue(ruleSet, ctx) {
  const evaluator = ruleOf(ruleSet.kind);
  if (typeof evaluator === 'function') return evaluator(ruleSet, ctx);
  return evaluator.value(ruleSet, ctx);
}

function objectLookup(ruleSet, key, ctx) {
  const evaluator = ruleOf('object');
  if (typeof evaluator === 'function') return evaluator(ruleSet, key, ctx);
  return evaluator.lookup(ruleSet, key, ctx);
}

function hasRulesBelow(node) {
  if (node.rules !== null) return true;
  for (const child of node.children.values()) if (hasRulesBelow(child)) return true;
  return false;
}

// The document of a subtree holding packages but no rules: each package is
// an object of its children, merged over the base document at that path.
function emptyExtent(node, base) {
  if (base !== undefined && !(base instanceof RegoObject)) return base;
  const pairs = base === undefined ? [] : [...base.entries()];
  for (const child of node.children.values()) {
    pairs.push([child.key, emptyExtent(child, storeLookup(base, child.key))]);
  }
  return objectOf(pairs);
}

function nodeDocument(node, base, ctx) {
  if (node !== undefined && node.rules !== null) {
    if (node.rules.kind === 'function') return undefined;
    if (base !== undefined) return hookOf('merge')(base, node, ctx);
    return ruleValue(node.rules, ctx);
  }
  if (node !== undefined && node.children.size > 0) {
    if (!hasRulesBelow(node)) return emptyExtent(node, base);
    return base !== undefined ? hookOf('merge')(base, node, ctx) : hookOf('extent')(node, ctx);
  }
  if (base !== undefined) return base;
  return node === undefined ? undefined : EMPTY_OBJECT;
}

function* walkRuleNode(node, base, path, env, from) {
  const ruleSet = node.rules;
  const seg = path[from];
  if (ruleSet.kind === 'object' && !(seg.kind === 'Var' && !env.isBound(seg.name))) {
    for (const [key, next] of evaluate(seg, env)) {
      const entry = objectLookup(ruleSet, key, env.ctx);
      if (entry !== undefined) {
        yield* walkValue(entry, path, next, from + 1);
      } else {
        const child = node.children.get(childKeyOf(key));
        yield* walkDataFrom(child, storeLookup(base, key), path, next, from + 1);
      }
    }
    return;
  }
  const value = nodeDocument(node, base, env.ctx);
  if (value !== undefined) yield* walkValue(value, path, env, from);
}

function* walkDataFrom(node, base, path, env, from) {
  if (from === path.length) {
    const value = nodeDocument(node, base, env.ctx);
    if (value !== undefined) yield [value, env];
    return;
  }
  if (node === undefined) {
    yield* walkStore(base, path, env, from);
    return;
  }
  if (node.rules !== null) {
    if (node.rules.kind !== 'function') yield* walkRuleNode(node, base, path, env, from);
    return;
  }
  const seg = path[from];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    if (node.children.size > 0) {
      const doc = nodeDocument(node, base, env.ctx);
      if (doc !== undefined) yield* walkValue(doc, path, env, from);
    } else {
      yield* walkStore(base, path, env, from);
    }
    return;
  }
  for (const [key, next] of evaluate(seg, env)) {
    const child = node.children.get(childKeyOf(key));
    const baseChild = storeLookup(base, key);
    if (child !== undefined) yield* walkDataFrom(child, baseChild, path, next, from + 1);
    else yield* walkStore(baseChild, path, next, from + 1);
  }
}

// Walk `path` (terms) into `data`: the rule tree and the base document.
export function* walkData(path, env) {
  const tree = env.ctx.program.tree ?? undefined;
  yield* walkDataFrom(tree, env.ctx.data, path, env, 0);
}

// dataAt(path, env): the value at the ground `data` path `path` (keys), rules
// evaluated, or undefined.
export function dataAt(path, env) {
  const segments = path.map((key) => ({ kind: 'Scalar', text: String(key), pos: 0, value: key }));
  for (const [value] of walkData(segments, env)) return value;
  return undefined;
}
