// Tools rail / pane / Settings — rendered against the REAL index.html markup
// with fixture data shaped exactly like the contract's GET /api/tools
// (docs/design/2026-09-25-tools-plugins.md). The backend is stubbed at fetch().

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';
import { loadKit, allowMenus } from './helpers/kit.js';

await allowMenus();   // no sign-in screen in these pages

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const FIXTURE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'tools.json'), 'utf8'));
const HTML = readFileSync(join(STATIC, 'index.html'), 'utf8');

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed — tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed (see markdown-behaviour.test.js)') };

let calls = [];
let routes = {};

/** A fresh document at `url` + a fetch stub answering from `routes`. */
function setup(url = 'http://127.0.0.1:8765/') {
  const { JSDOM } = jsdom;
  const win = new JSDOM(HTML, { url, runScripts: 'outside-only' }).window;
  loadKit(win);
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.location = win.location;
  globalThis.history = win.history;
  globalThis.CSS = win.CSS || { escape: (s) => s };
  // appwin-state.js / appwin.js read these as bare globals.
  globalThis.localStorage = win.localStorage;
  globalThis.getComputedStyle = win.getComputedStyle.bind(win);
  calls = [];
  routes = {
    'GET /api/tools': () => [200, FIXTURE],
    'GET /api/tools/benchmark/status': () => [200, { id: 'benchmark', enabled: true, kind: 'static', mtime: Date.now() / 1000 - 600, refreshing: false, last_refresh: null }],
    'GET /api/tools/rig-panel/status': () => [200, { id: 'rig-panel', enabled: true, kind: 'url', reachable: true, refreshing: false, last_refresh: null }],
    'GET /api/tools/family-page/status': () => [200, { id: 'family-page', enabled: true, kind: 'static', refreshing: false, last_refresh: null }],
  };
  globalThis.fetch = async (u, opts = {}) => {
    const key = `${(opts.method || 'GET').toUpperCase()} ${u}`;
    calls.push({ key, body: opts.body });
    const h = routes[key];
    const [status, body] = h ? h(opts) : [404, { detail: 'Not Found' }];
    return {
      ok: status >= 200 && status < 300, status, statusText: String(status),
      headers: new win.Headers(), json: async () => body,
    };
  };
  return win;
}

async function freshTools() {
  return await import(`../static/js/tools.js?v=${Math.random()}`);
}

/** Wire tools.js the way main.js does, with recorders instead of the app.
 *  `over.mobile` picks the layout: true (the default here) = the phone Bots
 *  page, one tile per tool — what most of these cases inspect; false = the
 *  desktop rail, ONE Tools button with a popup (the "desktop rail" cases). */
function wire(mod, over = {}) {
  const rec = { opened: [], closedWith: [], restored: [], sidebar: 0, toasts: [], navigated: [], threads: [], splitThreads: [], pushed: [], announced: [] };
  const state = { selectedBotId: 'main', activeThreadId: 't-1', ...over.state };
  const flags = { harness: true, studioforge: true, mail: true, practice: false, ...over.flags };
  mod.wireTools({
    state,
    openers: {
      harness: () => rec.opened.push('harness'),
      studioforge: () => rec.opened.push('studioforge'),
      mail: () => rec.opened.push('mail'),
      practice: () => rec.opened.push('practice'),
    },
    openThread: (id, opts) => rec.threads.push([id, opts]),
    closeToolPanes: (except) => rec.closedWith.push(except),
    builtinOn: (f) => !!flags[f],
    builtinDot: (f) => (f === 'harness' ? 'harness-sidedot harness-running' : ''),
    openThreadInSplit: (id, opts) => rec.splitThreads.push([id, opts]),
    historyPush: (...a) => { rec.pushed.push(a); return () => {}; },
    announce: (m) => rec.announced.push(m),
    focusChat: () => {},
    canDragClose: () => true,
    restoreView: (p) => rec.restored.push(p),
    renderSidebar: () => { rec.sidebar += 1; mod.renderToolRail(); },
    isMobile: () => (over.mobile === undefined ? true : !!over.mobile),
    groupState: () => (over.groupState === undefined ? 'running' : over.groupState),
    navigate: (v) => rec.navigated.push(v),
    toast: (m, err) => rec.toasts.push([m, !!err]),
    isBotId: (id) => id === 'main',
    openSettings: (target) => (rec.settings ||= []).push(target),
  });
  return { rec, state };
}

// ---- tool-window helpers (each framed tool lives in section.appwin[data-tool]) ----
const winEl = (doc, id) => doc.querySelector(`.appwin[data-tool="${id}"]`);
const frameOf = (doc, id) => { const w = winEl(doc, id); return w && w.querySelector('iframe.tool-frame'); };
const inWin = (doc, id, sel) => { const w = winEl(doc, id); return w && w.querySelector(sel); };
const pillOf = (doc, id) => doc.querySelector(`#appwin-tray .appwin-pill[data-tool="${id}"]`);
const winVisible = (doc, id) => { const w = winEl(doc, id); return !!w && !w.hidden; };
const tick = () => new Promise((r) => setTimeout(r, 0));

// Per-tool tiles drawn straight into the rail. Neither layout has any since
// 2026-09-26: the phone got the desktop's one control (as a row + a sheet).
const railTiles = (win) => [...win.document.querySelectorAll('#tool-list [data-tool]')].map((b) => b.dataset.tool);
/** The tools the one Tools control lists: open its menu (if shut), read the
 *  rows, put it back the way it was. */
function listedIds(win) {
  const doc = win.document;
  const btn = doc.getElementById('tools-menu-btn');
  if (!btn) return [];
  const menu = doc.getElementById('tools-menu');
  const wasOpen = !menu.hidden;
  if (!wasOpen) pointerClick(win, btn);
  const ids = [...doc.querySelectorAll('#tools-menu-tools [data-tool]')].map((r) => r.dataset.tool);
  if (!wasOpen) pointerClick(win, btn);
  return ids;
}
/** Open a tool the way a person does: the Tools control, then its row. */
function pick(win, id) {
  const doc = win.document;
  if (doc.getElementById('tools-menu').hidden) pointerClick(win, doc.getElementById('tools-menu-btn'));
  doc.querySelector(`#tools-menu [data-tool="${id}"]`).click();
}

test('rail: builtins first (feature-gated), then apps, then enabled static/url tools', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  const list = win.document.getElementById('tool-list');
  assert.equal(list.hidden, false);
  // studioforge-panel: enabled:false in the manifest. clients-panel: its
  // feature probe says off. old-report: enabled:false.
  assert.deepEqual(listedIds(win), ['deepseek-harness', 'mail-panel', 'tasklist', 'benchmark', 'rig-panel', 'family-page']);
  assert.deepEqual(railTiles(win), [], 'phone: no tool tiles beside the roster');
  pointerClick(win, win.document.getElementById('tools-menu-btn'));
  const menu = win.document.getElementById('tools-menu');
  const bench = menu.querySelector('[data-tool="benchmark"]');
  // 📊 is a chrome emoji: the tile draws the theme's chart line icon instead.
  assert.ok(bench.querySelector('.tool-avatar.tool-avatar-icon svg.rail-icon'));
  assert.equal(bench.getAttribute('aria-label'), 'Benchmark Board');
  // A builtin carries its status dot; a generic tool has none.
  assert.ok(menu.querySelector('[data-tool="deepseek-harness"] .bot-status-dot.harness-running'));
  assert.equal(bench.querySelector('.bot-status-dot'), null);
  assert.equal(mod.railToolDot('deepseek-harness').classList.contains('harness-running'), true);
});

test('menu rows: the theme\'s line icons, typed emoji kept, the active row marked', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { flags: { practice: true } });
  await mod.loadTools();
  pointerClick(win, win.document.getElementById('tools-menu-btn'));
  const row = (id) => win.document.querySelector(`#tools-menu [data-tool="${id}"]`);
  for (const id of ['deepseek-harness', 'mail-panel', 'clients-panel', 'tasklist', 'benchmark', 'rig-panel', 'family-page']) {
    const r = row(id);
    assert.ok(r, id);
    const av = r.querySelector('.bot-avatar.tool-avatar');
    assert.ok(av, id + ' has its tile');
    assert.equal(av.getAttribute('aria-hidden'), 'true');
    // No hard-coded service hues or the old accent tile any more.
    assert.equal(av.className.match(/terminal-avatar|harness-avatar|studioforge-avatar/), null, id);
    assert.ok(r.querySelector('.tools-item-label').textContent, id + ' has its label');
  }
  // Builtins: line icons (currentColor SVG), never text. So is an app whose
  // manifest names an icon word (`clipboard` is the contract's own example).
  for (const id of ['deepseek-harness', 'mail-panel', 'clients-panel', 'tasklist']) {
    assert.ok(row(id).querySelector('.tool-avatar-icon svg.rail-icon'), id);
  }
  assert.equal(mod.toolIconName({ kind: 'app', icon: 'clipboard' }), 'jobs');
  assert.equal(row('tasklist').getAttribute('aria-label'), 'Task List', 'an app row is named by its title');
  assert.equal(row('tasklist').querySelector('.bot-status-dot'), null, 'an app has no service dot');
  // 🎛️ (with its U+FE0F) is the sliders icon; 🏠 is the person's own emoji.
  assert.ok(row('rig-panel').querySelector('.tool-avatar-icon svg'));
  const fam = row('family-page').querySelector('.tool-avatar');
  assert.ok(fam.classList.contains('tool-avatar-glyph'));
  assert.equal(fam.textContent, '🏠');
  // A RAIL_ICONS name works as an icon too; an unknown word is just text.
  assert.equal(mod.toolIconName({ kind: 'static', icon: 'chart' }), 'chart');
  assert.equal(mod.toolIconName({ kind: 'static', icon: 'nope' }), null);
  assert.equal(mod.toolIconName({ kind: 'static', icon: '' }), null);
  assert.ok(String(mod.toolGlyph({ kind: 'static' }).querySelector('use').getAttribute('href')).endsWith('#puzzle'),
    'no icon at all → the puzzle icon');
  // The open tool's row is marked the way a bot tile is.
  row('benchmark').click();
  pointerClick(win, win.document.getElementById('tools-menu-btn'));
  assert.ok(row('benchmark').classList.contains('active'));
  assert.equal(row('benchmark').getAttribute('aria-current'), 'page');
  // The window's title bar shows the same glyph as the row.
  assert.ok(inWin(win.document, 'benchmark', '.appwin-icon svg.rail-icon'));
});

test('rail: a backend without /api/tools still shows the builtins', { skip: dom.skip }, async () => {
  const win = setup();
  delete routes['GET /api/tools'];
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  assert.deepEqual(listedIds(win), ['deepseek-harness', 'studioforge-panel', 'mail-panel']);
});

test('opening a static tool: a window, strict sandbox, served path, refresh shown', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec, state } = wire(mod);
  await mod.loadTools();
  pick(win, 'benchmark');

  const doc = win.document;
  const w = winEl(doc, 'benchmark');
  assert.ok(w, 'a window exists for the tool');
  assert.equal(w.hidden, false);
  assert.equal(w.getAttribute('role'), 'dialog');
  assert.equal(doc.body.classList.contains('tool-full'), false, 'body.tool-full is gone');
  const frame = frameOf(doc, 'benchmark');
  assert.equal(frame.getAttribute('src'), '/tools/benchmark/');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-forms allow-popups');
  assert.equal(inWin(doc, 'benchmark', '.appwin-title').textContent, 'Benchmark Board');
  assert.equal(inWin(doc, 'benchmark', 'a.tool-open').getAttribute('href'), '/tools/benchmark/');
  assert.equal(inWin(doc, 'benchmark', 'button.tool-refresh').classList.contains('hidden'), false);
  assert.deepEqual(rec.closedWith, ['tool'], 'the builtin panes are closed first');
  assert.equal(state.selectedBotId, 'main', 'opening a window never changes the selection');
  assert.ok(doc.getElementById('tools-menu-btn').classList.contains('active'), 'the Tools control is lit while a tool is open');
  assert.equal(win.location.hash, '#tool=benchmark');
  // Status lands asynchronously: "updated … ago".
  await tick(); await tick();
  assert.notEqual(inWin(doc, 'benchmark', '.appwin-updated').textContent, '');

  // ✕ closes and unloads; the chat underneath was never touched.
  inWin(doc, 'benchmark', '.appwin-close').click();
  assert.equal(winEl(doc, 'benchmark'), null, 'the window is gone');
  assert.equal(frame.hasAttribute('src'), false, 'the frame is unloaded on close');
  assert.deepEqual(rec.restored, [], 'nothing to restore: the chat was never replaced');
  assert.equal(win.location.hash, '');
});

// REWRITTEN for tool windows: the old premise (✕ on a generic pane restores the
// last real chat) is gone. Now opening a window over a builtin pane puts the
// chat back UNDER the window via restoreView(prev, {stay:true}), and closing the
// window does not touch the selection.
test('a window opened over a builtin pane restores the chat underneath; closing it restores nothing', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec, state } = wire(mod);
  // The builtin openers are main.js's; mimic one: rememberPrev() BEFORE the
  // selection moves to the builtin's id.
  const openHarness = () => { mod.rememberPrev(); state.selectedBotId = 'deepseek-harness'; state.activeThreadId = null; };
  await mod.loadTools();
  openHarness();
  assert.equal(mod.openTool('benchmark'), true);
  assert.deepEqual(rec.restored, [{ botId: 'main', threadId: 't-1' }],
    'without rememberPrev the restore target was the builtin (= no bot selected)');
  assert.deepEqual(rec.closedWith, ['tool']);
  assert.equal(mod.toolOpen(), 'benchmark');

  // Closing the window leaves the selection to the chat underneath.
  rec.restored.length = 0;
  winEl(win.document, 'benchmark').querySelector('.appwin-close').click();
  assert.deepEqual(rec.restored, []);
  assert.equal(mod.toolOpen(), null);

  // Hopping tool to tool over a selected chat restores nothing at all.
  state.selectedBotId = 'main'; state.activeThreadId = 't-2';
  mod.openTool('benchmark');
  mod.openTool('rig-panel');
  assert.deepEqual(rec.restored, []);
  assert.equal(state.selectedBotId, 'main');
});

test('closing a tool navigates its frame to about:blank before dropping src', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  const frame = frameOf(win.document, 'benchmark');
  const seen = [];
  const proto = Object.getPrototypeOf(frame);
  const desc = Object.getOwnPropertyDescriptor(proto, 'src')
    || Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'src');
  Object.defineProperty(frame, 'src', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) { seen.push(['set', v]); desc.set.call(this, v); },
  });
  const rm = frame.removeAttribute.bind(frame);
  frame.removeAttribute = (n) => { seen.push(['remove', n]); rm(n); };
  winEl(win.document, 'benchmark').querySelector('.appwin-close').click();
  assert.deepEqual(seen, [['set', 'about:blank'], ['remove', 'src']]);
  assert.equal(frame.hasAttribute('src'), false);
  assert.equal(winEl(win.document, 'benchmark'), null);
});

test('url tool: loopback address loads only on the host, with allow-same-origin', { skip: dom.skip }, async () => {
  let win = setup('http://192.0.2.10:8765/');
  let mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('rig-panel');
  let frame = frameOf(win.document, 'rig-panel');
  assert.ok(frame.classList.contains('hidden'), 'off-host: no frame');
  assert.equal(frame.hasAttribute('src'), false);
  assert.equal(inWin(win.document, 'rig-panel', '.tool-note').classList.contains('hidden'), false);

  win = setup('http://127.0.0.1:8765/');
  mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('rig-panel');
  frame = frameOf(win.document, 'rig-panel');
  assert.equal(frame.getAttribute('src'), 'http://127.0.0.1:8080/');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-forms allow-popups allow-same-origin');
});

test('url tool: a remote_url is framed off the host; the loopback url stays host-only', { skip: dom.skip }, async () => {
  const withRemote = () => [200, { ...FIXTURE, tools: FIXTURE.tools.map((x) => (x.id === 'rig-panel'
    ? { ...x, remote_url: 'https://host.tailnet.example:8452/' } : x)) }];
  // Off the host: the remote address, same sandbox as any url tool.
  let win = setup('https://host.tailnet.example/');
  routes['GET /api/tools'] = withRemote;
  let mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('rig-panel');
  let frame = frameOf(win.document, 'rig-panel');
  assert.equal(frame.getAttribute('src'), 'https://host.tailnet.example:8452/');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-forms allow-popups allow-same-origin');
  assert.ok(inWin(win.document, 'rig-panel', '.tool-note').classList.contains('hidden'));
  assert.equal(inWin(win.document, 'rig-panel', 'a.tool-open').getAttribute('href'), 'https://host.tailnet.example:8452/');
  // On the host: the plain url, remote or not.
  win = setup('http://127.0.0.1:8765/');
  routes['GET /api/tools'] = withRemote;
  mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('rig-panel');
  frame = frameOf(win.document, 'rig-panel');
  assert.equal(frame.getAttribute('src'), 'http://127.0.0.1:8080/');
  // And it survives a Settings save round-trip.
  const rows = mod.serializeTools([{ id: 'x', kind: 'url', title: 'X', url: 'http://127.0.0.1:1/', remote_url: 'https://h.example/' }]);
  assert.equal(rows[0].remote_url, 'https://h.example/');
});

test('builtin tiles call their own opener; selectBot-style ids are tool ids', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod);
  await mod.loadTools();
  pick(win, 'deepseek-harness');
  assert.deepEqual(rec.opened, ['harness']);
  assert.equal(mod.isToolId('mail-panel'), true);
  assert.equal(mod.isToolId('benchmark'), true);
  assert.equal(mod.isToolId('main'), false);
  // A builtin switched off in tools.yaml does not open.
  assert.equal(mod.openTool('studioforge-panel'), false);
});

test('refresh: rc≠0 shows the stderr tail collapsed; rc 0 reloads the frame', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  const doc = win.document;
  const refresh = inWin(doc, 'benchmark', 'button.tool-refresh');

  routes['POST /api/tools/benchmark/refresh'] = () => [200, { rc: 2, seconds: 1.2, stdout_tail: '', stderr_tail: 'Traceback: boom' }];
  refresh.click();
  assert.equal(refresh.disabled, true, 'disabled while running');
  for (let i = 0; i < 4; i++) await tick();
  const box = inWin(doc, 'benchmark', 'details.tool-error');
  assert.equal(box.classList.contains('hidden'), false);
  assert.equal(box.open, false, 'collapsed by default');
  assert.equal(inWin(doc, 'benchmark', '.tool-error-text').textContent, 'Traceback: boom');
  assert.equal(refresh.disabled, false);

  routes['POST /api/tools/benchmark/refresh'] = () => [200, { rc: 0, seconds: 3, stdout_tail: 'ok', stderr_tail: '' }];
  refresh.click();
  for (let i = 0; i < 4; i++) await tick();
  assert.ok(box.classList.contains('hidden'), 'a good run clears the old error');
  assert.equal(frameOf(doc, 'benchmark').getAttribute('src'), '/tools/benchmark/');
  assert.ok(rec.toasts.some(([, err]) => !err), 'a success toast');
  assert.ok(calls.filter((c) => c.key === 'POST /api/tools/benchmark/refresh').length === 2);
});

test('serializeTools sends only schema fields; builtins only id/kind/enabled', { skip: dom.skip }, async () => {
  setup();
  const mod = await freshTools();
  const out = mod.serializeTools(FIXTURE.tools);
  assert.deepEqual(out[0], { id: 'deepseek-harness', kind: 'builtin', enabled: true });
  assert.deepEqual(out[1], { id: 'studioforge-panel', kind: 'builtin', enabled: false });
  const bench = out.find((x) => x.id === 'benchmark');
  assert.deepEqual(Object.keys(bench).sort(), ['enabled', 'entry', 'icon', 'id', 'kind', 'root', 'title']);
  assert.equal('has_refresh' in bench, false);
  assert.equal('builtin_feature' in bench, false);
});

test('Settings → Tools: the guided add offers four choices; the folder one is for the Owner only', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  const doc = win.document;
  const en = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));
  routes['GET /static/locales/en.json'] = () => [200, en];
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  const pane = doc.createElement('div');
  doc.getElementById('spane-plugins').append(pane);
  await mod.mountToolsSettings(pane, { isProtected: false });
  assert.equal(pane.querySelector('.tools-add-area').dataset.anchor, 'add');
  pane.querySelector('#tools-add').click();
  const cards = [...pane.querySelectorAll('.tools-choice')];
  assert.deepEqual(cards.map((c) => c.dataset.choice), ['url', 'shortcut', 'static', 'app']);
  const folder = cards.find((c) => c.dataset.choice === 'static');
  assert.equal(folder.disabled, true);
  assert.match(folder.textContent, /Only the Owner can add one\./);
  assert.ok(!cards.some((c) => c.dataset.choice !== 'static' && c.disabled));
  // The app card explains and links to the guide; no form.
  cards.find((c) => c.dataset.choice === 'app').click();
  assert.equal(pane.querySelector('#tools-add-form'), null);
  const a = pane.querySelector('#tools-add-app a');
  assert.match(a.href, /\/blob\/main\/docs\/custom-tools\.md$/);
  // The shortcut card closes the flow and focuses the shortcuts editor when there is one.
  pane.querySelector('#tools-add-app .btn-secondary').click();
  const host = doc.createElement('div'); host.id = 'plugins-shortcuts';
  const inp = doc.createElement('input'); inp.className = 'bm-links-in-label'; host.append(inp);
  doc.getElementById('spane-plugins').append(host);
  pane.querySelector('.tools-choice[data-choice="shortcut"]').click();
  assert.equal(pane.querySelector('#tools-add-choose'), null);
  assert.ok(pane.querySelector('#tools-add'));
  // The Owner gets the folder form.
  await mod.mountToolsSettings(pane, { isProtected: true });
  pane.querySelector('#tools-add').click();
  const f2 = pane.querySelector('.tools-choice[data-choice="static"]');
  assert.equal(f2.disabled, false);
  f2.click();
  assert.ok(pane.querySelector('#tools-add-root') && !pane.querySelector('#tools-add-root').closest('.ui-setting').classList.contains('hidden'));
  assert.ok(pane.querySelector('#tools-add-url').closest('.ui-setting').classList.contains('hidden'));
});

test('Settings → Tools: table, add, toggle, PUT, inline 422', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  const doc = win.document;
  // Real English strings for this case, so the hint's {path} is checkable.
  const en = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));
  routes['GET /static/locales/en.json'] = () => [200, en];
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  const pane = doc.createElement('div');   // the Tools table's host inside Settings → Plugins
  doc.getElementById('spane-plugins').append(pane);
  await mod.mountToolsSettings(pane);

  const rows = [...pane.querySelectorAll('.tools-row')];
  assert.equal(rows.length, FIXTURE.tools.length);
  // Builtins first, and they have no remove button and no editable title.
  assert.equal(rows[0].querySelector('.tools-remove'), null);
  assert.equal(rows[0].querySelector('input.tools-input'), null);
  const benchRow = rows.find((r) => r.querySelector('.tools-id')?.textContent === 'benchmark');
  assert.ok(benchRow.querySelector('.tools-remove'));
  assert.match(benchRow.querySelector('.tools-loc').textContent, /report\.html/);
  assert.ok(pane.textContent.includes(FIXTURE.path), 'the hint names the manifest path');

  // Add a url tool.
  pane.querySelector('#tools-add').click();
  pane.querySelector('.tools-choice[data-choice="url"]').click();
  assert.equal(pane.querySelector('#tools-add-kind'), null, 'the kind is chosen on the cards, not in the form');
  pane.querySelector('#tools-add-id').value = 'Bad Id';
  pane.querySelector('#tools-add-title').value = 'Grafana';
  pane.querySelector('#tools-add-form').dispatchEvent(new win.Event('submit', { cancelable: true }));
  assert.equal(doc.getElementById('tools-settings-error').classList.contains('hidden'), false, 'bad id refused inline');
  pane.querySelector('#tools-add-id').value = 'grafana';
  pane.querySelector('#tools-add-url').value = 'https://grafana.example/';
  pane.querySelector('#tools-add-form').dispatchEvent(new win.Event('submit', { cancelable: true }));
  assert.equal(pane.querySelectorAll('.tools-row').length, FIXTURE.tools.length + 1);
  assert.equal(mod.toolsSettingsDirty(), true);

  // A 422 from the server lands inline and marks the row.
  // The backend's shape (backend/app/tools.py _err422).
  routes['PUT /api/tools'] = () => [422, { detail: 'tools[4].root: root does not exist', index: 4, field: 'root', message: 'root does not exist' }];
  assert.equal(await mod.saveToolsSettings(), false);
  const err = doc.getElementById('tools-settings-error');
  assert.equal(err.classList.contains('hidden'), false);
  assert.match(err.textContent, /root does not exist/);
  assert.ok(pane.querySelector('.tools-row.invalid'), 'the offending row is marked');

  // Success: PUT body carries the new tool, the rail re-renders.
  let sent = null;
  routes['PUT /api/tools'] = (opts) => {
    sent = JSON.parse(opts.body);
    return [200, { tools: FIXTURE.tools.concat([{ id: 'grafana', title: 'Grafana', icon: '', kind: 'url', enabled: true, safe: false, url: 'https://grafana.example/', has_refresh: false }]) }];
  };
  assert.equal(await mod.saveToolsSettings(), true);
  assert.ok(sent.tools.some((x) => x.id === 'grafana' && x.url === 'https://grafana.example/' && x.kind === 'url'));
  assert.equal(sent.tools[0].kind, 'builtin', 'builtins first on the wire');
  assert.equal(mod.toolsSettingsDirty(), false);
  assert.ok(listedIds(win).includes('grafana'), 'the Tools menu lists the saved tool');
});

// =============================================================================
// Apps (docs/design/2026-09-25-apps.md): a trusted package framed WITHOUT a
// sandbox from /apps/<id>/, talking to the shell only through postMessage.
// =============================================================================

/** A message event as the browser would deliver it to the shell window. */
function appMessage(win, data, { origin = win.location.origin, source, id } = {}) {
  const f = id ? frameOf(win.document, id) : win.document.querySelector('.appwin:not([hidden]) iframe.tool-frame');
  const src = source === undefined ? f.contentWindow : source;
  const ev = new win.MessageEvent('message', { data, origin });
  // jsdom validates MessageEventInit.source; define it directly instead.
  Object.defineProperty(ev, 'source', { value: src });
  win.dispatchEvent(ev);
}

test('an app opens in a window, framed from /apps/<id>/ with NO sandbox', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec, state } = wire(mod);
  await mod.loadTools();
  pick(win, 'tasklist');
  const doc = win.document;
  const frame = frameOf(doc, 'tasklist');
  assert.equal(winVisible(doc, 'tasklist'), true);
  assert.equal(frame.getAttribute('src'), '/apps/tasklist/');
  assert.equal(frame.hasAttribute('sandbox'), false, 'an app frame has no sandbox attribute at all');
  assert.equal(inWin(doc, 'tasklist', '.appwin-title').textContent, 'Task List');
  assert.ok(inWin(doc, 'tasklist', 'button.tool-refresh').classList.contains('hidden'), 'apps have no refresh');
  assert.equal(win.location.hash, '#tool=tasklist', 'deep link');
  assert.equal(state.selectedBotId, 'main', 'the selection is never changed');
  assert.deepEqual(rec.closedWith, ['tool']);

  // The next tool that is NOT an app gets its OWN frame with the sandbox
  // (one window per tool; the app's window is minimised, not reused).
  mod.openTool('benchmark');
  const bframe = frameOf(doc, 'benchmark');
  assert.notEqual(bframe, frame);
  assert.equal(bframe.getAttribute('sandbox'), 'allow-scripts allow-forms allow-popups');
  assert.equal(bframe.getAttribute('src'), '/tools/benchmark/');
  assert.equal(frame.hasAttribute('sandbox'), false, 'the app frame stays unsandboxed');

  // Deep link straight to the app: the minimised window comes back.
  mod.closeTool();
  win.location.hash = '#tool=tasklist';
  assert.equal(mod.openFromHash(), true);
  assert.equal(frameOf(doc, 'tasklist'), frame, 'the same frame');
  assert.equal(frame.getAttribute('src'), '/apps/tasklist/');
  assert.equal(frame.hasAttribute('sandbox'), false);
});

test('an app entry that points outside /apps/<id>/ is ignored', { skip: dom.skip }, async () => {
  const win = setup();
  routes['GET /api/tools'] = () => [200, { ...FIXTURE, tools: FIXTURE.tools.map((x) => (x.id === 'tasklist' ? { ...x, entry: 'https://evil.example/' } : x)) }];
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('tasklist');
  assert.equal(frameOf(win.document, 'tasklist').getAttribute('src'), '/apps/tasklist/',
    'an unsandboxed frame only ever holds our own origin');
});

test('appForBot: the enabled app that owns a roster bot (case-insensitive)', { skip: dom.skip }, async () => {
  setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  assert.equal(mod.appForBot('tasklist').id, 'tasklist');
  assert.equal(mod.appForBot('TaskList').thread_hook, '/apps/tasklist/thread.js');
  assert.equal(mod.appForBot('main'), null);
  routes['GET /api/tools'] = () => [200, { ...FIXTURE, tools: FIXTURE.tools.map((x) => (x.id === 'tasklist' ? { ...x, enabled: false } : x)) }];
  await mod.loadTools();
  assert.equal(mod.appForBot('tasklist'), null, 'a disabled app hooks nothing');
  assert.equal(mod.openTool('tasklist'), false);
});

test('app messages: only our origin AND the frame of a live window are obeyed', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod);
  await mod.loadTools();
  mod.openTool('tasklist');
  const doc = win.document;
  const frame = frameOf(doc, 'tasklist');

  // Wrong origin: ignored.
  appMessage(win, { type: 'dispatch:toast', text: 'x' }, { origin: 'http://evil.example' });
  // Right origin, wrong source (some other window): ignored.
  appMessage(win, { type: 'dispatch:toast', text: 'y' }, { source: win });
  // No source at all: ignored.
  appMessage(win, { type: 'dispatch:close' }, { source: null });
  assert.deepEqual(rec.toasts, []);
  assert.equal(mod.toolOpen(), 'tasklist');

  // The real thing.
  appMessage(win, { type: 'dispatch:toast', text: 'Saved', error: false });
  appMessage(win, { type: 'dispatch:toast', text: 'Broke', error: true });
  assert.deepEqual(rec.toasts, [['Saved', false], ['Broke', true]]);
  appMessage(win, { type: 'dispatch:set-title', text: 'Task List — March' });
  assert.equal(inWin(doc, 'tasklist', '.appwin-title').textContent, 'Task List — March');

  // open-thread from a phone sheet (isMobile is true here): the window is
  // minimised (NOT closed, and the chat is not "restored" — it was never
  // replaced), then the thread opens with the app's bot and the hint.
  appMessage(win, { type: 'dispatch:open-thread', threadId: 'thr-2026-09', hint: { item_id: 'i-1' } });
  assert.equal(mod.toolOpen(), null, 'the window is out of the way');
  assert.ok(pillOf(doc, 'tasklist'), 'minimised to a pill, not closed');
  assert.equal(frame.getAttribute('src'), '/apps/tasklist/', 'the app document stays loaded');
  assert.deepEqual(rec.restored, []);
  assert.deepEqual(rec.threads, [['thr-2026-09', { botId: 'tasklist', hint: { item_id: 'i-1' }, appId: 'tasklist' }]]);
  assert.deepEqual(rec.splitThreads, []);

  // A malformed thread id is refused; `close` closes.
  mod.openTool('tasklist');
  appMessage(win, { type: 'dispatch:open-thread', threadId: '../../etc' });
  assert.equal(rec.threads.length, 1);
  assert.equal(mod.toolOpen(), 'tasklist');
  const cw = frame.contentWindow;
  appMessage(win, { type: 'dispatch:close' });
  assert.equal(mod.toolOpen(), null);
  assert.equal(winEl(doc, 'tasklist'), null);

  // With the window gone, a late message from that frame does nothing.
  appMessage(win, { type: 'dispatch:open-thread', threadId: 'thr-x' }, { source: cw });
  appMessage(win, { type: 'dispatch:toast', text: 'late' }, { source: cw });
  assert.equal(rec.threads.length, 1);
  assert.equal(rec.toasts.length, 2);
});

test('open-thread from a floating window on the desktop opens the thread beside it and keeps the window', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod, { mobile: false });
  await mod.loadTools();
  mod.openTool('tasklist');
  const w = winEl(win.document, 'tasklist');
  assert.equal(w.dataset.layout, 'float');
  appMessage(win, { type: 'dispatch:open-thread', threadId: 'thr-1' });
  assert.deepEqual(rec.splitThreads, [['thr-1', { botId: 'tasklist', hint: null, appId: 'tasklist' }]]);
  assert.deepEqual(rec.threads, []);
  assert.equal(mod.toolOpen(), 'tasklist');
});

test('a static tool cannot drive the shell through the app channel', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  appMessage(win, { type: 'dispatch:open-thread', threadId: 't-9' });
  appMessage(win, { type: 'dispatch:close' });
  appMessage(win, { type: 'dispatch:open-thread', threadId: 't-9' }, { origin: 'null' });
  assert.deepEqual(rec.threads, []);
  assert.deepEqual(rec.splitThreads, []);
  assert.equal(mod.toolOpen(), 'benchmark');
});

test('the shell posts theme + language to the app, and forwards only its own frames', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  win.document.documentElement.setAttribute('data-palette', 'paper');
  win.document.documentElement.setAttribute('data-theme', 'light');
  win.document.documentElement.setAttribute('lang', 'de');
  mod.openTool('tasklist');
  const frame = frameOf(win.document, 'tasklist');
  const posted = [];
  frame.contentWindow.postMessage = (msg, origin) => posted.push([msg, origin]);
  mod.syncAppFrame();
  assert.deepEqual(posted.map(([m]) => m.type), ['dispatch:theme', 'dispatch:lang']);
  assert.equal(posted[0][0].palette, 'paper');
  assert.equal(posted[0][0].theme, 'light');
  assert.equal(posted[1][0].lang, 'de');
  assert.ok(posted.every(([, o]) => o === win.location.origin), 'targetOrigin is always our own');

  posted.length = 0;
  assert.equal(mod.forwardAppFrame({ type: 'app:tasklist:item_updated', item: { item_id: 'i-1' } }), true);
  assert.equal(mod.forwardAppFrame({ type: 'app:other:thing' }), false, 'another app’s frame is not ours to see');
  assert.equal(mod.forwardAppFrame({ type: 'message' }), false);
  assert.deepEqual(posted.map(([m]) => m.type), ['dispatch:frame']);
  assert.equal(posted[0][0].frame.type, 'app:tasklist:item_updated');

  // Nothing is posted to a static tool's frame (its own window), and the
  // minimised app keeps hearing the shell (live frames, pills included).
  mod.openTool('benchmark');
  const sframe = frameOf(win.document, 'benchmark');
  sframe.contentWindow.postMessage = () => { throw new Error('must not post to a static tool'); };
  assert.equal(mod.toolOpen(), 'benchmark');
  posted.length = 0;
  mod.syncAppFrame();
  assert.deepEqual(posted.map(([m]) => m.type), ['dispatch:theme', 'dispatch:lang'], 'the minimised app window still gets theme + lang');
  assert.equal(mod.forwardAppFrame({ type: 'app:tasklist:item_updated' }), true, 'live frames reach a pill too');
});

test('Settings → Tools: an app is a row with a switch, no remove, no editable fields', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  const pane = win.document.createElement('div');   // host inside Settings → Plugins
  win.document.getElementById('spane-plugins').append(pane);
  await mod.mountToolsSettings(pane);
  const rows = [...pane.querySelectorAll('.tools-row')];
  const appRow = rows.find((r) => r.querySelector('.tools-id')?.textContent === 'tasklist');
  assert.ok(appRow, 'the app has a row');
  assert.ok(rows.indexOf(appRow) > 0 && rows.indexOf(appRow) < rows.findIndex((r) => r.querySelector('.tools-id')?.textContent === 'benchmark'),
    'apps sit between the builtins and the static/url tools');
  assert.equal(appRow.querySelector('.tools-remove'), null, 'the package is on disk: no remove');
  assert.equal(appRow.querySelector('input.tools-input'), null, 'title/icon come from app.yaml');
  assert.ok(appRow.querySelector('input[type="checkbox"]'), 'the enabled switch');
  assert.match(appRow.querySelector('.tools-loc').textContent, /^\/apps\/tasklist\/$/);
  // What goes over the wire for an app: id/kind/enabled (+ trusted if set).
  const out = mod.serializeTools([{ ...FIXTURE.tools.find((x) => x.id === 'tasklist'), enabled: false }]);
  assert.deepEqual(out, [{ id: 'tasklist', kind: 'app', enabled: false }]);
  assert.deepEqual(mod.serializeTools([{ id: 'addon', kind: 'app', enabled: true, trusted: true, title: 'x', bot_id: 'y' }]),
    [{ id: 'addon', kind: 'app', enabled: true, trusted: true }]);
});

test('an app whose backend did not mount says so in the pane', { skip: dom.skip }, async () => {
  const win = setup();
  routes['GET /api/tools/tasklist/status'] = () => [200, { id: 'tasklist', kind: 'app', enabled: true, mounted: false }];
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('tasklist');
  await tick(); await tick();
  assert.equal(inWin(win.document, 'tasklist', 'details.tool-error').classList.contains('hidden'), false);
});

// =============================================================================
// Desktop rail: ONE Tools button + a popup menu (the phone keeps the tiles).
// =============================================================================

const menuRows = (win) => [...win.document.querySelectorAll('#tools-menu [role="menuitem"]')];
const rowKeys = (win) => menuRows(win).map((r) => r.dataset.tool || ('bot:' + r.dataset.bot));
const key = (win, target, k) => target.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const pointerClick = (win, target) => target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));

test('desktop rail: one Tools button, no tiles; its popup lists every enabled tool', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: false });
  await mod.loadTools();
  const doc = win.document;
  const list = doc.getElementById('tool-list');
  assert.equal(list.hidden, false);
  assert.ok(list.classList.contains('tool-list-compact'));
  assert.deepEqual(railTiles(win), [], 'no per-tool tiles on the desktop rail');
  assert.equal(list.querySelector('.tool-list-head'), null, 'the button names itself — no heading');
  const btns = list.querySelectorAll('button');
  assert.equal(btns.length, 1, 'exactly one rail button');
  const btn = btns[0];
  assert.equal(btn.id, 'tools-menu-btn');
  assert.ok(btn.classList.contains('bot-btn') && btn.classList.contains('tool-btn'), 'bot-tile geometry');
  assert.equal(btn.getAttribute('aria-haspopup'), 'menu');
  assert.equal(btn.getAttribute('aria-controls'), 'tools-menu');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  // axe label-content-name-mismatch: the name is the visible label; the hint moved to aria-description.
  assert.equal(btn.getAttribute('aria-label'), 'Tools');
  assert.ok(btn.getAttribute('aria-label').includes(btn.querySelector('.bot-name-label').textContent), 'name contains the visible label');
  assert.equal(btn.getAttribute('aria-description'), 'Tools — open the tools menu');
  assert.equal(btn.title, 'Tools', 'the name on hover is the native tooltip');
  assert.equal(btn.querySelector('.bot-name-tip'), null, 'no clipped styled tip');
  assert.ok(btn.querySelector('.tool-avatar-icon svg.rail-icon'), 'a line icon, not a glyph');
  assert.ok(btn.querySelector('.bot-status-dot.tools-sidedot.running'), 'worst-of dot from groupState');
  const menu = doc.getElementById('tools-menu');
  assert.equal(menu.hidden, true);

  pointerClick(win, btn);
  assert.equal(menu.hidden, false);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.deepEqual(rowKeys(win), ['deepseek-harness', 'mail-panel', 'tasklist', 'benchmark', 'rig-panel', 'family-page']);
  for (const r of menuRows(win)) {
    assert.ok(r.querySelector('.tool-avatar'), r.dataset.tool + ' has its icon');
    assert.ok(r.querySelector('.tools-item-label').textContent, r.dataset.tool + ' has its title');
  }
  assert.ok(doc.querySelector('#tools-menu [data-tool="deepseek-harness"] .bot-status-dot.harness-running'), 'builtin row dot');
  assert.equal(doc.querySelector('#tools-menu [data-tool="benchmark"] .bot-status-dot'), null);
  assert.equal(mod.railToolDot('deepseek-harness').classList.contains('harness-running'), true, 'main.js can patch the row dot');
  assert.equal(doc.getElementById('tools-bots-sep').hidden, true, 'no parked bots → no rule');
  // Positioned through the CSSOM, never a style="" attribute string built by hand.
  assert.match(menu.style.left, /px$/);

  // A second click on the button closes it.
  pointerClick(win, btn);
  assert.equal(menu.hidden, true);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
});

test('desktop rail: a row opens its tool and closes the popup; the button is active while it is open', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec, state } = wire(mod, { mobile: false });
  await mod.loadTools();
  const doc = win.document;
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  doc.querySelector('#tools-menu [data-tool="deepseek-harness"]').click();
  assert.deepEqual(rec.opened, ['harness'], 'a builtin row calls its own opener');
  assert.equal(doc.getElementById('tools-menu').hidden, true);

  pointerClick(win, doc.getElementById('tools-menu-btn'));
  doc.querySelector('#tools-menu [data-tool="benchmark"]').click();
  assert.equal(state.selectedBotId, 'main', 'a window never takes the selection');
  assert.equal(winVisible(doc, 'benchmark'), true);
  assert.equal(doc.getElementById('tools-menu').hidden, true);
  assert.ok(doc.getElementById('tools-menu-btn').classList.contains('active'), 'active while a tool pane is open');
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  assert.ok(doc.querySelector('#tools-menu [data-tool="benchmark"]').classList.contains('active'));
  pointerClick(win, doc.getElementById('tools-menu-btn'));   // shut the menu again
  // Back to chat minimises: the rail marks only the OPEN window as active.
  inWin(doc, 'benchmark', '.appwin-min').click();
  assert.equal(doc.getElementById('tools-menu-btn').classList.contains('active'), false);
  assert.ok(pillOf(doc, 'benchmark'));
});

test('desktop rail: parked bots follow the tools under a separator', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const opened = [];
  wire(mod, { mobile: false });
  mod.setParkedBots([
    { id: 'parked-1', name: 'Parked Pal', avatar: () => win.document.createElement('span'), dot: 'unread', active: false, open: () => opened.push('parked-1') },
  ]);
  await mod.loadTools();
  const doc = win.document;
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  assert.deepEqual(rowKeys(win).slice(-2), ['family-page', 'bot:parked-1'], 'bots come after the tools');
  assert.equal(doc.getElementById('tools-bots-sep').hidden, false);
  assert.ok(doc.querySelector('#tools-bots [data-bot="parked-1"] .bot-status-dot.unread'));
  doc.querySelector('#tools-bots [data-bot="parked-1"]').click();
  assert.deepEqual(opened, ['parked-1']);
  assert.equal(doc.getElementById('tools-menu').hidden, true);
});

test('desktop rail: keyboard — Enter/arrows open, arrows move, Esc closes and returns focus', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: false });
  await mod.loadTools();
  const doc = win.document;
  const btn = doc.getElementById('tools-menu-btn');
  btn.focus();
  btn.click();                      // keyboard activation: detail 0 → first row
  assert.equal(doc.getElementById('tools-menu').hidden, false);
  const rows = menuRows(win);
  assert.equal(doc.activeElement, rows[0]);
  assert.ok(rows.every((r) => r.getAttribute('tabindex') === '-1'), 'roving focus, rows out of the tab order');
  key(win, rows[0], 'ArrowDown');
  assert.equal(doc.activeElement, rows[1]);
  key(win, rows[1], 'ArrowUp');
  key(win, rows[0], 'ArrowUp');
  assert.equal(doc.activeElement, rows[rows.length - 1], 'ArrowUp wraps to the last row');
  key(win, doc.activeElement, 'Home');
  assert.equal(doc.activeElement, rows[0]);
  key(win, doc.activeElement, 'Escape');
  assert.equal(doc.getElementById('tools-menu').hidden, true);
  assert.equal(doc.activeElement, doc.getElementById('tools-menu-btn'), 'focus back on the button');
  // Opened by a pointer, focus stays on the button — Escape still closes.
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  assert.equal(doc.getElementById('tools-menu').hidden, false);
  key(win, doc.getElementById('tools-menu-btn'), 'Escape');
  assert.equal(doc.getElementById('tools-menu').hidden, true);
  // ArrowUp on the button opens on the last row.
  key(win, doc.getElementById('tools-menu-btn'), 'ArrowUp');
  assert.equal(doc.getElementById('tools-menu').hidden, false);
  assert.equal(doc.activeElement.dataset.tool, 'family-page');
});

test('desktop rail: a click outside closes the popup; a repaint keeps it open', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: false });
  await mod.loadTools();
  const doc = win.document;
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  mod.renderToolRail();             // every sidebar repaint does this
  assert.equal(doc.getElementById('tools-menu').hidden, false, 'survives a repaint');
  assert.equal(doc.getElementById('tools-menu-btn').getAttribute('aria-expanded'), 'true');
  pointerClick(win, doc.querySelector('#tools-menu [data-tool="benchmark"]').parentElement);   // inside: stays
  assert.equal(doc.getElementById('tools-menu').hidden, false);
  pointerClick(win, doc.getElementById('threads'));
  assert.equal(doc.getElementById('tools-menu').hidden, true);
  assert.equal(doc.getElementById('tools-menu-btn').getAttribute('aria-expanded'), 'false');
});

test('desktop rail: the dot is worst-of, and the button hides with nothing to show', { skip: dom.skip }, async () => {
  let win = setup();
  let mod = await freshTools();
  wire(mod, { mobile: false, groupState: 'error' });
  await mod.loadTools();
  assert.ok(win.document.querySelector('#tools-menu-btn .bot-status-dot.tools-sidedot.error'));

  // Nothing to show (no tools, no parked bots): the button hides.
  win = setup();
  routes['GET /api/tools'] = () => [200, { tools: [] }];
  mod = await freshTools();
  wire(mod, { mobile: false, state: { selectedBotId: null } });
  await mod.loadTools();
  assert.equal(win.document.getElementById('tool-list').hidden, true);
  assert.equal(win.document.getElementById('tools-menu-btn'), null);
});

test('phone Bots page: ONE quiet Tools row; it opens a bottom sheet with the tools, then the parked bots', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: true });
  mod.setParkedBots([{ id: 'parked-1', name: 'Parked Pal', dot: '', open: () => {} }]);
  await mod.loadTools();
  const doc = win.document;
  const list = doc.getElementById('tool-list');
  assert.equal(list.classList.contains('tool-list-compact'), false);
  assert.ok(list.classList.contains('tool-list-row'), 'drawn as a row under the roster');
  assert.equal(list.querySelector('.tool-list-head'), null, 'no TOOLS heading');
  assert.deepEqual(railTiles(win), [], 'no tool tiles at the bots\' size');
  const btns = list.querySelectorAll('button');
  assert.equal(btns.length, 1, 'exactly one control');
  const btn = btns[0];
  assert.equal(btn.id, 'tools-menu-btn');
  assert.equal(btn.dataset.menu, 'tools');
  assert.equal(btn.querySelector('.bot-name-label').textContent, 'Tools');
  assert.ok(btn.querySelector('.tools-menu-chevron'));
  pointerClick(win, btn);
  const menu = doc.getElementById('tools-menu');
  assert.equal(menu.hidden, false);
  assert.ok(menu.classList.contains('tools-sheet'), 'the phone gets the sheet');
  assert.ok(doc.body.classList.contains('tools-sheet-open'), 'the scrim is up');
  assert.equal(menu.style.left, '', 'placed by CSS, not anchored to the row');
  assert.equal(doc.getElementById('tools-menu-title').textContent, 'Tools');
  assert.deepEqual(rowKeys(win), ['deepseek-harness', 'mail-panel', 'tasklist', 'benchmark', 'rig-panel', 'family-page', 'bot:parked-1']);
  assert.equal(doc.getElementById('tools-bots-sep').hidden, false);
  // A tap on the scrim only dismisses: it must not reach what lies under it.
  const under = doc.createElement('button');
  doc.body.append(under);
  let reached = false;
  under.addEventListener('click', () => { reached = true; });
  under.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(menu.hidden, true);
  assert.equal(reached, false, 'the scrim tap was swallowed');
  assert.equal(doc.body.classList.contains('tools-sheet-open'), false);
});

test('phone with no tools but parked bots: the one row is "More bots"', { skip: dom.skip }, async () => {
  const win = setup();
  routes['GET /api/tools'] = () => [200, { ...FIXTURE, tools: [] }];
  const mod = await freshTools();
  wire(mod, { mobile: true, flags: { harness: false, studioforge: false, mail: false } });
  mod.setParkedBots([{ id: 'parked-1', name: 'Parked Pal', dot: '', open: () => {} }]);
  await mod.loadTools();
  const more = win.document.getElementById('tools-menu-btn');
  assert.equal(more.dataset.menu, 'bots');
  assert.equal(more.querySelector('.bot-name-label').textContent, 'More bots');
  pointerClick(win, more);
  assert.deepEqual(rowKeys(win), ['bot:parked-1']);
  assert.equal(win.document.getElementById('tools-bots-sep').hidden, true);
});

test('crossing the breakpoint re-lays the one control out (rail button ⇄ phone row)', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  let mobile = false;
  // Wired by hand: this case needs a viewport it can switch.
  const d = {
    state: { selectedBotId: 'main', activeThreadId: 't-1' },
    openers: {}, closeToolPanes: () => {}, builtinOn: () => true, builtinDot: () => '',
    groupState: () => '', restoreView: () => {}, renderSidebar: () => mod.renderToolRail(),
    isMobile: () => mobile, navigate: () => {}, toast: () => {}, isBotId: () => false,
  };
  mod.wireTools(d);
  await mod.loadTools();
  const list = win.document.getElementById('tool-list');
  assert.ok(list.classList.contains('tool-list-compact'));
  pointerClick(win, win.document.getElementById('tools-menu-btn'));
  mobile = true;
  win.dispatchEvent(new win.Event('resize'));
  assert.equal(win.document.getElementById('tools-menu').hidden, true, 'a resize closes the popup');
  assert.ok(list.classList.contains('tool-list-row'), 'phone: the row');
  assert.deepEqual(railTiles(win), []);
  mobile = false;
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(list.classList.contains('tool-list-compact'));
  assert.deepEqual(railTiles(win), []);
});

// ===================== Tool layout state bridge (sw v134) =====================
// A framed tool keeps its viewer's layout in the shell: a sandboxed static
// page (opaque origin) has no localStorage of its own.

function stateRecorder(win, id) {
  const frame = frameOf(win.document, id);
  const posted = [];
  frame.contentWindow.postMessage = (msg, target) => posted.push([msg, target]);
  return posted;
}

test('tool state: accepted from the static frame on screen (origin "null"), stored per tool, replied with "*"', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  const posted = stateRecorder(win, 'benchmark');

  appMessage(win, { type: 'dispatch:tool-state', op: 'get' }, { origin: 'null' });
  assert.deepEqual(posted, [[{ type: 'dispatch:tool-state', state: null }, '*']]);

  const layout = { version: 1, columns: ['c:RP', 'notes'], sortKey: 'c:Tools', sortDir: -1, filters: { 'c:Programs': 70 } };
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: layout }, { origin: 'null' });
  assert.deepEqual(JSON.parse(win.localStorage.getItem('dispatch-tool-state:benchmark')), layout);
  assert.deepEqual(posted[1], [{ type: 'dispatch:tool-state', state: layout }, '*'], 'the set is acked with what is stored');

  // Round trip: close, reopen — the frame's load pushes the stored layout once.
  mod.closeTool();                       // minimise: the same frame comes back, no reload…
  mod.openTool('benchmark');
  const again = stateRecorder(win, 'benchmark');
  frameOf(win.document, 'benchmark').dispatchEvent(new win.Event('load'));   // …so fire its load by hand
  // New with windows: the load also tells the page its window state.
  assert.deepEqual(again.filter(([m]) => m.type === 'dispatch:tool-state'), [[{ type: 'dispatch:tool-state', state: layout }, '*']]);
  assert.deepEqual(again.filter(([m]) => m.type === 'dispatch:window-state').map(([m]) => [m.state, m.layout]), [['open', 'sheet']]);
  again.length = 0;
  appMessage(win, { type: 'dispatch:tool-state', op: 'get' }, { origin: 'null' });
  assert.deepEqual(again[0][0].state, layout);
  assert.deepEqual(mod.readToolState('benchmark'), layout);
  assert.equal(mod.readToolState('family-page'), null, 'state is per tool id');

  // set null forgets it.
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: null }, { origin: 'null' });
  assert.equal(win.localStorage.getItem('dispatch-tool-state:benchmark'), null);
});

test('tool state: a foreign source, a wrong origin or a closed pane is ignored; apps and url tools use their own origin', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  const posted = stateRecorder(win, 'benchmark');
  const set = { type: 'dispatch:tool-state', op: 'set', state: { evil: true } };

  appMessage(win, set, { origin: 'null', source: win });                    // another window
  appMessage(win, set, { origin: 'null', source: null });                   // no source
  appMessage(win, set, { origin: 'http://evil.example' });                  // a static frame is never a real origin
  appMessage(win, set, { origin: win.location.origin });                    // …not even ours
  appMessage(win, { type: 'dispatch:tool-state', op: 'nope' }, { origin: 'null' });
  assert.equal(win.localStorage.getItem('dispatch-tool-state:benchmark'), null);
  assert.deepEqual(posted, []);

  // An app frame: our origin only; the opaque origin is refused.
  mod.openTool('tasklist');
  const appPosted = stateRecorder(win, 'tasklist');
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: { a: 1 } }, { origin: 'null' });
  assert.equal(win.localStorage.getItem('dispatch-tool-state:tasklist'), null);
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: { a: 1 } });
  assert.deepEqual(JSON.parse(win.localStorage.getItem('dispatch-tool-state:tasklist')), { a: 1 });
  assert.deepEqual(appPosted, [[{ type: 'dispatch:tool-state', state: { a: 1 } }, win.location.origin]]);

  // A url tool: its own origin (allow-same-origin) or 'null'; replies go to that origin.
  mod.openTool('rig-panel');
  const urlPosted = stateRecorder(win, 'rig-panel');
  appMessage(win, { type: 'dispatch:tool-state', op: 'get' }, { origin: 'http://127.0.0.1:8080' });
  appMessage(win, { type: 'dispatch:tool-state', op: 'get' }, { origin: 'http://127.0.0.1:9999' });
  assert.deepEqual(urlPosted, [[{ type: 'dispatch:tool-state', state: null }, 'http://127.0.0.1:8080']]);

  // Closed window: a late message from the old frame does nothing.
  const old = frameOf(win.document, 'rig-panel').contentWindow;
  winEl(win.document, 'rig-panel').querySelector('.appwin-close').click();
  appMessage(win, set, { origin: 'null', source: old });
  assert.equal(win.localStorage.getItem('dispatch-tool-state:rig-panel'), null);
});

test('tool state: over 16 KB (or not JSON) is refused and the stored state kept', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  await mod.loadTools();
  mod.openTool('benchmark');
  const posted = stateRecorder(win, 'benchmark');
  const small = { version: 1, text: 'ok' };
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: small }, { origin: 'null' });
  const big = { version: 1, text: 'x'.repeat(mod.TOOL_STATE_MAX) };
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: big }, { origin: 'null' });
  assert.deepEqual(JSON.parse(win.localStorage.getItem('dispatch-tool-state:benchmark')), small);
  assert.deepEqual(posted[1], [{ type: 'dispatch:tool-state', state: small, ok: false }, '*']);
  // just under the cap is fine
  const edge = { t: 'y'.repeat(mod.TOOL_STATE_MAX - 20) };
  appMessage(win, { type: 'dispatch:tool-state', op: 'set', state: edge }, { origin: 'null' });
  assert.equal(JSON.parse(win.localStorage.getItem('dispatch-tool-state:benchmark')).t.length, mod.TOOL_STATE_MAX - 20);
  // a set with no state at all is refused, not a wipe
  appMessage(win, { type: 'dispatch:tool-state', op: 'set' }, { origin: 'null' });
  assert.ok(win.localStorage.getItem('dispatch-tool-state:benchmark'));
});

test('rail buttons moved into the popup: the button shows as "Tools & more" (even with no tools), rows are menu items, a click closes it', { skip: dom.skip }, async () => {
  let win = setup();
  routes['GET /api/tools'] = () => [200, { tools: [] }];
  let mod = await freshTools();
  wire(mod, { mobile: false });
  const doc = win.document;
  const more = doc.getElementById('tools-more');
  const fs = doc.getElementById('fs-chip');
  fs.classList.remove('hidden');
  fs.setAttribute('role', 'menuitem');
  fs.setAttribute('data-label', 'Files');
  let clicked = 0;
  fs.addEventListener('click', () => { clicked++; });
  more.append(fs);
  await mod.loadTools();
  const btn = doc.getElementById('tools-menu-btn');
  assert.ok(btn, 'a moved button keeps the popup reachable with no tools at all');
  assert.equal(btn.dataset.menu, 'tools');
  assert.equal(btn.querySelector('.bot-name-label').textContent, 'Tools & more');
  pointerClick(win, btn);
  assert.equal(doc.getElementById('tools-menu').hidden, false);
  assert.equal(doc.getElementById('tools-menu').getAttribute('aria-label'), 'Tools & more');
  assert.ok([...doc.querySelectorAll('#tools-menu [role="menuitem"]')].includes(fs));
  fs.click();
  assert.equal(clicked, 1, 'it does what it does on the bar');
  assert.equal(doc.getElementById('tools-menu').hidden, true, 'and the popup closes');
});

test('phone sheet: a tap in the profile chip\'s menu (opened from the sheet) reaches it, then the sheet closes', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: true });
  await mod.loadTools();
  const doc = win.document;
  const chip = doc.getElementById('profile-chip');
  chip.classList.remove('hidden');
  chip.setAttribute('aria-haspopup', 'menu');
  chip.setAttribute('role', 'menuitem');
  doc.getElementById('tools-more').append(chip);
  mod.renderToolRail();
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  const sheet = doc.getElementById('tools-menu');
  assert.ok(sheet.classList.contains('tools-sheet') && !sheet.hidden, 'the sheet is up');
  // The chip opens its own menu (signin.js).
  const { attachChipMenu } = await import('../static/js/signin.js?t=chip1');
  let locked = 0;
  attachChipMenu(chip, { header: () => 'Sam', items: () => [{ act: 'lock', label: 'Lock', onSelect: () => { locked++; } }] }).open();
  const lock = doc.querySelector('#profile-menu [data-act="lock"]');
  const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
  lock.dispatchEvent(ev);
  assert.equal(locked, 1, 'one tap on Lock locks');
  assert.equal(ev.defaultPrevented, false);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sheet.hidden, true, 'and the sheet goes away after');
  // A tap on the scrim itself still only closes the sheet.
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  const scrim = new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
  doc.body.dispatchEvent(scrim);
  assert.equal(scrim.defaultPrevented, true);
  assert.equal(sheet.hidden, true);
});

test('the profile menu takes its resize listener with it when it closes', { skip: dom.skip }, async () => {
  const win = setup();
  const chip = win.document.getElementById('profile-chip');
  chip.classList.remove('hidden');
  const live = new Set();
  const add = win.addEventListener.bind(win);
  const remove = win.removeEventListener.bind(win);
  win.addEventListener = (type, fn, o) => { if (type === 'resize') live.add(fn); add(type, fn, o); };
  win.removeEventListener = (type, fn, o) => { if (type === 'resize') live.delete(fn); remove(type, fn, o); };
  const { attachChipMenu } = await import('../static/js/signin.js?t=chip3');
  const menu = attachChipMenu(chip, { header: () => 'Sam', items: () => [{ label: 'Lock', onSelect: () => {} }] });
  const before = live.size;
  menu.open();
  assert.ok(live.size > before, 'listening while open');
  menu.close();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(live.size, before, 'and not after');
});

test('the profile menu stays beside its chip when only what can be seen changes size', { skip: dom.skip }, async () => {
  const win = setup();
  // the kit listens to the visual viewport too, and puts its menus back under their button
  Object.defineProperty(win, 'visualViewport', { configurable: true,
    value: Object.assign(new win.EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 1024, height: 768, scale: 1 }) });
  const chip = win.document.getElementById('profile-chip');
  chip.classList.remove('hidden');
  const { attachChipMenu } = await import('../static/js/signin.js?t=chip4');
  const menu = attachChipMenu(chip, { header: () => 'Sam', items: () => [{ label: 'Lock', onSelect: () => {} }] });
  menu.open();
  const box = () => { const m = win.document.getElementById('profile-menu'); return [m.style.left, m.style.top]; };
  const opened = box();
  win.visualViewport.dispatchEvent(new win.Event('resize'));
  assert.deepEqual(box(), opened);
  menu.close();
});

test('phone sheet: a scrim tap with the profile chip\'s menu open closes that menu too', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod, { mobile: true });
  await mod.loadTools();
  const doc = win.document;
  const chip = doc.getElementById('profile-chip');
  chip.classList.remove('hidden');
  chip.setAttribute('aria-haspopup', 'menu');
  chip.setAttribute('role', 'menuitem');
  doc.getElementById('tools-more').append(chip);
  mod.renderToolRail();
  pointerClick(win, doc.getElementById('tools-menu-btn'));
  const sheet = doc.getElementById('tools-menu');
  assert.ok(!sheet.hidden, 'the sheet is up');
  const { attachChipMenu } = await import('../static/js/signin.js?t=chip2');
  attachChipMenu(chip, { header: () => 'Sam', items: () => [{ label: 'Lock', onSelect: () => {} }] }).open();
  assert.ok(doc.getElementById('profile-menu'), 'the chip menu is up');
  const scrim = new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
  doc.body.dispatchEvent(scrim);
  assert.equal(scrim.defaultPrevented, true, 'the tap still lands on nothing under the scrim');
  assert.equal(sheet.hidden, true, 'the sheet closes');
  assert.equal(doc.getElementById('profile-menu'), null, 'and the menu opened from it does not stay floating');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
});


test('Settings → Plugins & Apps: a row saves on its own (no Save button), and ⚙ opens a built-in tool\'s settings', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  wire(mod);
  const doc = win.document;
  const pane = doc.createElement('div');
  doc.getElementById('spane-plugins').append(pane);
  const opened = [];
  await mod.mountToolsSettings(pane, {
    features: ['harness'],
    toolSettings: async (feature, host) => { opened.push(feature); host.textContent = `ROWS-${feature}`; return { rows: [1] }; },
  });
  let puts = 0;
  routes['PUT /api/tools'] = (opts) => { puts += 1; return [200, { tools: JSON.parse(opts.body).tools.map((x) => ({ ...FIXTURE.tools.find((f) => f.id === x.id), ...x })) }]; };
  // A switch flips: one PUT shortly after, with no button to press.
  const cb = pane.querySelector('.tools-row .tools-cell-on input[type=checkbox]');
  // The record table of the standard: a switch per row (named by the tool), cards at narrow widths.
  assert.equal(cb.getAttribute('role'), 'switch');
  assert.match(cb.getAttribute('aria-label'), /^Show .+ on the bar$/);
  assert.equal(pane.querySelector('.ui-table-wrap[data-narrow="cards"] > table.ui-table').querySelectorAll('.switch, .slider').length, 0);
  for (const cell of pane.querySelectorAll('.tools-row > td:not(.tools-cell-rm)')) assert.ok(cell.dataset.label, cell.className);
  for (const nw of pane.querySelectorAll('.tools-cell-loc input[type=checkbox]')) {
    assert.ok(!nw.hasAttribute('role') && nw.closest('label.ui-check'), 'New window is a checkbox with its word');
    assert.match(nw.getAttribute('aria-label'), /in a new window/);
  }
  cb.checked = !cb.checked;
  cb.dispatchEvent(new win.Event('change'));
  assert.equal(puts, 0, 'not on the same tick: a burst of changes is one request');
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(puts, 1);
  // Only the features the caller names get a gear (an add-on's tile has no settings rows).
  const gears = [...pane.querySelectorAll('.tools-gear')];
  assert.deepEqual(gears.map((g) => g.dataset.feature), ['harness']);
  gears[0].click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(opened, ['harness']);
  const row = pane.querySelector('.tools-settings-row[data-feature="harness"]');
  assert.ok(row && /ROWS-harness/.test(row.textContent));
  assert.equal(pane.querySelector('.tools-gear').getAttribute('aria-expanded'), 'true');
});

test('an app may ask for Settings on a section (Image Studio\'s "Set up"), and nothing else', { skip: dom.skip }, async () => {
  const win = setup();
  const mod = await freshTools();
  const { rec } = wire(mod);
  await mod.loadTools();
  mod.openTool('tasklist');
  appMessage(win, { type: 'dispatch:open-settings', target: 'connections#images' });
  appMessage(win, { type: 'dispatch:open-settings', target: 'javascript:alert(1)' });
  appMessage(win, { type: 'dispatch:open-settings', target: 'a'.repeat(200) });
  appMessage(win, { type: 'dispatch:open-settings', target: 'connections#images' }, { origin: 'http://evil.example' });
  assert.deepEqual(rec.settings, ['connections#images']);
  assert.ok(mod.SETTINGS_TARGET_RE.test('people#key:people.lock_timeout_seconds'));
});

// ---- a tool that opens in its own tab at another address of this install -------
// (launch tickets: static/js/handoff.js, tests/handoff.test.js; server half
// backend/tests/test_app_signin.py)

const TAB_TOOL = {
  id: 'board-tab', title: 'Board', kind: 'url', enabled: true, open: 'window',
  url: 'http://127.0.0.1:8765/apps/board/', remote_url: 'https://chatbox.example.ts.net/apps/board/',
};

function recordOpens(win) {
  const opens = [];
  const tab = { opener: 'x', replaced: [], location: { replace(h) { tab.replaced.push(h); } }, close() {} };
  win.open = (url, target, features) => { opens.push({ url, target, features }); return url === 'about:blank' ? tab : null; };
  win.fetch = (...a) => globalThis.fetch(...a);
  return { opens, tab };
}

test('launchWindow: a DisPatch page at another address opens inside the click and arrives with a ticket', dom, async () => {
  const win = setup('http://192.0.2.10:8765/');            // a browser that is not on the host: remote_url applies
  routes['POST /api/auth/handoff'] = () => [200, { ok: true, ticket: 'tk_' + 'b'.repeat(40), profile_id: 'p1',
    handoff_url: 'https://chatbox.example.ts.net/auth/handoff?next=%2Fapps%2Fboard%2F&profile=p1' }];
  const mod = await freshTools();
  const { opens, tab } = recordOpens(win);
  assert.equal(mod.openMode(TAB_TOOL), 'window');          // drawing the tool is what fetches handoff.js
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(mod.launchWindow(TAB_TOOL), true);
  assert.deepEqual(opens, [{ url: 'about:blank', target: '_blank', features: undefined }], 'the tab exists before any request answers');
  assert.equal(tab.opener, null);
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.match(tab.replaced[0], /^https:\/\/chatbox\.example\.ts\.net\/auth\/handoff\?next=%2Fapps%2Fboard%2F&profile=p1#ticket=tk_b+$/);
  assert.equal(calls.filter((c) => c.key === 'POST /api/auth/handoff').length, 1);
});

test('launchWindow: when no ticket can be had, the same tab opens the page (which offers the sign-in portal)', dom, async () => {
  const win = setup('http://192.0.2.10:8765/');
  routes['POST /api/auth/handoff'] = () => [403, { profile_id: 'p1' }];   // this install's address, no ticket to be had
  const mod = await freshTools();
  const { opens, tab } = recordOpens(win);
  mod.openMode(TAB_TOOL);
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(mod.launchWindow(TAB_TOOL), true);
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(opens.length, 1);
  assert.deepEqual(tab.replaced, ['https://chatbox.example.ts.net/apps/board/?dp_profile=p1']);
});

test('launchWindow: any other address, and a click before handoff.js has arrived, open the plain way', dom, async () => {
  const win = setup('http://192.0.2.10:8765/');
  const mod = await freshTools();
  const { opens } = recordOpens(win);
  // Before the module is there (no openMode call yet, so nothing was fetched).
  assert.equal(mod.launchWindow(TAB_TOOL), true);
  assert.deepEqual(opens, [{ url: TAB_TOOL.remote_url, target: '_blank', features: 'noopener,noreferrer' }]);
  // With the module: someone else's page is never taken over.
  mod.openMode(TAB_TOOL);
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));
  opens.length = 0;
  const other = { ...TAB_TOOL, id: 'panel', url: 'https://panel.example.net/status/', remote_url: null };
  assert.equal(mod.launchWindow(other), true);
  assert.deepEqual(opens, [{ url: 'https://panel.example.net/status/', target: '_blank', features: 'noopener,noreferrer' }]);
  assert.equal(calls.filter((c) => c.key === 'POST /api/auth/handoff').length, 0);
});
