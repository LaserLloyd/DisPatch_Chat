// Settings -> Characters -> a bot's Details -> Reaction pictures / Picture set (pool-setup.js):
// the pure form <-> payload helpers for both banks, the counted-source rules, the paid Fill now
// confirmation, and the DOM against a stubbed fetch (the pool-pictures routes may answer 501).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSkip } from './_require-dom.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const EN = JSON.parse(readFileSync(join(STATIC, 'locales/en.json'), 'utf8'));
const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

const store = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const P = await import('../static/js/pool-setup.js?v=1');

const DEFAULTS = { suffix: P.STYLE_PRESETS[1].text, categories: {
  happy: { label: 'Happy', prompts: ['the character smiling, {expr}'], expressions: ['eyes closed', 'big grin'] },
  sad: { label: 'Sad', prompts: ['the character with a tear'], expressions: [] },
} };

// ------------------------------------------------------------------ pure

test('reaction form -> payload: version 1 bank (dict of moods), unticked or empty moods dropped, config with overrides and source', () => {
  const bank = { base: 'a red fox', suffix: P.STYLE_PRESETS[0].text, workflow: 'wf', ratio: '1:1', categories: {
    happy: { label: 'Happy', prompts: ['fox smiling'], expressions: ['wink'] } } };
  const f = P.reactionForm(bank, { per_mood: 10, per_mood_overrides: { happy: 3 }, source: 'tool' }, { defaults: DEFAULTS });
  assert.deepEqual(f.moods.map((m) => [m.id, m.on]), [['happy', true], ['sad', false]], 'own moods ticked, missing standard ones offered unticked');
  assert.equal(f.style, 'sticker');
  f.moods[1].on = true;
  f.moods.push({ id: 'blank', label: 'Blank', on: true, prompts: ['  '], expressions: [] });
  f.overrides.blank = 4;
  const { bank: b, config } = P.reactionPayload(f);
  assert.equal(b.version, 1);
  assert.deepEqual(Object.keys(b.categories), ['happy', 'sad']);
  assert.deepEqual(b.categories.happy, { label: 'Happy', expressions: ['wink'], prompts: ['fox smiling'] });
  assert.equal(b.base, 'a red fox');
  assert.equal(b.workflow, 'wf', 'fields the form does not show are kept');
  assert.equal(config.per_mood, 10);
  assert.deepEqual(config.per_mood_overrides, { happy: 3 }, 'an override for a dropped mood is not sent');
  assert.equal(config.source, 'tool');
  f.style = 'own'; f.ownStyle = '  watercolour wash  ';
  assert.equal(P.reactionPayload(f).bank.suffix, 'watercolour wash');
});

test('an empty bank starts from the bot itself, and the standard moods come in ticked', () => {
  const f = P.reactionForm({}, {}, { botName: 'Juniper', botDescription: 'a cheerful gardener', defaults: DEFAULTS });
  assert.equal(f.base, 'Juniper, a cheerful gardener');
  assert.equal(f.moods.length, 0, 'nothing invented before the person asks');
  const g = P.withDefaults(f, DEFAULTS);
  assert.deepEqual(g.moods.map((m) => [m.id, m.on]), [['happy', true], ['sad', true]]);
  assert.equal(g.style, 'cartoon', 'the standard style comes with them');
  assert.equal(P.moodId('  Über Happy! '), 'uber-happy');
});

test('avatar form -> payload: the v5 shape (categories as a dict), crop and identity fields kept', () => {
  const bank = { version: 5, base: '', identity_source: 'prompt-helper', suffix: 'sfx', negative: 'blur', crop_size: 768,
    face_percent: 0.5, face_y_percent: 0.4, workflow: 'w', ratio: '3:4', background: 'a park',
    categories: [{ name: 'calm', label: 'Calm', expressions: ['soft smile'], prompts: [] }, { name: 'old', label: 'Old', expressions: [], prompts: ['p1', 'p2'] }] };
  const f = P.avatarForm(bank, { target: 12, min_ready: 2, source: '' }, { botName: 'X' });
  assert.equal(f.base, '', 'a prompt-helper set names nobody here');
  assert.deepEqual(f.variations.map((v) => [v.name, v.key, v.lines]), [['calm', 'expressions', ['soft smile']], ['old', 'prompts', ['p1', 'p2']]]);
  f.variations.push({ name: 'empty', label: 'Empty', key: 'expressions', lines: [], other: [] });
  const { bank: b, config } = P.avatarPayload(f);
  assert.deepEqual(b, { version: 5, base: '', suffix: 'sfx', identity_source: 'prompt-helper', negative: 'blur',
    categories: { calm: { label: 'Calm', expressions: ['soft smile'], prompts: [] }, old: { label: 'Old', expressions: [], prompts: ['p1', 'p2'] } },
    crop_size: 768, face_percent: 0.5, face_y_percent: 0.4, workflow: 'w', ratio: '3:4', background: 'a park' });
  assert.deepEqual(config, { target: 12, min_ready: 2, refresh_hour: 4, max_per_cycle: 3, source: '' });
});

test('a counted source suggests 4, only for a number not edited and only when larger; never a daily number', () => {
  assert.deepEqual(P.suggestCounted('reactions', { per_mood: 20, daily_add_per_mood: 2 }), { per_mood: 4 });
  assert.deepEqual(P.suggestCounted('reactions', { per_mood: 3 }), {});
  assert.deepEqual(P.suggestCounted('reactions', { per_mood: 20 }, new Set(['per_mood'])), {});
  assert.deepEqual(P.suggestCounted('avatar', { target: 20 }), { target: 4 });
  const src = { resolved: 'tool', sources: [{ id: 'tool', label: 'Picture tool', counted: false, ready: true }, { id: 'minimax', label: 'Paid', counted: true, ready: true }] };
  assert.equal(P.sourceRow(src, '').id, 'tool', 'empty choice follows the household');
  assert.equal(P.sourceRow(src, 'minimax').counted, true);
});

const paid409 = (source, n, est) => Object.assign(new Error('409: confirm'), { status: 409, code: 'paid_confirm_needed',
  body: { detail: 'Filling this set uses a service that may bill per picture.', error: { code: 'paid_confirm_needed' }, source, to_fill: n, estimate: est, may_bill: true } });

test('Fill now: the 409 names its source; a yes repeats with confirm_paid=<that id>, a no sends nothing more', async () => {
  const sent = [];
  const call = async (src) => { sent.push(src); if (src !== 'minimax') throw paid409('minimax', 8, { amount: 0.32, unit: 'usd' }); return { started: true }; };
  let asked = null;
  const no = await P.fillFlow({ call, ask: async (a) => { asked = a; return false; }, lang: 'en', labelOf: (id) => (id === 'minimax' ? 'MiniMax' : id) });
  assert.equal(no.state, 'cancelled');
  assert.deepEqual(sent, [''], 'nothing confirmed, nothing more sent');
  assert.deepEqual([asked.source, asked.label, asked.count, asked.cost], ['minimax', 'MiniMax', 8, '$0.32']);
  sent.length = 0;
  const yes = await P.fillFlow({ call, ask: async () => true, lang: 'en' });
  assert.equal(yes.state, 'started');
  assert.deepEqual(sent, ['', 'minimax'], 'the confirmation carries the source id from the 409');
  const refused = await P.fillFlow({ call: async () => { throw Object.assign(new Error('429: x'), { status: 429, body: { detail: 'Daily limit reached.', error: { code: 'pool_spend_limit' } } }); }, ask: async () => true });
  assert.deepEqual([refused.state, refused.message], ['failed', 'Daily limit reached.'], 'the server\'s own sentence');
  assert.equal(P.money({ amount: 3, unit: 'credits' }), '3 credits');
});

test('Fill now: a second 409 for another source asks again with its numbers; never more than two confirmations', async () => {
  const sent = [];
  const asks = [];
  const order = { '': paid409('minimax', 4, { amount: 0.01, unit: 'usd' }), minimax: paid409('custom', 6, null), custom: null };
  const call = async (src) => { sent.push(src); if (order[src]) throw order[src]; return { started: true }; };
  const out = await P.fillFlow({ call, ask: async (a) => { asks.push(a); return true; }, lang: 'en', labelOf: async (id) => id.toUpperCase() });
  assert.equal(out.state, 'started');
  assert.deepEqual(sent, ['', 'minimax', 'custom']);
  assert.deepEqual(asks.map((a) => [a.label, a.count, a.cost]), [['MINIMAX', 4, '$0.01'], ['CUSTOM', 6, '']]);
  sent.length = 0; asks.length = 0;
  const loop = await P.fillFlow({ call: async (src) => { sent.push(src); throw paid409(src === 'a' ? 'b' : 'a', 1, null); }, ask: async (a) => { asks.push(a); return true; } });
  assert.equal(loop.state, 'failed');
  assert.equal(asks.length, P.MAX_CONFIRMS, 'two confirmations at most');
  assert.equal(sent.length, 3);
  assert.equal(loop.message, 'Filling this set uses a service that may bill per picture.', 'then the server\'s sentence');
});

// ------------------------------------------------------------------ DOM

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 10) => { for (let i = 0; i < n; i += 1) await tick(); };
let calls = [];
let routes = {};
const call = (key) => calls.filter((c) => c.key === key);

async function boot(extra) {
  const win = new jsdom.JSDOM('<!doctype html><html lang="en"><body><div id="host"></div></body></html>', { url: 'http://127.0.0.1:18765/', runScripts: 'outside-only' }).window;
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  put('window', win); put('document', win.document); put('location', win.location);
  put('navigator', win.navigator); put('localStorage', win.localStorage);
  put('Node', win.Node); put('HTMLElement', win.HTMLElement); put('HTMLInputElement', win.HTMLInputElement);
  calls = [];
  routes = { 'GET /static/locales/en.json': () => [200, EN], ...extra };
  globalThis.fetch = async (u, opts = {}) => {
    const key = `${(opts.method || 'GET').toUpperCase()} ${u}`;
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    calls.push({ key, body });
    const h = routes[key];
    const [status, out] = h ? h(body) : [404, { detail: 'Not Found' }];
    return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: new win.Headers(), json: async () => out, clone() { return this; } };
  };
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  return win;
}
const btn = (host, text) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);
const rxRoutes = (id, over = {}) => ({
  [`GET /api/reactions/prompts?bot_id=${id}`]: () => [200, { prompts: { base: '', suffix: '', categories: {} }, bot_id: id, defaults: DEFAULTS }],
  [`GET /api/reactions/pool?bot_id=${id}`]: () => [200, { pool: { bot_id: id, remaining: 0, per_mood: 20, daily_add_per_mood: 2 } }],
  [`GET /api/pool-pictures/sources?bot_id=${id}`]: () => [200, { household: 'tool', resolved: 'tool', payer_name: 'Robin',
    sources: [{ id: 'tool', label: 'Picture tool', counted: false, may_bill: false, ready: true, unit: '' },
      { id: 'minimax', label: 'Paid service', counted: true, may_bill: true, ready: true, unit: 'usd' },
      { id: 'custom', label: 'Own picture address', counted: false, may_bill: true, ready: true, unit: '' }] }],
  'POST /api/pool-pictures/preview': (b) => [200, { samples: Object.keys(b.bank.categories).slice(0, 3).map((k) => ({ label: k, prompt: `${b.bank.base}, ${k}` })), to_fill: 40, per_day: 4, source: 'tool', allowed: true }],
  'PUT /api/reactions/prompts': (b) => [200, { prompts: b.prompts, bot_id: b.bot_id }],
  'PUT /api/reactions/pool': (b) => [200, { pool: { bot_id: b.bot_id, remaining: 0, ...b.values } }],
  ...over,
});

test('Reaction pictures: set the look, start with the standard moods, see examples, Save sends this bot\'s set', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet'));
  const host = win.document.getElementById('host');
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet', botDescription: 'writes poems' });
  await settle();
  assert.equal(host.querySelector('textarea').value, 'Poet, writes poems', 'the look starts from the bot');
  assert.doesNotMatch(host.textContent, /null|undefined/, 'no stray null from a missing part');
  btn(host, 'Start with the standard moods').click();
  await new Promise((r) => setTimeout(r, 450)); await settle();
  const pv = call('POST /api/pool-pictures/preview').at(-1).body;
  assert.equal(pv.bot_id, 'poet');
  assert.equal(pv.kind, 'reactions');
  assert.deepEqual(Object.keys(pv.bank.categories), ['happy', 'sad'], 'the preview reads the unsaved form');
  assert.equal(host.querySelectorAll('.pool-samples li').length, 2);
  assert.match(host.querySelector('.pool-totals').textContent, /To fill now: 40\. Up to 4 a day after that\./);
  assert.equal(host.querySelectorAll('.btn-primary, .ui-btn--primary').length, 1, 'one Save');
  btn(host, 'Save').click();
  await settle();
  const saved = call('PUT /api/reactions/prompts')[0].body;
  assert.equal(saved.bot_id, 'poet');
  assert.equal(saved.prompts.version, 1);
  assert.deepEqual(Object.keys(saved.prompts.categories), ['happy', 'sad']);
  const cfg = call('PUT /api/reactions/pool')[0].body;
  assert.equal(cfg.bot_id, 'poet');
  assert.equal(cfg.values.per_mood, 20);
  assert.equal(cfg.values.source, '', 'follows the household');
});

test('a second bot keeps its own set: every request carries its own bot id', { skip: dom.skip }, async () => {
  const win = await boot({ ...rxRoutes('poet'), ...rxRoutes('sage') });
  const a = win.document.getElementById('host');
  const b = win.document.createElement('div'); win.document.body.append(b);
  await P.mountReactionSetup(a, { botId: 'poet', botName: 'Poet' });
  await P.mountReactionSetup(b, { botId: 'sage', botName: 'Sage' });
  await settle();
  for (const [host, id] of [[a, 'poet'], [b, 'sage']]) {
    btn(host, 'Start with the standard moods').click();
    btn(host, 'Save').click();
    await settle();
    assert.equal(call('PUT /api/reactions/prompts').at(-1).body.bot_id, id);
    assert.equal(call('PUT /api/reactions/pool').at(-1).body.bot_id, id);
  }
  assert.ok(call('GET /api/reactions/prompts?bot_id=poet').length && call('GET /api/reactions/prompts?bot_id=sage').length);
});

test('a source that may bill: daily greyed out with the badge, 4 suggested, payer named; the confirm names the service and sends its id', { skip: dom.skip }, async () => {
  let fills = 0;
  const win = await boot(rxRoutes('poet', {
    'POST /api/reactions/pool/refill?bot_id=poet': () => { fills += 1; return [409, { detail: 'Needs a yes.', error: { code: 'paid_confirm_needed' }, source: 'minimax', to_fill: 8, estimate: { amount: 0.32, unit: 'usd' }, may_bill: true }]; },
    'POST /api/reactions/pool/refill?bot_id=poet&confirm_paid=minimax': () => [202, { started: true }],
  }));
  const host = win.document.getElementById('host');
  const asks = [];
  let answer = false;
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet', confirm: async (body, o) => { asks.push([body, o]); return answer; } });
  await settle();
  const sel = [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'minimax'));
  assert.match(sel.options[0].textContent, /household's choice \(Picture tool\)/);
  assert.ok(host.querySelector('.pool-test-payer').hidden, 'no payer line while the tool is chosen');
  sel.value = 'minimax'; sel.dispatchEvent(new win.Event('change'));
  await settle();
  const nums = [...host.querySelectorAll('input[type="number"]')];
  assert.equal(nums[0].value, '4', 'Keep ready per mood suggested at 4');
  assert.equal(nums[1].disabled, true, 'Add fresh ones each day is greyed out');
  assert.equal(nums[1].value, '2', 'and no daily number is suggested');
  assert.match(nums[1].closest('.ui-setting').textContent, /Not used with a paid service: only used pictures are replaced/);
  assert.match(host.querySelector('.pool-source-note').textContent, /count toward Robin's daily limits/);
  assert.equal(host.querySelector('.pool-test-payer').hidden, false);
  assert.equal(host.querySelector('.pool-test-payer').textContent, 'A test picture counts toward your own daily limits.');
  btn(host, 'Fill now').click();
  await settle();
  assert.equal(fills, 1);
  assert.equal(asks[0][0], 'Service: Paid service. Pictures to make: 8. Estimated cost: $0.32. Nothing is made until you confirm.');
  assert.equal(calls.filter((c) => c.key.includes('confirm_paid')).length, 0, 'nothing sent on no');
  assert.match(host.textContent, /Nothing was made\./);
  answer = true;
  btn(host, 'Fill now').click();
  await settle();
  assert.equal(call('POST /api/reactions/pool/refill?bot_id=poet&confirm_paid=minimax').length, 1);
});

test('the custom picture address: may bill without a price, so the daily field greys and the confirm says it cannot tell', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet', {
    'POST /api/reactions/pool/refill?bot_id=poet': () => [409, { detail: 'Needs a yes.', error: { code: 'paid_confirm_needed' }, source: 'custom', to_fill: 5, estimate: null, may_bill: true }],
    'POST /api/pool-pictures/preview': () => [200, { samples: [], to_fill: 5, per_day: 0, source: 'custom', may_bill: true, estimate: null, allowed: true }],
  }));
  const host = win.document.getElementById('host');
  const asks = [];
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet', confirm: async (body) => { asks.push(body); return false; } });
  await settle();
  const sel = [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'custom'));
  sel.value = 'custom'; sel.dispatchEvent(new win.Event('change'));
  await new Promise((r) => setTimeout(r, 450)); await settle();
  assert.equal([...host.querySelectorAll('input[type="number"]')][1].disabled, true);
  assert.match(host.querySelector('.pool-source-note').textContent, /DisPatch cannot tell what this service charges\./);
  assert.match(host.querySelector('.pool-totals').textContent, /DisPatch cannot tell what this service charges\./);
  btn(host, 'Fill now').click();
  await settle();
  assert.equal(asks[0], 'Service: Own picture address. Pictures to make: 5. DisPatch cannot tell what this service charges. Nothing is made until you confirm.');
});

test('test picture: 429 pool_test_busy shows the server\'s sentence and the button comes back', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet', {
    'POST /api/pool-pictures/test': () => [429, { detail: 'A test picture is already being made. Wait for it.', error: { code: 'pool_test_busy' } }],
  }));
  const host = win.document.getElementById('host');
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet' });
  btn(host, 'Start with the standard moods').click();
  await new Promise((r) => setTimeout(r, 450)); await settle();
  const tb = btn(host, 'Make one test picture');
  assert.equal(tb.disabled, false);
  tb.click();
  await settle();
  assert.equal(call('POST /api/pool-pictures/test').length, 1);
  assert.match(host.querySelector('.pool-tail').textContent, /A test picture is already being made\. Wait for it\./);
  assert.equal(tb.disabled, false, 're-enabled');
});

test('pool-pictures routes answering 501: no source select, no preview, Save leaves the source alone', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet', {
    'GET /api/pool-pictures/sources?bot_id=poet': () => [501, { detail: 'Not implemented' }],
    'POST /api/pool-pictures/preview': () => [501, { detail: 'Not implemented' }],
  }));
  const host = win.document.getElementById('host');
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet' });
  await settle();
  assert.equal(host.querySelector('.pool-source-note'), null);
  assert.ok(host.querySelector('.pool-preview').hidden);
  assert.ok(btn(host, 'Make one test picture').hidden);
  assert.equal(host.querySelector('.ui-error:not([hidden])'), null, 'no error shown');
  assert.doesNotMatch(host.textContent, /null|undefined/);
  btn(host, 'Start with the standard moods').click();
  btn(host, 'Save').click();
  await settle();
  assert.equal('source' in call('PUT /api/reactions/pool')[0].body.values, false);
});

test('New picture each chat: saving posts the v5 shape for that bot', { skip: dom.skip }, async () => {
  const win = await boot({
    'GET /api/avatar-pool/juniper/prompts': () => [200, { prompts: { version: 5, base: 'a gardener', identity_source: 'bank', categories: [{ name: 'calm', label: 'Calm', expressions: ['soft smile'], prompts: [] }] } }],
    'GET /api/avatar-pool': () => [200, { pools: { juniper: { ready: 3, target: 10, min_ready: 2, has_prompts: true } } }],
    'PUT /api/avatar-pool/juniper/prompts': (b) => [200, { prompts: b.prompts }],
    'PUT /api/avatar-pool/juniper': (b) => [200, { pool: { ready: 3, ...b.values } }],
  });
  const host = win.document.getElementById('host');
  await P.mountAvatarSetup(host, { botId: 'juniper', botName: 'Juniper' });
  await settle();
  assert.match(host.querySelector('.pool-status').textContent, /Ready: 3/);
  btn(host, 'Save').click();
  await settle();
  const b = call('PUT /api/avatar-pool/juniper/prompts')[0].body;
  assert.equal(b.prompts.version, 5);
  assert.deepEqual(b.prompts.categories, { calm: { label: 'Calm', expressions: ['soft smile'], prompts: [] } });
  assert.equal(b.prompts.background, 'clean black background');
  assert.deepEqual(Object.keys(call('PUT /api/avatar-pool/juniper')[0].body.values), ['target', 'min_ready', 'refresh_hour', 'max_per_cycle'], 'no source without the sources route');
});

test('Picture sets overview: one row per bot with its state, Fill now and Open in Details', { skip: dom.skip }, async () => {
  const win = await boot({
    'GET /api/avatar-pool': () => [200, { pools: { juniper: { ready: 1, target: 10, min_ready: 2, has_prompts: true, needs_refill: true } } }],
    'GET /api/bots/all': () => [200, { bots: [{ id: 'juniper', name: 'Juniper' }] }],
  });
  const host = win.document.getElementById('host');
  const opened = [];
  await P.mountPoolOverview(host, { openDetails: (id) => opened.push(id) });
  const r = host.querySelector('.ui-setting[data-bot="juniper"]');
  assert.match(r.textContent, /Juniper/);
  assert.match(r.textContent, /Running low/);
  assert.match(r.textContent, /Ready: 1 of 10/);
  assert.equal(btn(host, 'Fill now').getAttribute('aria-label'), "Fill Juniper's picture set now");
  btn(host, 'Open in Details').click();
  assert.deepEqual(opened, ['juniper']);
  const w2 = await boot({ 'GET /api/avatar-pool': () => [200, { pools: {} }], 'GET /api/bots/all': () => [200, { bots: [] }] });
  const h2 = w2.document.getElementById('host');
  await P.mountPoolOverview(h2, {});
  assert.match(h2.textContent, /No bot uses picture sets/);
});

test('pool problems in plain words: known codes mapped, a server sentence or an unknown code shown as is', { skip: dom.skip }, async () => {
  await boot({});
  assert.equal(P.problemText('image-cli-unset'), EN.pools.err_cli_unset);
  assert.equal(P.problemText('image-cli-missing (/opt/x)'), EN.pools.err_cli_missing, 'the detail after the code is dropped');
  assert.equal(P.problemText('rig-leased (bench)'), EN.pools.err_leased);
  assert.equal(P.problemText('rig-vram-short (3 GB free)'), EN.pools.err_vram);
  assert.equal(P.problemText('no-prompt-bank'), EN.pools.err_no_bank);
  assert.equal(P.problemText('The profile that pays (Robin) may not use picture services.'), 'The profile that pays (Robin) may not use picture services.');
  assert.equal(P.problemText('something-new'), 'something-new');
  assert.equal(P.problemText(''), '');
});

test('moods: ticks in one grid, ONE editor drop-down; lines edited for two moods are kept and saved', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet', { 'GET /api/reactions/pool?bot_id=poet': () => [200, { pool: { bot_id: 'poet', remaining: 0, last_error: 'image-cli-unset' } }] }));
  const host = win.document.getElementById('host');
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet' });
  await settle();
  assert.match(host.querySelector('.pool-status-box').textContent, /picture tool is not set up/);
  assert.doesNotMatch(host.textContent, /image-cli-unset/);
  btn(host, 'Start with the standard moods').click();
  assert.equal(host.querySelectorAll('.pool-moods .set-checks > label.ui-check').length, 2, 'ticks only, no per-mood drop-down');
  const edit = host.querySelectorAll('details.pool-mood-edit');
  assert.equal(edit.length, 1);
  assert.equal(edit[0].querySelector('summary').textContent, 'Change what a mood shows');
  const [pick] = edit[0].querySelectorAll('select');
  const [pr, ex] = edit[0].querySelectorAll('textarea');
  assert.equal(pick.value, 'happy');
  assert.equal(ex.value, 'eyes closed\nbig grin');
  pr.value = 'a wide smile'; pr.dispatchEvent(new win.Event('input'));
  pick.value = 'sad'; pick.dispatchEvent(new win.Event('change'));
  assert.equal(pr.value, 'the character with a tear', 'the other mood\'s lines');
  pr.value = 'a single tear\nlooking down'; pr.dispatchEvent(new win.Event('input'));
  pick.value = 'happy'; pick.dispatchEvent(new win.Event('change'));
  assert.equal(pr.value, 'a wide smile', 'edits are kept per mood');
  btn(host, 'Save').click();
  await settle();
  const cats = call('PUT /api/reactions/prompts')[0].body.prompts.categories;
  assert.deepEqual(cats.happy.prompts, ['a wide smile']);
  assert.deepEqual(cats.sad.prompts, ['a single tear', 'looking down']);
  assert.ok(/grid-template-columns: repeat\(2,/.test(readFileSync(join(STATIC, 'profiles.css'), 'utf8')) && /min-width: 900px\) \{ \.pool-moods \.set-checks \{ grid-template-columns: repeat\(3,/.test(readFileSync(join(STATIC, 'profiles.css'), 'utf8')));
});

test('nothing to make pictures with: Fill now and the test picture are disabled with the reason, never sent', { skip: dom.skip }, async () => {
  const win = await boot(rxRoutes('poet', {
    'GET /api/pool-pictures/sources?bot_id=poet': () => [200, { household: '', resolved: '', payer_name: 'Robin',
      sources: [{ id: 'tool', label: 'Picture tool', counted: false, ready: false, reason: 'The picture tool is not set up on the DisPatch computer.' }] }],
    'POST /api/pool-pictures/preview': () => [200, { samples: [], to_fill: 0, per_day: 0, source: '', allowed: false, reason: 'Choose a picture service to fill this set.' }],
  }));
  const host = win.document.getElementById('host');
  await P.mountReactionSetup(host, { botId: 'poet', botName: 'Poet' });
  await settle();
  assert.match([...host.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'tool')).options[0].textContent, /nothing yet/);
  assert.equal(btn(host, 'Fill now').disabled, true);
  assert.equal(btn(host, 'Make one test picture').disabled, true);
  assert.equal(host.querySelector('.pool-why').hidden, false);
  assert.equal(host.querySelector('.pool-why').textContent, 'Choose a picture service to fill this set.', 'the server\'s own sentence');
  assert.equal(calls.filter((c) => c.key.includes('/refill') || c.key.includes('/test')).length, 0);
  assert.equal(btn(host, 'Save').disabled, false, 'saving still works');
});
