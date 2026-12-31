// Settings -> AI & Connections: the service cards (status pill, "In use for" from the overview,
// metrics, the per-card "Offer this service for"), the Other keys group, "Add a custom key" and
// Access for programs (scopes in words).
//
//   1. The pure helpers of connections.js (no DOM).
//   2. The DOM half against the real index.html and en.json, with a fake api injected.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';
import { loadKit } from './helpers/kit.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const HTML = read('index.html');
const EN = JSON.parse(read('locales/en.json'));

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed - DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

const fresh = (f) => import(`../static/js/${f}?t=${Math.random()}`);
const tick = () => new Promise((r) => setTimeout(r, 0));

function installFetch(win) {
  globalThis.fetch = async (u) => {
    if (String(u).endsWith('/static/locales/en.json')) {
      return { ok: true, status: 200, json: async () => EN, headers: new win.Headers() };
    }
    return { ok: false, status: 404, statusText: '404', headers: new win.Headers(), json: async () => ({ detail: 'Not Found' }) };
  };
}

async function boot() {
  const win = new jsdom.JSDOM(HTML, { url: 'http://127.0.0.1:18765/', runScripts: 'outside-only' }).window;
  loadKit(win);
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  for (const [k, v] of Object.entries({
    window: win, document: win.document, location: win.location, navigator: win.navigator,
    localStorage: win.localStorage, sessionStorage: win.sessionStorage, Node: win.Node, HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
  })) put(k, v);
  installFetch(win);
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  return win;
}

// The pure helpers speak through t(), and i18n.init stamps the document: same boot as the DOM half.
const withEnglish = () => boot();

const TYPES = [
  { id: 'openai_compatible', label: 'OpenAI-compatible server', base_url: '', key: 'optional', editable_base_url: true, capabilities: ['chat', 'tools'] },
  { id: 'lmstudio', label: 'LM Studio', base_url: 'http://127.0.0.1:1234/v1', key: 'none', capabilities: ['chat', 'vision', 'embeddings', 'tools'] },
  { id: 'openai', label: 'OpenAI', base_url: 'https://api.openai.com/v1', key: 'required', docs: 'https://platform.openai.com/api-keys', capabilities: ['chat', 'vision', 'images', 'embeddings', 'tools'] },
  { id: 'deepseek', label: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', key: 'required', docs: 'https://platform.deepseek.com/api_keys', capabilities: ['chat', 'tools'] },
  { id: 'minimax', label: 'MiniMax', base_url: 'https://api.minimax.io/v1', key: 'required', docs: 'https://platform.minimax.io/', capabilities: ['chat', 'images', 'tools'] },
];

// ------------------------------------------------------------------ 1. pure

test('capabilityChips maps capabilities and DeepSeek search', { skip: dom.skip }, async () => {
  await withEnglish();
  const C = await fresh('connections.js');
  assert.deepEqual(C.CAP_CHIPS, ['chat', 'images', 'tools', 'web_search', 'voice', 'other']);
  const on = (conn, o) => C.capabilityChips(conn, o).filter((x) => x.on).map((x) => x.id);
  assert.deepEqual(on({ type: 'openai', capabilities: ['chat', 'vision', 'images', 'embeddings', 'tools'] }),
    ['chat', 'images', 'tools', 'other']);
  assert.deepEqual(on({ type: 'x', capabilities: ['agent'] }), ['tools'], 'agent counts as tools');
  assert.deepEqual(on({ type: 'x', capabilities: ['embeddings'] }), ['other']);
  assert.deepEqual(on({ type: 'deepseek', capabilities: ['chat', 'tools'] }), ['chat', 'tools']);
  assert.deepEqual(on({ type: 'deepseek', capabilities: ['chat'] }, { deepseekSearch: true }), ['chat', 'web_search']);
  assert.deepEqual(on({ type: 'openai', capabilities: ['chat'] }, { deepseekSearch: true }), ['chat'], 'search is DeepSeek\'s only');
  assert.equal(C.capabilityChips({ capabilities: ['chat', 'vision', 'images', 'embeddings', 'tools', 'agent'] })
    .find((x) => x.id === 'voice').on, false, 'no connection does voice today');
  assert.deepEqual(on(null), []);
});

test('statusOf reads the stored test', { skip: dom.skip }, async () => {
  await withEnglish();
  const C = await fresh('connections.js');
  assert.equal(C.statusOf({ last_test: {} }), 'unchecked');
  assert.equal(C.statusOf({}), 'unchecked');
  assert.equal(C.statusOf({ last_test: { ok: true, models_listed: true }, models: ['m'] }), 'connected');
  assert.equal(C.statusOf({ last_test: { ok: true, models_listed: false } }), 'connected');
  assert.equal(C.statusOf({ last_test: { ok: true, models_listed: true }, models: [] }), 'problem', 'reachable but no models');
  assert.equal(C.statusOf({ last_test: { ok: false, problem: 'auth' } }), 'problem');
  assert.equal(C.statusOf({ last_test: { ok: false, problem: 'unreachable' } }), 'problem');
});

test('keyTemplates hides services that already have a key', { skip: dom.skip }, async () => {
  await withEnglish();
  const C = await fresh('connections.js');
  const ids = (o) => C.keyTemplates(TYPES, o).map((x) => x.id);
  // nothing added yet: every keyed type, DeepSeek through its own box, Civitai, "Other service" last
  assert.deepEqual(ids({}), ['openai', 'deepseek', 'minimax', 'civitai', 'openai_compatible']);
  const all = C.keyTemplates(TYPES, {});
  assert.equal(all.find((x) => x.id === 'openai_compatible').label, EN.cxn.ck_other);
  assert.equal(all.find((x) => x.id === 'openai_compatible').needsUrl, true);
  assert.equal(all.find((x) => x.id === 'openai').needsUrl, false);
  assert.deepEqual(all.find((x) => x.id === 'minimax').enables, ['chat', 'images', 'tools']);
  assert.deepEqual(all.find((x) => x.id === 'deepseek'), { id: 'deepseek', label: 'DeepSeek', docs: 'https://platform.deepseek.com/api_keys',
    needsUrl: false, enables: ['chat', 'web_search'], kind: 'deepseek', note: 'cxn.ck_ds_note', lead: 'cxn.ck_can_use' });
  // DeepSeek's box could not be read: its kind is not offered (saving must leave chat and search as they are)
  assert.ok(!ids({ deepseekReadable: false }).includes('deepseek'));
  assert.equal(all.find((x) => x.id === 'civitai').kind, 'civitai');
  assert.equal(all.find((x) => x.id === 'openai').kind, 'connection');
  assert.ok(!ids({}).includes('lmstudio'), 'a type that takes no key is not offered');
  // already there
  assert.deepEqual(ids({ added: ['openai', 'openai_compatible'], civitaiSet: true, deepseekSet: true }), ['minimax', 'openai_compatible'],
    'an OpenAI-compatible server can be added again; the rest drop out');
  // Civitai is the Owner's (the server refuses anybody else)
  assert.ok(!ids({ owner: false }).includes('civitai'));
  assert.deepEqual(C.keyTemplates([], { civitaiSet: true }), []);
});

test('metricsLine and allowsAll', { skip: dom.skip }, async () => {
  await withEnglish();
  const C = await fresh('connections.js');
  const c = { models: ['a', 'b'], last_test: { ok: true, latency_ms: 40, at: '2026-11-11T01:00:00+00:00' } };
  assert.equal(C.metricsLine(c, { when: () => '5 minutes ago' }), '40 ms · 2 models · checked 5 minutes ago');
  assert.equal(C.metricsLine({ models: ['a'], last_test: {} }), '1 model');
  assert.equal(C.metricsLine({}), '');
  assert.equal(C.allowsAll({ capabilities: ['chat', 'tools', 'images'] }, { capabilities: ['chat', 'tools'] }), true);
  assert.equal(C.allowsAll({ capabilities: ['chat'] }, { capabilities: ['chat', 'tools'] }), false);
});

// ------------------------------------------------------------------ 2. DOM

const conn = (over = {}) => ({
  id: 'mm', name: 'Home MiniMax', type: 'minimax', type_label: 'MiniMax', base_url: 'https://api.minimax.io/v1',
  credential: { kind: 'stored', has_key: true }, capabilities: ['chat', 'images', 'tools'], default_model: '',
  models: ['MiniMax-M3'], last_test: { ok: true, models_listed: true, latency_ms: 90, at: '2026-11-11T01:00:00+00:00' },
  in_use_by: [], ...over,
});

test('inUseJobs: the jobs whose cell for conn:<id> is chosen, in words', { skip: dom.skip }, async () => {
  await withEnglish();
  const C = await fresh('connections.js');
  const ov = { services: [], jobs: [
    { id: 'chat', cells: { 'conn:mm': 'chosen', 'conn:ds': 'ready' } },
    { id: 'pictures', cells: { 'conn:mm': 'chosen' } },
    { id: 'web_search', cells: { 'conn:mm': 'ready', 'search:duckduckgo': 'chosen' } },
    { id: 'agents', label: 'Agent programs', cells: { 'conn:ds': 'chosen' } },
    { id: 'new_job', cells: { 'conn:ds': 'chosen' } },
  ] };
  assert.deepEqual(C.inUseJobs(ov, 'mm'), [{ id: 'chat', label: 'Chat' }, { id: 'pictures', label: EN.cxn.job_pictures }]);
  assert.deepEqual(C.inUseJobs(ov, 'ds').map((j) => j.label), ['Agent programs', 'new job'], 'a label from the server wins; no raw underscores');
  assert.deepEqual(C.inUseJobs(ov, 'none'), []);
  assert.deepEqual(C.inUseJobs(null, 'mm'), []);
  assert.deepEqual(C.inUseJobs({ jobs: [{ id: 'chat' }] }, 'mm'), []);
});

test('cards: title, type and status pills, one metrics line, In use for from the overview event', { skip: dom.skip }, async () => {
  const win = await boot();
  const C = await fresh('connections.js');
  const list = [conn(), conn({ id: 'ds', name: 'DeepSeek', type: 'deepseek', type_label: 'DeepSeek', capabilities: ['chat', 'tools'], last_test: {} }),
    conn({ id: 'bad', name: 'Garage box', type: 'openai_compatible', type_label: 'OpenAI-compatible server',
      last_test: { ok: false, problem: 'unreachable', message: 'Connection refused', at: '2026-11-11T01:00:00+00:00' } })];
  const api = {
    connections: async () => ({ connections: list, types: TYPES, default: 'mm' }),
    deepseek: async () => ({ has_key: true, search: true }),
  };
  const page = win.document.getElementById('spane-connections');
  const host = win.document.getElementById('cxn-host');
  await C.mountConnections(host, { api, toast() {}, pane: page });
  const status = (id) => host.querySelector(`[data-connection="${id}"] .cxn-card-head .ui-badge[data-state]`);
  const mm = host.querySelector('[data-connection="mm"]');
  assert.equal(mm.querySelector('h4.set-card-title').textContent, 'Home MiniMax');
  assert.equal(status('mm').textContent, EN.cxn.status_connected);
  assert.equal(status('mm').dataset.state, 'ok');
  assert.ok(status('mm').querySelector('svg'), 'the pill has an icon, not colour alone');
  const typePills = (id) => [...host.querySelectorAll(`[data-connection="${id}"] .cxn-card-head .ui-badge:not([data-state])`)].map((x) => x.textContent);
  assert.deepEqual(typePills('mm'), [], 'the name already says MiniMax');
  assert.deepEqual(typePills('bad'), ['OpenAI-compatible server'], 'the type as a neutral pill');
  assert.match(mm.querySelector('.cxn-metrics').textContent, /^90 ms · 1 model · checked /);
  assert.equal(mm.querySelector('.cxn-status'), null, 'no second "Models available" line under a connected card');
  assert.doesNotMatch(mm.textContent, new RegExp(EN.cxn.ok_models.replace('{count}', '')));
  assert.equal(status('ds').textContent, EN.cxn.status_unchecked);
  assert.equal(status('ds').dataset.state, 'idle');
  assert.equal(status('bad').textContent, EN.cxn.status_problem);
  assert.equal(status('bad').dataset.state, 'warn');
  assert.match(host.querySelector('[data-connection="bad"] .cxn-status').textContent, /Could not reach the server · Connection refused/);
  // buttons: Test, Refresh models, Edit, Delete (danger, last); each accessible name starts with its text
  const btns = [...mm.querySelectorAll('.set-actions button')];
  assert.deepEqual(btns.map((b) => b.textContent), [EN.cxn.test, EN.cxn.refresh_one, EN.cxn.edit, EN.cxn.delete]);
  assert.ok(btns.at(-1).classList.contains('danger'));
  for (const b of btns) assert.ok(b.getAttribute('aria-label').startsWith(b.textContent), b.getAttribute('aria-label'));
  assert.equal(host.querySelectorAll('.cxn-card .btn-primary').length, 0, 'no primary on a service card');
  // no capability chips from the type: "In use for" waits for the overview
  for (const card of host.querySelectorAll('.cxn-card')) assert.equal(card.querySelector('.cxn-inuse').hidden, true);
  page.dispatchEvent(new win.CustomEvent('cxn:overview', { detail: { services: [], jobs: [
    { id: 'chat', cells: { 'conn:mm': 'chosen', 'conn:ds': 'ready' } },
    { id: 'pictures', cells: { 'conn:mm': 'chosen' } }] } }));
  const inuse = mm.querySelector('.cxn-inuse');
  assert.equal(inuse.hidden, false);
  assert.equal(inuse.firstChild.textContent, EN.cxn.in_use_for);
  assert.deepEqual([...inuse.querySelectorAll('.ui-badge')].map((x) => x.textContent), ['Chat', EN.cxn.job_pictures]);
  assert.equal(host.querySelector('[data-connection="ds"] .cxn-inuse').hidden, true, 'ready is not in use');
  // the toolbar: one primary (Add a service), the home-network tick as a checkbox on its own line
  const bar = host.querySelector('.cxn-bar');
  assert.deepEqual([...bar.querySelectorAll('.btn-primary')].map((b) => b.textContent), [EN.cxn.add]);
  assert.equal(host.querySelector('#cxn-lan').closest('label.ui-check').parentElement.classList.contains('cxn-lan'), true);
  assert.equal(host.querySelector('h3.dev-group-title').textContent, EN.cxn.title);
  // the Other keys group: a stable host after the list, with the Civitai slot
  const other = host.querySelector('[data-anchor="keys"]');
  assert.ok(other);
  assert.match(other.textContent, /Civitai/);
  assert.ok(other.querySelector('.schema-host[data-schema="connections#keys"]'));
  // a re-mount keeps one listener
  await C.mountConnections(host, { api, toast() {}, pane: page });
  page.dispatchEvent(new win.CustomEvent('cxn:overview', { detail: { jobs: [{ id: 'chat', cells: { 'conn:ds': 'chosen' } }] } }));
  assert.equal(host.querySelector('[data-connection="ds"] .cxn-inuse').textContent, `${EN.cxn.in_use_for}Chat`);
  assert.equal(host.querySelector('[data-connection="mm"] .cxn-inuse').hidden, true);
});

test('card Advanced PATCHes capabilities', { skip: dom.skip }, async () => {
  const win = await boot();
  const C = await fresh('connections.js');
  const patches = [];
  let stored = conn();
  const api = {
    connections: async () => ({ connections: [stored], types: TYPES, default: '' }),
    patchConnection: async (id, body) => { patches.push([id, body]); stored = { ...stored, ...body }; return stored; },
  };
  const host = win.document.getElementById('cxn-host');
  await C.mountConnections(host, { api, toast() {} });
  let adv = host.querySelector('[data-connection="mm"] details.set-more');
  assert.match(adv.querySelector('summary').textContent, new RegExp(EN.cxn.card_adv));
  assert.match(adv.textContent, new RegExp(EN.cxn.allow_models_note));
  assert.doesNotMatch(adv.textContent, /\bAllow\b(?! everything)/, 'the ticks are "Offer this service for", never a permission');
  const all = adv.querySelector('input[id$="-all"]');
  assert.equal(all.checked, true, 'on by default when the list covers the type');
  assert.equal(adv.querySelector('.cxn-allow-some').hidden, true);
  all.checked = false;
  all.dispatchEvent(new win.Event('change'));
  await tick();
  assert.equal(patches.length, 0, 'unticking only reveals the single ticks');
  assert.equal(adv.querySelector('.cxn-allow-some').hidden, false);
  assert.match(adv.querySelector('.cxn-allow-some').textContent, new RegExp(EN.cxn.allow_some));
  assert.equal(adv.querySelectorAll('input[type="checkbox"]:not(.ui-checkbox)').length, 0, 'every tick is the standard box');
  const pics = adv.querySelector('input[value="images"]');
  pics.checked = false;
  pics.dispatchEvent(new win.Event('change'));
  await tick(); await tick();
  assert.deepEqual(patches[0], ['mm', { capabilities: ['chat', 'tools'] }]);
  const card = host.querySelector('[data-connection="mm"]');
  assert.equal(card.querySelector('input[value="images"]').checked, false, 'the redrawn card keeps the change');
  adv = card.querySelector('details.set-more');
  assert.equal(adv.open, true, 'Advanced stays open on the redrawn card');
  // after a reload the chip stays gone and "Allow everything" reads off
  await C.mountConnections(host, { api, toast() {} });
  const again = host.querySelector('[data-connection="mm"]');
  assert.equal(again.querySelector('details.set-more input[value="images"]').checked, false);
  assert.equal(again.querySelector('details.set-more input[id$="-all"]').checked, false);
  // ticking "Allow everything" puts the type's list back
  const all2 = again.querySelector('details.set-more input[id$="-all"]');
  all2.checked = true;
  all2.dispatchEvent(new win.Event('change'));
  await tick(); await tick();
  assert.deepEqual(patches[1], ['mm', { capabilities: ['chat', 'tools', 'images'] }]);
});

test('custom key: MiniMax shows its chips, saves through the connection route, then tells the page', { skip: dom.skip }, async () => {
  const win = await boot();
  const C = await fresh('connections.js');
  const created = [];
  const patched = [];
  const list = [];
  const api = {
    connections: async () => ({ connections: list, types: TYPES, default: '' }),
    settings: async () => ({ values: { 'connections.image_civitai_key': { secret: true, set: false } } }),
    patchSettings: async (set) => { patched.push(set); return { ok: true }; },
    createConnection: async (b) => { created.push(b); list.push(conn({ id: 'minimax', name: b.name })); return { id: 'minimax' }; },
    deepseek: async () => ({ has_key: false, search: false }),
    putDeepseek: async () => ({}),
  };
  const page = win.document.getElementById('spane-connections');
  const host = win.document.getElementById('cxn-host');
  const events = [];
  page.addEventListener('cxn:changed', (e) => events.push(e.detail));
  await C.mountConnections(host, { api, toast() {}, pane: page, isProtected: true });
  assert.equal(page.classList.contains('cxn-no-civitai'), true, 'no Civitai key: its access rows are hidden');
  const ck = page.querySelector('#cxn-custom-key-host');
  const sel = ck.querySelector('select');
  assert.ok([...sel.options].some((o) => o.value === 'civitai'));
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change'));
  assert.deepEqual([...ck.querySelectorAll('.cxn-ck-chips .ui-badge')].map((x) => x.textContent), ['Chat', 'Pictures', 'Tools']);
  assert.equal(ck.querySelector('a.set-link.cxn-ck-docs').getAttribute('href'), 'https://platform.minimax.io/');
  assert.equal(ck.querySelectorAll('.btn-primary').length, 1, 'one primary: Save key');
  const urlRow = ck.querySelector('#cxn-ck-url').closest('.ui-setting');
  assert.equal(urlRow.hidden, true, 'a listed service needs no address');
  // a blank key is refused before any call
  [...ck.querySelectorAll('button')].find((b) => b.textContent === EN.cxn.ck_save).click();
  await tick();
  assert.equal(created.length, 0);
  ck.querySelector('#cxn-ck-key').value = 'mm-test-key';  // scrub-ok: a fake key
  [...ck.querySelectorAll('button')].find((b) => b.textContent === EN.cxn.ck_save).click();
  await tick(); await tick(); await tick();
  assert.equal(created.length, 1);
  assert.equal(created[0].type, 'minimax');
  assert.equal(created[0].api_key, 'mm-test-key');
  assert.equal(created[0].base_url, 'https://api.minimax.io/v1');
  assert.deepEqual(events, [{ kind: 'connection', id: 'minimax' }]);
  assert.ok(host.querySelector('[data-connection="minimax"]'), 'the list reloads');
  const ck2 = page.querySelector('#cxn-custom-key-host');
  assert.ok(![...ck2.querySelector('select').options].some((o) => o.value === 'minimax'), 'MiniMax has a key now');
  assert.match(ck2.textContent, /Key saved\. MiniMax is ready\./);
  assert.ok(!ck2.innerHTML.includes('mm-test-key'), 'the key is never drawn back');
  // Civitai goes through the settings store
  const sel2 = ck2.querySelector('select');
  sel2.value = 'civitai';
  sel2.dispatchEvent(new win.Event('change'));
  ck2.querySelector('#cxn-ck-key').value = 'civ-test-key';  // scrub-ok: a fake key
  [...ck2.querySelectorAll('button')].find((b) => b.textContent === EN.cxn.ck_save).click();
  await tick(); await tick(); await tick();
  assert.deepEqual(patched, [{ 'connections.image_civitai_key': 'civ-test-key' }]);  // scrub-ok: a fake key
  assert.equal(events.length, 2);
});

test('custom key: DeepSeek stores the key and sends chat and search back unchanged', { skip: dom.skip }, async () => {
  for (const cur of [{ chat: false, search: true }, { chat: true, search: false }]) {
    const win = await boot();
    const C = await fresh('connections.js');
    const puts = [];
    const api = {
      connections: async () => ({ connections: [], types: TYPES, default: '' }),
      deepseek: async () => ({ has_key: false, ...cur }),
      putDeepseek: async (b) => { puts.push(b); return {}; },
    };
    const page = win.document.getElementById('spane-connections');
    await C.mountConnections(win.document.getElementById('cxn-host'), { api, toast() {}, pane: page, isProtected: false });
    const ck = page.querySelector('#cxn-custom-key-host');
    const sel = ck.querySelector('select');
    assert.ok(![...sel.options].some((o) => o.value === 'civitai'), 'a second Admin is not offered the Owner\'s Civitai key');
    const note = ck.querySelector('.cxn-ck-note');
    sel.value = 'openai';
    sel.dispatchEvent(new win.Event('change'));
    assert.equal(note.hidden, true, 'the routing pointer is DeepSeek\'s only');
    sel.value = 'deepseek';
    sel.dispatchEvent(new win.Event('change'));
    assert.deepEqual([...ck.querySelectorAll('.cxn-ck-chips .ui-badge')].map((x) => x.textContent), ['Chat', 'Web search']);
    assert.equal(note.hidden, false);
    assert.match(ck.querySelector('.cxn-ck-enables').textContent, new RegExp(`^${EN.cxn.ck_can_use}`));
    assert.equal(note.textContent, EN.cxn.ck_ds_note);
    ck.querySelector('#cxn-ck-key').value = 'ds-test-key';  // scrub-ok: a fake key
    [...ck.querySelectorAll('button')].find((b) => b.textContent === EN.cxn.ck_save).click();
    await tick(); await tick(); await tick(); await tick();
    assert.deepEqual(puts, [{ api_key: 'ds-test-key', ...cur }]);  // scrub-ok: a fake key
  }
});

test('custom key: DeepSeek is not offered when its box cannot be read', { skip: dom.skip }, async () => {
  for (const deepseek of [async () => { throw new Error('403'); }, undefined]) {
    const win = await boot();
    const C = await fresh('connections.js');
    const api = {
      connections: async () => ({ connections: [], types: TYPES, default: '' }),
      putDeepseek: async () => ({}),
      ...(deepseek ? { deepseek } : {}),
    };
    const page = win.document.getElementById('spane-connections');
    await C.mountConnections(win.document.getElementById('cxn-host'), { api, toast() {}, pane: page });
    const opts = [...page.querySelector('#cxn-custom-key-host select').options].map((o) => o.value);
    assert.ok(!opts.includes('deepseek'), String(opts));
    assert.ok(opts.includes('minimax'));
  }
});

test('every list change tells the page (cxn:changed): add, edit, delete, capabilities', { skip: dom.skip }, async () => {
  const win = await boot();
  const C = await fresh('connections.js');
  let list = [conn()];
  const api = {
    connections: async () => ({ connections: list, types: TYPES, default: '' }),
    createConnection: async (b) => { list = [...list, conn({ id: 'n1', name: b.name })]; return { id: 'n1' }; },
    patchConnection: async (id, b) => { list = list.map((c) => (c.id === id ? { ...c, ...b } : c)); return list.find((c) => c.id === id); },
    deleteConnection: async (id) => { list = list.filter((c) => c.id !== id); return {}; },
  };
  const page = win.document.getElementById('spane-connections');
  const host = win.document.getElementById('cxn-host');
  const events = [];
  page.addEventListener('cxn:changed', (e) => events.push(e.detail.kind));
  await C.mountConnections(host, { api, toast() {}, pane: page, confirm: async () => true });
  const settle = async () => { for (let i = 0; i < 6; i += 1) await tick(); };
  // add
  [...host.querySelectorAll('.cxn-bar button')].find((b) => b.textContent === EN.cxn.add).click();
  host.querySelector('.cxn-form input.ui-input').value = 'Added';
  host.querySelector('.cxn-form [data-ui-save]').click();
  await settle();
  // edit
  [...host.querySelectorAll('[data-connection="mm"] button')].find((b) => b.textContent === EN.cxn.edit).click();
  host.querySelector('.cxn-form input.ui-input').value = 'Renamed';
  host.querySelector('.cxn-form [data-ui-save]').click();
  await settle();
  // capabilities
  const adv = host.querySelector('[data-connection="mm"] details.set-more');
  const all = adv.querySelector('input[id$="-all"]');
  all.checked = false; all.dispatchEvent(new win.Event('change'));
  const pics = adv.querySelector('input[value="images"]');
  pics.checked = false; pics.dispatchEvent(new win.Event('change'));
  await settle();
  // delete
  [...host.querySelectorAll('[data-connection="n1"] button')].find((b) => b.textContent === EN.cxn.delete).click();
  await settle();
  assert.deepEqual(events, ['add', 'edit', 'capabilities', 'delete']);
});

test('unticking the last "Offer this service for" box is refused on the page', { skip: dom.skip }, async () => {
  const win = await boot();
  const C = await fresh('connections.js');
  const patches = [];
  const api = {
    connections: async () => ({ connections: [conn({ capabilities: ['chat'] })], types: TYPES, default: '' }),
    patchConnection: async (id, body) => { patches.push(body); return { ...conn(), ...body }; },
  };
  const host = win.document.getElementById('cxn-host');
  await C.mountConnections(host, { api, toast() {} });
  const adv = host.querySelector('[data-connection="mm"] details.set-more');
  const chat = adv.querySelector('input[value="chat"]');
  assert.equal(chat.checked, true);
  chat.checked = false;
  chat.dispatchEvent(new win.Event('change'));
  await tick(); await tick();
  assert.deepEqual(patches, [], 'an empty list is never sent');
  assert.equal(chat.checked, true, 'the tick stays');
  const err = adv.querySelector('.ui-error');
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, EN.cxn.allow_keep_one);
});

test('Access for programs: on AI & Connections, the Owner rotates, a second Admin reads', { skip: dom.skip }, async () => {
  for (const owner of [true, false]) {
    const win = await boot();
    const C = await fresh('connections.js');
    const rotated = [];
    const trusts = [];
    const machineApi = {
      apiTokenInfo: async () => ({ has_token: true, machine_loopback_trust: false, machine_scopes: ['machine:inject'] }),
      rotateApiToken: async () => { rotated.push(1); return { api_token: 'new-machine-key' }; },  // scrub-ok: a fake key
      setMachineAccess: async (b) => { trusts.push(b); return {}; },
    };
    const api = { connections: async () => ({ connections: [], types: TYPES, default: '' }) };
    const host = win.document.getElementById('cxn-host');
    let mounted = null;
    await C.mountConnections(host, { api, toast() {}, confirm: async () => true, isProtected: owner, machineApi,
      mountSchema: (h) => { mounted = h; } });
    const g = host.querySelector('[data-anchor="machine"]');
    assert.ok(g, 'the card is there');
    assert.match(g.textContent, new RegExp(EN.cxn.machine_what.slice(0, 40).replace(/[()]/g, '\\$&')));
    assert.ok(g.querySelector('.schema-host[data-schema="connections#machine"]'));
    assert.ok(mounted && mounted.contains(g), 'mountSchema gets the built group');
    const rotate = g.querySelector('#cxn-machine-rotate');
    const trust = g.querySelector('input[type="checkbox"][role="switch"]');
    assert.equal(trust.id, 'cxn-machine-trust');
    assert.equal(g.querySelector('label[for="cxn-machine-trust"]').textContent, EN.people.machine_trust);
    assert.equal(rotate.disabled, !owner);
    assert.equal(trust.disabled, !owner);
    const badges = [...g.querySelectorAll('.ui-setting__label .ui-badge')];
    if (!owner) {
      assert.equal(badges.length, 2, 'the key button and the trust switch each say why');
      for (const b of badges) { assert.equal(b.textContent, EN.settings.owner_only_badge); assert.equal(b.title, EN.agents.only_owner); }
    } else {
      assert.equal(badges.length, 0);
      rotate.click();
      await tick(); await tick();
      assert.equal(rotated.length, 1);
      assert.equal(g.querySelector('.people-key-input').value, 'new-machine-key');
      assert.equal(g.querySelectorAll('.btn-primary').length, 1, 'Copy is the one primary');
      trust.checked = true;
      trust.dispatchEvent(new win.Event('change'));
      await tick();
      assert.deepEqual(trusts, [{ machineLoopbackTrust: true }]);
    }
  }
});

test('Access for programs: scopes are words, the raw id only in a title', { skip: dom.skip }, async () => {
  const win = await boot();
  const M = await fresh('machine-access.js');
  const src = read('../../backend/app/contracts/permissions.py');
  const block = src.slice(src.indexOf('class MachineScope'), src.indexOf('\n\n\n', src.indexOf('class MachineScope')));
  const names = [...block.matchAll(/= "machine:(\w+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 19);
  assert.deepEqual([...M.SCOPE_NAMES].sort(), [...names].sort(), 'one locale key per MachineScope');
  for (const n of names) {
    assert.ok(EN.cxn[`scope_${n}`], `cxn.scope_${n}`);
    assert.equal(M.scopeLabel(`machine:${n}`), EN.cxn[`scope_${n}`]);
    assert.equal(M.scopeLabel(n), EN.cxn[`scope_${n}`]);
  }
  assert.equal(M.scopeLabel('machine:something_new'), 'machine:something_new', 'an unknown scope falls back to its id');
  const g = await M.machineAccessGroup({ api: { apiTokenInfo: async () => ({ has_token: false, machine_scopes: ['machine:inject', 'machine:image_jobs', 'machine:health'] }) },
    isProtected: false });
  win.document.body.append(g);
  const pills = [...g.querySelectorAll('.cxn-scopes .ui-badge')];
  assert.deepEqual(pills.map((p) => p.textContent), [EN.cxn.scope_inject, EN.cxn.scope_image_jobs, EN.cxn.scope_health]);
  assert.deepEqual(pills.map((p) => p.title), ['machine:inject', 'machine:image_jobs', 'machine:health']);
  assert.doesNotMatch(g.textContent, /machine:/, 'no raw scope id is visible');
  assert.equal(g.querySelector('.cxn-scopes .ui-setting__label, .cxn-scopes-row .ui-setting__label').textContent, EN.people.machine_scopes);
});
