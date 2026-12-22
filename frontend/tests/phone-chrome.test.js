// A phone conversation is a focused screen (2026-12 UI round, stage S1).
//
//   1. Inside a conversation the tab bar hides and the chat takes the full height,
//      with the composer on the gesture inset (app.css, phone block).
//   2. The chat header's tools launcher moves into the ⋯ menu as "Tools & more",
//      so the bot's name keeps the header's width.
//   3. Reconnecting sits under the header, never over the bot's name.
//
// The geometry is measured in a browser by tests/e2e/ui_fit.py --only focus; this
// file pins the rules in the source so a refactor cannot drop them silently.
//
// Run: node --test frontend/tests/phone-chrome.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const CSS = read('app.css');
const HTML = read('index.html');
const MAIN = read('js/main.js');

/** The body of the first `@media (max-width: 599px)` block (the phone layout). */
function phoneBlock(css) {
  const start = css.indexOf('@media (max-width: 599px) {');
  assert.ok(start >= 0, 'app.css has a phone block');
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i);
  }
  throw new Error('unterminated phone block');
}
const PHONE = phoneBlock(CSS);

test('the tab bar hides inside a conversation on a phone', () => {
  // by a class setView() sets, never by :has() (code review M4: without :has() the bar covered the composer)
  assert.match(PHONE, /body\.view-chat \.mobile-tabs \{ display: none; \}/);
  assert.doesNotMatch(CSS, /:has\([^)]*data-view="chat"[^)]*\)[^{]*\.mobile-tabs/);
  assert.match(MAIN, /document\.body\.classList\.toggle\('view-chat', view === 'chat'\);/);
  assert.match(PHONE, /\.app\[data-view="chat"\]\s*\{\s*padding-bottom:\s*0;/);
  assert.match(PHONE, /\.app\[data-view="chat"\]\s*\.chatview\s*\{\s*height:\s*100dvh;/);
});

test('the composer then clears the gesture inset itself', () => {
  assert.match(PHONE, /\.app\[data-view="chat"\]\s*\.composer\s*\{\s*padding-bottom:\s*calc\(10px \+ env\(safe-area-inset-bottom\)\);/);
});

test('the header tools launcher is hidden on a phone and offered in the ⋯ menu', () => {
  assert.match(PHONE, /\.chat-header \.ch-tools-btn:not\(\[hidden\]\)\s*\{\s*display:\s*none;/);
  const item = HTML.match(/<button data-act="tools" id="thread-menu-tools" hidden>[\s\S]*?<\/button>/);
  assert.ok(item, 'index.html: a hidden Tools item in #thread-menu');
  assert.match(item[0], /data-i18n="nav\.tools_more"/);
  assert.ok(HTML.indexOf('id="thread-menu-tools"') > HTML.indexOf('id="thread-menu"'), 'inside the thread menu');
  assert.match(MAIN, /toolsItem\.hidden = !isMobile\(\) \|\| !toolsBtn \|\| toolsBtn\.hidden;/);
  assert.match(MAIN, /if \(act === 'tools'\) \{[\s\S]{0,200}getElementById\('ch-tools-btn'\)\?\.click\(\)/);
});

test('Reconnecting is placed under the phone header', () => {
  assert.match(PHONE, /\.reconnect-overlay \.reconnect-card\s*\{\s*margin-top:\s*calc\(62px \+ env\(safe-area-inset-top\)\);/);
});
