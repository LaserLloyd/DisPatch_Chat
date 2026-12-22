// Streaming render cost (2026-12 UI round, stage S4).
//
// A streaming reply used to be re-rendered whole on every paint, so a long answer
// cost more with every line it grew. streamSplit() (markdown.js) says where its
// finished blocks end; main.js renders those once and re-renders only the open
// tail. These tests pin where it may and may not cut, and (with a DOM) that the
// two halves render to exactly what the whole text renders to.
//
// Run: node --test frontend/tests/stream-split.test.js   (CI_REQUIRE_DOM=1 for the DOM half)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const MD = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);
const { streamSplit } = MD;
const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');

const at = (text, marker) => text.indexOf(marker);

test('cuts at the last blank line before a finished paragraph', () => {
  const s = 'One.\n\nTwo.\n\nThr';
  assert.equal(streamSplit(s), at(s, 'Two.'));
});

test('the line still being written is never the cut', () => {
  assert.equal(streamSplit('One.\n\nTw'), 0);
});

test('never inside a code fence, and a fence opening after a blank line is a cut', () => {
  const s = 'Intro.\n\n```js\nconst a = 1;\n\nconst b = 2;\n\nconst c';
  assert.equal(streamSplit(s), at(s, '```js'));
  const closed = '```\ncode\n\nmore\n```\n\nAfter.\n\nx';
  assert.equal(streamSplit(closed), at(closed, 'After.'));
  const tilde = '~~~\na\n\n```\nb\n\nc';
  assert.equal(streamSplit(tilde), 0, 'a ``` line does not close a ~~~ fence');
});

test('never between list items, in a list item\'s continuation, or between quote blocks', () => {
  assert.equal(streamSplit('- a\n\n- b\n\n- c\n\nx'), 0);
  assert.equal(streamSplit('1. a\n\n   more of a\n\n2. b\n\nx'), 0);
  assert.equal(streamSplit('> a\n\n> b\n\nx'), 0);
  const s = 'Intro.\n\nMiddle.\n\n- a\n- b\n\nx';
  assert.equal(streamSplit(s), at(s, '- a'), 'a list after a paragraph is a block of its own');
});

test('never inside a $$ block', () => {
  const s = 'Before.\n\n$$\na = b\n\nc = d\n$$\n\nAfter.\n\nx';
  assert.equal(streamSplit(s), at(s, 'After.'));
  assert.equal(streamSplit('Before.\n\n$$\na\n\nb\n\nx'), at('Before.\n\n$$\na\n\nb\n\nx', '$$'));
});

test('a reference definition or an HTML block anywhere: render it all (0)', () => {
  assert.equal(streamSplit('See [x].\n\nMore.\n\n[x]: https://example.com\n\ny'), 0);
  assert.equal(streamSplit('<details>\n\nA\n\n</details>\n\nB\n\nc'), 0);
  // an HTML comment over a blank line (code review L11): rendered whole, as the final render is
  assert.equal(streamSplit('<!-- note\n\nstill the note -->\n\nAfter.\n\nx'), 0);
});

test('main.js renders the finished part once and only the tail again', () => {
  const f = MAIN.slice(MAIN.indexOf('function renderStreamMarkdown('), MAIN.indexOf('function openFromPing('));
  assert.match(f, /const cut = streamSplit\(text\);/);
  assert.match(f, /insertHTML\(done, 'beforeend', renderMarkdown\(text\.slice\(at, cut\), opts\)\);/);
  assert.match(f, /setHTML\(tail, renderMarkdown\(text\.slice\(at\), opts\)\);/);
  assert.match(f, /if \(frozen && \(!text\.startsWith\(frozen\.text\) \|\| cut < frozen\.text\.length \|\| frozen\.optKey !== optKey\)\) \{\s*done\.replaceChildren\(\); frozen = null; streamFrozen\.delete\(md\);/);
  assert.match(MAIN, /const streamFrozen = new WeakMap\(\);/);
});

const SAMPLES = [
  'Here is the plan.\n\n## Steps\n\n1. Clear the beds.\n2. Add compost.\n\n```python\nprint("hi")\n\nprint("there")\n```\n\nThen water.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone, **really** done.\n\nTail',
  'A paragraph with a [link](https://example.com) and `code`.\n\n> A quote\n> over two lines\n\nAfter the quote.\n\n- one\n- two\n\nAnd text.\n\nEnd',
  '# Title\n\nSome $x$ maths and $$E = mc^2$$ inline.\n\n$$\na^2 + b^2\n\n= c^2\n$$\n\nNext block.\n\nLast',
  '## Steps\n\n1. Clear.\n2. Sow.\n\n> Water early.\n\n```js\nx()\n```\n\n- a\n\n- b loose\n\n  indented on\n\n> q1\n\n> q2\n\nafter\n\nTail',
  // From the independent review: a list under an intro line, a bare marker, fences with an
  // info string inside code, an inline triple backtick, \\[ \\( and [[ ]] spanning a blank line.
  'Key points:\n- a\n\n- b\n\n- c\n\nEnd.\n\nx',
  'Steps:\n1. a\n2. b\n\n3. c\n\nEnd.\n\nx',
  '- a\n\n-\n\n- c\n\nEnd.\n\nx',
  '````md\n```js\ncode\n\nmore\n```\n````\n\nAfter.\n\nx',
  'Use ```code``` inline.\n\nNext.\n\n```\nreal\n\nfence\n```\n\nx',
  'Maths \\[ a +\n\nb \\] here.\n\nNext \\( c\n\nd \\) too.\n\nx',
  'A picture [[media:/x/y.png|a caption\n\nover two]] here.\n\nNext.\n\nx',
];

test('a cut lands after a heading, a list and a quote, never between two list items or two quotes', () => {
  const R = '## Steps\n\n1. Clear.\n2. Sow.\n\n> Water early.\n\n```js\nx()\n```\n\nEnd';
  assert.equal(R.slice(streamSplit(R)), '```js\nx()\n```\n\nEnd'.slice(0), 'the cut reaches the code block');
  assert.equal(streamSplit('- a\n\n- b\n\nx'), 0, 'a loose list stays one block');
  assert.equal(streamSplit('> a\n\n> b\n\nx'), 0, 'two quotes in a row stay together');
});

// The same one-window setup as markdown-behaviour.test.js: the vendored parser and
// sanitizer as globals, in a jsdom window that really runs them.
const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed: the DOM half skips */ }
const skip = domSkip(jsdom ? false : 'jsdom is not installed (npm ci in frontend/)');
function withDom() {
  if (globalThis.marked && globalThis.DOMPurify) return;
  const win = new jsdom.JSDOM('<!doctype html><html><body></body></html>',
    { url: 'http://127.0.0.1/', runScripts: 'outside-only' }).window;
  for (const f of ['purify.min.js', 'marked.min.js']) win.eval(readFileSync(join(STATIC, 'vendor', f), 'utf8'));
  globalThis.window = win; globalThis.document = win.document;
  globalThis.DOMPurify = win.DOMPurify; globalThis.marked = win.marked;
}

test('the two halves render to what the whole text renders to', { skip }, () => {
  withDom();
  for (const s of SAMPLES) {
    for (let n = 1; n <= s.length; n++) {
      const part = s.slice(0, n);
      const cut = streamSplit(part);
      if (!cut) continue;
      const whole = MD.renderMarkdown(part);
      const halves = MD.renderMarkdown(part.slice(0, cut)) + MD.renderMarkdown(part.slice(cut));
      const norm = (h) => h.replace(/>\s+</g, '><').trim();
      assert.equal(norm(halves), norm(whole), `cut ${cut} of ${JSON.stringify(part)}`);
    }
  }
});
