// L003-parser: parseModule(text, index) and parseQuery(text). The parser core
// owns the module skeleton, rule heads, bodies, terms, refs, calls, `=` and
// `:=`, and `with`; other constructs' parse functions come from the registry
// and are handed the parser object `p` described in DESIGN.md.

import { CODES, regoError } from '../core/errors.js';
import { syntaxOf } from '../core/registry.js';
import { ASSIGN, UNIFY, tokenKey } from '../core/syntax.js';
import { tokenize } from '../lexer/lexer.js';
import { parseModuleImpl } from './rules.js';
import { atName, callNode, parseNameRef, parseRefImpl, parseTermImpl } from './term.js';

class Parser {
  constructor(src, tokens, comments) {
    this.src = src;
    this.toks = tokens;
    this.comments = comments;
    this.i = 0;
    this.last = null;
    this.logic = new Set();
    this.wild = 0;
  }

  peek(n = 0) {
    return this.toks[Math.min(this.i + n, this.toks.length - 1)];
  }

  next() {
    const tok = this.peek();
    if (this.i < this.toks.length - 1) this.i++;
    this.last = tok;
    return tok;
  }

  at(key) {
    return tokenKey(this.peek()) === key;
  }

  accept(key) {
    return this.at(key) ? this.next() : null;
  }

  expect(key) {
    const tok = this.accept(key);
    if (tok === null) this.fail(`expected ${key}`);
    return tok;
  }

  fail(message) {
    throw regoError(CODES.parse, message);
  }

  text(fromToken) {
    const end = this.last === null ? fromToken.end : Math.max(this.last.end, fromToken.end);
    return this.src.slice(fromToken.start, end);
  }

  mark() {
    return { i: this.i, last: this.last, wild: this.wild };
  }

  reset(mark) {
    this.i = mark.i;
    this.last = mark.last;
    this.wild = mark.wild;
  }

  parseTerm(minPower = 0) {
    return parseTermImpl(this, minPower);
  }

  parseRef(head) {
    return parseRefImpl(this, head);
  }

  parseExprLiteral() {
    const start = this.peek();
    let term = this.parseTerm(0);
    if (this.at(',')) {
      const comma = this.next();
      const entry = syntaxOf('infix', 'in');
      if (entry === undefined) this.fail('unexpected ,');
      const made = entry(this, term, comma);
      if (made !== null && made !== undefined) term = made;
    }
    const op = this.at('=') || this.at(':=') ? this.next().value : null;
    if (op !== null) {
      const right = this.parseTerm(0);
      const fnName = op === '=' ? UNIFY : ASSIGN;
      const fn = {
        kind: 'Ref', text: fnName, pos: start.start,
        head: { kind: 'Var', text: fnName, pos: start.start, name: fnName }, path: [],
      };
      term = callNode(this, term.pos, fn, [term, right], op);
    }
    return {
      kind: 'Expr', text: this.src.slice(start.start, this.last.end), pos: start.start,
      term, negated: false, with: [],
    };
  }

  parseWith(literal) {
    while (this.accept('with') !== null) {
      const target = parseNameRef(this);
      this.expect('as');
      const value = this.parseTerm(0);
      const ref = {
        kind: 'Ref', text: this.src.slice(target.pos, this.last.end), pos: target.pos,
        head: { kind: 'Var', text: target.name, pos: target.pos, name: target.name },
        path: target.path,
      };
      literal.with.push({ target: ref, value });
    }
  }

  parseLiteral() {
    const start = this.peek();
    const entry = atName(this) ? undefined : syntaxOf('literal', tokenKey(start));
    let literal = entry === undefined ? this.parseExprLiteral() : entry(this, start);
    if (literal.negated === undefined) literal.negated = false;
    if (literal.with === undefined) literal.with = [];
    this.parseWith(literal);
    const word = this.peek();
    if (word.type === 'ident' && this.logic.has(word.value)) {
      this.next();
      const logicEntry = syntaxOf('logic', word.value);
      if (logicEntry === undefined) this.fail(`unexpected ${word.value}`);
      literal = logicEntry(this, literal, word);
      if (literal.negated === undefined) literal.negated = false;
      if (literal.with === undefined) literal.with = [];
    }
    literal.text = this.src.slice(start.start, this.last.end);
    literal.pos = start.start;
    return literal;
  }

  // Literals up to the token `close` (consumed), separated by `;` or newline.
  parseBody(close) {
    const body = [];
    if (this.accept(close) !== null) return body;
    for (;;) {
      body.push(this.parseLiteral());
      if (this.accept(close) !== null) return body;
      if (this.accept(';') !== null) {
        if (this.at(close)) this.fail('unexpected ;');
      } else if (!this.peek().nl && this.last.text !== '}') {
        this.fail('expected a separator between expressions');
      }
    }
  }
}

function hasIteratingVar(node) {
  if (Array.isArray(node)) return node.some(hasIteratingVar);
  if (node === null || typeof node !== 'object' || typeof node.kind !== 'string') return false;
  if (node.kind === 'Var') return node.name !== 'data' && node.name !== 'input';
  if (node.kind.endsWith('Compr') || node.kind === 'Every') return false;
  if (node.kind === 'Call') {
    return node.args.some(hasIteratingVar) || node.fn.path.some(hasIteratingVar);
  }
  return Object.entries(node).some(([field, value]) => {
    if (field === 'target' || (field === 'value' && node.kind === 'Scalar')) return false;
    return hasIteratingVar(value);
  });
}

export function parseModule(text, index) {
  const { tokens, comments } = tokenize(text);
  return parseModuleImpl(new Parser(text, tokens, comments), index);
}

export function parseQuery(text) {
  const { tokens, comments } = tokenize(text);
  const p = new Parser(text, tokens, comments);
  if (p.at('eof')) p.fail('empty query');
  const body = [];
  for (;;) {
    body.push(p.parseLiteral());
    if (p.at('eof')) break;
    if (p.accept(';') !== null && p.at('eof')) p.fail('query must not end in ;');
  }
  const only = body.length === 1 ? body[0] : null;
  if (only !== null && only.kind === 'Expr' && !only.negated && only.with.length === 0
    && !hasIteratingVar(only.term)) {
    only.captureFalse = true;
  }
  return body;
}
