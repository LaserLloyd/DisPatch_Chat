// Message rhythm (2026-12 UI round, stage S3).
//
//   1. A thread with unread replies opens on a "New messages" line above the first
//      of them (placeUnreadDivider), not past them at the bottom.
//   2. One time per run: a message followed by a grouped one (same sender, within
//      five minutes) keeps its time for screen readers only.
//   3. Touch: a message's Copy and ⋯ show on a tap, on keyboard focus and on the
//      newest reply; its ⋯ opens all its actions as a sheet with 👍 👎 as one row on
//      top. Press and hold is the system's (text selection): no timer, no contextmenu
//      cancel. Quiet actions stay operable; the rules that need no :has() work without it.
//   4. A reply's column keeps about 72 characters a line above 900 px.
//
// Geometry and behaviour are driven in a browser by tests/e2e/ui_fit.py --only rhythm;
// this file pins the rules in the source and the CSS.
//
// Run: node --test frontend/tests/msg-rhythm.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const MAIN = read('js/main.js');
const CSS = read('app.css');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];

function fn(name) {
  const start = MAIN.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `main.js defines ${name}()`);
  let depth = 0;
  for (let i = MAIN.indexOf(') {', start) + 2; i < MAIN.length; i++) {
    if (MAIN[i] === '{') depth++;
    else if (MAIN[i] === '}' && --depth === 0) return MAIN.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

/** The body of the one `@media (hover: none) {` block that holds `needle`. */
function hoverNoneBlockWith(needle) {
  let at = 0;
  for (;;) {
    const start = CSS.indexOf('@media (hover: none) {', at);
    assert.ok(start >= 0, `an @media (hover: none) block holds ${needle}`);
    let depth = 0, i = CSS.indexOf('{', start);
    for (; i < CSS.length; i++) {
      if (CSS[i] === '{') depth++;
      else if (CSS[i] === '}' && --depth === 0) break;
    }
    const body = CSS.slice(start, i + 1);
    if (body.includes(needle)) return body;
    at = i;
  }
}

test('the unread line is placed before markThreadRead clears the marker, and the view lands on it', () => {
  const open = fn('openThread');
  const rd = open.indexOf("const unreadSince = switching && !background ? (state.unread[id] || state.attention[id] || null) : null;");
  const place = open.indexOf('if (unreadSince && !keptCachedView) placeUnreadDivider(unreadSince);');
  const clear = open.indexOf('markThreadRead(id);');
  assert.ok(rd > 0 && place > rd && clear > place, 'read the marker, place the line, then clear the marker');
  const div = fn('placeUnreadDivider');
  assert.match(div, /m\.role !== 'user' && \(m\.created_at \|\| ''\) >= since/);
  assert.match(div, /t\('msg\.unread_divider'\)/);
  assert.match(div, /if \(box\.scrollHeight - top\(\) > box\.clientHeight\) \{ msgAtEnd = false; settleScroll\(top\); \}/);
  assert.match(div, /\(day && day\.classList\.contains\('date-sep'\) \? day : row\)\.before\(sep\);/);
  assert.match(div, /row\.classList\.remove\('grouped'\);/);
  for (const l of LOCALES) {
    const d = JSON.parse(read(`locales/${l}.json`));
    assert.equal(typeof d.msg.unread_divider, 'string', `${l}: msg.unread_divider`);
    if (l !== 'en') assert.notEqual(d.msg.unread_divider, 'New messages', `${l}: translated`);
  }
});

test('one time per run, still read by screen readers', () => {
  const rule = CSS.match(/\.msg:not\(\.failed, \.pending\):has\(\+ \.msg\.grouped\) \.msg-time:not\(:has\(\.msg-edited, \.msg-ctx-hidden, \.msg-stopped\)\) \{([^}]*)\}/);
  assert.ok(rule, 'the run rule exists and spares edited / hidden markers');
  assert.match(rule[1], /clip-path: inset\(50%\)/);
  assert.doesNotMatch(rule[1], /display: none|visibility: hidden/, 'visually hidden, not removed');
});

test('touch: actions on demand, the newest reply keeps them, focus still shows them', () => {
  const block = hoverNoneBlockWith('.msg-actions .msg-act-btn { opacity: 0; }');
  assert.doesNotMatch(block, /pointer-events: none/, 'quiet actions stay operable (code review M3)');
  assert.match(block, /\.msg-actions \.msg-more-btn \{ opacity: \.45; \}/);
  // the tap, focus and open-notice rule has no :has(), so an engine without it keeps it
  const plain = /\.msg\.acts-open \.msg-act-btn, \.msg-actions:focus-within \.msg-act-btn,\s*\.notice-details\[open\] \.msg-act-btn \{ opacity: \.75; \}/.exec(block);
  assert.ok(plain, 'the rule without :has() exists');
  assert.doesNotMatch(plain[0], /:has\(/);
  assert.match(block, /\.msg\.assistant:not\(:has\(~ \.msg\.assistant\)\) \.msg-act-btn \{ opacity: \.75; \}/);
});

test('press and hold is the system\'s; a tap toggles a row; ⋯ on touch opens the sheet', () => {
  const wire = fn('wireMessageTouch');
  assert.doesNotMatch(MAIN, /LONG_PRESS_MS|lastLongPress/);
  assert.doesNotMatch(wire, /contextmenu|setTimeout|preventDefault/);
  assert.doesNotMatch(CSS, /-webkit-touch-callout: none/);
  assert.match(wire, /row\.classList\.toggle\('acts-open'\)/);
  assert.match(wire, /skip\(e\.target\) \|\| wasSelecting \|\| selectionIn\(\)\) return;/);
  assert.match(MAIN, /wireMessageTouch\(dom\['messages'\]\);/);
  assert.match(fn('moreMsgBtn'), /openMsgMenu\(b, row\._sheetItems\(\), \{ sheet: true \}\)/);
  assert.match(fn('openMsgMenu'), /openMenu\(made\(items\), \{ at: anchor/);
  assert.match(fn('openMsgMenu'), /sheet, className: sheet \? 'msg-menu msg-sheet' : 'msg-menu'/);
  assert.match(fn('openMsgMenu'), /\[\.\.\.list\.filter\(\(it\) => it\.quick\), \.\.\.list\.filter\(\(it\) => !it\.quick\)\]/, 'the quick pair on top of the sheet');
  assert.match(CSS, /\.ui-menu--made\.msg-sheet \{/);
  assert.doesNotMatch(CSS, /\.msg-sheet[^{]*\{[^}]*(top|bottom|left):/, 'the part places the sheet');
  assert.match(CSS, /\.ui-menu--sheet > \[data-quick\] \{ grid-column: auto;/);
  assert.match(CSS, /\.ui-menu--sheet:has\(> \[data-quick\]\):popover-open \{ display: grid;/, 'two columns before the part measures the sheet');
});

test('a reply keeps a readable measure on wide screens', () => {
  assert.match(CSS, /@media \(min-width: 900px\) \{ \.msg\.assistant \.bubble \{ max-width: 72ch; \} \}/);
});

test('review fixes: a reply arriving does not scroll away an open menu, the pager clears the line', () => {
  assert.match(fn('scrollToBottom'), /if \(menuOpen\(\)\) \{ afterMenu\(\(\) => scrollToBottom\(instant\)\); return; \}/);
  const pager = readFileSync(join(STATIC, 'js', 'thread-pager.js'), 'utf8');
  assert.match(pager, /n\.classList\.contains\('unread-sep'\)/);
  const block = hoverNoneBlockWith('.msg-actions .msg-act-btn { opacity: 0; }');
  assert.ok(block.includes('.notice-details[open] .msg-act-btn'), 'an opened notice keeps its Copy and Delete on touch');
});
