// Name resolution of the modules stage (L004-modules): a rule name used in
// its package becomes its data ref, and each call's target is resolved to a
// builtin of the catalogue or a function of the tree.

import { catalogueEntry } from '../../core/catalogue.js';
import { eachNode, patternVars } from '../../parser/term.js';
import { packageKeys, treeNodeAt } from './tree.js';

function importMap(mod) {
  const map = new Map();
  for (const imp of mod.imports) {
    const head = imp.path.head.name;
    if (head !== 'data' && head !== 'input') continue;
    const keys = imp.path.path.map((seg) => seg.value);
    const alias = imp.alias ?? keys[keys.length - 1];
    if (alias !== undefined && alias !== 'data' && alias !== 'input') {
      map.set(alias, { head, keys });
    }
  }
  return map;
}

function isAssignCall(term) {
  return term.kind === 'Call' && term.infix === ':=';
}

// Names a body declares at its top level: `:=` targets, `some` variables and
// `some ... in` variables. They shadow rule names and imports.
function bodyDeclared(body, out = new Set()) {
  for (const literal of body) {
    if (literal.kind === 'Expr' && isAssignCall(literal.term)) patternVars(literal.term.args[0], out);
    if (literal.kind === 'Some') for (const v of literal.vars) out.add(v.name);
    if (literal.kind === 'SomeIn') {
      if (literal.key !== null) patternVars(literal.key, out);
      patternVars(literal.value, out);
    }
    if (literal.kind === 'And' || literal.kind === 'Or') {
      bodyDeclared(literal.left, out);
      bodyDeclared(literal.right, out);
    }
  }
  return out;
}

function scalarSeg(value, pos) {
  return { kind: 'Scalar', text: String(value), pos, value };
}

function dataRef(pos, keys, extra = []) {
  const head = { kind: 'Var', text: 'data', pos, name: 'data' };
  const path = [...keys.map((key) => scalarSeg(key, pos)), ...extra];
  const text = ['data', ...keys].join('.');
  return { kind: 'Ref', text, pos, head, path };
}

function importRef(pos, target, extra = []) {
  const head = { kind: 'Var', text: target.head, pos, name: target.head };
  const path = [...target.keys.map((key) => scalarSeg(key, pos)), ...extra];
  return { kind: 'Ref', text: [target.head, ...target.keys].join('.'), pos, head, path };
}

class Resolver {
  constructor(tree) {
    this.tree = tree;
  }

  inPackage(scope, name) {
    return scope.pkg !== null && treeNodeAt(this.tree, [...scope.pkg, name]) !== undefined;
  }

  resolveVar(term, scope, declared) {
    const name = term.name;
    if (declared.has(name) || name === 'data' || name === 'input') return term;
    if (scope.imports.has(name)) return importRef(term.pos, scope.imports.get(name));
    if (this.inPackage(scope, name)) return dataRef(term.pos, [...scope.pkg, name]);
    return term;
  }

  resolveRef(term, scope, declared) {
    const segments = term.path.map((seg) => this.resolveTerm(seg, scope, declared));
    if (term.head.kind !== 'Var') {
      return { ...term, head: this.resolveTerm(term.head, scope, declared), path: segments };
    }
    const name = term.head.name;
    if (declared.has(name) || name === 'data' || name === 'input') return { ...term, path: segments };
    if (scope.imports.has(name)) return importRef(term.pos, scope.imports.get(name), segments);
    if (this.inPackage(scope, name)) return dataRef(term.pos, [...scope.pkg, name], segments);
    return { ...term, path: segments };
  }

  callTarget(call, scope, declared) {
    const fn = call.fn;
    if (fn.head.kind !== 'Var') return null;
    const name = fn.head.name;
    if (declared.has(name)) return null;
    const keys = fn.path.every((seg) => seg.kind === 'Scalar') ? fn.path.map((seg) => seg.value) : null;
    if (keys === null) return null;
    const functionAt = (path) => {
      const node = treeNodeAt(this.tree, path);
      return node?.rules?.kind === 'function' ? { kind: 'function', path } : null;
    };
    if (name === 'data') return functionAt(keys);
    if (scope.imports.has(name)) {
      const target = scope.imports.get(name);
      return target.head === 'data' ? functionAt([...target.keys, ...keys]) : null;
    }
    if (this.inPackage(scope, name)) return functionAt([...scope.pkg, name, ...keys]);
    if (keys.every((key) => typeof key === 'string')) {
      const dotted = [name, ...keys].join('.');
      if (catalogueEntry(dotted) !== undefined) return { kind: 'builtin', name: dotted };
    }
    return null;
  }

  resolveCall(call, scope, declared) {
    call.target = this.callTarget(call, scope, declared);
    call.fn = { ...call.fn, path: call.fn.path.map((seg) => this.resolveTerm(seg, scope, declared)) };
    call.args = call.args.map((arg, i) => {
      if (isAssignCall(call) && i === 0) return this.resolvePattern(arg, scope, declared);
      return this.resolveTerm(arg, scope, declared);
    });
    return call;
  }

  resolvePattern(term, scope, declared) {
    if (term.kind === 'Var' || term.kind === 'Scalar') return term;
    return this.resolveTerm(term, scope, declared);
  }

  resolveTerm(term, scope, declared) {
    if (term.kind === 'Var') return this.resolveVar(term, scope, declared);
    if (term.kind === 'Ref') return this.resolveRef(term, scope, declared);
    if (term.kind === 'Call') return this.resolveCall(term, scope, declared);
    if (term.kind === 'Scalar') return term;
    return this.resolveComposite(term, scope, declared);
  }

  resolveComposite(term, scope, declared) {
    if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') {
      term.items = term.items.map((item) => this.resolveTerm(item, scope, declared));
    } else if (term.kind === 'ObjectTerm') {
      term.entries = term.entries.map(([k, v]) => [
        this.resolveTerm(k, scope, declared), this.resolveTerm(v, scope, declared),
      ]);
    } else if (term.kind.endsWith('Compr')) {
      const inner = new Set([...declared, ...bodyDeclared(term.body)]);
      this.resolveBody(term.body, scope, inner);
      if (term.term !== undefined) term.term = this.resolveTerm(term.term, scope, inner);
      if (term.key !== undefined) term.key = this.resolveTerm(term.key, scope, inner);
      if (term.value !== undefined) term.value = this.resolveTerm(term.value, scope, inner);
    } else if (term.kind === 'Template') {
      term.parts = term.parts.map((part) => (
        typeof part === 'string' ? part : this.resolveTerm(part, scope, declared)
      ));
    } else {
      this.resolveFields(term, scope, declared);
    }
    return term;
  }

  resolveFields(node, scope, declared) {
    for (const [field, value] of Object.entries(node)) {
      if (field === 'target' || field === 'with') continue;
      if (Array.isArray(value)) {
        node[field] = value.map((item) => this.resolveAny(item, scope, declared));
      } else if (value !== null && typeof value === 'object' && typeof value.kind === 'string') {
        node[field] = this.resolveAny(value, scope, declared);
      }
    }
  }

  resolveAny(node, scope, declared) {
    if (node === null || typeof node !== 'object' || typeof node.kind !== 'string') return node;
    if (node.kind === 'Expr' || node.kind === 'Some' || node.kind === 'SomeIn'
      || node.kind === 'Every' || node.kind === 'And' || node.kind === 'Or') {
      this.resolveLiteral(node, scope, declared);
      return node;
    }
    return this.resolveTerm(node, scope, declared);
  }

  resolveLiteral(literal, scope, declared) {
    if (literal.kind === 'Expr') {
      literal.term = this.resolveTerm(literal.term, scope, declared);
    } else if (literal.kind === 'SomeIn' || literal.kind === 'Every') {
      literal.domain = this.resolveTerm(literal.domain, scope, declared);
      if (literal.kind === 'Every') {
        const inner = new Set([...declared, ...bodyDeclared(literal.body)]);
        if (literal.key !== null) patternVars(literal.key, inner);
        patternVars(literal.value, inner);
        this.resolveBody(literal.body, scope, inner);
      }
    } else if (literal.kind === 'And' || literal.kind === 'Or') {
      this.resolveBody(literal.left, scope, new Set([...declared, ...bodyDeclared(literal.left)]));
      this.resolveBody(literal.right, scope, new Set([...declared, ...bodyDeclared(literal.right)]));
    } else if (literal.kind !== 'Some') {
      this.resolveFields(literal, scope, declared);
    }
    for (const modifier of literal.with ?? []) {
      modifier.value = this.resolveTerm(modifier.value, scope, declared);
    }
  }

  resolveBody(body, scope, declared) {
    for (const literal of body) this.resolveLiteral(literal, scope, declared);
  }

  resolveRule(rule, scope) {
    const declared = bodyDeclared(rule.body);
    if (rule.args !== null) for (const arg of rule.args) patternVars(arg, declared);
    for (const seg of rule.ref.path) {
      eachNode(seg, (node) => {
        if (node.kind === 'Var') declared.add(node.name);
      });
    }
    if (rule.kind === 'object' && rule.key !== null) patternVars(rule.key, declared);
    rule.ref.path = rule.ref.path.map((seg) => this.resolvePattern(seg, scope, declared));
    if (rule.args !== null) {
      rule.args = rule.args.map((arg) => this.resolvePattern(arg, scope, declared));
    }
    if (rule.key !== null && rule.kind !== 'object') {
      rule.key = this.resolveTerm(rule.key, scope, declared);
    }
    if (rule.value !== null) rule.value = this.resolveTerm(rule.value, scope, declared);
    this.resolveBody(rule.body, scope, declared);
    if (rule.else !== null) this.resolveElse(rule.else, scope, rule);
  }

  resolveElse(rule, scope, head) {
    const declared = bodyDeclared(rule.body);
    if (head.args !== null) for (const arg of head.args) patternVars(arg, declared);
    if (rule.value !== null) rule.value = this.resolveTerm(rule.value, scope, declared);
    this.resolveBody(rule.body, scope, declared);
    if (rule.else !== null) this.resolveElse(rule.else, scope, head);
  }
}

export function resolveProgram(program, modules) {
  const resolver = new Resolver(program.tree);
  for (const mod of modules) {
    const scope = { pkg: packageKeys(mod), imports: importMap(mod) };
    for (const rule of mod.rules) resolver.resolveRule(rule, scope);
  }
  const queryScope = { pkg: null, imports: new Map() };
  resolver.resolveBody(program.query, queryScope, bodyDeclared(program.query));
}
