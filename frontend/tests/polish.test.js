// Small polish (2026-12 UI round, stage S7).
//
//   1. The Purple theme card shows its own dark preview under a light theme: Purple's
//      tokens are the :root defaults, so its card had no token block of its own and
//      inherited the active palette (theme.js paintBaseCards).
//   2. A warning or error notice says its level in a word beside an icon, not only as
//      a coloured dot.
//   3. A chat nobody wrote in is not listed (the open one, a pinned one, one a bot is
//      working in and the Archived view excepted). Nothing is deleted.
//   4. Search: the same words found again in the same chat are one row with a count.
//   5. A Basic profile's chat header shows a "Kids" chip (display only).
//
// Behaviour is driven in a browser by tests/e2e/ui_fit.py --only polish.
//
// Run: node --test frontend/tests/polish.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const MAIN = read('js/main.js');
const THEME = read('js/theme.js');
const CSS = read('app.css');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];

function fnIn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is defined`);
  const open = src.indexOf(') {', start) + 2;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced ${name}`);
}

test('the base theme card gets the :root tokens from the stylesheet, not the active palette', () => {
  const body = fnIn(THEME, 'paintBaseCards');
  assert.match(body, /selectorText\.trim\(\) === ':root'/);
  assert.match(THEME, /else if \(window\.matchMedia\(r\.media\.mediaText\)\.matches\) eachStyleRule\(r\.cssRules, fn, true\);/,
    'a matching @media rule for every palette (prefers-contrast: more) reaches the base card too');
  assert.match(body, /if \(own\.has\(c\.dataset\.palette\)\) continue;/, 'a theme with its own block keeps it');
  assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b/i, 'no colour is copied into theme.js');
  assert.match(fnIn(THEME, 'buildGallery'), /grid\.replaceChildren\(\.\.\.nodes\);\s*paintBaseCards\(grid\.querySelectorAll\('\.theme-card'\)\);/);
});

test('a warning or error notice shows its level as an icon and a word', () => {
  const body = fnIn(MAIN, 'noticeMessageEl');
  assert.match(body, /notice\.level === 'warn' \|\| notice\.level === 'error'/);
  assert.match(body, /el\('span', \{ class: 'notice-level' \}, \[\s*spriteIcon\(notice\.level === 'error' \? 'circle-x' : 'triangle-alert', 13\),\s*el\('span', \{ text: t\(`msg\.notice_level_\$\{notice\.level\}`\) \}\),/);
  assert.match(CSS, /\.notice-warn \.notice-level \{ color: var\(--warning-text\); \}/);
  assert.match(CSS, /\.notice-error \.notice-level \{ color: var\(--error-text\); \}/);
});

test('an empty chat is left out of the list unless it is open, pinned, busy or archived', () => {
  const src = fnIn(MAIN, 'listedThreads');
  const state = {
    activeThreadId: 'open', threadsView: 'active', thinking: { busy: true }, drafts: new Set(['draft']),
    threads: [
      { id: 'said', last_message: 'hello' }, { id: 'empty' }, { id: 'open' },
      { id: 'pin', is_pinned: 1 }, { id: 'busy' },
      { id: 'file-only', last_message: '', message_count: 1 }, { id: 'draft' },
    ],
  };
  const listed = new Function('state', `${src}; return listedThreads();`)(state);
  assert.deepEqual(listed.map((th) => th.id), ['said', 'open', 'pin', 'busy', 'file-only', 'draft'],
    'a chat with only a file, or with an unsent draft, stays listed');
  state.threadsView = 'archived';
  assert.equal(new Function('state', `${src}; return listedThreads();`)(state).length, 7);
  assert.match(fnIn(MAIN, 'renderThreadsInner'), /if \(!listedThreads\(\)\.length && threadPager\.hasMore\) \{[^}]*appendThreadsMore\(wrap\);/,
    'a first page of empty chats still offers the next page');
  const inner = fnIn(MAIN, 'renderThreadsInner');
  assert.match(inner, /for \(const th of listed\) wrap\.append\(threadRowEl\(th, bot\)\);/);
  assert.match(inner, /sections = bucketThreads\(listed, now, tzOffsetMin, state\.lastMessageRole\);/);
  assert.match(inner, /\|\$\{state\.activeThreadId\}`;/, 'leaving an empty chat repaints the list');
});

test('identical search hits in one chat are one row with a count', () => {
  const body = fnIn(MAIN, 'renderSearchResults');
  assert.match(body, /const key = `\$\{h\.thread_id\}\\u0000\$\{toPlainPreview\(h\.snippet\)\}`;/);
  assert.match(body, /for \(const \{ h, more \} of groups\.values\(\)\)/);
  assert.match(body, /more \? el\('div', \{ class: 'sh-more', text: t\('search\.more_same', \{ count: more \}\) \}\) : null/);
});

test('a Basic profile sees a Kids chip in the chat header', () => {
  const body = fnIn(MAIN, 'renderChatHeader');
  assert.match(body, /state\.role === 'basic'\s*\? \[el\('span', \{ class: 'kids-chip', text: t\('chip\.kids'\) \}\), ' '\] : \[\]/);
  assert.match(CSS, /\.kids-chip \{/);
});

test('the new words are in every locale', () => {
  for (const lang of LOCALES) {
    const d = JSON.parse(read(`locales/${lang}.json`));
    assert.ok(d.search.more_same && d.search.more_same.includes('{count}'), `${lang} search.more_same`);
    assert.ok(d.chip.kids, `${lang} chip.kids`);
  }
});
