// S9: the tablet two-pane layout and the folded desktop rail.
//
//   1. The phone layout (one pane and a tab bar) ends at 599px. From 600px a tablet shows the chat
//      list and the chat side by side; until 1024px there is no rail: the list header's bot
//      switcher opens it as a drawer (every bot, tools, settings, profile) over a scrim.
//   2. From 1024px the rail's foot is one 44px profile button when a profile is in use; its menu
//      has Settings, Switch profile and Sign out (they were four 26-38px bars).
//
// Behaviour in a browser: the drive's "tabletrail" and "railfold" surfaces (capture.py).
//
// Run: node --test frontend/tests/tablet-rail.test.js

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
  // the chip menu opens above the chip wherever the rail's buttons are a row (phone, tablet drawer)
  assert.match(read('js/signin.js'), /const phone = !!\(window\.matchMedia && window\.matchMedia\('\(max-width: 1023px\)'\)\.matches\);/);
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
  assert.match(MAIN, /b\.disabled = !isTablet\(\);/, 'disabled outside a tablet');
  assert.match(MAIN, /dom\['tl-bot-switch'\]\?\.setAttribute\('aria-expanded', String\(on\)\);/);
  assert.match(MAIN, /if \(e\.key !== 'Escape' \|\| !railOpen\(\) \|\| e\.defaultPrevented\) return;/);
  assert.match(MAIN, /e\.stopPropagation\(\);\s*setRailOpen\(!railOpen\(\)\);\s*\}, true\);/, 'the header picture does not also zoom');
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
  assert.match(MAIN, /dom\.app\?\.classList\.toggle\('rail-folded', showChip\);/);
});

test('the shared profile\'s card says where Switch profile is in each layout', () => {
  assert.match(MAIN, /function switchHintWhere\(\) \{\s*if \(isMobile\(\)\) return true;\s*if \(isTablet\(\)\) return 'host_notice\.shared_switch_drawer';\s*return dom\.app\?\.classList\.contains\('rail-folded'\) \? 'host_notice\.shared_switch_menu' : true;/);
  assert.match(read('js/host-notice.js'), /const key = typeof switchHint === 'string' \? switchHint : 'host_notice\.shared_switch';/);
  for (const l of LOCALES) {
    const h = JSON.parse(read(`locales/${l}.json`)).host_notice;
    assert.ok(h.shared_switch_menu && h.shared_switch_drawer, `${l}: both new hints`);
  }
});
