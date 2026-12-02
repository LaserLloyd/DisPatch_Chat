// js/cxn-overview.js: the "What is set up" matrix, the Web search section, the permissions
// grid, spending as rows and the Discover catalog cards.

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
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function setup(routes = {}) {
  const { JSDOM } = jsdom;
  const win = new JSDOM(HTML, { url: 'http://127.0.0.1:8765/' }).window;
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  for (const k of ['window', 'document', 'location', 'navigator', 'localStorage', 'Node', 'HTMLElement']) {
    put(k, k === 'window' ? win : win[k]);
  }
  win.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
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
  return { mod, win, pane: win.document.getElementById('spane-connections') };
}

// ---- Overview documents shaped like GET /api/setup/overview (test data only) ----------------

const opt = (value, label, why) => (why ? { value, label, disabled: true, why } : { value, label });
const SEARCH_OPTS = [opt('duckduckgo', 'DuckDuckGo'), opt('deepseek', 'DeepSeek', 'needs_key'),
  opt('searxng', 'SearXNG', 'needs_setup'), opt('brave', 'Brave Search', 'needs_key'),
  opt('tavily', 'Tavily', 'needs_key')];
const POOL_OPTS = [opt('auto', 'Automatic'), opt('tool', 'The picture tool', 'needs_setup'),
  opt('server', 'The image server', 'needs_setup'), opt('minimax', 'MiniMax', 'needs_key'),
  opt('openai', 'OpenAI', 'needs_key'), opt('xai', 'xAI Grok', 'needs_key'),
  opt('custom', 'Custom picture service', 'needs_setup')];
const svc = (id, kind, name, status) => ({ id, kind, name, status, target: {
  connection: 'connections#list', image: 'connections#images', search: 'connections#search', voice: 'voice',
  agent: 'connections#agents', builtin: 'plugins#lookups' }[kind] });
const PICS = { 'image:minimax': 'needs_key', 'image:openai': 'needs_key', 'image:xai': 'needs_key', 'image:custom': 'needs_setup' };
const SEARCH_CELLS = { 'search:duckduckgo': 'chosen', 'search:deepseek': 'needs_key', 'search:searxng': 'needs_setup',
  'search:brave': 'needs_key', 'search:tavily': 'needs_key' };
const OTHER_SERVICES = [
  svc('image:minimax', 'image', 'MiniMax', 'needs_key'), svc('image:openai', 'image', 'OpenAI', 'needs_key'),
  svc('image:xai', 'image', 'xAI Grok', 'needs_key'), svc('image:custom', 'image', 'Custom picture service', 'needs_setup'),
  svc('image:tool', 'image', 'Picture tool', 'needs_setup'),
  svc('search:duckduckgo', 'search', 'DuckDuckGo', 'ready'), svc('search:deepseek', 'search', 'DeepSeek', 'needs_key'),
  svc('search:searxng', 'search', 'SearXNG', 'needs_setup'), svc('search:brave', 'search', 'Brave Search', 'needs_key'),
  svc('search:tavily', 'search', 'Tavily', 'needs_key'), svc('voice:addon', 'voice', 'Voice add-on', 'needs_setup'),
  svc('builtin:lookups', 'builtin', 'Built in', 'working')];

function overview({ conns = [], chat = null } = {}) {
  const chatCells = Object.fromEntries(conns.map((c) => [`conn:${c.id}`, 'ready']));
  if (chat) chatCells[`conn:${chat.id}`] = chat.state === 'problem' ? 'problem' : 'chosen';
  return {
    services: [...conns.map((c) => svc(`conn:${c.id}`, 'connection', c.name, c.status || 'unchecked')), ...OTHER_SERVICES],
    jobs: [
      { id: 'chat', chosen: chat ? `conn:${chat.id}` : null, state: chat ? chat.state : 'off',
        reason: chat ? (chat.reason || '') : 'No chat service is set up yet.', reason_code: chat ? '' : 'no_chat_service',
        change: { kind: 'setting', key: 'connections.default', options: [opt('', 'None'), ...conns.map((c) => opt(c.id, c.name))] },
        cells: chatCells },
      { id: 'pictures', chosen: null, state: 'off', reason: 'No picture service is set up yet.',
        change: { kind: 'link', target: 'connections#images' }, cells: { ...PICS } },
      { id: 'pool_pictures', chosen: null, state: 'off', reason: 'Choose a picture service to fill reaction and avatar pictures.',
        change: { kind: 'setting', key: 'connections.image_pool_source', options: POOL_OPTS },
        cells: { 'image:tool': 'needs_setup', ...PICS } },
      { id: 'web_search', chosen: 'search:duckduckgo', state: 'working', reason: '',
        change: { kind: 'setting', key: 'tools.web_search_provider', options: SEARCH_OPTS }, cells: { ...SEARCH_CELLS } },
      { id: 'voice', chosen: null, state: 'off', reason: 'The voice add-on is not installed.',
        change: { kind: 'link', target: 'voice' }, cells: { 'voice:addon': 'needs_setup' } },
      { id: 'knowledge', chosen: null, state: 'off', reason: 'No bot uses knowledge search yet.',
        change: { kind: 'link', target: 'connections#quick-setup' }, cells: {} },
      { id: 'agents', chosen: null, state: 'off', reason: 'No agent program is set up.',
        change: { kind: 'link', target: 'connections#agents' }, cells: {} },
      { id: 'lookups', chosen: 'builtin:lookups', state: 'working', reason: '',
        change: { kind: 'link', target: 'plugins#lookups' }, cells: { 'builtin:lookups': 'chosen' } },
    ],
  };
}

const BASE = {
  'GET /api/settings?group=connections': () => [200, { values: { 'connections.image_pool_source': { value: 'auto' } } }],
  'GET /api/people': () => [403, { detail: 'no' }],
  'GET /api/plugins/catalog': () => [200, { entries: [] }],
  'GET /api/image-spend': () => [403, { detail: 'no' }],
  'GET /api/search/providers': () => [501, { detail: 'Not built yet.' }],
};

const PEOPLE = {
  role_permissions: { admin: ['use_chat', 'use_images', 'dispatch_agents'], user: ['use_chat', 'use_images'], basic: ['use_chat'] },
  role_grantable: { admin: [], user: ['dispatch_agents'], basic: ['use_images', 'voice_lab'] },
  role_never: { admin: [], user: ['use_tools'], basic: ['choose_backend'] },
};

// ---- pure helpers ------------------------------------------------------------------------------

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

test('spendSummary and spendRows: limits, each counter in its own unit, each profile by name', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  assert.equal(mod.spendSummary({}), 'none');
  assert.deepEqual(mod.spendSummary({
    'connections.image_spend.profile_usd_per_day': { value: 5 },
    'connections.image_spend.install_usd_per_day': { value: 10 } }),
  [{ unit: 'usd', profile: 5, install: 10 }]);
  const rows = mod.spendRows({
    install: [{ unit: 'usd', used: 1.5, cap: 10 }, { unit: 'buzz', used: 0, cap: 10000 }],
    profiles: [{ name: 'Juniper', lines: [{ unit: 'pictures:openai', used: 12, cap: 0 }, { unit: 'usd', used: 0.04, cap: 5 }] }],
  });
  assert.deepEqual(rows, [
    { who: 'Everyone', text: 'MiniMax pictures: $1.50 of $10.00' },
    { who: 'Juniper', text: 'OpenAI pictures: 12 pictures of no limit' },
    { who: 'Juniper', text: 'MiniMax pictures: $0.04 of $5.00' },
  ]);
  assert.deepEqual(mod.spendRows(null), []);
});

test('shownMark and currentValue', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  assert.equal(mod.shownMark({ state: 'unchecked' }, 'chosen'), 'unchecked');
  assert.equal(mod.shownMark({ state: 'working' }, 'chosen'), 'chosen');
  assert.equal(mod.shownMark({ state: 'unchecked' }, 'ready'), 'ready');
  const JOB = { 'connections.default': 'chat', 'tools.web_search_provider': 'web_search', 'connections.image_pool_source': 'pool_pictures' };
  const job = (key, chosen) => ({ id: JOB[key], chosen, change: { kind: 'setting', key } });
  assert.equal(mod.currentValue(job('connections.default', 'conn:c1')), 'c1');
  assert.equal(mod.currentValue(job('connections.default', null)), '');
  assert.equal(mod.currentValue(job('tools.web_search_provider', 'search:brave')), 'brave');
  assert.equal(mod.currentValue(job('tools.web_search_provider', 'conn:deepseek')), 'deepseek');
  assert.equal(mod.currentValue(job('connections.image_pool_source', 'image:tool'),
    { 'connections.image_pool_source': 'auto' }), 'auto', 'auto resolves to a service; the setting says auto');
});

// ---- the matrix ----------------------------------------------------------------------------------

test('empty install: every job row says what is missing and offers one way forward; Discover is open', { skip: dom.skip }, async () => {
  const { mod, win, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, overview()] });
  const seen = [];
  pane.addEventListener('cxn:overview', (e) => seen.push(e.detail));
  await mod.mountCxnOverview(pane, { openTab: () => {} });
  const wrap = pane.querySelector('#cxn-setup-host .cxn-mx-wide > .ui-table-wrap');
  assert.equal(wrap.dataset.narrow, 'cards');
  assert.equal(wrap.getAttribute('tabindex'), '0');
  assert.equal(wrap.getAttribute('role'), 'region');
  assert.ok(wrap.getAttribute('aria-label'));
  const table = wrap.querySelector('table.set-matrix');
  assert.deepEqual([...table.querySelectorAll('thead th')].map((th) => th.textContent), ['Job', 'Using now', 'Other']);
  const rows = [...table.querySelectorAll('tbody tr')];
  assert.equal(rows.length, 8);
  for (const r of rows) {
    const now = r.querySelector('td.set-matrix-now');
    if (r.dataset.state === 'off') {
      assert.equal(now.querySelector('.ui-badge').textContent, 'Not set up', r.dataset.job);
      assert.ok(now.querySelector('.cxn-mx-reason').textContent, `${r.dataset.job}: says what is missing`);
    }
    assert.ok(now.querySelector('select.ui-select, button'), `${r.dataset.job}: one way forward`);
    for (const td of r.querySelectorAll('td')) assert.ok(td.dataset.label, 'every cell names its column for the 400 px cards');
  }
  // chat has nothing to choose from: a way to set one up
  const chat = table.querySelector('tr[data-job="chat"]');
  assert.equal(chat.querySelector('button').textContent, 'Set up a service');
  // marks: a button with a hidden word naming the service; the legend says every word
  const mark = table.querySelector('tr[data-job="pictures"] button.set-mark[data-service="image:openai"]');
  assert.equal(mark.dataset.mark, 'needs_key');
  assert.equal(mark.querySelector('.sr-only').textContent, 'OpenAI: Needs a key');
  const legend = pane.querySelector('#cxn-mx-legend').textContent;
  for (const k of ['mk_chosen', 'mk_unchecked', 'mk_problem', 'mk_ready', 'mk_needs_key', 'mk_needs_setup', 'mk_blank']) {
    assert.ok(legend.includes(EN.cxnx[k]), k);
  }
  assert.equal(pane.querySelector('#cxn-discover').open, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].jobs.length, 8);
  // the pool chooser shows "auto" from the setting, not-ready services disabled
  const pool = pane.querySelector('#cxn-mx-pool_pictures');
  assert.equal(pool.value, 'auto');
  assert.ok([...pool.options].filter((o) => o.value !== 'auto').every((o) => o.disabled));
  assert.equal(pool.querySelector('option[value="openai"]').textContent, 'OpenAI (needs a key)');
  assert.equal(pool.querySelector('option[value="custom"]').textContent, 'Custom picture service (needs setting up)');
  // a coded reason reads in the page's language; an uncoded one (here: none) is shown as sent
  assert.equal(chat.querySelector('.cxn-mx-reason').textContent, EN.cxnx.reason_no_chat_service);
  assert.equal(win.document.querySelectorAll('#cxn-routing-host').length, 0, 'the old routing table is gone');
});

test('one service added: Chat in use, not checked; after its test, working; a broken default, a problem with the reason', { skip: dom.skip }, async () => {
  let doc = overview({ conns: [{ id: 'c1', name: 'Juniper' }], chat: { id: 'c1', state: 'unchecked' } });
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, doc] });
  await mod.mountCxnOverview(pane, {});
  const head = () => [...pane.querySelectorAll('#cxn-matrix thead th')].map((th) => th.textContent);
  assert.deepEqual(head(), ['Job', 'Using now', 'Juniper', 'Other'], 'one column per connection');
  const chatRow = () => pane.querySelector('#cxn-matrix tr[data-job="chat"]');
  assert.equal(chatRow().querySelector('.ui-badge').textContent, 'In use, not checked');
  // the chooser names the service: pill and chooser on one line, no second bold name
  assert.equal(chatRow().querySelector('.cxn-mx-service'), null);
  const line = chatRow().querySelector('.cxn-mx-line');
  assert.deepEqual([...line.children].map((n) => n.tagName), ['SPAN', 'SELECT']);
  assert.equal(line.querySelector('select').selectedOptions[0].textContent, 'Juniper');
  assert.equal(chatRow().querySelector('button.set-mark').dataset.mark, 'unchecked');
  assert.equal(pane.querySelector('#cxn-discover').open, false);
  doc = overview({ conns: [{ id: 'c1', name: 'Juniper', status: 'working' }], chat: { id: 'c1', state: 'working' } });
  pane.dispatchEvent(new window.CustomEvent('cxn:changed', { detail: { kind: 'test', id: 'c1' } }));
  await wait();
  assert.equal(chatRow().querySelector('.ui-badge').textContent, 'Working');
  assert.equal(chatRow().querySelector('button.set-mark').dataset.mark, 'chosen');
  doc = overview({ conns: [{ id: 'c1', name: 'Juniper', status: 'problem' }],
    chat: { id: 'c1', state: 'problem', reason: 'Nothing answered at that address.' } });
  pane.dispatchEvent(new window.CustomEvent('cxn:changed', { detail: { kind: 'test', id: 'c1' } }));
  await wait();
  assert.equal(chatRow().querySelector('.ui-badge').textContent, 'Has a problem');
  assert.equal(chatRow().querySelector('.cxn-mx-reason').textContent, 'Nothing answered at that address.');
  assert.equal(chatRow().querySelector('button.set-mark').dataset.mark, 'problem');
});

test('a chooser saves its own key through PATCH /api/settings and reloads; a refusal goes back and says why', { skip: dom.skip }, async () => {
  const conns = [{ id: 'c1', name: 'Juniper' }, { id: 'c3', name: 'Marlow' }];
  let refuse = false;
  const { mod, pane } = await setup({ ...BASE,
    'GET /api/setup/overview': () => [200, overview({ conns, chat: { id: 'c1', state: 'unchecked' } })],
    'PATCH /api/settings': () => (refuse ? [403, { detail: 'Only an Admin can change this.' }] : [200, {}]) });
  await mod.mountCxnOverview(pane, {});
  const sel = pane.querySelector('#cxn-mx-chat');
  assert.deepEqual([...sel.options].map((o) => o.value), ['', 'c1', 'c3']);
  assert.equal(sel.value, 'c1');
  const before = fetched.filter((f) => f.key === 'GET /api/setup/overview').length;
  const seen = [];
  pane.addEventListener('cxn:overview', (e) => seen.push(e.detail));   // the service cards' "In use for"
  sel.value = 'c3';
  sel.dispatchEvent(new window.Event('change'));
  await wait();
  assert.deepEqual(fetched.find((f) => f.key === 'PATCH /api/settings').body, { set: { 'connections.default': 'c3' } });
  assert.equal(fetched.filter((f) => f.key === 'GET /api/setup/overview').length, before + 1, 'the overview reloads');
  assert.equal(seen.length, 1, 'a chooser change hands the new overview to the service cards');
  const search = pane.querySelector('#cxn-mx-web_search');
  assert.equal(search.value, 'duckduckgo');
  assert.ok(search.querySelector('option[value="brave"]').disabled);
  refuse = true;
  const pool = pane.querySelector('#cxn-mx-pool_pictures');
  pool.querySelector('option[value="tool"]').disabled = false;
  pool.value = 'tool';
  pool.dispatchEvent(new window.Event('change'));
  await wait();
  assert.deepEqual(fetched.filter((f) => f.key === 'PATCH /api/settings').at(-1).body,
    { set: { 'connections.image_pool_source': 'tool' } });
  assert.equal(pool.value, 'auto', 'the refused choice goes back');
  assert.match(pool.closest('td').querySelector('.ui-error').textContent, /Only an Admin/);
});

test('marks go where they change: ready focuses the chooser, needs_key focuses the field, links open the place', { skip: dom.skip }, async () => {
  const conns = [{ id: 'c1', name: 'Juniper' }, { id: 'c3', name: 'Marlow' }];
  const opened = [];
  const { mod, win, pane } = await setup({ ...BASE,
    'GET /api/setup/overview': () => [200, overview({ conns, chat: { id: 'c1', state: 'working' } })] });
  // the search key row the schema slot draws (settings_schema.js marks rows with data-key)
  const slot = pane.querySelector('[data-schema="connections#search"]');
  slot.innerHTML = '<div class="ui-setting" data-key="tools.search_brave_key"><input type="password" id="brave-key"></div>';
  await mod.mountCxnOverview(pane, { openTab: (x) => opened.push(x) });
  pane.querySelector('tr[data-job="chat"] button.set-mark[data-service="conn:c3"]').click();
  assert.equal(win.document.activeElement.id, 'cxn-mx-chat');
  pane.querySelector('tr[data-job="web_search"] button.set-mark[data-service="search:brave"]').click();
  assert.equal(win.document.activeElement.id, 'brave-key');
  pane.querySelector('tr[data-job="voice"] button.set-mark').click();
  assert.deepEqual(opened, ['voice']);
  pane.querySelector('tr[data-job="pictures"] td.set-matrix-now button').click();
  assert.deepEqual(opened, ['voice', 'connections#images']);
});

test('a refused overview hides the matrix; Who can use what scrolls as a focusable region', { skip: dom.skip }, async () => {
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [403, { detail: 'no' }],
    'GET /api/people': () => [200, PEOPLE] });
  await mod.mountCxnOverview(pane, {});
  assert.equal(pane.querySelector('#cxn-setup-host').hidden, true);
  const wrap = pane.querySelector('#cxn-perms-host > .ui-table-wrap');
  assert.equal(wrap.getAttribute('tabindex'), '0');
  assert.equal(wrap.getAttribute('role'), 'region');
  assert.ok(wrap.getAttribute('aria-label'));
  assert.ok(wrap.querySelector('table.ui-table.cxn-perm-table'));
  const legend = pane.querySelector('#cxn-perm-legend');
  for (const k of ['perm_on', 'perm_grantable', 'perm_never']) assert.match(legend.textContent, new RegExp(EN.cxnx[k]));
  assert.ok(HTML.includes('<p class="dev-group-hint" data-i18n="cxn.setup_hint">'));
});

// ---- web search, spending, discover --------------------------------------------------------------

test('web search: a list card per provider with its state, Test only when ready; a 501 draws nothing', { skip: dom.skip }, async () => {
  const providers = { chosen: 'brave', providers: [
    { id: 'duckduckgo', label: 'DuckDuckGo', kind: 'built_in', ready: true, reason: '', docs: '', last: null },
    { id: 'searxng', label: 'SearXNG', kind: 'url', ready: false, reason: 'Needs the address of your server.',
      docs: 'https://docs.example.org/searxng', last: null },
    { id: 'brave', label: 'Brave Search', kind: 'keyed', ready: true, reason: '', docs: 'https://docs.example.org/brave',
      last: { ok: false, at: '2026-12-01T10:00:00Z', message: 'The key was refused.' } },
    { id: 'tavily', label: 'Tavily', kind: 'keyed', ready: false, reason: 'Needs its API key.', docs: '', last: null }] };
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, overview()],
    'GET /api/search/providers': () => [200, providers],
    'POST /api/search/test': () => [200, { ok: true, message: 'Found 5 results.', count: 5 }] });
  await mod.mountCxnOverview(pane, {});
  const rows = [...pane.querySelectorAll('#cxn-search-host .ui-settings > .ui-setting')];
  assert.deepEqual(rows.map((r) => r.dataset.provider), ['duckduckgo', 'searxng', 'brave', 'tavily']);
  const by = Object.fromEntries(rows.map((r) => [r.dataset.provider, r]));
  assert.equal(by.brave.querySelector('.ui-badge').textContent, 'In use');
  assert.equal(by.searxng.querySelector('.ui-badge').textContent, 'Needs an address');
  assert.equal(by.tavily.querySelector('.ui-badge').textContent, 'Needs a key');
  assert.equal(by.duckduckgo.querySelector('.ui-badge').textContent, 'Ready');
  assert.match(by.brave.querySelector('.ui-setting__desc').textContent, /failed: The key was refused/);
  assert.ok(by.searxng.querySelector('a.set-link'));
  assert.equal(by.tavily.querySelector('button').disabled, true, 'no request the server would refuse');
  by.brave.querySelector('button').click();
  await wait();
  assert.deepEqual(fetched.find((f) => f.key === 'POST /api/search/test').body, { provider: 'brave' });
  assert.equal(by.brave.querySelector('.set-result').textContent, 'Found 5 results.');
  assert.equal(by.brave.querySelector('.set-result').dataset.state, 'ok');
  const { mod: mod2, pane: pane2 } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, overview()] });
  await mod2.mountCxnOverview(pane2, {});
  assert.equal(pane2.querySelector('#cxn-search-host').children.length, 0);
});

test('spending: the limits and today\'s use as rows of one card', { skip: dom.skip }, async () => {
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, overview()],
    'GET /api/image-spend': () => [200, { install: [{ unit: 'usd', used: 1.5, cap: 0 }], profiles: [] }] });
  await mod.mountCxnOverview(pane, {});
  const card = pane.querySelector('#cxn-spend-host > .ui-settings');
  const labels = [...card.querySelectorAll('.ui-setting__label')].map((l) => l.textContent);
  assert.deepEqual(labels, ['Daily limits', 'Today\'s picture spending', 'Everyone']);
  assert.equal(pane.querySelector('#cxn-spend-line').textContent, 'None');
  assert.match(card.textContent, /MiniMax pictures: \$1\.50 of no limit/);
});

test('catalog cards link only what the server marked as a repo', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  const pub = mod.catalogCard({ id: 'almanac', name: 'Almanac', summary: 's',
    repo: 'https://code.example.org/almanac', status: 'not_configured',
    connects: 'c', docs: 'https://docs.example.org/almanac' });
  assert.equal(pub.querySelector('.cat-status').textContent, 'Not set up');
  assert.deepEqual([...pub.querySelectorAll('a.set-link')].map((a) => a.getAttribute('href')),
    ['https://code.example.org/almanac', 'https://docs.example.org/almanac']);
  const priv = mod.catalogCard({ id: 'marlow', name: 'Marlow', summary: 's', repo: '',
    repo_note: 'Not public yet.', status: 'connected', docs: '' });
  assert.equal(priv.querySelectorAll('a').length, 0);
  assert.match(priv.textContent, /Not public yet\./);
  assert.equal(priv.dataset.status, 'connected');
});

test('services with nothing set up fold into one "N more can be added"; half set up stay named', { skip: dom.skip }, async () => {
  const doc = overview();
  for (const svc of doc.services) {
    if (['image:openai', 'image:xai', 'image:custom', 'search:searxng', 'search:brave', 'search:tavily'].includes(svc.id)) svc.untouched = true;
  }
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, doc] });
  pane.querySelector('#llm-image-host').innerHTML = '<section id="img-section"><select id="img-provider"></select></section>';
  await mod.mountCxnOverview(pane, {});
  const named = (jid) => [...pane.querySelectorAll(`tr[data-job="${jid}"] td.cxn-mx-other button.set-mark`)].map((b) => b.dataset.service);
  assert.deepEqual(named('pictures'), ['image:minimax'], 'half set up (no untouched flag) stays named');
  const more = pane.querySelector('tr[data-job="pictures"] .cxn-mx-more');
  assert.equal(more.textContent, '3 more can be added');
  assert.match(more.getAttribute('aria-label'), /OpenAI, xAI Grok, Custom picture service/);
  assert.deepEqual(named('web_search'), ['search:duckduckgo', 'search:deepseek']);
  assert.equal(pane.querySelector('tr[data-job="web_search"] .cxn-mx-more').textContent, '3 more can be added');
  // the chosen one is never folded
  assert.ok(!pane.querySelector('tr[data-job="voice"] .cxn-mx-more'));
  more.click();
  assert.equal(pane.ownerDocument.activeElement.id, 'img-provider');
  assert.deepEqual(mod.otherMarks([{ id: 'a', untouched: true }, { id: 'b', untouched: true }],
    { a: 'chosen', b: 'needs_key' }).folded.map((s) => s.id), ['b']);
});

test('reasonText: a coded reason in the page language, an uncoded one as sent', { skip: dom.skip }, async () => {
  const { mod } = await setup();
  assert.equal(mod.reasonText({ reason: 'x', reason_code: 'search_not_ready' }, { id: 'search:brave', name: 'Brave Search' }),
    'Brave Search is not set up yet, so searches use DuckDuckGo.');
  assert.equal(mod.reasonText({ reason: 'Nothing answered at that address.', reason_code: '' }), 'Nothing answered at that address.');
  assert.equal(mod.reasonText({ reason: 'Odd.', reason_code: 'no_such_code' }), 'Odd.');
});

test('phone list: job and pill, the chooser or the service with its button, the reason, one closed "Other choices (N)"', { skip: dom.skip }, async () => {
  const doc = overview({ conns: [{ id: 'c1', name: 'Juniper' }, { id: 'c3', name: 'Marlow' }], chat: { id: 'c1', state: 'working' } });
  for (const svc of doc.services) if (['image:openai', 'image:xai', 'image:custom'].includes(svc.id)) svc.untouched = true;
  const { mod, pane } = await setup({ ...BASE, 'GET /api/setup/overview': () => [200, doc],
    'PATCH /api/settings': () => [200, {}] });
  await mod.mountCxnOverview(pane, {});
  const list = pane.querySelector('#cxn-setup-host .cxn-mx-narrow ul#cxn-matrix-narrow');
  const items = [...list.children];
  assert.equal(items.length, 8);
  const chat = list.querySelector('li[data-job="chat"]');
  assert.deepEqual([...chat.querySelector('.cxn-mxn-head').children].map((n) => n.textContent), ['Chat', 'Working']);
  assert.equal(chat.querySelector('select#cxn-mxn-chat').value, 'c1');
  assert.ok(!chat.textContent.includes('Using now'));
  const others = chat.querySelector('details.set-more');
  assert.equal(others.open, false);
  assert.equal(others.querySelector('summary').textContent, 'Other choices (1)');
  assert.deepEqual([...others.querySelectorAll('button.set-mark')].map((b) => b.dataset.service), ['conn:c3']);
  const pics = list.querySelector('li[data-job="pictures"]');
  assert.equal(pics.querySelector('.cxn-mxn-line button').textContent, 'Open Pictures');
  assert.equal(pics.querySelector('.cxn-mx-reason').textContent, EN.cxnx.reason_no_picture_service);
  assert.equal(pics.querySelector('details.set-more summary').textContent, 'Other choices (4)', 'every other service counts; the untouched ones fold inside');
  assert.ok(pics.querySelector('details.set-more .cxn-mx-more'));
  assert.equal(list.querySelector('li[data-job="knowledge"] details.set-more'), null, 'omitted when there is nothing else');
  const legendBox = pane.querySelector('.cxn-mx-narrow > details.set-more');
  assert.equal(legendBox.querySelector('summary').textContent, 'What the marks mean');
  // the phone chooser saves the same key
  const sel = chat.querySelector('select');
  sel.value = 'c3';
  sel.dispatchEvent(new window.Event('change'));
  await wait();
  assert.deepEqual(fetched.find((f) => f.key === 'PATCH /api/settings').body, { set: { 'connections.default': 'c3' } });
});
