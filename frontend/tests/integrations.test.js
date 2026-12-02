// js/integrations.js: the one-key checklist ("Use one service for everything"), the DeepSeek
// box, and the Pictures form card with the Owner's image server tick list. The catalog cards
// and the spending rows moved to js/cxn-overview.js (tests/cxn-overview.test.js).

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
const LLM = readFileSync(join(STATIC, 'js', 'llm.js'), 'utf8');
const PLUGINS = readFileSync(join(STATIC, 'js', 'plugins.js'), 'utf8');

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
    return {
      ok: status >= 200 && status < 300, status, statusText: String(status),
      headers: new win.Headers(), json: async () => body,
    };
  };
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  const mod = await import(`../static/js/integrations.js?t=${Math.random()}`);
  return { mod, win };
}

test('AI & Connections has hosts for the one-key box and image generation', () => {
  const ai = HTML.slice(HTML.indexOf('id="spane-connections"'), HTML.indexOf('id="spane-people"'));
  assert.match(ai, /id="llm-quick-host"/);
  assert.match(ai, /id="llm-image-host"/);
  assert.match(LLM, /mountQuickSetup\(\$\('llm-quick-host'\)/);
  assert.match(LLM, /mountImageSection\(\$\('llm-image-host'\)/);
  assert.match(ai, /id="llm-deepseek-host"/);
  assert.match(LLM, /mountDeepSeekSection\(\$\('llm-deepseek-host'\)/);
  assert.doesNotMatch(PLUGINS, /catalogGroup/);   // Discover moved to AI & Connections
});

test('every integrations.* key the module uses exists in en.json', () => {
  const src = readFileSync(join(STATIC, 'js', 'integrations.js'), 'utf8');
  for (const m of src.matchAll(/'integrations\.([a-z_]+)'/g)) {
    assert.ok(EN.integrations[m[1]], m[1]);
  }
});

test('the checklist marks each capability', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const ul = document.createElement('ul');
  mod.renderChecklist(ul, [
    { id: 'chat', label: 'Chat', status: 'ok', detail: 'Atlas on MiniMax-M3' },
    { id: 'embeddings', label: 'Knowledge search', status: 'absent', detail: 'not offered' },
    { id: 'images', label: 'Image generation', status: 'failed', detail: 'HTTP 403' },
  ]);
  // ok / failed are ThemeForge sprite icons now (check, x); absent stays a dash.
  const marks = [...ul.querySelectorAll('.qs-mark')];
  assert.deepEqual(marks.map((n) => n.textContent), ['', '—', '']);
  assert.ok(marks[0].querySelector('use[href$="#check"]'));
  assert.ok(marks[2].querySelector('use[href$="#x"]'));
  assert.equal(ul.querySelector('[data-cap="images"]').dataset.status, 'failed');
});

test('image status line says where pictures come from', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const presets = [{ id: 'minimax', label: 'MiniMax', model: 'image-01' }];
  assert.match(mod.imageStatusText({ presets, image_server: false,
    config: { provider: 'minimax', key_source: 'shared' } }), /MiniMax \(image-01\).*shared/);
  assert.match(mod.imageStatusText({ presets, image_server: true, config: { provider: '' } }), /image server/);
  assert.match(mod.imageStatusText({ presets, image_server: false, config: { provider: '' } }), /off/);
});

test('one-key setup posts the key once and paints the checklist', { skip: dom.skip }, async () => {
  const { mod } = await setup({
    'GET /api/llm/quicksetup': () => [200, { plans: [{ id: 'minimax', label: 'MiniMax', chat_model: 'MiniMax-M3', images: true, embeddings: false, docs: '' }] }],
    'POST /api/llm/quicksetup': () => [200, { rows: [{ id: 'chat', label: 'Chat', status: 'ok', detail: '' }], bot: null }],
  });
  const host = document.createElement('div');
  document.body.append(host);
  await mod.mountQuickSetup(host);
  host.querySelector('#qs-key').value = 'k-123';
  host.querySelector('#qs-go').click();
  await new Promise((r) => setTimeout(r, 20));
  const post = fetched.find((f) => f.key === 'POST /api/llm/quicksetup');
  assert.deepEqual(post.body, { provider: 'minimax', api_key: 'k-123' });
  assert.equal(host.querySelector('#qs-key').value, '', 'the key is cleared after sending');
  assert.equal(host.querySelectorAll('.qs-row').length, 1);
  // "Use one service for everything": a drop-down with one form card and one primary button
  const box = host.querySelector('details#qs-box');
  assert.ok(box.classList.contains('settings-sub') && box.open);
  assert.equal(box.querySelector('summary > span').textContent, 'Use one service for everything');
  assert.ok(box.querySelector('#qs-provider').classList.contains('ui-select'));
  assert.equal(box.querySelectorAll('.ui-settings .btn-primary').length, 1);
  assert.equal(host.querySelector('#qs-result').dataset.state, 'ok');
});

test('the checklist survives the AI tab re-mounting after a connect', { skip: dom.skip }, async () => {
  const { mod } = await setup({
    'GET /api/llm/quicksetup': () => [200, { plans: [{ id: 'minimax', label: 'MiniMax', chat_model: 'MiniMax-M3', images: true, embeddings: false, docs: '' }] }],
    'POST /api/llm/quicksetup': () => [200, { rows: [
      { id: 'chat', label: 'Chat', status: 'ok', detail: '' },
      { id: 'images', label: 'Image generation', status: 'ok', detail: '' }], bot: null }],
  });
  const host = document.createElement('div');
  document.body.append(host);
  await mod.mountQuickSetup(host);
  host.querySelector('#qs-key').value = 'k';
  host.querySelector('#qs-go').click();
  await new Promise((r) => setTimeout(r, 20));
  await mod.mountQuickSetup(host);                 // what a roster push does
  assert.equal(host.querySelectorAll('.qs-row').length, 2);
  assert.match(host.querySelector('#qs-result').textContent, /Atlas is ready/);
});

test('image form: model datalist follows the provider, shows its source, Refresh only for managers', { skip: dom.skip }, async () => {
  const presets = [{ id: 'minimax', label: 'MiniMax', model: 'image-01', base_url: 'https://api.minimax.io/v1' },
    { id: 'xai', label: 'xAI', model: 'grok-imagine-image', base_url: 'https://api.x.ai/v1' }];
  const catalog = {
    minimax: { models: ['MiniMax-H3-Image', 'image-01'], names: { 'MiniMax-H3-Image': 'MiniMax H3 Image (newest)' }, source: 'documented', checked_at: '2026-11-11', note: 'No image list from the API.' },
    xai: { models: ['grok-imagine-image'], names: {}, source: 'endpoint', checked_at: '2026-11-11T01:00:00+00:00', note: '' },
  };
  let refreshed = 0;
  let nextBody = { connections: {}, image: { minimax: { source: 'documented', error: null } } };
  const get = (can) => () => [200, { config: { provider: 'minimax' }, presets, catalog, can_refresh_models: can, image_server: false, enabled: true, flag_off: false, status: {} }];
  const { mod } = await setup({
    'GET /api/llm/image': get(true),
    'POST /api/connections/models/refresh?scope=image': () => { refreshed += 1; return [200, nextBody]; },
  });
  const host = document.createElement('div');
  document.body.append(host);
  await mod.mountImageSection(host, {});
  const opts = () => [...host.querySelectorAll('#img-model-list option')].map((o) => o.value);
  assert.deepEqual(opts(), ['MiniMax-H3-Image', 'image-01']);
  assert.equal(host.querySelector('#img-model').getAttribute('list'), 'img-model-list');
  assert.match(host.querySelector('#img-model-note').textContent, /from the provider's docs, checked .*No image list/);
  const sel = host.querySelector('#img-provider');
  sel.value = 'xai';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.deepEqual(opts(), ['grok-imagine-image']);
  assert.match(host.querySelector('#img-model-note').textContent, /from the provider's list, updated/);
  const btn = host.querySelector('#img-models-refresh');
  assert.equal(btn.hidden, false);
  btn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(refreshed, 1);
  assert.match(host.querySelector('#img-result').textContent, /^Model list updated for 1 image provider\.$/);
  assert.equal(host.querySelector('#img-result').dataset.state, 'ok');
  // inside the cooldown: not green, and not "updated"
  nextBody = { connections: {}, image: { minimax: { source: 'documented', error: null, cached: true } } };
  btn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.match(host.querySelector('#img-result').textContent, /Just refreshed/);
  assert.equal(host.querySelector('#img-result').dataset.state, undefined);
  // a failed provider shows its own error in red
  nextBody = { connections: {}, image: { minimax: { source: 'documented', error: 'The key was not accepted' }, xai: { source: 'documented', error: 'needs a key' } } };
  btn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(host.querySelector('#img-result').textContent, 'needs a key');   // the selected provider's own error
  assert.equal(host.querySelector('#img-result').dataset.state, 'bad');
  // a viewer who cannot manage connections never sees the button
  const { mod: mod2 } = await setup({ 'GET /api/llm/image': get(false) });
  const host2 = document.createElement('div');
  document.body.append(host2);
  await mod2.mountImageSection(host2, {});
  assert.equal(host2.querySelector('#img-models-refresh').hidden, true);
});

test('imageModelsNote uses the static docs date and never reads "checked not yet"', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const docs = { models: ['a'], source: 'documented', checked: '2026-11-11', checked_at: null, note: '' };
  assert.equal(mod.imageModelsNote(docs), "Models from the provider's docs, checked 2026-11-11.");
  assert.equal(mod.imageModelsNote({ ...docs, checked: '' }), "Models from the provider's docs.");
  assert.doesNotMatch(mod.imageModelsNote({ ...docs, checked: '' }), /not yet/);
  assert.match(mod.imageModelsNote({ ...docs, source: 'mixed', checked_at: '2026-11-12T01:00:00+00:00' }), /from the provider's list, updated/);
});

test('every new model-refresh key exists in all 8 locales', () => {
  for (const l of ['en', 'ja', 'zh', 'de', 'es', 'fr', 'pt', 'ar']) {
    const d = JSON.parse(readFileSync(join(STATIC, 'locales', `${l}.json`), 'utf8'));
    for (const k of ['refresh_all', 'refresh_one', 'refresh_one_aria', 'refreshing', 'refreshed_all', 'refresh_cached', 'refresh_nothing', 'models_list', 'models_docs', 'models_never', 'models_error']) assert.ok(d.cxn[k], `${l} cxn.${k}`);
    for (const k of ['img_models_refresh', 'img_models_refreshing', 'img_models_done', 'img_models_cached', 'img_models_list', 'img_models_docs', 'img_models_docs_nodate', 'img_models_never']) assert.ok(d.integrations[k], `${l} integrations.${k}`);
  }
});

test('the image form: the model options carry text; one Save; the image server ticks save one by one on the Owner\'s page', { skip: dom.skip }, async () => {
  const presets = [{ id: 'minimax', label: 'MiniMax', model: 'image-01', base_url: 'https://api.minimax.io/v1' }];
  const catalog = { minimax: { models: ['MiniMax-H3-Image', 'image-01'], names: { 'MiniMax-H3-Image': 'MiniMax H3 Image (newest)' }, source: 'documented', checked_at: '2026-11-11', note: '' } };
  const image = () => [200, { config: { provider: 'minimax' }, presets, catalog, can_refresh_models: false, image_server: false, enabled: true, flag_off: false, status: {} }];
  const people = { enabled: true, profiles: [{ id: 'p1', name: 'Juniper', role: 'admin', checked: false },
    { id: 'p2', name: 'Marlow', role: 'user', checked: true }] };
  const { mod } = await setup({
    'GET /api/llm/image': image,
    'GET /api/apps/imagestudio/server-access': () => [200, people],
    'PATCH /api/settings': () => [200, { ok: true }],
  });
  const host = document.createElement('div');
  document.body.append(host);
  await mod.mountImageSection(host, { isProtected: true });
  const opt = host.querySelector('#img-model-list option');
  assert.equal(opt.value, 'MiniMax-H3-Image');
  assert.equal(opt.textContent, 'MiniMax H3 Image (newest)');
  // one form card, one primary; selects and fields are the standard ones
  const form = host.querySelector('#img-section > .ui-settings');
  assert.equal(form.querySelectorAll('.btn-primary').length, 1);
  assert.equal(host.querySelectorAll('.btn-primary').length, 1, 'no second Save anywhere in the section');
  assert.ok(host.querySelector('#img-provider').classList.contains('ui-select'));
  assert.ok(host.querySelector('#img-section .set-link'), 'the docs link is a link');
  assert.match(host.querySelector('#img-section .dev-group-hint').textContent, /only when you choose it/);
  const box = host.querySelector('#img-server-access');
  assert.equal(box.hidden, false);
  assert.equal(box.querySelector('ul'), null, 'a tick list, not a bulleted list');
  const ticks = [...box.querySelectorAll('label.ui-check > input.ui-checkbox')];
  assert.deepEqual(ticks.map((c) => c.checked), [false, true]);
  assert.equal(box.querySelector('button'), null, 'no Save button: each tick saves itself');
  ticks[0].click();
  await new Promise((r) => setTimeout(r, 20));
  const patch = fetched.find((f) => f.key === 'PATCH /api/settings');
  assert.deepEqual(patch.body, { set: { 'connections.image_access.server_profiles': ['p1', 'p2'] } });
  assert.ok(ticks[0].closest('label').classList.contains('settings-flash'));
});

test('a refused tick goes back and says why; a page that is not the Owner\'s never asks for the list', { skip: dom.skip }, async () => {
  const image = () => [200, { config: { provider: 'minimax' }, presets: [], catalog: {}, can_refresh_models: false, image_server: false, enabled: true, flag_off: false, status: {} }];
  const { mod } = await setup({
    'GET /api/llm/image': image,
    'GET /api/apps/imagestudio/server-access': () => [200, { enabled: true, profiles: [{ id: 'p1', name: 'Juniper', role: 'admin', checked: false }] }],
    'PATCH /api/settings': () => [403, { detail: 'Only the Owner decides who may use the image server.' }],
  });
  const host = document.createElement('div');
  document.body.append(host);
  await mod.mountImageSection(host, { isProtected: true });
  const box = host.querySelector('#img-server-access');
  const tick = box.querySelector('input.ui-checkbox');
  tick.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tick.checked, false, 'the tick goes back');
  assert.match(box.querySelector('.ui-error').textContent, /Only the Owner/);
  for (const deps of [{}, { isProtected: false }]) {
    const { mod: mod2 } = await setup({
      'GET /api/llm/image': image,
      'GET /api/apps/imagestudio/server-access': () => [403, { detail: 'no' }],
    });
    const host2 = document.createElement('div');
    document.body.append(host2);
    await mod2.mountImageSection(host2, deps);
    assert.equal(host2.querySelector('#img-server-access').hidden, true);
    assert.ok(!fetched.some((f) => f.key.includes('/server-access')), 'a second Admin fires no refused request');
  }
});


test('the DeepSeek box: a form card with one Save, key last four only, no search tick (the search choice is sent back unchanged)', { skip: dom.skip }, async () => {
  let state = { has_key: false, key_hint: '', key_source: 'none', chat: false, chat_bot: 'Atlas',
    chat_model: 'deepseek-v4-flash', search: true, docs: 'https://platform.deepseek.com/api_keys' };
  const { mod } = await setup({
    'GET /api/deepseek': () => [200, state],
    'POST /api/deepseek/test': () => [200, { ok: false, problem: 'no_balance', message: 'no balance to spend' }],
    'PUT /api/deepseek': () => {
      state = { ...state, has_key: true, key_hint: 'abcd', key_source: 'secret', chat: true };
      return [200, { ...state, test: { ok: true }, note: '' }];
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const opened = [];
  await mod.mountDeepSeekSection(host, { open: true, openTab: (x) => opened.push(x) });
  const box = host.querySelector('details#ds-box');
  assert.ok(box.classList.contains('settings-sub') && box.open);
  assert.equal(box.querySelectorAll('.btn-primary').length, 1);
  assert.equal(host.querySelector('#ds-search'), null, 'no search tick');
  assert.ok(host.querySelector('label.ui-check > input#ds-chat.ui-checkbox'));
  assert.match(host.querySelector('#ds-status').textContent, /No DeepSeek key yet/);
  // Nothing pasted and nothing saved: no request goes out.
  host.querySelector('#ds-save').click();
  assert.ok(!fetched.some((f) => f.key === 'PUT /api/deepseek'));
  host.querySelector('#ds-key').value = 'sk-new-key-0123abcd';
  host.querySelector('#ds-test').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(host.querySelector('#ds-result').textContent, /no balance/);
  host.querySelector('#ds-chat').checked = true;
  host.querySelector('#ds-save').click();
  await new Promise((r) => setTimeout(r, 0));
  const put = fetched.find((f) => f.key === 'PUT /api/deepseek');
  assert.deepEqual(put.body, { chat: true, search: true, api_key: 'sk-new-key-0123abcd' });  // scrub-ok: fake test key
  assert.equal(host.querySelector('#ds-key').value, '');          // the key leaves the form
  const line = host.querySelector('#ds-status').textContent;
  assert.match(line, /ends in abcd/);
  assert.match(line, /web search/);
  assert.ok(!host.textContent.includes('sk-new-key'));
  assert.match(mod.deepseekStatusText({ has_key: true, key_hint: 'wxyz', chat: true, chat_bot: 'Atlas',
    chat_model: 'deepseek-v4-flash', search: false }), /chat \(Atlas on deepseek-v4-flash\)/);
  // "Choose the web search engine" goes to the matrix row (here: no matrix, so the section)
  host.querySelector('#ds-search-go').click();
  assert.deepEqual(opened, ['connections#setup']);
});
