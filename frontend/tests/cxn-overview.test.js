// js/cxn-overview.js: the routing table, the permissions grid and the spending line.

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
const EN = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

let fetched = [];

async function setup(routes = {}) {
  const { JSDOM } = jsdom;
  const win = new JSDOM(HTML, { url: 'http://127.0.0.1:8765/' }).window;
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  for (const k of ['window', 'document', 'location', 'navigator', 'localStorage', 'Node', 'HTMLElement']) {
    put(k, k === 'window' ? win : win[k]);
  }
  fetched = [];
  globalThis.fetch = async (u, opts = {}) => {
    const key = `${(opts.method || 'GET').toUpperCase()} ${u}`;
    fetched.push({ key, body: opts.body ? JSON.parse(opts.body) : null });
    const h = key === 'GET /static/locales/en.json' ? () => [200, EN] : routes[key];
    const [status, body] = h ? h() : [404, { detail: 'Not Found' }];
    return { ok: status >= 200 && status < 300, status, statusText: String(status),
      headers: new win.Headers(), json: async () => body };
  };
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  const mod = await import(`../static/js/cxn-overview.js?t=${Math.random()}`);
  return { mod, win };
}

const PEOPLE = {
  role_permissions: { admin: ['use_chat', 'use_images', 'dispatch_agents'], user: ['use_chat', 'use_images'], basic: ['use_chat'] },
  role_grantable: { admin: [], user: ['dispatch_agents'], basic: ['use_images', 'voice_lab'] },
  role_never: { admin: [], user: ['use_tools'], basic: ['choose_backend'] },
};

test('permGrid: owner all on, never cells from role_never', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const g = mod.permGrid(PEOPLE);
  assert.deepEqual(g.cols, ['owner', 'admin', 'user', 'basic']);
  assert.ok(g.rows.every((r) => r.cells.owner === 'on'));
  const by = Object.fromEntries(g.rows.map((r) => [r.perm, r.cells]));
  assert.equal(by.use_chat.basic, 'on');
  assert.equal(by.use_images.basic, 'grantable');
  assert.equal(by.dispatch_agents.user, 'grantable');
  assert.equal(by.choose_backend.basic, 'never');
  assert.equal(by.use_voice.basic, 'never');
});

test('spendSummary: all zero reads none', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  assert.equal(mod.spendSummary({}), 'none');
  assert.equal(mod.spendSummary({
    'connections.image_spend.profile_usd_per_day': { value: 0 },
    'connections.image_spend.install_usd_per_day': { value: 0 },
    'connections.image_spend.profile_buzz_per_day': { value: 0 } }), 'none');
  assert.deepEqual(mod.spendSummary({
    'connections.image_spend.profile_usd_per_day': { value: 5 },
    'connections.image_spend.install_usd_per_day': { value: 10 } }),
  [{ unit: 'usd', profile: 5, install: 10 }]);
});

test('web search offers DeepSeek only with a key', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const none = [{ id: 'a', type: 'deepseek', credential: { has_key: false } }];
  const keyed = [{ id: 'a', type: 'deepseek', credential: { has_key: true } }];
  assert.deepEqual(mod.searchChoices(none), ['duckduckgo']);
  assert.deepEqual(mod.searchChoices([]), ['duckduckgo']);
  assert.deepEqual(mod.searchChoices(keyed), ['duckduckgo', 'deepseek']);
});

test('routing chat change PATCHes connections.default', { skip: dom.skip }, async () => {
  const conns = [
    { id: 'c1', name: 'Home server', type: 'openai', capabilities: ['chat'], credential: { has_key: true } },
    { id: 'c2', name: 'Pictures only', type: 'openai', capabilities: ['images'], credential: { has_key: true } },
    { id: 'c3', name: 'Second chat', type: 'openai', capabilities: ['chat', 'tools'], credential: { has_key: true } }];
  const { mod, win } = await setup({
    'GET /api/connections': () => [200, { connections: conns, default: 'c1' }],
    'GET /api/settings?group=tools': () => [200, { values: { 'tools.web_search_provider': { value: 'duckduckgo' } } }],
    'GET /api/llm/image': () => [200, { presets: [], config: {}, image_server: false }],
    'GET /api/people': () => [403, { detail: 'no' }],
    'GET /api/settings?group=connections': () => [200, { values: {} }],
    'GET /api/plugins/catalog': () => [200, { entries: [] }],
    'GET /api/image-spend': () => [403, { detail: 'no' }],
    'PATCH /api/settings': () => [200, {}],
  });
  const pane = win.document.getElementById('spane-connections');
  await mod.mountCxnOverview(pane, { toast: () => {}, openTab: () => {}, voiceState: () => ({ state: 'absent' }) });
  const sel = pane.querySelector('#cxn-route-chat');
  assert.deepEqual([...sel.options].map((o) => o.value), ['', 'c1', 'c3']);   // chat-capable only
  assert.equal(sel.value, 'c1');
  sel.value = 'c3';
  sel.dispatchEvent(new win.Event('change'));
  await new Promise((r) => setTimeout(r, 20));
  const patch = fetched.find((f) => f.key === 'PATCH /api/settings');
  assert.deepEqual(patch.body, { set: { 'connections.default': 'c3' } });
  // a refused People read hides the grid; the spending line reads "none" on a fresh install
  assert.equal(pane.querySelector('#cxn-perms').hidden, true);
  assert.equal(pane.querySelector('#cxn-spend-line').textContent, 'Limits: none');
});

test('routing: every cxn:changed repaints from the latest mount; selects are ui-select', { skip: dom.skip }, async () => {
  let conns = [{ id: 'c1', name: 'Home server', type: 'openai', capabilities: ['chat'], credential: { has_key: true } }];
  const { mod, win } = await setup({
    'GET /api/connections': () => [200, { connections: conns, default: 'c1' }],
    'GET /api/settings?group=tools': () => [200, { values: {} }],
    'GET /api/llm/image': () => [403, { detail: 'no' }],
    'GET /api/people': () => [200, PEOPLE],
    'GET /api/settings?group=connections': () => [200, { values: {} }],
    'GET /api/plugins/catalog': () => [200, { entries: [] }],
    'GET /api/image-spend': () => [403, { detail: 'no' }],
  });
  const pane = win.document.getElementById('spane-connections');
  const wait = () => new Promise((r) => setTimeout(r, 20));
  const opened1 = [];
  const opened2 = [];
  await mod.mountCxnOverview(pane, { openTab: (x) => opened1.push(x) });
  await mod.mountCxnOverview(pane, { openTab: (x) => opened2.push(x) });   // a remount: new deps
  const opts = () => [...pane.querySelector('#cxn-route-chat').options].map((o) => o.value);
  assert.deepEqual(opts(), ['', 'c1']);
  assert.ok(pane.querySelector('#cxn-route-chat').classList.contains('ui-select'));
  assert.ok(pane.querySelector('#cxn-route-search').classList.contains('ui-select'));
  // a connection added, then one deleted: each event repaints the table
  conns = [...conns, { id: 'c2', name: 'New one', type: 'openai', capabilities: ['chat'], credential: { has_key: true } }];
  pane.dispatchEvent(new win.CustomEvent('cxn:changed', { detail: { kind: 'add' } }));
  await wait();
  assert.deepEqual(opts(), ['', 'c1', 'c2']);
  conns = conns.filter((c) => c.id !== 'c1');
  pane.dispatchEvent(new win.CustomEvent('cxn:changed', { detail: { kind: 'delete', id: 'c1' } }));
  await wait();
  assert.deepEqual(opts(), ['', 'c2', 'c1'], 'the saved default stays in its own box');
  assert.equal(fetched.filter((f) => f.key === 'GET /api/connections').length, 2 + 2 + 2, 'two reads per mount, one per event');
  // the latest mount's deps answer: its openTab gets the Change click
  [...pane.querySelectorAll('.cxn-route-link')][0].click();
  assert.deepEqual(opened1, []);
  assert.deepEqual(opened2, ['connections#images']);
  // the hint and the legend
  assert.ok(pane.querySelector('#cxn-perms-host > p.dev-group-hint'));
  const legend = pane.querySelector('#cxn-perm-legend');
  for (const k of ['perm_on', 'perm_grantable', 'perm_never']) assert.match(legend.textContent, new RegExp(EN.cxnx[k]));
  assert.ok(HTML.includes('<p class="dev-group-hint" data-i18n="cxn.route_hint">'));
});
