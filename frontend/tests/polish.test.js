// Small polish (2026-12 UI round, stage S7).
//
//   1. The Purple theme card shows its own dark preview under a light theme (since S8 by
//      ThemeForge 2.1's own [data-palette="purple"] block; the S7 token copy is gone).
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

test('the Purple card previews itself by its own palette block, with no token copying (S8, ThemeForge 2.1)', () => {
  // Purple's tokens used to be only the :root defaults, so its card inherited the active palette
  // and theme.js copied the :root tokens onto it through the CSSOM. ThemeForge 2.1 emits the
  // base theme under its own [data-palette="purple"] too, so the card's data-palette is enough.
  const ui = read('ui-theme/ui-theme.css');
  const block = /\[data-palette="purple"\]\s*\{([^}]*)\}/.exec(ui);
  assert.ok(block && /--surface-0\s*:/.test(block[1]), 'ui-theme.css has a purple block with its surfaces');
  assert.doesNotMatch(THEME, /paintBaseCards|eachStyleRule|cssRules/, 'no CSSOM walk left in theme.js');
  assert.match(THEME, /'data-palette'|dataset\.palette|data-palette/, 'cards still carry their palette');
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
  const run = (phone = false, view = 'chat') => new Function('state', 'isMobile', 'dom', `${src}; return listedThreads();`)(
    state, () => phone, { app: { dataset: { view } } });
  const listed = run();
  assert.deepEqual(listed.map((th) => th.id), ['said', 'open', 'pin', 'busy', 'file-only', 'draft'],
    'a chat with only a file, or with an unsent draft, stays listed');
  assert.ok(!run(true, 'threads').some((th) => th.id === 'open'), 'a phone back on the list drops the empty chat it just left');
  assert.ok(run(true, 'chat').some((th) => th.id === 'open'), 'and keeps it while it is on screen');
  state.threadsView = 'archived';
  assert.equal(run().length, 7);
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
  // a button that unfolds them: each match can be opened
  assert.match(body, /el\('button', \{ type: 'button', class: 'sh-more', text: t\('search\.more_same', \{ count: more\.length \}\) \}\)/);
  assert.match(body, /all\.replaceWith\(\.\.\.rows\)/);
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
