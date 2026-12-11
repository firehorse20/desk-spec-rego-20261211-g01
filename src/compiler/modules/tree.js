// The rule tree of the modules stage (L004-modules): packages and rule heads
// become nodes, a rule set at the node its head's ground prefix names.

import { arrayOf, isNumber, keyOf, objectOf, setOf } from '../../core/value.js';
import { isGroundTerm } from '../../parser/rules.js';

// The children-map key of a tree segment: a number by its text as written,
// any other key by keyOf.
export function childKeyOf(key) {
  return isNumber(key) ? key.text : keyOf(key);
}

export function treeNodeAt(tree, path) {
  let node = tree;
  for (const key of path) {
    if (node === undefined || node === null) return undefined;
    node = node.children.get(childKeyOf(key));
  }
  return node ?? undefined;
}

function ensureNode(root, path) {
  let node = root;
  for (let i = 0; i < path.length; i++) {
    const mapKey = childKeyOf(path[i]);
    if (!node.children.has(mapKey)) {
      node.children.set(mapKey, {
        key: path[i], path: path.slice(0, i + 1), children: new Map(), rules: null,
      });
    }
    node = node.children.get(mapKey);
  }
  return node;
}

function groundValue(term) {
  if (term.kind === 'Scalar') return term.value;
  if (term.kind === 'ArrayTerm') return arrayOf(term.items.map(groundValue));
  if (term.kind === 'SetTerm') return setOf(term.items.map(groundValue));
  return objectOf(term.entries.map(([k, v]) => [groundValue(k), groundValue(v)]));
}

export function packageKeys(mod) {
  return mod.package.path.map((seg) => seg.value);
}

function rulePlace(mod, rule) {
  const place = [...packageKeys(mod), rule.ref.head.name];
  for (const seg of rule.ref.path) {
    if (!isGroundTerm(seg)) break;
    place.push(groundValue(seg));
  }
  return place;
}

export function buildTree(modules) {
  const root = { key: null, path: [], children: new Map(), rules: null };
  for (const mod of modules) {
    ensureNode(root, packageKeys(mod));
    for (const rule of mod.rules) {
      const place = rulePlace(mod, rule);
      const node = ensureNode(root, place);
      if (node.rules === null) {
        node.rules = { path: place, kind: rule.kind, rules: [], default: null, defaults: [] };
      }
      if (rule.default) {
        node.rules.defaults.push(rule);
        if (node.rules.default === null) node.rules.default = rule;
      } else {
        node.rules.rules.push(rule);
      }
    }
  }
  return root;
}

