// Settings 3.2 (js/settings-nav.js): the seven sections, the old tab ids that
// still lead to them (the compatibility contract for add-ons, pins and links),
// the settings search, and the shell wiring in main.js / index.html.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SECTIONS, SECTION_IDS, TAB_ALIASES, RESERVED_TAB_IDS, resolveSettingsTarget, STATIC_ROWS,
  schemaTarget, buildSearchIndex, searchSettings, keepRowInView,
} from '../static/js/settings-nav.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const HTML = read('index.html');
const MAIN = read('js/main.js');
const EN = JSON.parse(read('locales/en.json'));
const get = (o, k) => k.split('.').reduce((a, p) => (a == null ? a : a[p]), o);

test('nine sections in four groups (You, Bots & characters, Household, Help), in nav order', () => {
  assert.deepEqual(SECTION_IDS, ['appearance', 'account', 'voice', 'characters', 'connections', 'people', 'plugins', 'system', 'help']);
  assert.deepEqual(SECTIONS.filter((s) => s.group === 'you').map((s) => s.id), ['appearance', 'account', 'voice']);
  assert.deepEqual(SECTIONS.filter((s) => s.group === 'bots').map((s) => s.id), ['characters']);
  assert.deepEqual(SECTIONS.filter((s) => s.group === 'household').map((s) => s.id),
    ['connections', 'people', 'plugins', 'system']);
  assert.deepEqual(SECTIONS.filter((s) => s.group === 'help').map((s) => s.id), ['help']);
  // Tools and Help are for every profile; the other household sections stay Admin only.
  assert.deepEqual(SECTIONS.filter((s) => s.perm === 'admin').map((s) => s.id), ['connections', 'people', 'system']);
  for (const s of SECTIONS) assert.ok(get(EN, s.label), `${s.id}: ${s.label} is in en.json`);
});

test('the markup lists the sections in SECTIONS order, each group heading right before its first section', () => {
  const order = [...HTML.matchAll(/id="stab-([a-z]+)"|id="snav-h-([a-z]+)"/g)].map((m) => (m[1] ? m[1] : `#${m[2]}`));
  assert.deepEqual(order, ['#you', 'appearance', 'account', 'voice', '#bots', 'characters', '#household', 'connections', 'people', 'plugins', 'system', '#addons', '#help', 'help']);
  // the Bots heading goes with the Characters tab: a profile that cannot see Characters sees no heading
  assert.match(MAIN, /getElementById\('snav-h-bots'\)[\s\S]{0,200}toggle\('hidden', !ok\)/);
});

test('every tab id Settings ever had resolves to a section (and keeps its subsection)', () => {
  const old = ['bots', 'theme', 'device', 'voice', 'plugins', 'connections', 'agents', 'ai', 'reactions', 'tools', 'health', 'people', 'security', 'settings'];
  const expect = {
    bots: ['characters', ''], theme: ['appearance', ''], device: ['appearance', ''], voice: ['voice', ''],
    plugins: ['plugins', ''], connections: ['connections', ''], agents: ['connections', 'agents'], ai: ['connections', ''],
    reactions: ['characters', 'household'], tools: ['plugins', ''], health: ['system', ''], people: ['people', ''], security: ['account', 'signin'],
    settings: ['system', ''],
  };
  for (const id of old) {
    const r = resolveSettingsTarget(id);
    assert.deepEqual([r.id, r.anchor], expect[id], id);
    assert.ok(SECTION_IDS.includes(r.id), id);
  }
  // An anchor that moved inside its section: the routing table is "What is set up" now.
  assert.deepEqual(resolveSettingsTarget('connections#routing'), { id: 'connections', anchor: 'setup' });
  assert.deepEqual(resolveSettingsTarget('connections#setup'), { id: 'connections', anchor: 'setup' });
  // A caller's own anchor wins over the alias's.
  assert.deepEqual(resolveSettingsTarget('security#notice'), { id: 'account', anchor: 'notice' });
  assert.deepEqual(resolveSettingsTarget('people#key:people.lock_timeout_seconds'), { id: 'people', anchor: 'key:people.lock_timeout_seconds' });
  // An add-in tab id is itself; nothing is no section.
  assert.deepEqual(resolveSettingsTarget('weather-tab'), { id: 'weather-tab', anchor: '' });
  assert.deepEqual(resolveSettingsTarget(''), { id: null, anchor: '' });
  assert.deepEqual(resolveSettingsTarget(null), { id: null, anchor: '' });
});

test('no add-in tab may claim a section id or an old tab id', () => {
  for (const id of [...SECTION_IDS, ...Object.keys(TAB_ALIASES)]) assert.ok(RESERVED_TAB_IDS.has(id), id);
  assert.match(MAIN, /const CORE_SETTINGS_TABS = RESERVED_TAB_IDS;/);
});

test('every literal section target in the app resolves (openSettingsTab / setSettingsTab / openTab)', () => {
  const files = readdirSync(join(STATIC, 'js')).filter((f) => f.endsWith('.js')).map((f) => read(`js/${f}`));
  files.push(readFileSync(join(STATIC, '..', '..', 'apps', 'imagestudio', 'static', 'studio.js'), 'utf8'));
  const targets = new Set();
  for (const src of files) {
    for (const m of src.matchAll(/(?:openSettingsTab|setSettingsTab|openTab|openShellSettings)\(\s*'([^']+)'/g)) targets.add(m[1]);
  }
  assert.ok(targets.size > 5);
  for (const t of targets) {
    const { id } = resolveSettingsTarget(t);
    assert.ok(SECTION_IDS.includes(id), `${t} resolves to ${id}`);
  }
});

test('the voice add-on\'s settings.open(\'voice\') and shell.settings.pane(\'voice\') still land on Voice', () => {
  assert.deepEqual(resolveSettingsTarget('voice'), { id: 'voice', anchor: '' });
  assert.match(HTML, /id="spane-voice"[^>]*>\s*<p class="set-intro"[^>]*>[^<]*<\/p>\s*<p class="voice-status" id="voice-status"[^>]*><\/p>\s*<div class="ext-pane" id="ext-pane-voice"><\/div>/);
  assert.match(MAIN, /openSettings: \(id\) => openSettingsTab\(id\)/);
  // The add-on's per-character control lives in the Characters page's Details (4.3 F1b): main.js
  // hands botRowExtrasFor to the page, which PATCHes voice / voice_rp at once.
  assert.match(MAIN, /deps: \{ openTab: \(tab\) => setSettingsTab\(tab\), botRowExtrasFor, voiceSampleFor, isMenuBot, toggleMenuBot, renderSidebar,/);
});

test('every static search row names a section, an anchor that exists in the markup or a module, and a real label', () => {
  for (const r of STATIC_ROWS) {
    assert.ok(SECTION_IDS.includes(r.section), r.section);
    assert.ok(get(EN, r.label), `${r.label} is in en.json`);
  }
  const anchors = new Set([...HTML.matchAll(/data-anchor="([^"]+)"/g)].map((m) => m[1]));
  // Anchors set by modules at mount time.
  for (const a of ['people', 'device', 'machine', 'activity', 'signin-rules', 'lock-target', 'addons', 'tools', 'lookups',
    'discover', 'reset', 'mydata', 'mine', 'household', 'keys', 'shortcuts', 'add',
    'archive-after', 'storage', 'retention', 'thinking', 'chat-character']) anchors.add(a);
  for (const r of STATIC_ROWS) if (r.anchor) assert.ok(anchors.has(r.anchor), `anchor ${r.anchor}`);
});

test('search: static rows and schema rows, only what this session may see, label matches first', () => {
  const schema = { settings: [
    { key: 'people.lock_timeout_seconds', label: 'Admin auto-lock', description: 'How long a session may sit idle.', group: 'people', ui_section: 'people#signin-rules' },
    { key: 'system.backup_keep', label: 'Snapshots to keep', description: 'How many.', group: 'system', ui_section: 'system#backups' },
  ] };
  const t = (k) => get(EN, k) || k;
  const label = (id) => t(SECTIONS.find((s) => s.id === id).label);
  const owner = buildSearchIndex({ t, schema, sectionLabel: label });
  const hits = searchSettings(owner, 'auto-lock');
  assert.equal(hits[0].section, 'people');
  assert.equal(hits[0].anchor, 'key:people.lock_timeout_seconds');
  assert.equal(hits[0].where, 'People & Access');
  assert.ok(searchSettings(owner, 'privacy').some((h) => h.section === 'account' && h.anchor === 'notice'));
  assert.ok(searchSettings(owner, 'snapshots')[0].anchor === 'key:system.backup_keep');
  assert.deepEqual(searchSettings(owner, '   '), []);
  assert.deepEqual(searchSettings(owner, 'zzzz qqqq'), []);
  // A Member: no household sections, no schema rows.
  const member = buildSearchIndex({ t, schema, sectionLabel: label, allowed: (s, perm) => perm !== 'admin' && ['appearance', 'account', 'voice'].includes(s) });
  assert.deepEqual(searchSettings(member, 'auto-lock'), []);
  assert.ok(searchSettings(member, 'theme').length >= 1);
  assert.equal(searchSettings(member, 'hidden characters').length, 0, 'the hidden-bots row is an admin one');
  // Accents fold: "théme" finds Theme.
  assert.ok(searchSettings(owner, 'théme').length >= 1);
});

test('a User finds this device\'s shortcuts in Tools by "link" or "shortcut"', () => {
  const t = (k) => get(EN, k) || k;
  const label = (id) => t(SECTIONS.find((s) => s.id === id).label);
  const user = buildSearchIndex({ t, sectionLabel: label, allowed: (s, perm) => perm !== 'admin' });
  for (const q of ['link', 'shortcut']) {
    const hits = searchSettings(user, q);
    assert.ok(hits.some((h) => h.section === 'plugins' && h.anchor === 'shortcuts'), q);
    assert.ok(!hits.some((h) => h.section === 'plugins' && h.anchor !== 'shortcuts'), `${q}: no admin Tools rows`);
  }
});

test('schemaTarget: ui_section wins, else the group\'s section', () => {
  assert.deepEqual(schemaTarget({ ui_section: 'people#signin-rules' }), { id: 'people', anchor: 'signin-rules' });
  assert.deepEqual(schemaTarget({ group: 'tools' }), { id: 'plugins', anchor: '' });
  assert.deepEqual(schemaTarget({ group: 'nope' }), { id: 'system', anchor: '' });
});

test('settings search: marking a result scrolls the result list only, never the boxes around it', () => {
  const list = { scrollTop: 0, clientHeight: 100 };
  const row = (offsetTop) => ({ offsetTop, offsetHeight: 40, scrollIntoView() { assert.fail('scrolls every ancestor too'); } });
  keepRowInView(list, row(0));
  assert.equal(list.scrollTop, 0, 'already in view');
  keepRowInView(list, row(80));
  assert.equal(list.scrollTop, 20, 'just far enough down');
  keepRowInView(list, row(60));
  assert.equal(list.scrollTop, 20, 'in view: stays');
  keepRowInView(list, row(4));
  assert.equal(list.scrollTop, 4, 'back up');
  const src = read('js/settings-nav.js');
  const mount = src.slice(src.indexOf('export function mountSettingsSearch('), src.indexOf('export function revealAnchor('));
  assert.ok(mount.length > 500);
  assert.doesNotMatch(mount, /scrollIntoView/);
});

test('app.css: on a desktop the section list scrolls, not the column that holds the search box', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const desktop = [...css.matchAll(/@media \(min-width: 900px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  assert.match(desktop, /\.settings-nav \{ overflow: visible; \}/);
  assert.match(desktop, /\.settings-tabs \{[^}]*min-height: 0;[^}]*overflow-y: auto;/);
  // It has to come after the base rule, which makes the phone's list scroll.
  assert.ok(css.indexOf('.settings-nav { overflow: visible; }') > css.indexOf('flex: 0 0 224px'));
});

test('index.html: a vertical tablist with group headings, a search box and a back button; no tab strip', () => {
  assert.match(HTML, /<div class="settings-tabs" id="settings-tabs" role="tablist" aria-orientation="vertical"/);
  for (const g of ['you', 'bots', 'addons']) assert.match(HTML, new RegExp(`data-i18n="settings\\.group_${g}"`));
  // The Household heading is painted by main.js: "Household" for an Admin, "Tools" for everyone else, so
  // the Tools tab (shown to every profile) never sits without a heading, and it is never hidden.
  assert.match(HTML, /id="snav-h-household">Household</);
  assert.match(MAIN, /hh\.hidden = false;\s*hh\.textContent = t\(canAdmin\(\) \? 'settings\.group_household' : 'settings\.group_tools'\)/);
  assert.ok(get(EN, 'settings.group_tools'));
  assert.match(HTML, /<input type="search" class="ui-input settings-search-input" id="settings-search"[^>]*role="combobox"/);
  assert.match(HTML, /id="settings-search-results" role="listbox"/);
  assert.match(HTML, /id="settings-back" hidden/);
  assert.doesNotMatch(HTML, /stab-prev|stab-next|settings-tabbar/);
  // Every section a phone list shows carries a one-line summary slot.
  for (const id of SECTION_IDS) assert.match(HTML, new RegExp(`id="stab-${id}"[\\s\\S]{0,400}class="stab-summary"`), id);
  // No footer: every change applies when it is made.
  assert.doesNotMatch(HTML, /id="bm-footer"|id="bm-done"|id="tools-save"|id="llm-save"/);
});

test('main.js: phone list <-> section with history, last section and Advanced per device', () => {
  assert.match(MAIN, /settingsPaneHistoryPop = historyPush\(null, 'settings-pane', \(\) => \{/);
  assert.match(MAIN, /modal\.dataset\.view = settingsListView \? 'list' : 'pane';/);
  assert.match(MAIN, /const SETTINGS_LAST_KEY = 'dispatch-settings-last';/);
  assert.match(MAIN, /const SETTINGS_ADV_KEY = 'dispatch-settings-adv';/);
  // Leaving a section for the list stops what it runs (the dashboard poll).
  const back = MAIN.slice(MAIN.indexOf('function backToSettingsList('), MAIN.indexOf('async function setSettingsTab('));
  assert.match(back, /deactivateSettingsTab\(\);/);
  assert.match(MAIN, /if \(settingsTab === 'system'\) unmountDashboard\(\);/);
  // Storage is wrapped: private mode never throws.
  assert.match(MAIN, /try \{ localStorage\.setItem\(SETTINGS_LAST_KEY, id\); \} catch/);
});

test('app.css: the side nav is a desktop column; under 900px the nav is the page', () => {
  const css = read('app.css');
  assert.match(css, /\.settings-nav \{\n  flex: 0 0 240px;/);
  assert.match(css, /@media \(max-width: 899px\) \{\n  \.settings-body \{ display: block; position: relative; \}\n  \.settings-modal\[data-view="list"\] \.settings-panes \{ display: none; \}\n  \.settings-modal\[data-view="pane"\] \.settings-nav \{ display: none; \}/);
  // Mirrors under RTL (logical properties, flipped chevrons).
  assert.match(css, /border-inline-end: 1px solid var\(--divider\);/);
  assert.match(css, /\[dir="rtl"\] \.settings-back svg \{ transform: scaleX\(-1\); \}/);
});

test('Account: one sign-in change at a time, by profile; every non-shared profile changes its own PIN; paths only for the protected Admin', () => {
  const fn = MAIN.slice(MAIN.indexOf('function accountChoices()'), MAIN.indexOf('let accountChoice ='));
  assert.match(fn, /out\.push\(a\.pinSet \? 'pin_change' : 'pin_set'\);/);
  assert.match(fn, /if \(a\.claimed\) out\.push\(a\.needsPassword \? 'pw_set' : 'pw_change'\);/);
  assert.match(fn, /if \(a\.pinSet\) out\.push\('pin_remove'\);/);
  assert.match(fn, /\} else if \(!\(a\.profile && a\.profile\.shared\)\) \{/);
  assert.match(fn, /if \(state\.role === 'admin'\) out\.push\(a\.needsPassword \? 'pw_set' : 'pw_change'\);\s+\/\/[^\n]*\n\s+out\.push\(selfCredential\(\) === 'none' \? 'my_pin_set' : 'my_pin'\);/);
  // The PIN form and the password form never show together.
  const open = MAIN.slice(MAIN.indexOf('function openAccountForm('), MAIN.indexOf('function activateSecurityPane('));
  assert.match(open, /pinForm\.hidden = !pinModes\.includes\(accountChoice\);/);
  assert.match(open, /pwHost\.hidden = !accountChoice\.startsWith\('pw_'\);/);
  assert.match(MAIN, /await appApi\('\/api\/auth\/pin', \{ method: 'POST', body: \{ current: cur, new: np \} \}\);/);
  // The recovery note (server paths) only for the Owner with a PIN.
  assert.match(MAIN, /if \(lost\) lost\.hidden = !\(owner && pinSet\);\s+if \(owner && pinSet\) \{/);
  // It waits, closed, behind "Lost your PIN?".
  assert.match(HTML, /<details class="set-more acct-lost-pin" id="sec-lost" hidden>\s*<summary><span data-i18n="security\.lost_pin">[^<]*<\/span><\/summary>\s*<p class="dev-row-hint" id="sec-note">/);
  // The old always-open form and the auto-lock sentence are gone from the markup.
  assert.match(HTML, /<div class="sec-body acct-form" id="sec-pin-form" hidden>/);
  assert.doesNotMatch(HTML, /Auto-locks after 10 min|Safe-Mode view/);
  for (const c of ['pin_change', 'pin_set', 'pin_remove', 'pw_set', 'pw_change', 'my_pin']) assert.ok(EN.acct[`opt_${c}`], c);
});

test('the gear always opens Settings (no Companions face, no unlock button)', () => {
  assert.doesNotMatch(MAIN, /syncGearButton|companions|unlock-btn/);
  assert.match(MAIN, /dom\['manage-bots'\]\.addEventListener\('click', \(\) => \{ openBotManager\(\); \}\);/);
});

// Every literal Settings target in the code must land where its content lives:
// an alias names the section an old tab *mostly* became, which is wrong for a
// group that moved somewhere else (the local viewer left Device for System).
const paneOf = (html, id) => {
  const start = html.indexOf(`id="spane-${id}"`);
  if (start < 0) return '';
  const next = html.indexOf('id="spane-', start + 10);
  return html.slice(start, next < 0 ? undefined : next);
};

test('the viewer\'s "Open settings" lands on the System pane\'s viewer group', () => {
  const src = read('js/viewer.js');
  const m = src.match(/'dispatch:open-settings',\s*\{\s*detail:\s*\{\s*tab:\s*'([^']+)'/);
  assert.ok(m, 'viewer.js sends dispatch:open-settings with a literal tab');
  const r = resolveSettingsTarget(m[1]);
  assert.equal(r.anchor, 'viewer');
  assert.match(paneOf(HTML, r.id), /data-anchor="viewer"/, `#spane-${r.id} holds data-anchor="viewer"`);
});

test('every literal settings target in the frontend and the bundled apps resolves to a section holding its anchor', () => {
  const files = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, f.name);
      if (f.isDirectory()) { if (f.name !== 'vendor' && f.name !== 'node_modules') walk(p); } else if (f.name.endsWith('.js')) files.push(p);
    }
  };
  walk(join(STATIC, 'js'));
  walk(join(HERE, '..', '..', 'apps'));
  const re = /(?:openSettingsTab|setSettingsTab|openTab|settings\.open)\(\s*'([a-z][\w-]*(?:#[\w:.-]+)?)'|'dispatch:open-settings',\s*\{\s*detail:\s*\{\s*tab:\s*'([^']+)'/g;
  const seen = [];
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(re)) {
      const target = m[1] || m[2];
      const r = resolveSettingsTarget(target);
      seen.push(target);
      assert.ok(SECTION_IDS.includes(r.id), `${f}: '${target}' resolves to a section (got ${r.id})`);
      if (r.anchor && !r.anchor.startsWith('key:')) {
        const pane = paneOf(HTML, r.id);
        const inMarkup = pane.includes(`data-anchor="${r.anchor}"`) || pane.includes(`data-schema="${r.id}#${r.anchor}"`);
        const inRows = STATIC_ROWS.some((row) => row.section === r.id && row.anchor === r.anchor);
        assert.ok(inMarkup || inRows, `${f}: '${target}' -> #spane-${r.id} has anchor ${r.anchor}`);
      }
    }
  }
  assert.ok(seen.length >= 10, `found the callers (${seen.length})`);
});

// Deep links (settings-nav.js revealAnchor): the target opens, scrolls to the top
// and STAYS there while the section's late content lands above it, until the
// reader scrolls. Fake timers; jsdom has no layout, so positions are stubbed.
test('revealAnchor waits for a late target, opens its <details>, and keeps it at the top until the reader scrolls', async () => {
  const { createRequire } = await import('node:module');
  let jsdom = null;
  try { jsdom = createRequire(import.meta.url)('jsdom'); } catch { /* skip below */ }
  if (!jsdom) { if (process.env.CI_REQUIRE_DOM) assert.fail('jsdom is required'); return; }
  const win = new jsdom.JSDOM('<div id="pane"><div id="above"></div><details id="adv"><summary>Advanced</summary><div id="slot"></div></details></div>').window;
  globalThis.Event = win.Event;
  const { revealAnchor } = await import(`../static/js/settings-nav.js?t=${Math.random()}`);
  const doc = win.document;
  const pane = doc.getElementById('pane');
  // A fake clock: advance(ms) runs every timer due by then, in time order.
  let now = 0;
  let seq = 0;
  const due = new Map();
  const timers = { setTimeout: (fn, ms) => { seq += 1; due.set(seq, { fn, at: now + ms }); return seq; }, clearTimeout: (h) => { due.delete(h); } };
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...due.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      due.delete(next[0]);
      now = next[1].at;
      next[1].fn();
    }
    now = end;
  };
  pane.getBoundingClientRect = () => ({ top: 100 });
  // Room to scroll: 5000px of content in a 700px pane, not at its end.
  let scrollTop = 0;
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => 5000 });
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => 700 });
  Object.defineProperty(pane, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v) => { scrollTop = v; } });
  let top = 100;     // the target's top; 100 = at the pane's top
  let scrolls = 0;
  revealAnchor(pane, 'viewer', { timers, settleMs: 600, step: 150 });
  advance(300);      // not there yet: it keeps looking
  assert.equal(scrolls, 0);
  const target = doc.createElement('section');
  target.dataset.anchor = 'viewer';
  target.getBoundingClientRect = () => ({ top });
  target.scrollIntoView = () => { scrolls += 1; top = 100; };
  doc.getElementById('slot').append(target);
  advance(100);
  assert.equal(doc.getElementById('adv').open, true, 'the Advanced around it opened');
  assert.equal(scrolls, 1, 'scrolled once when found');
  // The backups card loads above it and pushes it down: it is put back.
  top = 900;
  advance(150);
  assert.equal(scrolls, 2, 'followed the shift');
  advance(150);
  assert.equal(scrolls, 2, 'no scroll when it is already in place');
  // The reader scrolls: the follow ends.
  top = 1500;
  pane.dispatchEvent(new win.Event('wheel'));
  advance(1000);
  assert.equal(scrolls, 2, 'a wheel stops it');
  // Without the reader, the follow still ends on its own once the section settled.
  const t2 = doc.createElement('div');
  t2.dataset.anchor = 'other';
  let n2 = 0;
  t2.getBoundingClientRect = () => ({ top: 700 });   // never settles
  t2.scrollIntoView = () => { n2 += 1; };
  pane.append(t2);
  revealAnchor(pane, 'other', { timers, settleMs: 600, step: 150 });
  advance(5000);
  assert.equal(n2, 1 + 4, 'found once, then at most settleMs/step corrections');
  // The section re-renders its rows: the follow keeps the NEW node in view, never the detached one.
  const t3 = doc.createElement('div');
  t3.dataset.anchor = 'rerendered';
  let old3 = 0;
  let new3 = 0;
  t3.getBoundingClientRect = () => ({ top: 100 });
  t3.scrollIntoView = () => { old3 += 1; };
  pane.append(t3);
  revealAnchor(pane, 'rerendered', { timers, settleMs: 600, step: 150 });
  advance(1);
  assert.equal(old3, 1, 'found');
  const t3b = doc.createElement('div');
  t3b.dataset.anchor = 'rerendered';
  t3b.getBoundingClientRect = () => ({ top: 800 });
  t3b.scrollIntoView = () => { new3 += 1; t3b.getBoundingClientRect = () => ({ top: 100 }); };
  t3.replaceWith(t3b);
  advance(150);
  assert.equal(old3, 1, 'the detached node is left alone');
  assert.equal(new3, 1, 'the replacement is brought to the top');
  advance(2000);
  // A second deep link: the caller stops the first follow, which then never scrolls again.
  const first = doc.createElement('div');
  first.dataset.anchor = 'first';
  let nFirst = 0;
  first.getBoundingClientRect = () => ({ top: 900 });     // keeps drifting
  first.scrollIntoView = () => { nFirst += 1; };
  const second = doc.createElement('div');
  second.dataset.anchor = 'second';
  let nSecond = 0;
  second.getBoundingClientRect = () => ({ top: 100 });
  second.scrollIntoView = () => { nSecond += 1; };
  pane.append(first, second);
  const stopFirst = revealAnchor(pane, 'first', { timers, settleMs: 2000, step: 150 });
  advance(300);
  const before = nFirst;
  stopFirst();
  revealAnchor(pane, 'second', { timers, settleMs: 2000, step: 150 });
  advance(3000);
  assert.equal(nFirst, before, 'the first follow ended');
  assert.equal(nSecond, 1, 'the second target was shown');
  // A pane already at its end cannot lift a lower target: no pointless scrolling.
  scrollTop = 4300;
  const low = doc.createElement('div');
  low.dataset.anchor = 'low';
  let nLow = 0;
  low.getBoundingClientRect = () => ({ top: 500 });
  low.scrollIntoView = () => { nLow += 1; };
  pane.append(low);
  revealAnchor(pane, 'low', { timers, settleMs: 600, step: 150 });
  advance(3000);
  assert.equal(nLow, 1, 'scrolled when found, then left alone at the end');
});

test('main.js: one deep-link follow at a time - a new reveal, a section change or closing Settings ends it', () => {
  // The ticket is taken BEFORE the section's awaits and checked after them (createRevealer).
  assert.match(MAIN, /async function setSettingsTab\(target, \{ focusTab = false \} = \{\}\) \{\n  const ticket = revealer\.begin\(\);/);
  assert.match(MAIN, /if \(anchor\) revealer\.reveal\(ticket, pane, anchor, id\);/);
  assert.match(MAIN, /isActive: \(pane, id\) => settingsOpen\(\) && !settingsListView && settingsTab === id/);
  assert.match(MAIN, /function endReveal\(\) \{ revealer\.end\(\); \}/);
  assert.doesNotMatch(MAIN, /stopReveal = revealAnchor/);
  assert.match(MAIN, /function deactivateSettingsTab\(\) \{\n  endReveal\(\);/);
});

test('app.css: plain notes inside Settings cards read at the card size, not the fluid body size', () => {
  const css = read('app.css');
  // Every note in the backups card (the schedule line, "No backups yet" inside the list, the
  // status line). The backups checkbox is a standard box now (the .bkp-check rule went with it).
  assert.match(css, /#botmanager \.settings-pane \.sys-backups-host p\.muted \{ font-size: 0\.8125rem;/);   // 13px, in rem since S8
  // Only those: other notes in Settings (the Account card's .muted) keep their own size.
  assert.doesNotMatch(css, /\.settings-pane :is\(p\.muted\b/);
});


// createRevealer: a section mounts asynchronously, so two deep links can overlap. The
// later one wins whichever mount finishes first, and a section that is no longer on
// screen when its mount finishes (Settings closed) is never followed.
test('createRevealer: the later deep link wins in either order, and closing mid-mount arms nothing', async () => {
  const { createRevealer } = await import(`../static/js/settings-nav.js?t=${Math.random()}`);
  let active = true;
  const armed = [];
  const stopped = [];
  const r = createRevealer({
    isActive: () => active,
    reveal: (pane, anchor) => { armed.push(anchor); return () => stopped.push(anchor); },
  });
  const deferred = () => { let done; const p = new Promise((res) => { done = res; }); return { p, done }; };
  // Like setSettingsTab: take a ticket, await the section, then reveal.
  const go = async (anchor, mount) => { const ticket = r.begin(); await mount.p; r.reveal(ticket, {}, anchor, 'system'); };

  // Order 1: the first section is slow; the second link's mount finishes first.
  let slow = deferred(); let quick = deferred();
  const a = go('viewer', slow); const b = go('key:system.backup_interval', quick);
  quick.done(); await b;
  slow.done(); await a;
  assert.deepEqual(armed, ['key:system.backup_interval'], 'the stale link never arms');
  assert.deepEqual(stopped, [], 'and does not stop the newer follow');

  // Order 2: the first finishes first (armed), then the newer one replaces it.
  armed.length = 0;
  slow = deferred(); quick = deferred();
  const c = go('viewer', quick); quick.done(); await c;
  const d = go('key:system.backup_interval', slow); slow.done(); await d;
  assert.deepEqual(armed, ['viewer', 'key:system.backup_interval']);
  assert.ok(stopped.includes('viewer'), 'the older follow was stopped');

  // Closing Settings while a section is still mounting: nothing is armed.
  armed.length = 0;
  const m = deferred();
  const e = go('viewer', m);
  active = false;            // the backdrop is hidden now
  m.done(); await e;
  assert.deepEqual(armed, []);
  // end() stops a follow without voiding the ticket of the change in progress.
  active = true;
  const ticket = r.begin();
  r.end();
  assert.equal(r.reveal(ticket, {}, 'viewer', 'system'), true);
});

test('search lists a setting once when a section draws it with its own control under the same name', async () => {
  const N = await import('../static/js/settings-nav.js');
  const schema = { settings: [
    { key: 'people.lock_target', label: 'When locked, show', ui_section: 'people#lock-target', group: 'people' },
    { key: 'people.default_profile', label: 'Default profile', ui_section: 'people#lock-target', group: 'people' },
  ] };
  const t = (k) => (k === 'lock.target_title' ? 'When locked, show' : k);
  const index = N.buildSearchIndex({ t, schema });
  const hits = N.searchSettings(index, 'when locked');
  assert.equal(hits.filter((h) => h.label === 'When locked, show').length, 1);
  assert.ok(N.searchSettings(index, 'default profile').some((h) => h.anchor === 'key:people.default_profile'));
});

test('the help pane fills the address and wires Copy; the theme pin moves the button; Appearance has no links row', () => {
  assert.match(MAIN, /addr\.textContent = location\.origin/);
  assert.match(MAIN, /navigator\.clipboard\.writeText\(text\)[\s\S]{0,600}toast\(t\('help\.copied'\)\)/);
  assert.match(MAIN, /case 'help':\s*paintHelpPane\(\)/);
  assert.match(MAIN, /for \(const id of \['people', 'connections', 'plugins', 'system', 'help'\]\)/);
  // The theme button is never hidden by its pin any more: the pin moves it between the bar and Tools & more.
  assert.doesNotMatch(MAIN, /theme-toggle'\]\.classList\.toggle\('hidden'/);
  assert.match(MAIN, /pinToggle\('theme', \{ t, onChange: \(\) => \{ renderPins\(\); applyRailLayout\(\); \} \}\)/);
  // Website shortcuts moved to Tools: Appearance no longer builds the links row.
  assert.doesNotMatch(MAIN, /const lr = linksSection/);
  assert.match(MAIN, /links: \(\) => linksSection\(t, \{ onChange: renderPins \}\)/);
});
