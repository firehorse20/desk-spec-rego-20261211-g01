// Modules and rules of the parser core (L003-parser): the package, imports,
// every rule head form, `default` and `else` chains. The kind of a rule is
// read from its head form here; what a kind means is its own leaf's.

import { parseArgs, parseNameRef } from './term.js';

// Whether a term is ground: a scalar, or a collection of ground terms.
export function isGroundTerm(term) {
  if (term.kind === 'Scalar') return true;
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items.every(isGroundTerm);
  if (term.kind === 'ObjectTerm') {
    return term.entries.every(([key, value]) => isGroundTerm(key) && isGroundTerm(value));
  }
  return false;
}

function scalarSegment(p, pos, value) {
  return { kind: 'Scalar', text: value, pos, value };
}

function refOf(p, pos, headName, path) {
  const head = { kind: 'Var', text: headName, pos, name: headName };
  return { kind: 'Ref', text: p.src.slice(pos, p.last.end), pos, head, path };
}

// A package or import path: a name and ground string segments only.
function parsePath(p) {
  const { name, path, pos } = parseNameRef(p);
  for (const seg of path) {
    if (seg.kind !== 'Scalar' || typeof seg.value !== 'string') p.fail('expected a name in path');
  }
  return { name, path, pos };
}

function parsePackage(p) {
  const tok = p.expect('package');
  const { name, path, pos } = parsePath(p);
  return refOf(p, tok.start, 'data', [scalarSegment(p, pos, name), ...path]);
}

function noteLogic(p, name, path) {
  const words = path.map((seg) => seg.value);
  if (name === 'rego' && words[0] === 'v2') {
    p.logic.add('and');
    p.logic.add('or');
  }
  if (name === 'future' && words[0] === 'keywords') {
    if (words.length === 1 || words[1] === 'and') p.logic.add('and');
    if (words.length === 1 || words[1] === 'or') p.logic.add('or');
  }
}

function parseImport(p) {
  const tok = p.expect('import');
  const { name, path, pos } = parsePath(p);
  let alias = null;
  if (p.accept('as') !== null) {
    const aliasTok = p.peek();
    if (aliasTok.type !== 'ident') p.fail('expected an import alias');
    p.next();
    alias = aliasTok.value;
  }
  noteLogic(p, name, path);
  return {
    kind: 'Import', text: p.src.slice(tok.start, p.last.end), pos: tok.start,
    path: refOf(p, pos, name, path), alias,
  };
}

function parseRuleBody(p) {
  if (p.at('{')) {
    p.next();
    return p.parseBody('}');
  }
  return [p.parseLiteral()];
}

function ruleKind(args, hasContains, path) {
  if (args !== null) return 'function';
  const ground = path.map(isGroundTerm);
  if (hasContains) return ground.every(Boolean) ? 'set' : 'ref';
  if (ground.length > 0 && !ground[ground.length - 1] && ground.slice(0, -1).every(Boolean)) {
    return 'object';
  }
  return ground.every(Boolean) ? 'complete' : 'ref';
}

function parseElse(p, index, kind, ref, args) {
  const tok = p.expect('else');
  let value = null;
  let assign = false;
  if (p.accept(':=') !== null) {
    assign = true;
    value = p.parseTerm(0);
  } else if (p.accept('=') !== null) {
    value = p.parseTerm(0);
  }
  p.accept('if');
  if (!p.at('{')) p.fail('else requires a body');
  p.next();
  const body = p.parseBody('}');
  const elseNode = p.at('else') ? parseElse(p, index, kind, ref, args) : null;
  return {
    kind, text: p.src.slice(tok.start, p.last.end), pos: tok.start, line: tok.line,
    default: false, ref, args, key: null, value, assign, body, else: elseNode, module: index,
  };
}

function parseRule(p, index) {
  const start = p.peek();
  const isDefault = p.accept('default') !== null;
  const head = parseNameRef(p);
  const args = p.at('(') && !p.peek().nl ? parseArgs(p) : null;
  let key = null;
  let value = null;
  let assign = false;
  let hasContains = false;
  if (p.accept('contains') !== null) {
    hasContains = true;
    key = p.parseTerm(0);
  } else if (p.accept(':=') !== null) {
    assign = true;
    value = p.parseTerm(0);
  } else if (p.accept('=') !== null) {
    value = p.parseTerm(0);
  }
  let body = [];
  if (p.accept('if') !== null) body = parseRuleBody(p);
  else if (p.at('{')) p.fail('a rule body requires if');
  const kind = ruleKind(args, hasContains, head.path);
  if (kind === 'object') key = head.path[head.path.length - 1];
  const ref = refOf(p, head.pos, head.name, head.path);
  const elseNode = p.at('else') ? parseElse(p, index, kind, ref, args) : null;
  return {
    kind, text: p.src.slice(start.start, p.last.end), pos: start.start, line: start.line,
    default: isDefault, ref, args, key, value, assign, body, else: elseNode, module: index,
  };
}

export function parseModuleImpl(p, index) {
  const packageRef = parsePackage(p);
  const imports = [];
  while (p.at('import')) imports.push(parseImport(p));
  const rules = [];
  while (!p.at('eof')) rules.push(parseRule(p, index));
  return {
    kind: 'Module', text: p.src, pos: 0, package: packageRef, imports, rules,
    logic: [...p.logic], comments: p.comments,
  };
}
