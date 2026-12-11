// L002-lexer: tokenize(text) -> {tokens, comments}. A token is
// {type, value, text, start, end, line, col, nl}; nl marks a newline since the
// previous token. Comments are kept aside for annotation blocks.

import { CODES, regoError } from '../core/errors.js';
import { RegoNumber } from '../core/number.js';
import { lexemeOf } from '../core/registry.js';
import { KEYWORDS, PUNCTUATION } from '../core/syntax.js';

const KEYWORD_SET = new Set(KEYWORDS);
const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

function fail(message) {
  throw regoError(CODES.parse, message);
}

const isDigit = (ch) => ch >= '0' && ch <= '9';
const isNameStart = (ch) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
const isNameChar = (ch) => isNameStart(ch) || isDigit(ch);

// The scanner handed to a registered lexeme (the template-string leaf): it
// owns the position, and a lexeme advances `i` past what it reads and returns
// the token it made with makeToken.
class Scanner {
  constructor(text) {
    this.text = text;
    this.i = 0;
    this.line = 1;
    this.lineStart = 0;
    this.newline = false;
    this.comments = [];
  }

  get col() {
    return this.i - this.lineStart + 1;
  }

  fail(message) {
    fail(message);
  }

  // Moves i to `to`, tracking lines over the text passed.
  advance(to) {
    while (this.i < to) {
      if (this.text[this.i] === '\n') {
        this.line++;
        this.lineStart = this.i + 1;
        this.newline = true;
      }
      this.i++;
    }
  }

  makeToken(type, value, start, line, col) {
    return {
      type, value, text: this.text.slice(start, this.i), start, end: this.i, line, col, nl: this.newline,
    };
  }
}

function skipSpaceAndComments(s) {
  for (;;) {
    const ch = s.text[s.i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      s.advance(s.i + 1);
    } else if (ch === '#') {
      const start = s.i;
      const line = s.line;
      const col = s.col;
      let end = s.i;
      while (end < s.text.length && s.text[end] !== '\n') end++;
      s.comments.push({ text: s.text.slice(start, end), line, col });
      s.advance(end);
    } else {
      return;
    }
  }
}

function readName(s, start, line, col) {
  let end = s.i + 1;
  while (end < s.text.length && isNameChar(s.text[end])) end++;
  const word = s.text.slice(start, end);
  s.advance(end);
  return s.makeToken(KEYWORD_SET.has(word) ? 'keyword' : 'ident', word, start, line, col);
}

function readNumber(s, start, line, col) {
  const text = s.text;
  let end = s.i;
  if (text[end] === '0' && isDigit(text[end + 1])) fail('illegal number format');
  while (isDigit(text[end])) end++;
  if (text[end] === '.' && isDigit(text[end + 1])) {
    end++;
    while (isDigit(text[end])) end++;
  }
  if (text[end] === 'e' || text[end] === 'E') {
    let j = end + 1;
    if (text[j] === '+' || text[j] === '-') j++;
    if (!isDigit(text[j])) fail('illegal number format');
    while (isDigit(text[j])) j++;
    end = j;
  }
  if (isNameChar(text[end])) fail('illegal number format');
  const literal = text.slice(start, end);
  s.advance(end);
  return s.makeToken('number', new RegoNumber(literal), start, line, col);
}

function readEscape(s) {
  // s.i is just past the backslash.
  const ch = s.text[s.i];
  if (ESCAPES[ch] !== undefined) {
    s.advance(s.i + 1);
    return ESCAPES[ch];
  }
  if (ch !== 'u') fail('illegal escape sequence');
  const digits = s.text.slice(s.i + 1, s.i + 5);
  if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail('illegal escape sequence');
  s.advance(s.i + 5);
  return String.fromCharCode(parseInt(digits, 16));
}

function readString(s, start, line, col) {
  s.advance(s.i + 1);
  let out = '';
  let chunk = s.i;
  for (;;) {
    const ch = s.text[s.i];
    if (ch === undefined || ch === '\n') fail('unterminated string');
    if (ch === '"') break;
    if (ch < ' ') fail('illegal character in string');
    if (ch === '\\') {
      out += s.text.slice(chunk, s.i);
      s.advance(s.i + 1);
      out += readEscape(s);
      chunk = s.i;
    } else {
      s.advance(s.i + 1);
    }
  }
  out += s.text.slice(chunk, s.i);
  s.advance(s.i + 1);
  return s.makeToken('string', out.toWellFormed(), start, line, col);
}

function readRawString(s, start, line, col) {
  const close = s.text.indexOf('`', s.i + 1);
  if (close < 0) fail('unterminated raw string');
  const value = s.text.slice(s.i + 1, close);
  s.advance(close + 1);
  return s.makeToken('string', value, start, line, col);
}

function readPunct(s, start, line, col) {
  for (const punct of PUNCTUATION) {
    if (s.text.startsWith(punct, s.i)) {
      s.advance(s.i + punct.length);
      return s.makeToken('punct', punct, start, line, col);
    }
  }
  return null;
}

function readToken(s) {
  const start = s.i;
  const line = s.line;
  const col = s.col;
  const ch = s.text[s.i];
  if (isNameStart(ch)) return readName(s, start, line, col);
  if (isDigit(ch)) return readNumber(s, start, line, col);
  if (ch === '"') return readString(s, start, line, col);
  if (ch === '`') return readRawString(s, start, line, col);
  const punct = readPunct(s, start, line, col);
  if (punct !== null) return punct;
  const lex = lexemeOf(ch);
  if (lex !== undefined) {
    const made = lex(s);
    if (made === null || typeof made !== 'object' || s.i <= start) fail('illegal token');
    made.nl = s.newline;
    return made;
  }
  return fail(`illegal character ${JSON.stringify(ch)}`);
}

export function tokenize(text) {
  const s = new Scanner(text);
  const tokens = [];
  for (;;) {
    skipSpaceAndComments(s);
    if (s.i >= text.length) break;
    if (tokens.length === 0) s.newline = false;
    tokens.push(readToken(s));
    s.newline = false;
  }
  tokens.push({
    type: 'eof', value: null, text: '', start: text.length, end: text.length,
    line: s.line, col: s.col, nl: s.newline,
  });
  return { tokens, comments: s.comments };
}
