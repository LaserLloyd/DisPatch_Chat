// S9: the tablet two-pane layout and the folded desktop rail.
//
//   1. The phone layout (one pane and a tab bar) ends at 599px. From 600px a tablet shows the chat
//      list and the chat side by side; until 1024px there is no rail: the list header's bot
//      switcher opens it as a drawer (every bot, tools, settings, profile) over a scrim.
//   2. From 1024px the rail's foot is one 44px profile button when a profile is in use; its menu
//      has Settings, Switch profile and Sign out (they were four 26-38px bars).
//
// The layout itself (who is on top, how wide the chat is, what Back and Tab do) is measured in a
// browser at 600, 744, 820 and 1023px by tests/e2e/ui_fit.py --only tablet; roles_axe.py signs in
// and works at 744 and 820. The drawer's own behaviour is driven here in jsdom.
//
// Run: node --test frontend/tests/tablet-rail.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { domSkip } from './_require-dom.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const CSS = read('app.css');
const HTML = read('index.html');
const MAIN = read('js/main.js');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];

function block(css, head) {
  const i = css.indexOf(head);
  assert.ok(i >= 0, `${head} exists`);
  let depth = 0;
  for (let j = css.indexOf('{', i); j < css.length; j += 1) {
    if (css[j] === '{') depth += 1;
    else if (css[j] === '}') { depth -= 1; if (depth === 0) return css.slice(i, j + 1); }
  }
  throw new Error('unbalanced');
}

test('one phone edge: 599px in the stylesheets and in main.js', () => {
  for (const f of ['app.css', 'profiles.css']) {
    assert.doesNotMatch(read(f), /\((?:max|min)-width: 76[89]px\)/, `${f} has no 768/769 layout edge left`);
  }
  assert.match(MAIN, /const PHONE_MQ = '\(max-width: 599px\)';/);
  assert.match(MAIN, /const isMobile = \(\) => window\.matchMedia\(PHONE_MQ\)\.matches;/);
  assert.doesNotMatch(MAIN, /max-width: 768px/);
  // beside the chip on the desktop only: wherever the rail's buttons are a row (phone, tablet drawer)
  // no side is asked for, and the part puts the menu over the chip
  assert.match(read('js/signin.js'), /matchMedia\?\.\('\(max-width: 1023px\)'\)\.matches \? undefined : 'end'/);
});

test('tablet: two panes, no rail column, the rail is a drawer over a scrim', () => {
  const tab = block(CSS, '@media (min-width: 600px) and (max-width: 1023px) {');
  assert.match(read('theme.css'), /@media \(min-width: 600px\) and \(max-width: 1023px\) \{\s*:root, html:root\[data-avatar-style="minimal"\] \{ --sidebar-width: 0px; \}/);
  assert.match(tab, /\.app \{ grid-template-columns: var\(--threadlist-width\) minmax\(0, 1fr\); \}/);
  assert.match(tab, /\.app\.tl-collapsed, body\.tool-full \.app\.tl-collapsed, body\.appwin-dock-nolist \.app\.tl-collapsed \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(tab, /\.sidebar \{\s*position: fixed;[^}]*visibility: hidden; transform: translateX\(-104%\);/);
  assert.match(tab, /\[dir="rtl"\] \.sidebar \{ transform: translateX\(104%\); \}/);
  assert.match(tab, /\.app\.rail-open \.sidebar \{ visibility: visible; transform: none;/);
  assert.match(tab, /\.sidebar \.bot-name-label \{\s*display: block;/, 'bot names show in the drawer');
  assert.match(tab, /\.tl-header \{ flex-wrap: wrap;[^}]*\}\s*\.tl-bot-switch \{ flex: 1 0 100%; \}/, 'the switcher has the header row to itself');
  assert.match(tab, /\.sidebar \.gear-btn\[data-label\]::after \{\s*content: attr\(data-label\);/, 'the rail buttons are captioned');
});

test('the list header is the bot switcher; main.js drives it', () => {
  const btn = /<button type="button" class="tl-bot-switch" id="tl-bot-switch" aria-controls="sidebar" aria-expanded="false" disabled[\s\S]*?<\/button>/.exec(HTML);
  assert.ok(btn, 'the switcher button');
  assert.match(btn[0], /id="tl-avatar"/);
  assert.match(btn[0], /id="tl-botname"/);
  assert.doesNotMatch(btn[0], /<div/, 'only phrasing content inside a button');
  assert.match(HTML, /<div class="rail-scrim" id="rail-scrim" hidden><\/div>/);
  assert.match(MAIN, /const TABLET_MQ = '\(min-width: 600px\) and \(max-width: 1023px\)';/);
  assert.match(MAIN, /wireRailDrawer\(\);/);
  assert.match(MAIN, /const letterTag = key === 'tl-avatar' \? 'SPAN' : 'DIV';/);
  for (const l of LOCALES) {
    const d = JSON.parse(read(`locales/${l}.json`));
    assert.ok(d.threads && d.threads.switch_bot, `${l}: threads.switch_bot`);
  }
});

test('desktop: the rail foot folds into the profile button, whose menu has Settings', () => {
  const desk = block(CSS, '@media (min-width: 1024px) {\n  .app.rail-folded');
  assert.match(desk, /\.app\.rail-folded \.gear-row > #manage-bots,\s*\.app\.rail-folded \.gear-row > #lock-now,\s*\.app\.rail-folded \.gear-row > #switch-profile \{ display: none; \}/);
  assert.match(desk, /\.app\.rail-folded \.gear-row > \.profile-chip \{[^}]*height: 44px;/);
  assert.match(MAIN, /const items = \[\{ act: 'settings', label: t\('nav\.settings'\), onSelect: \(\) => dom\['manage-bots'\]\?\.click\(\) \}\];/);
  assert.match(MAIN, /classList\.toggle\('rail-folded', !!chip && !chip\.classList\.contains\('hidden'\) && !!chip\.closest\('#gear-row'\)\);/, 'only while the profile button is on the bar');
});

test('the shared profile\'s card says where Switch profile is in each layout', () => {
  assert.match(MAIN, /function switchHintWhere\(\) \{\s*if \(isMobile\(\)\) return true;\s*if \(isTablet\(\)\) return 'host_notice\.shared_switch_drawer';\s*return dom\.app\?\.classList\.contains\('rail-folded'\) \? 'host_notice\.shared_switch_menu' : true;/);
  assert.match(read('js/host-notice.js'), /const key = typeof switchHint === 'string' \? switchHint : 'host_notice\.shared_switch';/);
  for (const l of LOCALES) {
    const h = JSON.parse(read(`locales/${l}.json`)).host_notice;
    assert.ok(h.shared_switch_menu && h.shared_switch_drawer, `${l}: both new hints`);
  }
});

test('tablet: a tool page or a docked tool leaves the chat one full column, and Tools & more is above the drawer', () => {
  const tab = block(CSS, '@media (min-width: 600px) and (max-width: 1023px) {');
  assert.match(tab, /body\.tool-full \.app, body\.appwin-dock-nolist \.app \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(tab, /\.app \.tools-menu \{ z-index: calc\(var\(--dp-z-sheet\) \+ 1\); \}/);
});

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

async function drawer() {
  const { createRailDrawer } = await import('../static/js/rail-drawer.js');
  const { window: win } = new jsdom.JSDOM(`<div id="app">
    <nav id="sidebar"><div id="bot-list"><button class="bot-btn" aria-pressed="true" id="b1"></button><button class="bot-btn" id="b2"></button></div>
      <button class="bot-btn tool-btn" id="tools-menu-btn"></button><button class="gear-btn" id="manage-bots"></button>
      <button class="gear-btn" id="profile-chip" aria-haspopup="menu"></button></nav>
    <div id="rail-scrim" hidden></div><div id="tools-menu" hidden><button role="menuitem" id="row"></button><button role="menuitem" id="tools-arrange"></button></div>
    <section id="threadlist"><button id="sw" disabled></button></section><section id="chatview"></section><div id="other" inert></div></div>
    <div class="appwin-layer"></div><div id="profile-menu" hidden></div>`, { pretendToBeVisual: true });
  const $ = (id) => win.document.getElementById(id);
  let tablet = true; const mqs = []; const log = { pushed: [], popped: 0, menus: 0, later: [] };
  win.matchMedia = () => ({ addEventListener: (_t, fn) => mqs.push(fn) });
  const api = createRailDrawer({ app: $('app'), sidebar: $('sidebar'), scrim: $('rail-scrim'), btn: $('sw'), list: $('bot-list'),
    isTablet: () => tablet, mq: 'x', doc: win.document, closeMenus: () => { log.menus += 1; }, afterBacks: (fn) => log.later.push(fn),
    historyPush: (_o, tag, onBack) => { log.pushed.push({ tag, onBack }); return () => { log.popped += 1; }; } });
  return { win, $, api, log, leave: () => { tablet = false; mqs.forEach((f) => f()); } };
}

test('the drawer is modal: what is under the scrim is inert, and only that is given back', dom, async () => {
  const { $, api, win } = await drawer();
  assert.equal($('sw').disabled, false);
  $('sw').click();
  assert.ok(api.isOpen());
  for (const n of [$('threadlist'), $('chatview'), win.document.querySelector('.appwin-layer')]) assert.ok(n.hasAttribute('inert'), n.id || n.className);
  for (const id of ['sidebar', 'rail-scrim', 'tools-menu', 'profile-menu']) assert.ok(!$(id).hasAttribute('inert'), id);
  $('rail-scrim').click();
  assert.ok(!api.isOpen() && !$('threadlist').hasAttribute('inert'));
  assert.ok($('other').hasAttribute('inert'), 'another overlay\'s hold is not ours to lift');
  assert.equal(win.document.activeElement.id, 'sw');
});

test('Back closes the drawer; closing it any other way drops its history entry', dom, async () => {
  const { $, api, log } = await drawer();
  $('sw').click();
  assert.equal(log.pushed.length, 1);
  log.pushed[0].onBack();
  assert.ok(!api.isOpen());
  assert.equal(log.popped, 0, 'Back already took the entry');
  $('sw').click();
  api.setOpen(false, { focus: false });
  assert.equal(log.popped, 1);
  api.setOpen(false);
  assert.equal(log.popped, 1, 'closing a closed drawer does nothing');
});

test('what closes the drawer: a bot, Settings, a tool row, leaving the tablet width; not the menu buttons', dom, async () => {
  const { $, api, leave, win, log } = await drawer();
  for (const [id, stays] of [['b2', false], ['manage-bots', false], ['row', false], ['tools-menu-btn', true], ['profile-chip', true], ['tools-arrange', true]]) {
    api.setOpen(true);
    let inertAtClick = null; let acted = 0;
    $(id).addEventListener('click', () => { acted += 1; inertAtClick = $('chatview').hasAttribute('inert'); });
    $(id).click();
    assert.equal(acted, stays ? 1 : 0, `${id}: waits for the drawer's history entry to go`);
    log.later.splice(0).forEach((f) => f());
    assert.equal(acted, 1, `${id}: acts once`);
    assert.equal(api.isOpen(), stays, id);
    assert.equal(inertAtClick, stays, `${id}: the page is usable again before the click acts`);
    api.setOpen(false);
  }
  api.setOpen(true);
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.ok(!api.isOpen(), 'Esc');
  api.setOpen(true);
  leave();
  assert.ok(!api.isOpen() && $('sw').disabled);
});

test('a profile change shuts the drawer, from every way out', () => {
  // after the talking character, which a lock takes down before anything else
  assert.match(MAIN, /function closeAllOverlays\(\) \{\s*(?:\/\/[^\n]*\n\s*)?try \{ chatCharacter\.drop\(\); \}[^\n]*\n\s*setRailOpen\(false, \{ focus: false \}\);/);
  assert.match(MAIN, /act: 'switch',[^\n]*leaveRail\(\(\) => openSwitcher\(\)\)/);
  assert.match(MAIN, /act: 'lock',[^\n]*leaveRail\(\(\) => lockNow\(\)\)/);
});
