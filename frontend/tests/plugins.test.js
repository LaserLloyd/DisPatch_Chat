// Settings -> Plugins (js/plugins.js) rendered against the REAL index.html
// markup, with the backend stubbed at fetch() (the shapes are the contract in
// docs/design/platform-2-3.md section 3), plus the tab order and the removal
// of the old Tools tab.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const HTML = readFileSync(join(STATIC, 'index.html'), 'utf8');
const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
const EN = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed - DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

// ---------------------------------------------------------------- section order (3.2)

const SECTION_ORDER = ['appearance', 'account', 'voice', 'characters', 'connections', 'people', 'plugins', 'system', 'help'];
// The panes are not a visible order; they stay in the order they were written.
const PANE_ORDER = ['appearance', 'account', 'characters', 'voice', 'connections', 'people', 'plugins', 'system', 'help'];

test('the nav reads Appearance, Account, Voice, Characters, then AI & Connections, People & Access, Tools, System, Help', () => {
  const tabs = [...HTML.matchAll(/<button class="settings-tab[^"]*" id="stab-([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, SECTION_ORDER);
});

test('the panes are the same nine sections', () => {
  const panes = [...HTML.matchAll(/<section class="settings-pane[^"]*" id="spane-([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(panes, PANE_ORDER);
});

test('every section button points at its pane and the pane back at the button', () => {
  for (const id of SECTION_ORDER) {
    assert.match(HTML, new RegExp(`id="stab-${id}"[^>]*aria-controls="spane-${id}"`), id);
    assert.match(HTML, new RegExp(`id="spane-${id}"[^>]*aria-labelledby="stab-${id}"`), id);
  }
});

test('settings-nav.js lists the sections in the same order and the household ones are the admin ones', async () => {
  const N = await import('../static/js/settings-nav.js');
  assert.deepEqual(N.SECTION_IDS, SECTION_ORDER);
  assert.deepEqual(N.SECTIONS.filter((x) => x.perm === 'admin').map((x) => x.id),
    ['connections', 'people', 'system']);
  assert.match(MAIN, /const ADMIN_TABS = SECTIONS\.filter\(\(s\) => s\.perm === 'admin'\)/);
  // The same sections are admin-only in the markup; Voice has its own rule (voiceTabAllowed).
  const adminInMarkup = [...HTML.matchAll(/class="settings-tab admin-only[^"]*" id="stab-([a-z]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(adminInMarkup, ['connections', 'people', 'system']);
  assert.match(HTML, /class="settings-tab hidden" id="stab-voice"/);
});

test('the first-run card opens AI & Connections on the quick setup', () => {
  assert.match(MAIN, /openSettingsTab\('connections#quick-setup'\);/);
});

test('the old Tools tab and its locale key are gone', () => {
  assert.doesNotMatch(HTML, /stab-tools|spane-tools/);
  assert.equal(EN.tools.settings_tab, undefined);
});

// ---------------------------------------------------------------- the pane

const DATA = () => ({
  extensions: [
    { id: 'voice', name: 'DisPatch Voice', version: '1.1.0', state: 'ok', enabled: true,
      restart_pending: false, source: 'entry point (dispatch-voice 1.1.0)', detail: '' },
    { id: 'stats', name: 'Stats', version: '0.3.0', state: 'failed', enabled: true,
      restart_pending: false, source: 'entry point', detail: 'ImportError: no module named numpy' },
    { id: 'old', name: 'Old', version: '', state: 'disabled', enabled: false,
      restart_pending: false, source: 'entry point', detail: 'Switched off in Settings' },
  ],
  tools: [],
  livetools: { enabled: true, names: ['web_search', 'weather', 'calculator'] },
  voice: { installed: true, version: '1.1.0', install_cmd: 'x' },
});

let calls = [];
let routes = {};

async function setup(over = {}) {
  const { JSDOM } = jsdom;
  const win = new JSDOM(HTML, { url: 'http://127.0.0.1:8765/', runScripts: 'outside-only' }).window;
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  put('window', win);
  put('document', win.document);
  put('location', win.location);
  put('navigator', win.navigator);
  put('localStorage', win.localStorage);
  put('Node', win.Node);
  put('HTMLElement', win.HTMLElement);
  put('HTMLInputElement', win.HTMLInputElement);
  calls = [];
  routes = {
    'GET /static/locales/en.json': () => [200, EN],
    'GET /api/plugins': () => [200, over.data || DATA()],
    'PUT /api/plugins/extensions/voice': () => [200, { id: 'voice', enabled: false, restart_required: true }],
    'PUT /api/plugins/extensions/stats': () => [200, { id: 'stats', enabled: false, restart_required: true }],
    'PUT /api/plugins/livetools': () => [200, { enabled: false, names: [], restart_required: false }],
    ...(over.routes || {}),
  };
  globalThis.fetch = async (u, opts = {}) => {
    const key = `${(opts.method || 'GET').toUpperCase()} ${u}`;
    calls.push({ key, body: opts.body ? JSON.parse(opts.body) : null });
    const h = routes[key];
    const [status, body] = h ? h(opts) : [404, { detail: 'Not Found' }];
    return {
      ok: status >= 200 && status < 300, status, statusText: String(status),
      headers: new win.Headers(), json: async () => body,
    };
  };
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  const mod = await import(`../static/js/plugins.js?t=${Math.random()}`);
  const rec = { toasts: [], tools: [], toolOpts: [], tabs: [] };
  const deps = {
    mountTools: async (host, o) => { rec.tools.push(host); rec.toolOpts.push(o); host.append(win.document.createTextNode('TOOLS-TABLE')); },
    toast: (m, err) => rec.toasts.push([m, !!err]),
    openTab: (id) => rec.tabs.push(id),
    canAdmin: true,
    isProtected: true,
    links: () => {
      const wrap = win.document.createElement('div');
      wrap.className = 'bm-links';
      wrap.innerHTML = '<span><strong>Custom link buttons</strong> - hint</span><input class="bm-links-in-label">';
      return wrap;
    },
  };
  const pane = win.document.getElementById('spane-plugins');
  return { win, mod, rec, deps, pane };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('Tools: intro, Shortcuts, Your tools, Built-in lookups, Add-ons, Advanced, Good to know', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  const titles = [...pane.querySelectorAll('.dev-group-title')].map((h) => h.textContent);
  assert.deepEqual(titles, ['Shortcuts on this device', 'Your tools', 'Built-in lookups', 'Add-ons']);
  assert.match(pane.querySelector('.plugins-intro').textContent, /^Tools are apps and pages you open inside DisPatch/);
  const order = [...pane.children].map((n) => n.id || n.dataset.anchor || n.className);
  assert.deepEqual(order.map((o) => String(o).split(' ')[0]), [
    'set-intro', 'plugins-shortcuts', 'plugins-tools', 'plugins-lookups', 'plugins-addons', 'advanced', 'notices']);
  // The editor's own heading is dropped: the group header says it.
  assert.equal(pane.querySelector('#plugins-shortcuts .bm-links strong'), null);
  assert.ok(pane.querySelector('#plugins-shortcuts .bm-links-in-label'));
  // The notices sit in a closed disclosure.
  const n = pane.querySelector('details.settings-notices');
  assert.ok(n && !n.open);
  assert.match(n.textContent, /run on the DisPatch computer with its access/);
  assert.match(n.textContent, /someone else's page/);
  // No Discover section any more, and no catalog fetch.
  assert.equal(pane.querySelector('.plugins-discover'), null);
  assert.ok(!calls.some((c) => /catalog/.test(c.key)));
  // Each group carries the anchor the Settings search jumps to.
  assert.deepEqual(['plugins-shortcuts', 'plugins-addons', 'plugins-tools', 'plugins-lookups'].map((id) => pane.querySelector(`#${id}`).dataset.anchor),
    ['shortcuts', 'addons', 'tools', 'lookups']);
  // The Tools table got its own host, and isProtected travels to it.
  assert.equal(rec.tools.length, 1);
  assert.equal(rec.tools[0].id, 'plugins-tools-host');
  assert.ok(pane.querySelector('#plugins-tools > .plugins-tools-host').contains(rec.tools[0]));
  assert.match(rec.tools[0].textContent, /TOOLS-TABLE/);
  assert.equal(rec.toolOpts[0].isProtected, true);
});

test('Tools: lookups point to AI & Connections and to the guide', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  pane.querySelector('.plugins-search-moved').click();
  assert.deepEqual(rec.tabs, ['connections#search']);
  assert.equal(pane.querySelector('.plugins-search-moved').textContent, 'Choose the web search engine');
  const add = pane.querySelector('.plugins-lookups-add');
  assert.match(add.textContent, /Add a lookup source/);
  const a = add.querySelector('a');
  assert.match(a.href, /\/blob\/main\/docs\/custom-tools\.md$/);
  assert.equal(a.rel, 'noopener noreferrer');
});

test('Tools: a profile that is not an Admin sees the intro and shortcuts only, and no API call is made', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup();
  calls.length = 0;
  await mod.mountPluginsSettings(pane, { ...deps, canAdmin: false });
  assert.ok(pane.querySelector('.plugins-intro'));
  assert.ok(pane.querySelector('#plugins-shortcuts'));
  assert.equal(pane.querySelector('#plugins-tools'), null);
  assert.equal(rec.tools.length, 0);
  assert.deepEqual(calls, []);
  // A missing canAdmin is treated the same way (fail closed).
  const d2 = { ...deps }; delete d2.canAdmin;
  await mod.mountPluginsSettings(pane, d2);
  assert.equal(pane.querySelector('#plugins-tools'), null);
  assert.deepEqual(calls, []);
});

test('Tools: a profile switch while the pane is open rebuilds it for the new role', { skip: dom.skip }, async () => {
  const { mod, pane, deps } = await setup();
  assert.equal(mod.pluginsPaneStale(pane, true), true, 'never built: stale');
  await mod.mountPluginsSettings(pane, deps);
  assert.ok(pane.querySelector('#plugins-tools'));
  assert.equal(mod.pluginsPaneStale(pane, true), false);
  assert.equal(mod.pluginsPaneStale(pane, false), true, 'an Admin\'s view is stale for a User');
  await mod.mountPluginsSettings(pane, { ...deps, canAdmin: false });
  assert.equal(pane.querySelector('#plugins-tools'), null, 'the tools table is gone for the User');
  assert.equal(mod.pluginsPaneStale(pane, false), false);
  assert.equal(mod.pluginsPaneStale(pane, true), true);
  // main.js asks after every profile change and remounts Tools when it is open.
  const fn = MAIN.slice(MAIN.indexOf('function applyAuthChrome()'), MAIN.indexOf('// ===================== Extensions'));
  assert.match(fn, /if \(settingsOpen\('plugins'\) && pluginsPaneStale\(settingsPane\('plugins'\), canAdmin\(\)\)\) \{\s*setSettingsTab\('plugins'\);/);
});

test('the Tools line in the nav says Shortcuts for anyone who is not an Admin', () => {
  const fn = MAIN.slice(MAIN.indexOf('function paintHouseholdHeading()'), MAIN.indexOf('function paintHelpPane()'));
  assert.match(fn, /getElementById\('ssum-plugins'\)/);
  assert.match(fn, /canAdmin\(\) \? 'settings\.sum_plugins' : 'plugins\.shortcuts_title'/);
  assert.match(fn, /setAttribute\('data-i18n', key\)/);
});

test('Tools: no links dep means no shortcuts section, and nothing breaks', { skip: dom.skip }, async () => {
  const { mod, pane, deps } = await setup();
  const d2 = { ...deps }; delete d2.links;
  await mod.mountPluginsSettings(pane, d2);
  assert.equal(pane.querySelector('#plugins-shortcuts'), null);
  assert.ok(pane.querySelector('#plugins-tools'));
});

test('Add-ons: one row per extension with name, version, state and an install-wide switch', { skip: dom.skip }, async () => {
  const { mod, pane, deps } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  const rows = [...pane.querySelectorAll('#plugins-addons-body > [data-ext]')];
  assert.deepEqual(rows.map((r) => r.dataset.ext), ['voice', 'stats', 'old']);
  const voice = rows[0];
  assert.match(voice.querySelector('.ui-setting__label label').textContent, /DisPatch Voice v1\.1\.0/);
  assert.equal(voice.querySelector('.plugins-state').textContent, 'Running');
  assert.equal(voice.querySelector('input[type=checkbox]').checked, true);
  assert.equal(rows[1].querySelector('.plugins-state').textContent, 'Failed to start');
  assert.equal(rows[1].querySelector('.ext-detail').textContent, 'ImportError: no module named numpy');
  assert.equal(rows[2].querySelector('.plugins-state').textContent, 'Switched off');
  assert.equal(rows[2].querySelector('input[type=checkbox]').checked, false);
  assert.equal(rows[2].querySelector('.ui-setting__label label').textContent, 'Old', 'no version, no stray "v"');
  // Every switch is a real switch at the row's end, named by the row label.
  for (const r of rows) {
    const sw = r.querySelector('.ui-setting__control > input[role="switch"]');
    assert.ok(sw && sw.id, r.dataset.ext);
    assert.equal(r.querySelector(`label[for="${sw.id}"]`).textContent, r.querySelector('.ui-setting__label label').textContent);
  }
  // The installed voice add-on is a normal row: no "not installed" row.
  assert.equal(pane.querySelector('.plugins-voice-missing'), null);
});

test('an add-on switch PUTs {enabled} and shows the restart hint', { skip: dom.skip }, async () => {
  const { mod, pane, deps } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  const row = pane.querySelector('[data-ext="voice"]');
  const hint = row.querySelector('.plugins-restart');
  assert.equal(hint.hidden, true);
  const cb = row.querySelector('input');
  cb.checked = false;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  const put = calls.find((c) => c.key === 'PUT /api/plugins/extensions/voice');
  assert.deepEqual(put.body, { enabled: false });
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, 'Takes effect after DisPatch restarts.');
  assert.equal(cb.disabled, false);
  // Back to where it started: nothing to restart.
  routes['PUT /api/plugins/extensions/voice'] = () => [200, { id: 'voice', enabled: true, restart_required: true }];
  cb.checked = true;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.deepEqual(calls.at(-1).body, { enabled: true });
  assert.equal(hint.hidden, true);
});

test('a failed save puts the switch back and says why', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup({
    routes: { 'PUT /api/plugins/extensions/voice': () => [403, { detail: 'Unlock for full access' }] },
  });
  await mod.mountPluginsSettings(pane, deps);
  const cb = pane.querySelector('[data-ext="voice"] input');
  cb.checked = false;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.equal(cb.checked, true, 'reverted');
  assert.equal(rec.toasts.length, 1);
  assert.equal(rec.toasts[0][1], true);
  assert.match(rec.toasts[0][0], /Could not save: .*Unlock for full access/);
  assert.doesNotMatch(rec.toasts[0][0], /^403/);
});

test('voice add-on not installed: a row says so and shows the install command from voice-absent.js', { skip: dom.skip }, async () => {
  const data = DATA();
  data.extensions = [];
  data.voice = { installed: false, install_cmd: 'ignored - the frontend constants are the source' };
  const { mod, pane, deps, rec } = await setup({ data });
  await mod.mountPluginsSettings(pane, deps);
  const row = pane.querySelector('.plugins-voice-missing');
  assert.ok(row);
  assert.equal(row.querySelector('.ui-setting__label label').textContent, 'Voice chat add-on: not installed');
  const va = await import('../static/js/voice-absent.js?v=1');
  assert.equal(row.querySelector('.ext-cmd code').textContent, va.COMMANDS.install);
  assert.equal(row.querySelector('.ext-cmd code').textContent,
    'uv pip install --python .venv/bin/python "dispatch-voice @ git+https://github.com/LaserLloyd/DisPatch_Voice@v1"');
  row.querySelector('.plugins-voice-open').click();
  assert.deepEqual(rec.tabs, ['voice']);
});

test('Built-in lookups: the switch PUTs /api/plugins/livetools and the tool names are listed', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  const body = pane.querySelector('#plugins-lookups-body');
  // Readable names, not tool ids (the id stays in the title).
  assert.deepEqual([...body.querySelectorAll('.plugins-chip')].map((c) => c.textContent),
    ['Web search', 'Weather', 'Calculator']);
  assert.deepEqual([...body.querySelectorAll('.plugins-chip')].map((c) => c.title), ['web_search', 'weather', 'calculator']);
  assert.equal(mod.lookupLabel('some_new_tool'), 'Some new tool', 'an unknown id is made readable');
  assert.match(body.textContent, /Only bots with lookups turned on in their settings use them\./);
  const cb = body.querySelector('input[type=checkbox]');
  assert.equal(cb.checked, true);
  cb.checked = false;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.deepEqual(calls.find((c) => c.key === 'PUT /api/plugins/livetools').body, { enabled: false });
  assert.deepEqual(rec.toasts.at(-1), ['Built-in lookups are off for every bot.', false]);
});

test('lookups switch: a refusal reverts it', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup({
    routes: { 'PUT /api/plugins/livetools': () => [409, { detail: 'tools.yaml cannot be read' }] },
  });
  await mod.mountPluginsSettings(pane, deps);
  const cb = pane.querySelector('#plugins-lookups-body input');
  cb.checked = false;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.equal(cb.checked, true);
  assert.equal(rec.toasts.at(-1)[1], true);
});

test('a failed load shows the error with Retry, and still gives the Tools table its host', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup({ routes: { 'GET /api/plugins': () => [500, { detail: 'boom' }] } });
  await mod.mountPluginsSettings(pane, deps);
  const alert = pane.querySelector('[role=alert]');
  assert.match(alert.textContent, /Could not load plugins: .*boom/);
  assert.equal(pane.querySelector('#plugins-lookups'), null, 'no lookups group without data');
  assert.equal(rec.tools.length, 1);
  routes['GET /api/plugins'] = () => [200, DATA()];
  alert.querySelector('button').click();
  await tick(); await tick(); await tick();
  assert.ok(pane.querySelector('[data-ext="voice"]'));
});

test('a newer mount supersedes a slower, older one', { skip: dom.skip }, async () => {
  const { mod, pane, deps, rec } = await setup();
  const first = mod.mountPluginsSettings(pane, deps);
  const second = mod.mountPluginsSettings(pane, deps);
  await Promise.all([first, second]);
  assert.equal(pane.querySelectorAll('#plugins-addons').length, 1);
  assert.equal(rec.tools.length, 1, 'only the newest mount builds the Tools table');
});

test('the api client sends the contract shapes', { skip: dom.skip }, async () => {
  await setup({ routes: { 'PUT /api/plugins/extensions/my-addon': () => [200, { restart_required: true }] } });
  calls.length = 0;                      // drop the locale fetch
  const { api } = await import('../static/js/api.js?v=32');
  await api.plugins();
  await api.setPluginExtension('my-addon', false);
  await api.setPluginLivetools(true);
  assert.deepEqual(calls.map((c) => c.key), [
    'GET /api/plugins', 'PUT /api/plugins/extensions/my-addon', 'PUT /api/plugins/livetools']);
  assert.deepEqual(calls[1].body, { enabled: false });
  assert.deepEqual(calls[2].body, { enabled: true });
});

test('plugins.js and bots-edit.js are in the service worker shell and use no innerHTML', () => {
  const sw = readFileSync(join(STATIC, 'sw.js'), 'utf8');
  for (const f of ['plugins.js', 'bots-edit.js']) {
    assert.ok(sw.includes(`'/static/js/${f}'`), f);
    assert.doesNotMatch(readFileSync(join(STATIC, 'js', f), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML/, f);
  }
});

test('plugins and bots_edit locale keys exist in all eight locales with the same placeholders', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh']) {
    const d = JSON.parse(readFileSync(join(STATIC, 'locales', `${lang}.json`), 'utf8'));
    for (const ns of ['plugins', 'bots_edit']) {
      assert.deepEqual(Object.keys(d[ns]), Object.keys(EN[ns]), `${lang}.${ns}`);
      for (const [k, v] of Object.entries(EN[ns])) {
        const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        assert.deepEqual(ph(d[ns][k]), ph(v), `${lang}.${ns}.${k}`);
      }
    }
  }
});

test('the namespaces sit right before security, after the others', () => {
  const keys = Object.keys(EN);
  const i = keys.indexOf('plugins');
  assert.deepEqual(keys.slice(i - 1, i + 3), [keys[i - 1], 'plugins', 'bots_edit', 'security']);
});

test('switching off a failed add-on shows the restart hint too: it stays loaded until a restart', { skip: dom.skip }, async () => {
  const { mod, pane, deps } = await setup();
  await mod.mountPluginsSettings(pane, deps);
  const row = pane.querySelector('[data-ext="stats"]');
  const hint = row.querySelector('.plugins-restart');
  assert.equal(hint.hidden, true, 'nothing pending at first');
  const cb = row.querySelector('input');
  cb.checked = false;
  cb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.deepEqual(calls.at(-1).body, { enabled: false });
  assert.equal(hint.hidden, false, 'the server rule: off + not yet unloaded = restart pending');
  // And the mirror image: a row the operator switched off earlier (state
  // "disabled") switched back on is pending until the restart loads it.
  const old = pane.querySelector('[data-ext="old"]');
  routes['PUT /api/plugins/extensions/old'] = () => [200, { id: 'old', enabled: true, restart_required: true }];
  const ocb = old.querySelector('input');
  ocb.checked = true;
  ocb.dispatchEvent(new globalThis.window.Event('change'));
  await tick(); await tick();
  assert.equal(old.querySelector('.plugins-restart').hidden, false);
});
