// Terms of the parser core (L003-parser): scalars, variables, refs, calls and
// the infix operators, read by precedence climbing over INFIX. Constructs
// owned by other leaves (collections, comprehensions, templates, `in`) come
// from the registry's syntax tables; this file only hands over to them.

import { RegoNumber } from '../core/number.js';
import { syntaxOf } from '../core/registry.js';
import { INFIX, ROOT_DOCUMENTS, tokenKey } from '../core/syntax.js';

export function scalarNode(p, pos, value) {
  return { kind: 'Scalar', text: p.src.slice(pos, p.last.end), pos, value };
}

export function varNode(p, pos, name) {
  return { kind: 'Var', text: p.src.slice(pos, p.last.end), pos, name };
}

export function refNode(p, pos, head, path) {
  return { kind: 'Ref', text: p.src.slice(pos, p.last.end), pos, head, path };
}

export function callNode(p, pos, fn, args, infix) {
  return { kind: 'Call', text: p.src.slice(pos, p.last.end), pos, fn, args, target: null, infix };
}

function nameRef(p, pos, name, path) {
  const head = { kind: 'Var', text: name, pos, name };
  return refNode(p, pos, head, path);
}

// Whether the token at `offset` can start a name: an ident, or a keyword
// right before a dot (`as.foo` is a ref whose head is the name `as`).
export function atName(p, offset = 0) {
  const tok = p.peek(offset);
  if (tok.type === 'ident') return true;
  if (tok.type !== 'keyword') return false;
  if (tok.value === 'true' || tok.value === 'false' || tok.value === 'null') return false;
  return tokenKey(p.peek(offset + 1)) === '.';
}

function readSegment(p) {
  if (p.accept('.') !== null) {
    const seg = p.peek();
    if (seg.type !== 'ident' && seg.type !== 'keyword') p.fail('expected a field name after .');
    p.next();
    return { kind: 'Scalar', text: seg.text, pos: seg.start, value: seg.value };
  }
  if (p.at('[') && !p.peek().nl) {
    p.next();
    const seg = parseTermImpl(p, 0);
    p.expect(']');
    return seg;
  }
  return null;
}

// p.parseRef(head): the ref suffixes after `head`, as one Ref node (or `head`
// itself when there are none).
export function parseRefImpl(p, head, pos = head.pos) {
  const path = [];
  for (;;) {
    const seg = readSegment(p);
    if (seg === null) break;
    path.push(seg);
  }
  if (path.length === 0) return head;
  if (head.kind === 'Ref') return refNode(p, pos, head.head, [...head.path, ...path]);
  return refNode(p, pos, head, path);
}

// A name and its ref suffixes, without a call: a rule head, a `with` target,
// a package or an import. Returns {name, path, pos} with the name token read.
export function parseNameRef(p) {
  if (!atName(p)) p.fail('expected a name');
  const tok = p.next();
  const path = [];
  for (;;) {
    const seg = readSegment(p);
    if (seg === null) break;
    path.push(seg);
  }
  return { name: tok.value, path, pos: tok.start, line: tok.line };
}

export function parseArgs(p) {
  p.expect('(');
  const args = [];
  if (p.accept(')') !== null) return args;
  for (;;) {
    args.push(parseTermImpl(p, 0));
    if (p.accept(',') === null) break;
  }
  p.expect(')');
  return args;
}

function parseNameTerm(p) {
  const { name, path, pos } = parseNameRef(p);
  if (p.at('(') && !p.peek().nl) {
    const fn = nameRef(p, pos, name, path);
    const call = callNode(p, pos, fn, parseArgs(p), null);
    return parseRefImpl(p, call, pos);
  }
  const effective = name === '_' ? `_$${p.wild++}` : name;
  if (path.length > 0) return nameRef(p, pos, effective, path);
  if (ROOT_DOCUMENTS.includes(name)) return nameRef(p, pos, name, []);
  return varNode(p, pos, effective);
}

function parseMinus(p) {
  const tok = p.next();
  const operand = parseOperandImpl(p);
  if (operand.kind === 'Scalar' && operand.value instanceof RegoNumber) {
    return scalarNode(p, tok.start, new RegoNumber(`-${operand.value.text}`));
  }
  const zero = { kind: 'Scalar', text: '0', pos: tok.start, value: new RegoNumber('0') };
  const fn = nameRef(p, tok.start, 'minus', []);
  return callNode(p, tok.start, fn, [zero, operand], null);
}

function parseParen(p) {
  const tok = p.next();
  let inner = parseTermImpl(p, 0);
  if (p.at(',')) {
    const comma = p.next();
    const entry = syntaxOf('infix', 'in');
    if (entry === undefined) p.fail('unexpected ,');
    const made = entry(p, inner, comma);
    if (made !== null && made !== undefined) inner = made;
  }
  p.expect(')');
  return parseRefImpl(p, inner, tok.start);
}

function parseRegistered(p, key) {
  const tok = p.peek();
  const entry = syntaxOf('term', key);
  if (entry === undefined) p.fail(`unexpected ${tok.text}`);
  const node = entry(p, tok);
  return parseRefImpl(p, node, tok.start);
}

function isEmptySet(p) {
  return p.peek().type === 'ident' && p.peek().value === 'set'
    && tokenKey(p.peek(1)) === '(' && !p.peek(1).nl && tokenKey(p.peek(2)) === ')';
}

export function parseOperandImpl(p) {
  const tok = p.peek();
  if (tok.type === 'number' || tok.type === 'string') {
    p.next();
    return parseRefImpl(p, scalarNode(p, tok.start, tok.value), tok.start);
  }
  if (tok.type === 'keyword' && (tok.value === 'true' || tok.value === 'false' || tok.value === 'null')) {
    p.next();
    const value = tok.value === 'null' ? null : tok.value === 'true';
    return parseRefImpl(p, scalarNode(p, tok.start, value), tok.start);
  }
  if (p.at('-')) return parseMinus(p);
  if (p.at('(')) return parseParen(p);
  if (isEmptySet(p)) return parseRegistered(p, 'set()');
  if (p.at('[') || p.at('{') || tok.type === 'template') return parseRegistered(p, tokenKey(tok));
  if (atName(p)) return parseNameTerm(p);
  return p.fail(`unexpected ${tok.type === 'eof' ? 'end of input' : tok.text}`);
}

export function parseTermImpl(p, minPower) {
  let left = parseOperandImpl(p);
  for (;;) {
    const tok = p.peek();
    const key = tokenKey(tok);
    const info = INFIX[key];
    if (info === undefined || info.power <= minPower) return left;
    p.next();
    const entry = syntaxOf('infix', key);
    if (entry !== undefined) {
      left = entry(p, left, tok);
    } else {
      const right = parseTermImpl(p, info.power);
      const fn = nameRef(p, tok.start, info.builtin, []);
      left = callNode(p, left.pos, fn, [left, right], key);
    }
  }
}

// Every AST node under `node`, parents first. Scalar values and resolved call
// targets are not nodes and are not walked.
export function eachNode(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) eachNode(item, visit);
    return;
  }
  if (node === null || typeof node !== 'object' || typeof node.kind !== 'string') return;
  visit(node);
  for (const [field, value] of Object.entries(node)) {
    if (field === 'value' && node.kind === 'Scalar') continue;
    if (field === 'target') continue;
    eachNode(value, visit);
  }
}

// The variable names a pattern term declares: its Var nodes, wherever nested.
export function patternVars(term, out = new Set()) {
  eachNode(term, (node) => {
    if (node.kind === 'Var') out.add(node.name);
  });
  return out;
}
