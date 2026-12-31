// Image Studio — the page (static/studio.js) driven in jsdom: the Ctrl+Enter
// shortcut, the controls a provider does not support staying hidden, results
// opening in the SHELL's lightbox (a postMessage with the whole set, oldest ->
// newest) and No-Image Mode creating no <img> at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dom, setupDom, flush, appDir } from '../../../frontend/tests/helpers/app-test-env.js';
import { loadGallery } from '../../../frontend/tests/helpers/kit.js';

const APP = appDir('imagestudio');
const EN = JSON.parse(readFileSync(join(APP, 'locales', 'en.json'), 'utf8'));
const SHELL_EN = JSON.parse(readFileSync(join(APP, '..', '..', 'frontend', 'static', 'locales', 'en.json'), 'utf8'));
const KIT_EN = JSON.parse(readFileSync(join(APP, '..', '..', 'frontend', 'static', 'ui-theme', 'locales', 'en.json'), 'utf8'));
const PAGE_URL = 'http://127.0.0.1:8765/apps/imagestudio/';
const PAGE = '<!doctype html><html><head></head><body><main id="st-root"></main></body></html>';
const ID = (c) => c.repeat(32);

const PROVIDERS = [
  { id: 'minimax', label: 'MiniMax', shape: 'minimax', configured: true, model: 'image-01', models: ['image-01', 'image-01-live'], price_note: 'Billed per image.', supports: { reference: true, optimizer: true, seed: true, max_n: 9 } },
  { id: 'openai', label: 'OpenAI', shape: 'openai-images', configured: true, model: 'gpt-image-1', models: [], price_note: 'Billed per image.', supports: { reference: false, optimizer: false, seed: false, max_n: 4 } },
  { id: 'xai', label: 'xAI Grok', shape: 'openai-images', configured: false, model: 'grok-imagine-image', models: [], price_note: 'Billed per image.', supports: { reference: false, optimizer: false, seed: false, max_n: 4 } },
];
const STATE = {
  providers: PROVIDERS, default: 'minimax', ratios: ['1:1', '16:9', '9:16'], prompt_max: 1500,
  today: '2026-10-14', today_count: 2, days: [{ day: '2026-10-14', count: 2 }], total: 2,
  prompts: ['an earlier prompt', 'another one'], busy: false,
};
const ROWS = [
  { id: ID('a'), url: `/media/${ID('a')}.png`, prompt: 'first', provider: 'minimax', model: 'image-01', ratio: '1:1', seed: null },
  { id: ID('b'), url: `/media/${ID('b')}.jpg`, prompt: 'second', provider: 'minimax', model: 'image-01', ratio: '16:9', seed: 5 },
];

// Every page() mounts a fresh copy of the module, but the earlier copies stay alive and call the
// global fetch, which each new page re-points at its own stub. A test that left a form unsaved
// would otherwise have its debounced draft save land in a later test's request log (a slow runner
// is enough). So the previous page is left first, as a browser would: its pending save goes out
// at once, to its own stub, and no timer of its draft is left to fire later.
let lastPage = null;

async function page({ nim = false, state = STATE, generate, clear, images, sort = 'oldest', pay = null, extra = {}, framed = true, store = {}, session = {} } = {}) {
  if (lastPage) {
    lastPage.dispatchEvent(new lastPage.Event('pagehide'));
    lastPage = null;
    await flush();
  }
  const posted = [];
  const env = setupDom(PAGE, PAGE_URL, {
    'GET /apps/imagestudio/locales/en.json': () => [200, EN],
    'GET /api/apps/imagestudio/state': () => [200, state],
    'GET /api/apps/imagestudio/images': images || (() => [200, { images: ROWS }]),
    'POST /api/apps/imagestudio/generate': generate || (() => [200, { images: [], asked: 1 }]),
    'POST /api/apps/imagestudio/clear': clear || (() => [404, { detail: 'no' }]),
    'GET /api/apps/imagestudio/draft': () => [200, { draft: null }],
    'PUT /api/apps/imagestudio/draft': () => [200, { ok: true }],
    'DELETE /api/apps/imagestudio/draft': () => [200, { ok: true }],
    ...extra,
  });
  env.win.localStorage.setItem('dispatch-lang', 'en');
  loadGallery(env.win);
  if (sort !== null) env.win.localStorage.setItem('dispatch-imagestudio-sort', sort);
  if (pay !== null) env.win.localStorage.setItem('dispatch-imagestudio-pay', pay);
  if (nim) env.win.localStorage.setItem('dispatch-nim', '1');
  for (const [k, v] of Object.entries(store)) env.win.localStorage.setItem(k, v);
  Object.defineProperty(globalThis, 'sessionStorage', { value: env.win.sessionStorage, configurable: true, writable: true });
  for (const [k, v] of Object.entries(session)) env.win.sessionStorage.setItem(k, v);
  const parentWin = { postMessage: (m, o) => posted.push([m, o]) };
  // Framed by the shell: the page posts to it. On its own, window.parent is the
  // window itself and there is nobody to post to.
  if (framed) Object.defineProperty(env.win, 'parent', { configurable: true, get: () => parentWin });
  globalThis.__ST_NO_AUTOMOUNT = true;
  const sdk = await import('/static/js/app-sdk.js?v=19');
  sdk._resetForTest();
  await sdk.ready('en');
  const mod = await import(`/apps/imagestudio/studio.js?t=${Math.random()}`);
  await mod.mount(env.win.document.getElementById('st-root'));
  await flush();
  lastPage = env.win;
  return { ...env, posted, mod, doc: env.win.document };
}

function key(env, el, init) {
  const ev = new env.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(ev);
  return ev;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gens = (env) => env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/generate');
/** The model control that is on the page: the dropdown of names, or the text box. */
const modelControl = (doc) => (doc.getElementById('st-model-select').hidden
  ? doc.getElementById('st-model') : doc.getElementById('st-model-select'));
/** Put a model name in the control that is on the page, the way a person would. */
function setModel(doc, win, value) {
  const c = modelControl(doc);
  c.value = value;
  c.dispatchEvent(new win.Event(c.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

test('it mounts: provider default, prompt counter, recent prompts, per-day count, past results oldest first', { skip: dom.skip }, async () => {
  const env = await page();
  const { doc } = env;
  assert.equal(doc.getElementById('st-provider').value, 'minimax');
  assert.equal(doc.querySelector('.st-counter').textContent, '0 / 1,500');
  assert.deepEqual([...doc.querySelectorAll('.st-recent')].map((b) => b.textContent), ['an earlier prompt', 'another one']);
  assert.equal(doc.querySelector('.st-today').textContent, 'Today: 2');
  assert.deepEqual([...doc.querySelectorAll('.ui-gallery__tile')].map((t) => t.dataset.id), [ID('a'), ID('b')]);
  const xai = [...doc.querySelectorAll('#st-provider option')].find((o) => o.value === 'xai');
  assert.equal(xai.disabled, true, 'a provider with no key cannot be chosen');
  assert.match(doc.querySelector('.st-cost').textContent, /metered|Billed per image/);
  assert.equal(gens(env).length, 0, 'nothing runs automatically');
});

test('clicking a recent prompt fills the box and updates the counter', { skip: dom.skip }, async () => {
  const { doc } = await page();
  doc.querySelector('.st-recent').click();
  assert.equal(doc.getElementById('st-prompt').value, 'an earlier prompt');
  assert.equal(doc.querySelector('.st-counter').textContent, '17 / 1,500');
});

test('the aspect ratios are named, and the ratio rides beside the name', { skip: dom.skip }, async () => {
  const { doc } = await page();
  const sel = doc.getElementById('st-ratio');
  assert.deepEqual([...sel.options].map((o) => o.textContent), ['Square (1:1)', 'Wide (16:9)', 'Portrait tall (9:16)']);
  assert.deepEqual([...sel.options].map((o) => o.value), ['1:1', '16:9', '9:16'], 'the value is still the ratio');
  assert.equal(sel.value, '1:1');
});

test('Ctrl+Enter generates exactly like the button; plain Enter only types; the tooltip names the shortcut', { skip: dom.skip }, async () => {
  const env = await page({
    generate: () => [200, { images: [{ ...ROWS[0], id: ID('c'), url: `/media/${ID('c')}.png`, prompt: 'a cat' }], asked: 1 }],
  });
  const { doc } = env;
  const box = doc.getElementById('st-prompt');
  const go = doc.getElementById('st-generate');
  assert.match(go.title, /Ctrl\+Enter|⌘\+Enter/);

  // Disabled (empty prompt): the shortcut does nothing.
  assert.equal(go.disabled, true);
  key(env, box, { key: 'Enter', ctrlKey: true });
  await flush();
  assert.equal(gens(env).length, 0, 'disabled button = disabled shortcut');

  box.value = 'a cat';
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  assert.equal(go.disabled, false);

  const plain = key(env, box, { key: 'Enter' });
  await flush();
  assert.equal(gens(env).length, 0, 'plain Enter does not generate');
  assert.equal(plain.defaultPrevented, false, 'plain Enter stays a newline');

  const ev = key(env, box, { key: 'Enter', ctrlKey: true });
  assert.equal(ev.defaultPrevented, true);
  await flush();
  assert.equal(gens(env).length, 1);
  assert.equal(gens(env)[0].body.prompt, 'a cat');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile').length, 3, 'the new picture joins the grid');

  await sleep(300);   // one keypress = one job: a later press, not a bounce, starts the next
  const meta = key(env, box, { key: 'Enter', metaKey: true });
  assert.equal(meta.defaultPrevented, true, 'Cmd+Enter is the same shortcut');
  await flush();
  assert.equal(gens(env).length, 2);
});

test('an over-long prompt disables Generate and the shortcut', { skip: dom.skip }, async () => {
  const env = await page();
  const box = env.doc.getElementById('st-prompt');
  box.value = 'x'.repeat(1501);
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  assert.equal(env.doc.getElementById('st-generate').disabled, true);
  assert.ok(env.doc.querySelector('.st-counter').classList.contains('st-over'));
  key(env, box, { key: 'Enter', ctrlKey: true });
  await flush();
  assert.equal(gens(env).length, 0);
});

// "Send anyway": a prompt over the chosen provider's limit (MiniMax 1500 here) but within the
// most Image Studio sends (4000).
const LONG_STATE = {
  ...STATE, prompt_max: 4000,
  providers: PROVIDERS.map((p) => (p.id === 'minimax'
    ? { ...p, prompt_max: 1500, prompt_over: 'cut' }
    : { ...p, prompt_max: 4000, prompt_over: 'whole' })),
};
function typePrompt(env, text) {
  const box = env.doc.getElementById('st-prompt');
  box.value = text;
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
}

test('over the limit: a note and an unticked "Send anyway" appear, and only ticking it enables Generate', { skip: dom.skip }, async () => {
  const env = await page({ state: LONG_STATE });
  const { doc } = env;
  const long = doc.querySelector('.st-long');
  const ok = doc.getElementById('st-long-ok');
  const go = doc.getElementById('st-generate');
  typePrompt(env, 'x'.repeat(1500));
  assert.equal(long.hidden, true, 'at the limit nothing extra shows');
  assert.equal(go.disabled, false);

  typePrompt(env, 'x'.repeat(1800));
  assert.equal(long.hidden, false);
  assert.equal(ok.checked, false, 'unticked by default');
  assert.equal(go.disabled, true, 'over the limit, Generate waits for the box');
  const note = doc.getElementById('st-long-note');
  assert.equal(note.textContent, EN['prompt.over_cut'].replaceAll('{provider}', 'MiniMax').replaceAll('{max}', '1,500'));
  assert.equal(note.closest('[aria-live="polite"]') !== null, true, 'the note is said politely');
  assert.equal(ok.getAttribute('aria-describedby'), 'st-long-note');
  assert.equal(doc.querySelector('label[for="st-long-ok"]').textContent, EN['prompt.send_anyway']);

  key(env, doc.getElementById('st-prompt'), { key: 'Enter', ctrlKey: true });
  await flush();
  assert.equal(gens(env).length, 0, 'the shortcut is gated the same way');

  ok.checked = true;
  ok.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  assert.equal(go.disabled, false);
  go.click();
  await flush();
  assert.equal(gens(env).length, 1);
  assert.equal(gens(env)[0].body.prompt.length, 1800, 'the full text is sent');
  assert.equal(gens(env)[0].body.allow_long, true);
  assert.equal(ok.checked, false, 'the box unticks after each send');
  assert.equal(go.disabled, true, 'and the next send asks again');
});

test('"Send anyway" resets when the prompt fits again, and is never sent for a prompt that fits', { skip: dom.skip }, async () => {
  const env = await page({ state: LONG_STATE });
  const { doc } = env;
  const ok = doc.getElementById('st-long-ok');
  typePrompt(env, 'y'.repeat(1600));
  ok.checked = true;
  ok.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  typePrompt(env, 'y'.repeat(1400));
  assert.equal(doc.querySelector('.st-long').hidden, true);
  assert.equal(ok.checked, false, 'back under the limit, the box resets');
  typePrompt(env, 'y'.repeat(1600));
  assert.equal(ok.checked, false, 'and is unticked when the prompt goes over again');
  typePrompt(env, 'a short prompt');
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(gens(env).length, 1);
  assert.equal('allow_long' in gens(env)[0].body, false);
});

test('past the most Image Studio sends there is no box, only its own message', { skip: dom.skip }, async () => {
  const env = await page({ state: LONG_STATE });
  const { doc } = env;
  typePrompt(env, 'z'.repeat(4001));
  assert.equal(doc.querySelector('.st-long').hidden, false);
  assert.equal(doc.querySelector('.st-long-ok').hidden, true);
  assert.equal(doc.getElementById('st-long-note').textContent, EN['prompt.too_long'].replace('{max}', '4,000'));
  assert.equal(doc.getElementById('st-generate').disabled, true);
});

test('a provider that takes the whole prompt says so; one that takes 4000 needs no box at 1800', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...LONG_STATE, providers: LONG_STATE.providers.map((p) => (p.id === 'minimax' ? { ...p, prompt_over: 'whole', prompt_over_by_model: { 'image-01': 'whole' } } : p)) } });
  const { doc, win } = env;
  typePrompt(env, 'w'.repeat(1800));
  assert.equal(doc.getElementById('st-long-note').textContent,
    EN['prompt.over_whole'].replaceAll('{provider}', 'MiniMax').replaceAll('{max}', '1,500'));
  const sel = doc.getElementById('st-provider');
  sel.value = 'openai';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.querySelector('.st-long').hidden, true);
  assert.equal(doc.getElementById('st-generate').disabled, false, 'within the provider\'s own limit Generate is open (it was held at 1500 before)');
});

test('an image server with only its job queue: over its limit no box, only its own message', { skip: dom.skip }, async () => {
  const providers = [...LONG_STATE.providers, { id: 'workflows', label: 'Image server', shape: 'workflows', configured: true, model: '', models: ['wf-a'], model_names: { 'wf-a': 'wf-a' }, prompt_max: 2000, prompt_over: 'refuse', supports: { reference: false, optimizer: false, seed: false, max_n: 10, batch: false } }];
  const env = await page({ state: { ...LONG_STATE, providers, default: 'workflows' } });
  const { doc } = env;
  typePrompt(env, 'u'.repeat(2100));
  assert.equal(doc.querySelector('.st-long').hidden, false);
  assert.equal(doc.querySelector('.st-long-ok').hidden, true, 'nothing to tick');
  assert.equal(doc.getElementById('st-long-note').textContent,
    EN['prompt.too_long_source'].replace('{provider}', 'Image server').replace('{max}', '2,000'));
  assert.equal(doc.getElementById('st-generate').disabled, true);
});

test('a cut prompt is said after the picture comes back; a refusal keeps the text', { skip: dom.skip }, async () => {
  const toasts = [];
  let answer = [200, { images: [{ ...ROWS[0], id: ID('c'), url: `/media/${ID('c')}.png` }], asked: 1, prompt_cut: { sent: 1500, of: 1800 } }];
  const env = await page({ state: LONG_STATE, generate: () => answer });
  env.win.addEventListener('message', () => {});
  const sdkPosts = () => env.posted.filter(([m]) => m && m.type === 'dispatch:toast').map(([m]) => m.text);
  typePrompt(env, 'v'.repeat(1800));
  const ok = env.doc.getElementById('st-long-ok');
  ok.checked = true; ok.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  env.doc.getElementById('st-generate').click();
  await flush(); await flush();
  toasts.push(...sdkPosts());
  assert.ok(toasts.includes(EN['prompt.cut_done'].replace('{sent}', '1,500').replace('{of}', '1,800')), JSON.stringify(toasts));

  answer = [502, { detail: 'MiniMax: the prompt is too long' }];
  ok.checked = true; ok.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  env.doc.getElementById('st-generate').click();
  await flush(); await flush();
  assert.equal(env.doc.getElementById('st-prompt').value.length, 1800, 'the text stays');
  assert.match(env.doc.querySelector('[data-ui-state="failed"] .ui-gallery__words').textContent, /too long/);
});

test('controls a provider does not support are hidden; switching provider shows them again', { skip: dom.skip }, async () => {
  const { doc, win } = await page();
  const hidden = (id) => doc.getElementById(id).closest('.st-field, .st-check, .st-ref').hidden;
  assert.equal(doc.querySelector('.st-ref').hidden, false);
  assert.equal(doc.getElementById('st-optimizer').closest('.st-check').hidden, false);
  const sel = doc.getElementById('st-provider');
  sel.value = 'openai';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.querySelector('.st-ref').hidden, true, 'no reference for an OpenAI-shape provider');
  assert.equal(doc.getElementById('st-optimizer').closest('.st-check').hidden, true);
  assert.equal(doc.getElementById('st-seed').closest('.st-field').hidden, true);
  assert.equal(doc.getElementById('st-count').max, '4');
  assert.equal(hidden('st-count'), false);
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.querySelector('.st-ref').hidden, false);
  assert.equal(doc.getElementById('st-count').max, '9');
});

test('a result opens in the shell lightbox with the whole set, oldest -> newest, at the clicked index', { skip: dom.skip }, async () => {
  const env = await page();
  env.doc.querySelectorAll('.ui-gallery__face')[1].click();
  const msg = env.posted.map(([m]) => m).find((m) => m.type === 'dispatch:lightbox');
  assert.ok(msg, 'the page asked the shell for its lightbox');
  assert.equal(msg.index, 1);
  assert.deepEqual(msg.items.map((i) => i.src), [`/media/${ID('a')}.png`, `/media/${ID('b')}.jpg`]);
  assert.equal(msg.items[1].caption, 'second');
  assert.ok(env.posted.every(([, origin]) => origin === env.win.location.origin), 'posted to our own origin only');
});

test('a page on its own opens the SAME viewer as the shell (the kit\'s, through gallery.js), with the tile actions', { skip: dom.skip }, async () => {
  const env = await page({ framed: false, extra: { 'GET /static/locales/en.json': () => [200, SHELL_EN] } });
  const { doc, win } = env;
  assert.equal(env.posted.filter(([m]) => m.type === 'dispatch:lightbox').length, 0, 'nobody is asked');
  const tile = doc.querySelector('.ui-gallery__face');
  tile.focus();
  tile.click();
  await flush();
  const lb = doc.querySelector('dialog.ui-viewer');
  assert.ok(lb, 'the viewer is open');
  assert.ok(lb.open);
  assert.equal(lb.getAttribute('aria-label'), KIT_EN.viewerDialog, 'named by the kit');
  assert.equal(doc.querySelector('.ui-viewer-slide-cur img').getAttribute('src'), ROWS[0].url);
  assert.equal(doc.querySelector('.ui-viewer-slide-cur img').alt, 'first', 'the prompt is the text alternative');
  // jsdom loads no tile, so no tile has a copy to show: the next picture is a placeholder and
  // its original is not downloaded ahead (it comes when the person moves to it).
  assert.ok(doc.querySelector('.ui-viewer-slide-next .ui-viewer-ph'), 'the next picture is not downloaded ahead');
  win.document.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(doc.querySelector('.ui-viewer-slide-cur img').getAttribute('src'), ROWS[1].url);
  // The options carry the tile's own actions.
  doc.querySelector('.ui-viewer-options-toggle').click();
  const labels = [...doc.querySelectorAll('.ui-viewer-sheet .ui-viewer-act')].map((b) => b.textContent);
  assert.ok(labels.includes(EN['tile.send']) && labels.includes(EN['tile.avatar']) && labels.includes(EN['tile.reference']), labels.join('|'));
  // Esc: the sheet first, then the viewer; the page's own Esc never sees either.
  const esc = () => win.document.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  esc();
  assert.equal(doc.querySelector('.ui-viewer-sheet').hidden, true);
  esc();
  assert.equal(doc.querySelector('.ui-viewer'), null, 'the viewer is gone');
  assert.equal(doc.activeElement, tile, 'the focus is back on the tile');
});

test('on its own, an action chosen in the viewer runs the tile\'s own code (Send opens its dialog)', { skip: dom.skip }, async () => {
  const env = await page({ framed: false, extra: {
    'GET /static/locales/en.json': () => [200, SHELL_EN],
    'GET /api/apps/imagestudio/targets': () => [200, { threads: [{ id: 't1', bot: 'Atlas', title: 'Garden' }], bots: [] }],
  } });
  const { doc } = env;
  doc.querySelectorAll('.ui-gallery__face')[1].click();
  await flush();
  doc.querySelector('.ui-viewer-options-toggle').click();
  [...doc.querySelectorAll('.ui-viewer-sheet .ui-viewer-act')].find((b) => b.textContent === EN['tile.send']).click();
  await flush();
  assert.equal(doc.querySelector('.ui-viewer'), null, 'the viewer closed');
  const dlg = doc.querySelector('.st-dlg[role="dialog"]');
  assert.ok(dlg, 'the Send dialog is open');
  assert.equal(dlg.getAttribute('aria-label'), EN['send.title']);
});

test('framed: the shell gets the actions, and its answer runs the action for that picture only', { skip: dom.skip }, async () => {
  const env = await page({ extra: { 'GET /api/apps/imagestudio/targets': () => [200, { threads: [{ id: 't1', bot: 'Atlas', title: 'Garden' }], bots: [] }] } });
  const { doc, win } = env;
  doc.querySelectorAll('.ui-gallery__face')[0].click();
  const msg = env.posted.map(([m]) => m).find((m) => m.type === 'dispatch:lightbox');
  assert.deepEqual(msg.items.map((i) => i.id), [ROWS[0].id, ROWS[1].id]);
  assert.deepEqual(msg.actions.map((a) => a.id), ['reference', 'send', 'avatar']);
  const parent = win.parent;
  const answer = (data) => win.dispatchEvent(new win.MessageEvent('message', { data, origin: win.location.origin, source: parent }));
  answer({ type: 'dispatch:lightbox-action', action: 'send', id: 'f'.repeat(32) });
  await flush();
  assert.equal(doc.querySelector('.st-dlg[role="dialog"]'), null, 'a picture this page does not list: nothing');
  answer({ type: 'dispatch:lightbox-action', action: 'clear', id: ROWS[1].id });
  await flush();
  assert.equal(doc.querySelector('.st-dlg[role="dialog"]'), null, 'an action this page does not offer (no can_clear): nothing');
  answer({ type: 'dispatch:lightbox-action', action: 'send', id: ROWS[1].id });
  await flush();
  assert.ok(doc.querySelector('.st-dlg[role="dialog"]'), 'Send opens its dialog');
});

test('one picture on its own: the viewer has no arrows', { skip: dom.skip }, async () => {
  const env = await page({ framed: false, images: () => [200, { images: [ROWS[0]] }], extra: { 'GET /static/locales/en.json': () => [200, SHELL_EN] } });
  const { doc } = env;
  doc.querySelector('.ui-gallery__face').click();
  await flush();
  assert.ok(doc.querySelector('.ui-viewer'), 'the viewer is open');
  assert.deepEqual([...doc.querySelectorAll('.ui-viewer-nav')].filter((n) => !n.hidden), [], 'no previous or next with one picture');
  doc.querySelector('.ui-viewer-close').click();
});

test('No-Image Mode on its own opens nothing and creates no picture', { skip: dom.skip }, async () => {
  const env = await page({ framed: false, nim: true });
  const { doc } = env;
  doc.querySelector('.ui-gallery__face').click();
  await flush();
  assert.equal(doc.querySelector('.ui-viewer'), null, 'nothing opens');
  assert.equal(doc.querySelectorAll('img').length, 0, 'and no picture is fetched');
});

test('"use as reference" sets the reference (by result id, never by sending bytes)', { skip: dom.skip }, async () => {
  const env = await page({ generate: () => [200, { images: [], asked: 1 }] });
  env.doc.querySelectorAll('.ui-gallery__tile')[1].querySelectorAll('.ui-gallery__tool')[2].click();
  const box = env.doc.getElementById('st-prompt');
  box.value = 'again';
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  key(env, box, { key: 'Enter', ctrlKey: true });
  await flush();
  assert.deepEqual(gens(env)[0].body.reference, { kind: 'result', id: ID('b') });
  assert.ok(env.doc.querySelector('.st-refprev img'));
});

test('copy prompt puts the prompt on the clipboard', { skip: dom.skip }, async () => {
  const env = await page();
  let copied = '';
  Object.defineProperty(env.win.navigator, 'clipboard', { configurable: true, value: { writeText: async (s) => { copied = s; } } });
  env.doc.querySelectorAll('.ui-gallery__tile')[0].querySelectorAll('.ui-gallery__tool')[1].click();
  await flush();
  assert.equal(copied, 'first');
});

test('No-Image Mode: no <img> is created for results, the lightbox is not asked for, nothing is fetched', { skip: dom.skip }, async () => {
  const env = await page({ nim: true });
  assert.equal(env.doc.querySelectorAll('img').length, 0);
  assert.equal(env.doc.querySelectorAll('.st-noimg').length, 2);
  env.doc.querySelectorAll('.ui-gallery__face')[0].click();
  assert.equal(env.posted.filter(([m]) => m.type === 'dispatch:lightbox').length, 0);
  assert.equal(env.calls.filter((c) => c.url.startsWith('/media/')).length, 0);
});

test('with no configured provider the form is replaced by a plain pointer to Settings', { skip: dom.skip }, async () => {
  const state = { ...STATE, default: '', providers: PROVIDERS.map((p) => ({ ...p, configured: false })) };
  const { doc } = await page({ state });
  assert.equal(doc.querySelector('.st-none').hidden, false);
  assert.equal(doc.querySelector('.st-form').hidden, true);
});

test('a 403 shows a locked note, never an empty studio', { skip: dom.skip }, async () => {
  const env = setupDom(PAGE, PAGE_URL, {
    'GET /apps/imagestudio/locales/en.json': () => [200, EN],
    'GET /api/apps/imagestudio/state': () => [403, { detail: 'Permission denied' }],
  });
  env.win.localStorage.setItem('dispatch-lang', 'en');
  globalThis.__ST_NO_AUTOMOUNT = true;
  const sdk = await import('/static/js/app-sdk.js?v=19');
  sdk._resetForTest();
  await sdk.ready('en');
  const mod = await import(`/apps/imagestudio/studio.js?t=${Math.random()}`);
  await mod.mount(env.win.document.getElementById('st-root'));
  assert.equal(env.win.document.querySelector('.st-locked').textContent, EN.locked);
  assert.equal(env.win.document.querySelectorAll('.ui-gallery__tile').length, 0);
});

// ---------------------------------------------------------------- sort, clear, notice

const tiles = (doc) => [...doc.querySelectorAll('.ui-gallery__tile')].map((t) => t.dataset.id);
const clears = (env) => env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/clear');

test('the sort control reorders the grid, is remembered per device, and the lightbox follows it', { skip: dom.skip }, async () => {
  const env = await page();
  const { doc, win } = env;
  const sel = doc.getElementById('st-sort');
  assert.ok(sel, 'there is a sort control');
  assert.equal(sel.value, 'oldest');
  assert.deepEqual([...sel.options].map((o) => o.textContent), ['Oldest first', 'Newest first']);
  assert.match(sel.closest('label').textContent, /^Sort:/);
  assert.deepEqual(tiles(doc), [ID('a'), ID('b')]);
  sel.value = 'newest';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.deepEqual(tiles(doc), [ID('b'), ID('a')]);
  assert.equal(win.localStorage.getItem('dispatch-imagestudio-sort'), 'newest');
  doc.querySelectorAll('.ui-gallery__face')[0].click();
  const msg = env.posted.map(([m]) => m).find((m) => m.type === 'dispatch:lightbox');
  assert.equal(msg.index, 0);
  assert.deepEqual(msg.items.map((i) => i.src), [`/media/${ID('b')}.jpg`, `/media/${ID('a')}.png`]);
});

test('a remembered sort is used on the next visit', { skip: dom.skip }, async () => {
  const { doc } = await page({ sort: 'newest' });
  assert.equal(doc.getElementById('st-sort').value, 'newest');
  assert.deepEqual(tiles(doc), [ID('b'), ID('a')]);
});

test('"Clear from here down" counts first, asks in a danger dialog, then clears in the shown order', { skip: dom.skip }, async () => {
  let rows = ROWS;
  const env = await page({
    state: { ...STATE, can_clear: true },
    images: () => [200, { images: rows }],
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) return [200, { count: 2, in_chat: 1, dry_run: true }];
      rows = [];
      return [200, { deleted: 2, files: 1, in_chat: 1 }];
    },
  });
  const { doc, win } = env;
  const sel = doc.getElementById('st-sort');
  sel.value = 'newest';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  const btn = doc.querySelectorAll('.ui-gallery__tile')[0].querySelector('.ui-gallery__tool--danger');
  assert.ok(btn, 'each tile has the clear action');
  assert.equal(btn.getAttribute('aria-label'), 'Clear from here down');
  btn.click();
  await flush();
  assert.deepEqual(clears(env)[0].body, { id: ID('b'), order: 'newest', dry_run: true });
  const dlg = doc.querySelector('.st-dlg');
  assert.ok(dlg, 'a confirmation opens');
  assert.match(dlg.textContent, /every older one/);
  assert.match(dlg.textContent, /Pictures to delete: 2/);
  assert.match(dlg.textContent, /still shown in a chat: 1/);
  assert.equal(clears(env).length, 1, 'nothing is deleted before the confirmation');
  dlg.querySelector('.st-danger').click();
  await flush();
  assert.deepEqual(clears(env)[1].body, { id: ID('b'), order: 'newest', expect: 2 }, 'the confirmed count rides along');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile').length, 0, 'the grid reloads from the server');
  assert.match(doc.querySelector('.st-status').textContent, /Pictures deleted: 2/);
});

test('cancelling the confirmation deletes nothing', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, can_clear: true }, clear: () => [200, { count: 1, in_chat: 0, dry_run: true }] });
  env.doc.querySelectorAll('.ui-gallery__tile')[1].querySelector('.ui-gallery__tool--danger').click();
  await flush();
  assert.match(env.doc.querySelector('.st-dlg').textContent, /every newer one/);
  [...env.doc.querySelectorAll('.st-dlg .st-btn')].find((b) => b.textContent === 'Cancel').click();
  await flush();
  assert.equal(clears(env).length, 1);
  assert.deepEqual(clears(env)[0].body, { id: ID('b'), order: 'oldest', dry_run: true });
  assert.equal(env.doc.querySelectorAll('.ui-gallery__tile').length, 2);
});

test('a profile that may not delete gets no clear action', { skip: dom.skip }, async () => {
  const { doc } = await page({ state: { ...STATE, can_clear: false } });
  assert.equal(doc.querySelectorAll('.ui-gallery__tool--danger').length, 0);
});

test('no host-storage callout on the page (it lives in Settings and the first-load card)', { skip: dom.skip }, async () => {
  const { doc } = await page();
  assert.equal(doc.querySelector('.st-privacy, .host-notice'), null);
});

test('a 409 (pictures changed since the count) deletes nothing, re-counts and asks again', { skip: dom.skip }, async () => {
  let dry = 0;
  const env = await page({
    state: { ...STATE, can_clear: true },
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) { dry += 1; return [200, { count: dry === 1 ? 1 : 2, in_chat: 0, dry_run: true }]; }
      return b.expect === 2 ? [200, { deleted: 2, files: 2, in_chat: 0 }] : [409, { detail: 'The pictures changed since you confirmed; count again', error: { code: 'imagestudio_pictures_changed', message: 'The pictures changed since you confirmed; count again' } }];
    },
  });
  const { doc } = env;
  doc.querySelectorAll('.ui-gallery__tile')[1].querySelector('.ui-gallery__tool--danger').click();
  await flush();
  assert.match(doc.querySelector('.st-dlg').textContent, /Pictures to delete: 1/);
  doc.querySelector('.st-dlg .st-danger').click();
  await flush(30);
  assert.equal(dry, 2, 'counted again');
  assert.match(doc.querySelector('.st-dlg').textContent, /Pictures to delete: 2/, 'and asked again with the new number');
  assert.match(doc.querySelector('.st-status').textContent, /changed/);
  doc.querySelector('.st-dlg .st-danger').click();
  await flush(30);
  assert.deepEqual(clears(env).filter((c) => !c.body.dry_run).map((c) => c.body.expect), [1, 2]);
});

test('the other 409 (a generation is running) shows the server message and does not re-count', { skip: dom.skip }, async () => {
  let dry = 0;
  const msg = 'A generation is running; try again when it is done';
  const env = await page({
    state: { ...STATE, can_clear: true },
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) { dry += 1; return [200, { count: 1, in_chat: 0, dry_run: true }]; }
      return [409, { detail: msg, error: { code: 'imagestudio_generation_running_clear', message: msg } }];
    },
  });
  const { doc } = env;
  doc.querySelectorAll('.ui-gallery__tile')[1].querySelector('.ui-gallery__tool--danger').click();
  await flush();
  doc.querySelector('.st-dlg .st-danger').click();
  await flush(30);
  assert.equal(dry, 1, 'no second count');
  assert.match(doc.querySelector('.st-status').textContent, /generation is running/);
  assert.equal(doc.querySelector('.st-dlg .st-danger').disabled, false, 'the dialog stays, its button usable again');
});

test('a recount whose picture list fails says so instead of throwing', { skip: dom.skip }, async () => {
  let imagesCalls = 0;
  const env = await page({
    state: { ...STATE, can_clear: true },
    images: () => { imagesCalls += 1; return imagesCalls === 1 ? [200, { images: ROWS }] : [500, { detail: 'disk gone' }]; },
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) return [200, { count: 1, in_chat: 0, dry_run: true }];
      return [409, { detail: 'changed', error: { code: 'imagestudio_pictures_changed', message: 'changed' } }];
    },
  });
  const { doc } = env;
  doc.querySelectorAll('.ui-gallery__tile')[1].querySelector('.ui-gallery__tool--danger').click();
  await flush();
  doc.querySelector('.st-dlg .st-danger').click();
  await flush(30);
  assert.match(doc.querySelector('.st-status').textContent, /disk gone/);
});

test('no provider yet: a profile that may set one up gets a button that opens Settings there; others are told who can', { skip: dom.skip }, async () => {
  const none = { ...STATE, default: '', providers: PROVIDERS.map((p) => ({ ...p, configured: false })) };
  const env = await page({ state: { ...none, can_configure: true } });
  const btn = env.doc.querySelector('.st-none button');
  assert.ok(btn && !btn.hidden, 'the Set up button is shown');
  assert.equal(btn.textContent, 'Set up image generation');
  assert.equal(env.doc.querySelector('.st-none .st-muted').hidden, true);
  btn.click();
  assert.deepEqual(env.posted.at(-1)[0], { type: 'dispatch:open-settings', target: 'connections#images' });
  assert.equal(env.posted.at(-1)[1], 'http://127.0.0.1:8765');
  const env2 = await page({ state: { ...none, can_configure: false } });
  assert.equal(env2.doc.querySelector('.st-none button').hidden, true, 'no button that could only lead nowhere');
  assert.equal(env2.doc.querySelector('.st-none .st-muted').hidden, false);
  assert.match(env2.doc.querySelector('.st-none').textContent, /Ask an Admin to set one up/);
});

test('a picture the retention setting removed (410) becomes the "image expired" placeholder; a 404 stays as it is', { skip: dom.skip }, async () => {
  const env = await page();
  env.routes[`GET /media/${ID('a')}.png`] = () => [410, {}];
  env.routes[`GET /media/${ID('b')}.jpg`] = () => [404, {}];
  const imgs = [...env.doc.querySelectorAll('.ui-gallery__tile img')];
  assert.equal(imgs.length, 2);
  for (const img of imgs) img.dispatchEvent(new env.win.Event('error'));
  await flush();
  const ph = env.doc.querySelectorAll('.media-expired');
  assert.equal(ph.length, 1);
  assert.equal(ph[0].getAttribute('aria-label'), EN.expired);
  assert.equal(ph[0].dataset.expiredSrc, `/media/${ID('a')}.png`);
  assert.equal(env.doc.querySelectorAll('.ui-gallery__tile[data-ui-state="broken"]').length, 1, 'the 404 picture is only broken');
  assert.ok(EN.expired, 'the app locale carries the placeholder text');
});

test('with no saved preference the grid is newest first; a saved preference still wins', { skip: dom.skip }, async () => {
  const fresh = await page({ sort: null });
  assert.equal(fresh.doc.getElementById('st-sort').value, 'newest');
  assert.deepEqual(tiles(fresh.doc), [ID('b'), ID('a')]);
  const saved = await page({ sort: 'oldest' });
  assert.equal(saved.doc.getElementById('st-sort').value, 'oldest');
  assert.deepEqual(tiles(saved.doc), [ID('a'), ID('b')]);
});

test('Shift+Enter generates too; IME composition, key repeat and a bounce start only one job', { skip: dom.skip }, async () => {
  let release;
  const env = await page({
    generate: () => new Promise((res) => { release = () => res([200, { images: [], asked: 1 }]); }),
  });
  const box = env.doc.getElementById('st-prompt');
  box.value = 'a dog';
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  key(env, box, { key: 'Enter', shiftKey: true, isComposing: true });
  key(env, box, { key: 'Enter', shiftKey: true, repeat: true });
  await flush();
  assert.equal(gens(env).length, 0, 'composition and repeat never fire');
  const ev = key(env, box, { key: 'Enter', shiftKey: true });
  assert.equal(ev.defaultPrevented, true);
  key(env, box, { key: 'Enter', ctrlKey: true });
  key(env, box, { key: 'Enter', metaKey: true });
  await flush();
  assert.equal(gens(env).length, 1, 'one keypress (even a bouncing one) = one job');
  release();
  await flush();
});

// ---------------------------------------------------------------- Delete by age

const DEL_STATE = { ...STATE, can_clear: true };
const delBtn = (doc) => doc.getElementById('st-delete');

test('no Delete button for a profile that may not delete', { skip: dom.skip }, async () => {
  const { doc } = await page({ state: { ...STATE, can_clear: false } });
  assert.ok(!delBtn(doc) || delBtn(doc).hidden, 'no Delete button');
});

test('Delete asks for a scope, counts on the server, confirms with the number, then deletes by that scope', { skip: dom.skip }, async () => {
  let rows = ROWS;
  const counts = { hour: 14, day: 1, all: 2 };
  const env = await page({
    state: DEL_STATE,
    images: () => [200, { images: rows }],
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) return [200, { count: counts[b.since], in_chat: 0, dry_run: true }];
      rows = [];
      return [200, { deleted: counts[b.since], files: 1, in_chat: 0 }];
    },
  });
  const { doc, win } = env;
  assert.ok(delBtn(doc), 'a Delete button sits by the results');
  delBtn(doc).click();
  await flush();
  const dlg = doc.querySelector('.st-dlg');
  const scope = dlg.querySelector('select');
  assert.deepEqual([...scope.options].map((o) => o.value), ['hour', 'day', 'all']);
  assert.deepEqual([...scope.options].map((o) => o.textContent), ['Past hour', 'Past day', 'All my pictures']);
  assert.deepEqual(clears(env)[0].body, { since: 'hour', dry_run: true });
  assert.match(dlg.textContent, /Delete 14 pictures from the past hour\?/);
  assert.equal(clears(env).length, 1, 'nothing is deleted before the confirmation');
  scope.value = 'day';
  scope.dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush();
  assert.match(dlg.textContent, /Delete 1 picture from the past day\?/);
  scope.value = 'all';
  scope.dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush();
  assert.match(dlg.textContent, /Delete all 2 of your pictures\?/);
  dlg.querySelector('.st-danger').click();
  await flush(30);
  assert.deepEqual(clears(env).at(-1).body, { since: 'all', expect: 2 }, 'the confirmed count rides along; no client clock');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile').length, 0);
  assert.match(doc.querySelector('.st-status').textContent, /Pictures deleted: 2/);
});

test('Delete with nothing in range is disabled', { skip: dom.skip }, async () => {
  const env = await page({ state: DEL_STATE, clear: () => [200, { count: 0, in_chat: 0, dry_run: true }] });
  delBtn(env.doc).click();
  await flush();
  assert.match(env.doc.querySelector('.st-dlg').textContent, /No pictures in that range/);
  assert.equal(env.doc.querySelector('.st-dlg .st-danger').disabled, true);
});

test('Delete: a 409 re-counts and asks again, Cancel deletes nothing', { skip: dom.skip }, async () => {
  let dry = 0;
  const env = await page({
    state: DEL_STATE,
    clear: (opts) => {
      const b = JSON.parse(opts.body);
      if (b.dry_run) { dry += 1; return [200, { count: dry === 1 ? 1 : 3, in_chat: 0, dry_run: true }]; }
      return [409, { detail: 'x', error: { code: 'imagestudio_pictures_changed', message: 'x' } }];
    },
  });
  const { doc } = env;
  delBtn(doc).click();
  await flush();
  doc.querySelector('.st-dlg .st-danger').click();
  await flush(30);
  assert.equal(dry, 2);
  assert.match(doc.querySelector('.st-dlg').textContent, /Delete 3 pictures/);
  [...doc.querySelectorAll('.st-dlg .st-btn')].find((b) => b.textContent === 'Cancel').click();
  await flush();
  assert.equal(clears(env).filter((c) => !c.body.dry_run).length, 1, 'only the refused attempt');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile').length, 2);
});

// ---------------------------------------------------------------- several at once

function holdGenerate() {
  const held = [];
  const fn = (opts) => new Promise((res) => held.push({ opts, ok: (images) => res([200, { images, asked: 1 }]), fail: (code, detail) => res([code, { detail }]) }));
  return { held, fn };
}
const pending = (doc) => [...doc.querySelectorAll('.ui-gallery__tile:is([data-ui-state="busy"], [data-ui-state="failed"])')];
const fill = (env, prompt) => {
  const box = env.doc.getElementById('st-prompt');
  box.value = prompt;
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
};
const newRow = (c) => ({ ...ROWS[0], id: ID(c), url: `/media/${ID(c)}.png`, prompt: `pic ${c}` });

test('Generate stays usable while earlier ones run: each request gets its own dots tile, newest first', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ sort: 'newest', generate: h.fn });
  const { doc } = env;
  const go = doc.getElementById('st-generate');
  fill(env, 'first cat');
  go.click();
  await flush();
  assert.equal(go.disabled, false, 'the button is still usable');
  fill(env, 'second cat');
  go.click();
  await flush();
  fill(env, 'third cat');
  go.click();
  await flush();
  assert.equal(h.held.length, 3, 'three requests overlap');
  const tilesNow = pending(doc);
  assert.equal(tilesNow.length, 3);
  assert.ok(tilesNow.every((t) => t.querySelector('.ui-spinner')), 'each one waits');
  assert.match(tilesNow[0].textContent, /third cat/, 'newest at the top');
  assert.equal(doc.querySelector('.ui-gallery__tile'), tilesNow[0]);
  // The middle one lands: only its tile is swapped for a picture.
  h.held[1].ok([newRow('c')]);
  await flush(30);
  assert.equal(pending(doc).length, 2);
  assert.ok(tiles(doc).includes(ID('c')));
  h.held[0].ok([newRow('d')]); h.held[2].ok([newRow('e')]);
  await flush(30);
  assert.equal(pending(doc).length, 0);
  assert.equal(tiles(doc).length, 5);
});

test('with oldest first the placeholders sit at the end', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ sort: 'oldest', generate: h.fn });
  fill(env, 'x');
  env.doc.getElementById('st-generate').click();
  await flush();
  assert.equal([...env.doc.querySelectorAll('.ui-gallery__tile')].pop().dataset.uiState, 'busy');
});

test('a failed job keeps its tile with the error, Retry re-sends it, Dismiss removes it', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ generate: h.fn });
  const { doc } = env;
  fill(env, 'doomed');
  doc.getElementById('st-generate').click();
  await flush();
  h.held[0].fail(429, '4 pictures are already being made; wait for one to finish');
  await flush(30);
  const tile = doc.querySelector('.ui-gallery__tile:is([data-ui-state="busy"], [data-ui-state="failed"])');
  assert.equal(tile.dataset.uiState, 'failed');
  assert.match(tile.textContent, /already being made/);
  assert.equal(tile.querySelectorAll('.ui-spinner').length, 0, 'no dots once it failed');
  [...tile.querySelectorAll('button')].find((b) => b.textContent === 'Retry').click();
  await flush();
  assert.equal(h.held.length, 2);
  assert.equal(JSON.parse(h.held[1].opts.body).prompt, 'doomed');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile .ui-spinner').length, 1, 'running again');
  h.held[1].fail(502, 'provider said no');
  await flush(30);
  [...doc.querySelector('.ui-gallery__tile:is([data-ui-state="busy"], [data-ui-state="failed"])').querySelectorAll('button')].find((b) => b.textContent === 'Dismiss').click();
  assert.equal(pending(doc).length, 0);
});

test('several chosen go to a chat one after the other, the caption with the first; a retry goes on where it stopped', { skip: dom.skip }, async () => {
  let fails = 1;
  const env = await page({
    state: { ...STATE, can_send: true },
    extra: {
      'GET /api/apps/imagestudio/targets': () => [200, { threads: [{ id: 't1', bot: 'Juniper', title: 'x' }] }],
      'POST /api/inject': (o) => (JSON.parse(o.body).media_url === ROWS[1].url && fails-- > 0 ? [502, { detail: 'no' }] : [200, { ok: true }]),
    },
  });
  const { doc } = env;
  doc.getElementById('st-select').click();
  for (const tile of doc.querySelectorAll('.ui-gallery__face')) tile.click();
  assert.equal(env.posted.filter(([m]) => m.type === 'dispatch:lightbox').length, 0, 'a press chooses now');
  [...doc.querySelectorAll('.ui-gallery__bar button')].find((b) => b.textContent === EN['tile.send']).click();
  await flush();
  doc.getElementById('st-send-caption').value = 'both';
  doc.querySelector('.st-dlg .st-primary').click();
  await flush(30);
  doc.querySelector('.st-dlg .st-primary').click();
  await flush(30);
  assert.deepEqual(env.calls.filter((c) => c.key === 'POST /api/inject').map((c) => [c.body.media_url, c.body.content]), [[ROWS[0].url, 'both'], [ROWS[1].url, ''], [ROWS[1].url, '']]);
  assert.equal(doc.querySelector('.st-dlg'), null);
});

test('the page stops at the profile cap before asking the server', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ generate: h.fn, state: { ...STATE, max_in_flight: 2, in_flight: 0 } });
  fill(env, 'p');
  const go = env.doc.getElementById('st-generate');
  go.click(); await flush(); go.click(); await flush(); go.click(); await flush();
  assert.equal(h.held.length, 2);
  assert.match(env.doc.querySelector('.st-status').textContent, /2 pictures are already being made/);
});

// ---------------------------------------------------------------- the prompt stays with its picture

test('the prompt is captured when Generate is pressed: later typing never relabels a running job', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ generate: h.fn });
  const { doc } = env;
  fill(env, 'a red fox');
  doc.getElementById('st-generate').click();
  await flush();
  fill(env, 'a blue whale');                       // typed while the first one renders
  assert.equal(JSON.parse(h.held[0].opts.body).prompt, 'a red fox');
  assert.match(pending(doc)[0].textContent, /a red fox/);
  h.held[0].ok([{ ...newRow('f'), prompt: 'a red fox' }]);
  await flush(30);
  const tile = doc.querySelector(`.ui-gallery__tile[data-id="${ID('f')}"]`);
  assert.match(tile.querySelector('.ui-gallery__name').textContent, /a red fox/);
});

test('overlapping jobs finishing out of order keep their own prompts', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ generate: h.fn });
  const go = env.doc.getElementById('st-generate');
  fill(env, 'one'); go.click(); await flush();
  fill(env, 'two'); go.click(); await flush();
  h.held[1].ok([{ ...newRow('2'), prompt: 'two' }]);
  await flush(30);
  h.held[0].ok([{ ...newRow('1'), prompt: 'one' }]);
  await flush(30);
  const prompt = (c) => env.doc.querySelector(`.ui-gallery__tile[data-id="${ID(c)}"] .ui-gallery__name`).textContent;
  assert.equal(prompt('1'), 'one');
  assert.equal(prompt('2'), 'two');
});

test('sending a picture to a chat carries its prompt, model and seed so Details can show them', { skip: dom.skip }, async () => {
  const env = await page({
    state: { ...STATE, can_send: true },
    extra: {
      'GET /api/apps/imagestudio/targets': () => [200, { threads: [{ id: 't1', bot: 'Juniper', title: 'x' }] }],
      'POST /api/inject': () => [200, { ok: true }],
    },
  });
  const { doc } = env;
  doc.querySelectorAll('.ui-gallery__tile')[1].querySelectorAll('.ui-gallery__tool')[3].click();   // oldest first: tile 1 = b
  await flush();
  doc.querySelector('.st-dlg .st-primary').click();
  await flush(30);
  const call = env.calls.find((c) => c.key === 'POST /api/inject');
  assert.ok(call, 'it posted');
  assert.deepEqual(call.body.metadata, {
    source: 'image-studio', image_id: ID('b'), prompt: 'second', model: 'minimax · image-01', seed: 5,
  });
});

// ---- 4.3 chat fixes

test('A failed job shows its reason once (on its tile), not again in the status line', { skip: dom.skip }, async () => {
  const h = holdGenerate();
  const env = await page({ generate: h.fn });
  const { doc } = env;
  fill(env, 'doomed');
  doc.getElementById('st-generate').click();
  await flush();
  h.held[0].fail(502, 'The picture server answered: not found');
  await flush(30);
  assert.match(doc.querySelector('.st-sr[role="alert"]').textContent, /not found/, 'spoken, not shown');
  doc.querySelectorAll('.st-sr').forEach((n) => n.remove());
  const hits = (doc.body.textContent.match(/answered: not found/g) || []).length;
  assert.equal(hits, 1);
});

test('A provider with no price note gets no "metered provider" note', { skip: dom.skip }, async () => {
  const custom = { id: 'custom', label: 'Custom (OpenAI-compatible)', shape: 'openai-images', configured: true, model: 'x', models: [], price_note: '', supports: { reference: false, optimizer: false, seed: false, max_n: 4 } };
  const env = await page({ state: { ...STATE, providers: [custom], default: 'custom' } });
  assert.doesNotMatch(env.doc.body.textContent, /metered/);
});

test('"no bots" points to Settings → Characters', () => {
  assert.match(EN['avatar.no_bots'], /Settings → Characters/);
  assert.doesNotMatch(EN['avatar.no_bots'], /My bots/);
});

const AIR = 'urn:air:sdxl:checkpoint:civitai:133005@1759168';
const CIVITAI = { id: 'civitai', label: 'Civitai', shape: 'civitai', configured: true, model: AIR, models: [AIR], model_names: { [AIR]: 'Juggernaut XL' }, price_note: 'Billed in Buzz.', estimate: true, supports: { reference: false, optimizer: false, seed: true, max_n: 4 } };
const CSTATE = { ...STATE, providers: [PROVIDERS[0], CIVITAI], default: 'civitai' };

test('civitai: the model names are the options of the dropdown, seed shown, optimizer/reference hidden, count max 4', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE });
  const { doc } = env;
  const sel = doc.getElementById('st-model-select');
  assert.equal(sel.hidden, false, 'a short list is a dropdown');
  assert.equal(doc.getElementById('st-model').hidden, true, 'and no text box beside it');
  const opt = sel.querySelector('option');
  assert.equal(opt.value, AIR);
  assert.equal(opt.textContent, 'Juggernaut XL');
  assert.equal(doc.getElementById('st-count').max, '4');
  assert.equal(doc.getElementById('st-seed').closest('[hidden]'), null);
  assert.equal(doc.getElementById('st-model').placeholder, EN['model.civitai_placeholder']);
});

test('civitai: the estimate line follows one debounced call per change and a failure never blocks Generate', { skip: dom.skip }, async () => {
  let fail = false;
  const env = await page({ state: CSTATE, extra: { 'POST /api/apps/imagestudio/estimate': () => (fail === 'detail' ? [422, { detail: 'Paste a Civitai checkpoint link or AIR' }] : fail ? [502, {}] : [200, { buzz: 14, n: 1 }]) } });
  const { doc, win } = env;
  const est = () => env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/estimate').length;
  const prompt = doc.getElementById('st-prompt');
  const type = (v) => { prompt.value = v; prompt.dispatchEvent(new win.Event('input', { bubbles: true })); };
  type('a'); type('a f'); type('a fox');
  await sleep(750); await flush();
  assert.equal(est(), 1, 'typing bursts collapse to one call');
  assert.match(doc.querySelector('.st-estimate').textContent, /About 14 Buzz for 1 picture/);
  type('a fox'); await sleep(700);
  assert.equal(est(), 1, 'same form, no new call');
  fail = true; type('a fox again'); await sleep(750); await flush();
  assert.equal(doc.querySelector('.st-estimate').textContent, EN['cost.estimate_failed']);
  assert.equal(doc.getElementById('st-generate').disabled, false);
  // A refusal with a sentence (a bad model, a refused prompt) shows the server's own words.
  fail = 'detail'; type('a fox once more'); await sleep(750); await flush();
  assert.equal(doc.querySelector('.st-estimate').textContent, 'Paste a Civitai checkpoint link or AIR');
  assert.equal(doc.getElementById('st-generate').disabled, false);
});

const ROW1 = { air: 'urn:air:sdxl:checkpoint:civitai:11@22', name: 'Cool <b>XL</b>', base: 'Illustrious', downloads: 286000, likes: 9, nsfw: true, url: 'https://civitai.com/models/11' };
const ROW2 = { air: 'urn:air:sdxl:checkpoint:civitai:12@23', name: 'Plain Model', base: 'Pony', downloads: 1, likes: 1, nsfw: false, url: 'https://civitai.com/models/12' };
const BAL = () => [200, { balances: { blue: 56, yellow: 1234 }, checked: '2026-11-02T10:00:00+00:00' }];

test('civitai: the Pay with select and Buzz line show for Civitai only; the choice is remembered and sent', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE, extra: {
    'GET /api/apps/imagestudio/civitai/balance': BAL,
    'POST /api/apps/imagestudio/estimate': () => [200, { buzz: 14, n: 1 }],
    'POST /api/apps/imagestudio/generate': () => [200, { images: [{ ...ROWS[0], id: ID('c'), url: `/media/${ID('c')}.png`, provider: 'civitai', currency: 'yellow' }], asked: 1 }],
  } });
  const { doc, win } = env;
  const pay = doc.getElementById('st-pay');
  assert.equal(pay.closest('.st-field').hidden, false);
  assert.deepEqual([...pay.options].map((o) => o.textContent), ['Civitai decides', 'Blue Buzz', 'Yellow Buzz']);
  assert.equal(doc.querySelector('.st-buzz-text').textContent, 'Buzz: 1,234 yellow · 56 blue');
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a fox'; prompt.dispatchEvent(new win.Event('input', { bubbles: true }));
  await sleep(750); await flush();
  const est = () => env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/estimate');
  assert.equal(est().length, 1);
  pay.value = 'yellow'; pay.dispatchEvent(new win.Event('change', { bubbles: true }));
  await sleep(750); await flush();
  assert.equal(est().length, 2, 'changing the Buzz type re-estimates');
  assert.equal(est()[1].body.currency, 'yellow');
  assert.equal(win.localStorage.getItem('dispatch-imagestudio-pay'), 'yellow');
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(gens(env)[0].body.currency, 'yellow');
  const balances = () => env.calls.filter((c) => c.key === 'GET /api/apps/imagestudio/civitai/balance').length;
  assert.equal(balances(), 2, 'the balance is read again after a Civitai picture');
  // Another provider: none of it shows.
  doc.getElementById('st-provider').value = 'minimax';
  doc.getElementById('st-provider').dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(pay.closest('.st-field').hidden, true);
  assert.equal(doc.getElementById('st-browse').hidden, true);
  assert.equal(doc.querySelector('.st-buzz').hidden, true);
});

test('civitai: a saved Buzz type is selected on load; nothing about Buzz shows for a non-Civitai default', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE, extra: { 'GET /api/apps/imagestudio/civitai/balance': BAL } });
  assert.equal(env.doc.getElementById('st-pay').value, '');
  const env2 = await page({ state: CSTATE, pay: 'blue', extra: { 'GET /api/apps/imagestudio/civitai/balance': BAL } });
  assert.equal(env2.doc.getElementById('st-pay').value, 'blue');
  const env3 = await page();
  assert.equal(env3.calls.filter((c) => c.key.includes('/civitai/')).length, 0, 'MiniMax never asks about Civitai');
  assert.equal(env3.doc.querySelector('.st-buzz').hidden, true);
});

test('civitai: Refresh asks again; a key without the scope gets one plain sentence and a link', { skip: dom.skip }, async () => {
  let scope = false;
  const env = await page({ state: { ...CSTATE, can_configure: true }, extra: {
    'GET /api/apps/imagestudio/civitai/balance': () => (scope ? [200, { balances: null, scope_missing: true, help_url: 'https://civitai.com/user/account' }] : BAL()),
  } });
  const { doc } = env;
  const n = () => env.calls.filter((c) => c.key === 'GET /api/apps/imagestudio/civitai/balance').length;
  assert.equal(n(), 1, 'loaded once when Civitai is the provider');
  assert.equal(doc.querySelector('.st-buzz-scope').hidden, true);
  scope = true;
  doc.getElementById('st-buzz-refresh').click();
  await flush();
  assert.equal(n(), 2);
  const note = doc.querySelector('.st-buzz-scope');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, EN['buzz.scope']);
  const link = doc.querySelector('.st-buzz-links a');
  assert.equal(link.hidden, false);
  assert.equal(link.getAttribute('href'), 'https://civitai.com/user/account');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('rel'), /noopener/);
  assert.equal(doc.querySelector('.st-buzz-links button').hidden, false, 'the Owner can jump to Settings');
  assert.equal(doc.querySelector('.st-buzz-text').textContent, '');
});

test('civitai: a balance failure shows the server sentence; a profile that cannot configure gets no Settings link', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE, extra: { 'GET /api/apps/imagestudio/civitai/balance': () => [429, { detail: 'Wait a few seconds before checking the Buzz balance again' }] } });
  assert.equal(env.doc.querySelector('.st-buzz-text').textContent, 'Wait a few seconds before checking the Buzz balance again');
  const env2 = await page({ state: CSTATE, extra: { 'GET /api/apps/imagestudio/civitai/balance': () => [200, { balances: null, scope_missing: true, help_url: 'https://civitai.com/user/account' }] } });
  assert.equal(env2.doc.querySelector('.st-buzz-links button').hidden, true);
});

test('civitai Browse: opens a list, a row fills the Model box with the AIR and its name, Refresh bypasses the cache, text is never markup', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE, extra: {
    'GET /api/apps/imagestudio/civitai/balance': BAL,
    'POST /api/apps/imagestudio/estimate': () => [200, { buzz: 14, n: 1 }],
    'GET /api/apps/imagestudio/civitai/models': () => [200, { models: [ROW1, ROW2, { air: 'junk', name: 'Bad' }], sort: 'week' }],
  } });
  const { doc, win } = env;
  const calls = () => env.calls.filter((c) => c.key.startsWith('GET /api/apps/imagestudio/civitai/models'));
  const btn = doc.getElementById('st-browse');
  const panel = doc.getElementById('st-browse-panel');
  assert.equal(btn.hidden, false);
  assert.equal(panel.hidden, true);
  btn.click(); await flush();
  assert.equal(panel.hidden, false);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(calls().length, 1);
  const rows = [...doc.querySelectorAll('.st-browse-row')];
  assert.equal(rows.length, 2, 'a malformed row never reaches the list');
  assert.equal(rows[0].querySelector('.st-browse-name').textContent, 'Cool <b>XL</b> · Illustrious · 286k downloads');
  assert.equal(rows[0].querySelector('b'), null, 'names are text, not markup');
  assert.equal(rows[0].querySelector('.st-badge').textContent, '18+');
  assert.equal(rows[1].querySelector('.st-badge'), null);
  assert.equal(rows[1].querySelector('.st-browse-name').textContent, 'Plain Model · Pony · 1 download');
  assert.equal(rows[0].tagName, 'BUTTON');
  doc.getElementById('st-browse-sort').value = 'rated';
  doc.getElementById('st-browse-sort').dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush();
  assert.match(calls()[0].url, /sort=week$/);
  assert.match(calls()[1].url, /sort=rated$/);
  assert.equal(calls().length, 2);
  [...doc.querySelectorAll('#st-browse-panel .st-row .st-btn')].find((b) => b.textContent === 'Refresh').click();
  await flush();
  assert.equal(calls().length, 3);
  assert.match(calls()[2].url, /sort=rated&fresh=true$/);
  doc.querySelectorAll('.st-browse-row')[0].click();
  await flush(); await sleep(700); await flush();
  const model = modelControl(doc);
  assert.equal(model.value, ROW1.air);
  assert.equal(panel.hidden, true, 'the panel closes after a pick');
  assert.ok([...doc.querySelectorAll('#st-model-select option')].some((o) => o.value === ROW1.air && o.textContent === ROW1.name));
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a fox'; prompt.dispatchEvent(new win.Event('input', { bubbles: true }));
  await sleep(750); await flush();
  const est = env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/estimate');
  assert.equal(est.at(-1).body.model, ROW1.air, 'the estimate follows the picked model');
});

test('civitai Browse: a failure and an empty list say so in words', { skip: dom.skip }, async () => {
  let mode = 'fail';
  const env = await page({ state: CSTATE, extra: {
    'GET /api/apps/imagestudio/civitai/balance': BAL,
    'GET /api/apps/imagestudio/civitai/models': () => (mode === 'fail' ? [502, {}] : [200, { models: [], sort: 'week' }]),
  } });
  const { doc } = env;
  doc.getElementById('st-browse').click(); await flush();
  const msg = doc.querySelector('#st-browse-panel .st-muted[role="status"]');
  assert.equal(msg.textContent, EN['browse.failed']);
  mode = 'empty';
  [...doc.querySelectorAll('#st-browse-panel .st-row .st-btn')].find((b) => b.textContent === 'Refresh').click();
  await flush();
  assert.equal(msg.textContent, EN['browse.empty']);
});

test('blocked state shows the not-allowed text and no setup button', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, providers: [], default: null, blocked: true, can_configure: true } });
  const none = env.doc.querySelector('.st-none');
  assert.equal(none.hidden, false);
  assert.match(none.textContent, /can't use the image generators/);
  assert.equal(none.querySelector('button').hidden, true);
});

const H3_PROVIDERS = PROVIDERS.map((p) => (p.id !== 'minimax' ? p : {
  ...p, models: ['MiniMax-H3-Image', 'image-01'], models_source: 'documented', models_checked_at: '2026-11-11T05:00:00+00:00', label: 'MiniMax',
  prompt_max_by_model: { 'image-01': 1500, 'MiniMax-H3-Image': 4000 },
  supports_by_model: {
    'image-01': { reference: true, optimizer: true, seed: true, max_n: 9 },
    'MiniMax-H3-Image': { reference: false, optimizer: true, seed: false, max_n: 10 },
  },
}));

test('the refresh button shows only with can_refresh_models; the note names the source', { skip: dom.skip }, async () => {
  const no = await page({ state: { ...STATE, providers: H3_PROVIDERS } });
  assert.equal(no.doc.getElementById('st-model-refresh').hidden, true);
  assert.match(no.doc.querySelector('.st-modelnote').textContent, /From MiniMax's docs \(checked 2026-11-11\)/);
  const yes = await page({ state: { ...STATE, providers: H3_PROVIDERS, can_refresh_models: true } });
  assert.equal(yes.doc.getElementById('st-model-refresh').hidden, false);
});

test('an H3 model shows the slow-and-billed hint near Generate; image-01 does not', { skip: dom.skip }, async () => {
  const { doc, win } = await page({ state: { ...STATE, providers: H3_PROVIDERS } });
  const hint = doc.querySelector('.st-h3hint');
  assert.equal(hint.hidden, true);
  setModel(doc, win, 'MiniMax-H3-Image');
  assert.equal(hint.hidden, false);
  assert.match(hint.textContent, /^MiniMax H3 pictures can take a few minutes.*never repeated automatically.*billed/);
  setModel(doc, win, 'image-01');
  assert.equal(hint.hidden, true);
});

test('a refresh inside the cooldown says so instead of "Updated"', { skip: dom.skip }, async () => {
  const env = await page({
    state: { ...STATE, providers: H3_PROVIDERS, can_refresh_models: true },
    extra: { 'POST /api/apps/imagestudio/models/refresh': () => [200, {
      providers: H3_PROVIDERS, default: 'minimax', results: { minimax: { source: 'documented', count: 4, error: null, cached: true } } }] },
  });
  env.doc.getElementById('st-model-refresh').click();
  await flush(); await flush();
  assert.match(env.doc.querySelector('.st-status').textContent, /Just refreshed/);
  assert.doesNotMatch(env.doc.querySelector('.st-status').textContent, /Updated/);
});

test('a failed refresh request says so without an empty provider name', { skip: dom.skip }, async () => {
  const env = await page({
    state: { ...STATE, providers: H3_PROVIDERS, can_refresh_models: true },
    extra: { 'POST /api/apps/imagestudio/models/refresh': () => [500, { detail: 'boom' }] },
  });
  env.doc.getElementById('st-model-refresh').click();
  await flush(); await flush();
  assert.match(env.doc.querySelector('.st-status').textContent, /^Couldn't refresh the model lists:/);
  assert.equal(env.doc.getElementById('st-model-refresh').disabled, false, 'the button is usable again');
});

test('picking an H3 model lifts the prompt limit and hides seed and reference', { skip: dom.skip }, async () => {
  const { doc, win } = await page({ state: { ...STATE, providers: H3_PROVIDERS } });
  assert.equal(doc.querySelector('.st-counter').textContent, '0 / 1,500');
  setModel(doc, win, 'MiniMax-H3-Image');
  assert.equal(doc.querySelector('.st-counter').textContent, '0 / 4,000');
  assert.equal(doc.getElementById('st-seed').closest('.st-field').hidden, true);
  assert.equal(doc.getElementById('st-count').max, '10');
});

test('Refresh swaps in the new provider rows, keeps the selection and says what changed', { skip: dom.skip }, async () => {
  const fresh = H3_PROVIDERS.map((p) => (p.id === 'minimax' ? { ...p, models: ['MiniMax-H3-Image', 'image-01', 'image-01-live'] } : p));
  const env = await page({
    state: { ...STATE, providers: H3_PROVIDERS, can_refresh_models: true },
    extra: { 'POST /api/apps/imagestudio/models/refresh': () => [200, {
      providers: fresh, default: 'minimax', results: { minimax: { source: 'endpoint', count: 3, error: null, cached: false } } }] },
  });
  const { doc, win } = env;
  setModel(doc, win, 'MiniMax-H3-Image');
  doc.getElementById('st-model-refresh').click();
  await flush(); await flush();
  assert.equal(env.calls.filter((c) => c.key === 'POST /api/apps/imagestudio/models/refresh').length, 1);
  assert.equal(modelControl(doc).value, 'MiniMax-H3-Image');
  assert.equal(doc.getElementById('st-provider').value, 'minimax');
  assert.equal(doc.querySelectorAll('#st-model-select option').length, 3);
  assert.match(doc.querySelector('.st-status').textContent, /Updated: 3 models for MiniMax/);
  assert.equal(doc.getElementById('st-model-refresh').disabled, false);
});
// ------------------------------------------- the model names and the image server

const WF = { id: 'workflows', label: 'Image server', shape: 'workflows', configured: true, model: '',
  models: [], model_names: {}, gallery: true,
  supports: { reference: false, optimizer: false, seed: false, max_n: 10, batch: false } };
const WSTATE = { ...STATE, providers: [WF], default: 'workflows' };
const WORKFLOWS = { workflows: [{ name: 'wf-a', display_name: 'Workflow A', state: 'ready',
  stale: false, thumb: '/ui/api/image?f=_previews/wf-a.png' }] };

test('a short model list is a dropdown of names; the id rides in the title, and no wall of pills', { skip: dom.skip }, async () => {
  const env = await page({ state: CSTATE });
  const { doc } = env;
  const opt = doc.querySelector('#st-model-select option');
  assert.equal(opt.value, AIR, 'the option carries the model id');
  assert.equal(opt.textContent, 'Juggernaut XL', 'and the display name');
  assert.equal(opt.getAttribute('title'), AIR, 'the id is in the title: it is far too long for the label');
  assert.equal(doc.querySelectorAll('.st-model-pick').length, 0, 'no wall of pills');
  // The name in the dropdown is what Generate sends.
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a cat';
  prompt.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(gens(env)[0].body.model, AIR);
});

test('the image server: a tile per workflow, and the picture comes through this server', { skip: dom.skip }, async () => {
  const env = await page({ state: WSTATE, extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WORKFLOWS] } });
  const { doc } = env;
  const grid = doc.getElementById('st-workflows');
  assert.equal(grid.hidden, false);
  const tiles = [...grid.querySelectorAll('button')];
  assert.equal(tiles.length, 1);
  const img = tiles[0].querySelector('img');
  assert.ok(img, 'the tile shows the picture it made last');
  assert.equal(img.getAttribute('src'),
    '/api/apps/imagestudio/workflows/thumb?u=%2Fui%2Fapi%2Fimage%3Ff%3D_previews%2Fwf-a.png');
  tiles[0].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-a');
});

test('the image server: No-Image Mode asks for no picture at all', { skip: dom.skip }, async () => {
  const env = await page({ nim: true, state: WSTATE, extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WORKFLOWS] } });
  const { doc } = env;
  const grid = doc.getElementById('st-workflows');
  assert.equal(grid.querySelectorAll('img').length, 0, 'no picture is fetched in No-Image Mode');
  assert.match(grid.textContent, /Workflow A/);
});

test('another provider never shows the workflow grid', { skip: dom.skip }, async () => {
  const env = await page({ state: STATE, extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WORKFLOWS] } });
  const { doc } = env;
  assert.equal(doc.getElementById('st-workflows').hidden, true);
});

// ------------------------------------------- the picker under the Model field

const WROWS = [
  { name: 'wf-alpha', display_name: 'Alpha Portrait', state: 'ready', stale: false, thumb: '/ui/api/image?f=_previews/wf-alpha.png' },
  { name: 'wf-beta', display_name: 'Beta Landscape', state: 'ready', stale: false, thumb: '/ui/api/image?f=_previews/wf-beta.png' },
  { name: 'wf-gamma', display_name: 'Gamma Sketch', state: 'ready', stale: false, thumb: '/ui/api/image?f=_previews/wf-gamma.png' },
];
const WPAGE = { workflows: WROWS };
const wpage = (opts = {}) => page({
  state: WSTATE, extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WPAGE] }, ...opts,
});
const picker = (doc) => doc.getElementById('st-picker');
const wfTiles = (doc) => [...doc.querySelectorAll('#st-workflows .st-wf-tile')];
const shownTiles = (doc) => wfTiles(doc).filter((b) => !b.closest('li').hidden);
const type = (env, input, value) => {
  input.value = value;
  input.dispatchEvent(new env.win.Event('input', { bubbles: true }));
};
// The gallery is a closed section: the small arrow in its header opens it.
const chevron = (doc) => doc.getElementById('st-picker-chevron');
const pickerBody = (doc) => doc.getElementById('st-picker-body');
const pickerHead = (doc) => doc.querySelector('.st-pickerhead');
const openGallery = (doc) => { chevron(doc).click(); return pickerBody(doc); };

test('the image server: ONE picker sits under the Model field and lists the workflows by name', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  const card = picker(doc);
  assert.equal(card.hidden, false, 'the picker card is there');
  // Under the Model field, not at the bottom of the page: the card comes after
  // the Model field inside the same row.
  const row = card.closest('.st-modelrow');
  assert.ok(row, 'the card lives in the provider/model row');
  const kids = [...row.children];
  const modelField = [...row.querySelectorAll('.st-field')].find((f) => f.querySelector('#st-model'));
  assert.ok(modelField);
  assert.ok(kids.indexOf(card) > kids.indexOf(modelField), 'the picker comes after the Model field');
  // The search box is labelled and the count says how many there are.
  const search = doc.getElementById('st-picker-search');
  assert.equal(search.getAttribute('aria-label'), EN['picker.search_workflows']);
  assert.match(doc.querySelector('.st-picker-count').textContent, /3 of 3/);
  // The workflows are listed by their display names, each with its own tile.
  openGallery(doc);
  assert.deepEqual(wfTiles(doc).map((b) => b.querySelector('.st-wf-name').textContent),
    ['Alpha Portrait', 'Beta Landscape', 'Gamma Sketch']);
  // The gallery is not on the page twice: there is one list of workflows.
  assert.equal(doc.querySelectorAll('#st-workflows').length, 1);
});

test('the image server: typing in the search box narrows the list and the count follows', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc } = env;
  openGallery(doc);
  type(env, doc.getElementById('st-picker-search'), 'beta');
  assert.deepEqual(shownTiles(doc).map((b) => b.querySelector('.st-wf-name').textContent), ['Beta Landscape']);
  assert.match(doc.querySelector('.st-picker-count').textContent, /1 of 3/);
  // The display name and the name itself both match.
  type(env, doc.getElementById('st-picker-search'), 'gamma');
  assert.deepEqual(shownTiles(doc).map((b) => b.dataset.name), ['wf-gamma']);
  // Nothing matches: the list says so instead of looking empty.
  type(env, doc.getElementById('st-picker-search'), 'zzz');
  assert.equal(shownTiles(doc).length, 0);
  assert.equal(doc.querySelector('.st-picker-empty').hidden, false);
  assert.match(doc.querySelector('.st-picker-empty').textContent, /zzz/);
  // Escape clears the filter and the whole list is back.
  const search = doc.getElementById('st-picker-search');
  key(env, search, { key: 'Escape' });
  assert.equal(search.value, '');
  assert.equal(shownTiles(doc).length, 3);
  assert.match(doc.querySelector('.st-picker-count').textContent, /3 of 3/);
});

test('the image server: clicking a tile sets the model and marks that tile', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  openGallery(doc);
  const first = wfTiles(doc)[0];
  first.click();
  assert.equal(doc.getElementById('st-model').value, 'wf-alpha');
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  assert.equal(first.getAttribute('aria-current'), 'true');
  assert.equal(first.querySelector('.st-wf-selected').hidden, false, 'the tile says it is the chosen one');
  assert.equal(wfTiles(doc)[1].getAttribute('aria-pressed'), 'false');
  assert.equal(wfTiles(doc)[1].querySelector('.st-wf-selected').hidden, true);
  // Another tile takes the mark.
  wfTiles(doc)[2].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-gamma');
  assert.equal(wfTiles(doc)[2].getAttribute('aria-pressed'), 'true');
  assert.equal(wfTiles(doc)[0].getAttribute('aria-pressed'), 'false');
});

test('the image server: the Model box stays hand-editable', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc, win } = env;
  openGallery(doc);
  const model = doc.getElementById('st-model');
  model.value = 'wf-beta';
  model.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(model.value, 'wf-beta', 'a name typed by hand is kept');
  assert.equal(wfTiles(doc)[1].getAttribute('aria-pressed'), 'true', 'and the tile for it is marked');
});

test('the image server: a count of three starts three jobs, one picture each', { skip: dom.skip }, async () => {
  const env = await wpage({
    state: { ...WSTATE, max_in_flight: 10 },
    extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WPAGE],
      'POST /api/apps/imagestudio/generate': () => new Promise(() => {}) },
  });
  const { doc, win } = env;
  const count = doc.getElementById('st-count');
  assert.equal(count.closest('.st-field').hidden, false, 'the image server can make more than one');
  assert.equal(count.max, '10');
  count.value = '3';
  count.dispatchEvent(new win.Event('change', { bubbles: true }));
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a cat';
  prompt.dispatchEvent(new win.Event('input', { bubbles: true }));
  const model = doc.getElementById('st-model');
  model.value = 'wf-alpha';
  model.dispatchEvent(new win.Event('input', { bubbles: true }));
  doc.getElementById('st-generate').click();
  await flush();
  const jobs = gens(env);
  assert.equal(jobs.length, 3, 'one job per picture');
  assert.deepEqual(jobs.map((j) => j.body.n), [1, 1, 1], 'each job asks for one picture');
  assert.equal(jobs[0].body.model, 'wf-alpha', 'the workflow rides along');
  assert.equal(doc.querySelectorAll('.ui-gallery__tile[data-ui-state="busy"]').length, 3, 'each job has its own tile');
  assert.match(doc.querySelector('.st-status').textContent, /3 jobs started/);
});

test('the image server: the count stops at the free slots, and says how many did not fit', { skip: dom.skip }, async () => {
  const env = await wpage({
    state: { ...WSTATE, max_in_flight: 2 },
    extra: { 'GET /api/apps/imagestudio/workflows': () => [200, WPAGE],
      'POST /api/apps/imagestudio/generate': () => new Promise(() => {}) },
  });
  const { doc, win } = env;
  const count = doc.getElementById('st-count');
  count.value = '3';
  count.dispatchEvent(new win.Event('change', { bubbles: true }));
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a cat';
  prompt.dispatchEvent(new win.Event('input', { bubbles: true }));
  const model = doc.getElementById('st-model');
  model.value = 'wf-alpha';
  model.dispatchEvent(new win.Event('input', { bubbles: true }));
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(gens(env).length, 2, 'the cap is the cap');
  assert.match(doc.querySelector('.st-status').textContent, /Started 2 of 3 jobs.*1 did not fit/);
});

test('a provider that takes the whole count in one request still sends one request', { skip: dom.skip }, async () => {
  const env = await page();
  const { doc, win } = env;
  const count = doc.getElementById('st-count');
  count.value = '3';
  count.dispatchEvent(new win.Event('change', { bubbles: true }));
  const prompt = doc.getElementById('st-prompt');
  prompt.value = 'a cat';
  prompt.dispatchEvent(new win.Event('input', { bubbles: true }));
  doc.getElementById('st-generate').click();
  await flush();
  const jobs = gens(env);
  assert.equal(jobs.length, 1, 'one request carries the count');
  assert.equal(jobs[0].body.n, 3);
});

test('the image server: no dropdown and no wall of pills (the card lists the names once)', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  assert.equal(doc.getElementById('st-model-select').hidden, true, 'no dropdown for the image server');
  assert.equal(doc.querySelectorAll('.st-model-pick').length, 0, 'and no wall of pills');
  // The names are in the card, once.
  assert.ok(wfTiles(doc).some((b) => b.dataset.name === 'wf-alpha'));
  assert.equal(doc.getElementById('st-model').hidden, false, 'the Model box stays hand-editable');
});

test('the image server: No-Image Mode asks for no picture in the picker either', { skip: dom.skip }, async () => {
  const env = await wpage({ nim: true });
  const { doc } = env;
  assert.equal(doc.querySelectorAll('img').length, 0, 'no picture is fetched in No-Image Mode');
  assert.match(picker(doc).textContent, /Alpha Portrait/);
});

test('the image server: the arrow keys walk the list and Enter picks', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc } = env;
  openGallery(doc);
  const search = doc.getElementById('st-picker-search');
  search.focus();
  key(env, search, { key: 'ArrowDown' });
  assert.equal(doc.activeElement, wfTiles(doc)[0], 'the first tile takes the focus');
  key(env, wfTiles(doc)[0], { key: 'ArrowDown' });
  assert.equal(doc.activeElement, wfTiles(doc)[1]);
  key(env, wfTiles(doc)[1], { key: 'ArrowUp' });
  assert.equal(doc.activeElement, wfTiles(doc)[0]);
  // The focused tile is a button: Enter activates it (a click stands in for it).
  wfTiles(doc)[1].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-beta');
});

test('a provider with a long model list gets the compact chooser, not a wall of pills', { skip: dom.skip }, async () => {
  const many = { id: 'many', label: 'Many', shape: 'openai-images', configured: true, model: 'm-1',
    models: ['m-1', 'm-2', 'm-3', 'm-4', 'm-5', 'm-6', 'm-7', 'm-8', 'm-9'],
    supports: { reference: false, optimizer: false, seed: false, max_n: 4 } };
  const env = await page({ state: { ...STATE, providers: [many], default: 'many' } });
  const { doc } = env;
  assert.equal(doc.getElementById('st-model-select').hidden, true, 'no giant dropdown for a long list');
  assert.equal(doc.querySelectorAll('.st-model-pick').length, 0, 'and no wall of pills');
  const card = picker(doc);
  assert.equal(card.hidden, false, 'the chooser card is there');
  const toggle = doc.getElementById('st-picker-toggle');
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('st-picker-body').hidden, true, 'the list opens on demand');
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('st-picker-body').hidden, false);
  assert.equal(doc.querySelectorAll('#st-picker-models .st-picker-row').length, 9);
  assert.match(doc.querySelector('.st-picker-count').textContent, /9 of 9/);
  type(env, doc.getElementById('st-picker-search'), 'm-3');
  assert.equal(doc.querySelectorAll('#st-picker-models .st-picker-row').length, 1);
  doc.querySelector('#st-picker-models .st-picker-row').click();
  assert.equal(doc.getElementById('st-model').value, 'm-3');
});

test('the model control follows the provider: a dropdown for a short list, a text box when it names no model', { skip: dom.skip }, async () => {
  const { doc } = await page();
  assert.equal(doc.getElementById('st-model-select').hidden, false, 'two names: a dropdown');
  assert.equal(doc.getElementById('st-model').hidden, true, 'and no text box beside it');
  // A row that names no model at all: a text box, and no empty dropdown.
  const env2 = await page({ state: { ...STATE, providers: [PROVIDERS[1]], default: 'openai' } });
  const doc2 = env2.doc;
  assert.equal(doc2.getElementById('st-model-select').hidden, true);
  assert.equal(doc2.getElementById('st-model').hidden, false);
  assert.equal(doc2.getElementById('st-model-select').options.length, 0, 'no empty dropdown');
});

test('the count field shows only when the provider can make more than one picture', { skip: dom.skip }, async () => {
  const one = { id: 'one', label: 'One', shape: 'openai-images', configured: true, model: 'm', models: ['m'],
    supports: { reference: false, optimizer: false, seed: false, max_n: 1 } };
  const { doc } = await page({ state: { ...STATE, providers: [one], default: 'one' } });
  assert.equal(doc.getElementById('st-count').closest('.st-field').hidden, true, 'one picture: no count');
  const env2 = await page();
  const count = env2.doc.getElementById('st-count');
  assert.equal(count.closest('.st-field').hidden, false);
  assert.equal(count.max, '9', 'the count stops at what the model allows');
});

test('a provider with a short model list gets a dropdown and no card', { skip: dom.skip }, async () => {
  const { doc } = await page();
  const sel = doc.getElementById('st-model-select');
  assert.equal(sel.hidden, false);
  assert.deepEqual([...sel.options].map((o) => o.value), ['image-01', 'image-01-live']);
  assert.equal(doc.getElementById('st-model').hidden, true, 'no text box beside the dropdown');
  assert.equal(picker(doc).hidden, true, 'no card for a short list');
});

test('the image server: switching provider and back leaves the picker list whole', { skip: dom.skip }, async () => {
  const env = await wpage({ state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' } });
  const { doc, win } = env;
  const sel = doc.getElementById('st-provider');
  assert.equal(wfTiles(doc).length, 3);
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(wfTiles(doc).length, 0, 'another provider shows no workflows');
  sel.value = 'workflows';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(wfTiles(doc).length, 3, 'the picker is whole again');
  assert.match(doc.querySelector('.st-picker-count').textContent, /3 of 3/);
});

test('a failed workflow load says so in the card, and another provider does not inherit the error', { skip: dom.skip }, async () => {
  const env = await page({
    state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': () => [500, { detail: 'the image server said no' }] },
  });
  const { doc, win } = env;
  const note = doc.querySelector('.st-workflows-note');
  assert.equal(note.hidden, false, 'the failure is said in the picker card');
  assert.match(note.textContent, /the image server said no/);
  // Another provider's card must not carry the image server's error.
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(note.hidden, true, 'the note goes with the image server');
  assert.equal(note.textContent, '', 'and it leaves no text behind');
});


// ------------------------------------------- the gallery as a closed section

test('the image server: the gallery starts closed, behind a small named arrow', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  const card = picker(doc);
  assert.equal(card.hidden, false, 'the card is there');
  assert.equal(pickerBody(doc).hidden, true, 'the gallery is closed when the page loads');
  const arrow = chevron(doc);
  assert.equal(arrow.hidden, false, 'the arrow is there');
  assert.equal(arrow.tagName, 'BUTTON', 'the arrow is a real button');
  assert.equal(arrow.getAttribute('aria-expanded'), 'false');
  assert.equal(arrow.getAttribute('aria-controls'), 'st-picker-body');
  assert.ok(arrow.getAttribute('aria-label'), 'the arrow carries a name');
  assert.equal(arrow.getAttribute('aria-label'), EN['picker.expand']);
  // The header is a heading, so the section has a name.
  const title = card.querySelector('.st-pickertitle');
  assert.ok(title, 'the header has a title');
  assert.equal(title.tagName, 'H3');
});

test('the image server: the arrow opens and closes the gallery, and aria-expanded follows', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  const arrow = chevron(doc);
  arrow.click();
  assert.equal(pickerBody(doc).hidden, false, 'the gallery is open');
  assert.equal(arrow.getAttribute('aria-expanded'), 'true');
  assert.equal(arrow.getAttribute('aria-label'), EN['picker.collapse']);
  // The search box and the tiles are there when it is open.
  assert.ok(doc.getElementById('st-picker-search'));
  assert.equal(wfTiles(doc).length, 3);
  arrow.click();
  assert.equal(pickerBody(doc).hidden, true, 'and closed again');
  assert.equal(arrow.getAttribute('aria-expanded'), 'false');
  assert.equal(arrow.getAttribute('aria-label'), EN['picker.expand']);
});

test('the image server: the header says the count and the chosen workflow, closed or open', { skip: dom.skip }, async () => {
  const { doc } = await wpage();
  const head = pickerHead(doc);
  assert.match(head.textContent, /3 of 3/, 'the count is in the header while the card is closed');
  // Pick a workflow, the way a person does: open the gallery, click a tile.
  openGallery(doc);
  wfTiles(doc)[1].click();
  const chosen = doc.getElementById('st-picker-chosen');
  assert.equal(chosen.hidden, false, 'the header says which workflow is chosen');
  assert.match(chosen.textContent, /Beta Landscape/);
  // Close it: the header still says what is chosen and how many there are.
  chevron(doc).click();
  assert.equal(pickerBody(doc).hidden, true);
  assert.match(pickerHead(doc).textContent, /Beta Landscape/);
  assert.match(pickerHead(doc).textContent, /3 of 3/);
});

test('the image server: the search and the tiles still work after the gallery is expanded', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc } = env;
  openGallery(doc);
  type(env, doc.getElementById('st-picker-search'), 'gamma');
  assert.deepEqual(shownTiles(doc).map((b) => b.dataset.name), ['wf-gamma']);
  assert.match(doc.querySelector('.st-picker-count').textContent, /1 of 3/);
  shownTiles(doc)[0].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-gamma');
  assert.equal(doc.getElementById('st-picker-chevron').getAttribute('aria-expanded'), 'true',
    'picking a tile does not close the gallery');
});

test('switching provider clears the picker filter and puts the count back', { skip: dom.skip }, async () => {
  const env = await wpage({ state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' } });
  const { doc, win } = env;
  openGallery(doc);
  type(env, doc.getElementById('st-picker-search'), 'beta');
  assert.match(doc.querySelector('.st-picker-count').textContent, /1 of 3/);
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.getElementById('st-picker-search').value, '', 'the filter text does not survive the switch');
  // Back to the image server: the whole list is back and the count says so.
  sel.value = 'workflows';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.getElementById('st-picker-search').value, '');
  assert.match(doc.querySelector('.st-picker-count').textContent, /3 of 3/);
  assert.equal(shownTiles(doc).length, 3, 'and every workflow is listed again');
});

test('a provider with a long model list loses its filter when the provider changes', { skip: dom.skip }, async () => {
  const many = { id: 'many', label: 'Many', shape: 'openai-images', configured: true, model: 'm-1',
    models: ['m-1', 'm-2', 'm-3', 'm-4', 'm-5', 'm-6', 'm-7', 'm-8', 'm-9'],
    supports: { reference: false, optimizer: false, seed: false, max_n: 4 } };
  const env = await page({ state: { ...STATE, providers: [many, PROVIDERS[0]], default: 'many' } });
  const { doc, win } = env;
  doc.getElementById('st-picker-toggle').click();
  type(env, doc.getElementById('st-picker-search'), 'm-3');
  assert.match(doc.querySelector('.st-picker-count').textContent, /1 of 9/);
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.getElementById('st-picker-search').value, '', 'the filter text does not survive the switch');
  sel.value = 'many';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.match(doc.querySelector('.st-picker-count').textContent, /9 of 9/, 'the count is the whole list again');
});

// ------------------------------------------- Generate: the sticky bar

test('Generate: the button is still found by its id, rides in the sticky bar and still submits', { skip: dom.skip }, async () => {
  const env = await page({ generate: () => [200, { images: [], asked: 1 }] });
  const { doc } = env;
  const go = doc.getElementById('st-generate');
  assert.ok(go, 'the button is still found by id');
  assert.equal(go.className, 'st-btn st-primary st-go', 'and it keeps its classes');
  const bar = go.closest('.st-gobar');
  assert.ok(bar, 'it rides in the bar that sticks to the bottom of the form');
  assert.equal(bar.parentElement.lastElementChild, bar, 'the bar is the last thing in the form');
  assert.match(go.title, /Ctrl\+Enter|⌘\+Enter/, 'the shortcut is still named');
  // And it still submits.
  const box = doc.getElementById('st-prompt');
  box.value = 'a cat';
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
  go.click();
  await flush();
  assert.equal(gens(env).length, 1, 'one press, one request');
});

test('the Generate bar sticks to the bottom of the form (and the phone bar is a thumb-sized strip)', () => {
  const css = readFileSync(join(APP, 'static', 'studio.css'), 'utf8');
  const bar = /\.st-gobar \{([^}]*)\}/.exec(css);
  assert.ok(bar, 'the sticky bar has a rule');
  assert.match(bar[1], /position: sticky/);
  assert.match(bar[1], /bottom: 0/);
  assert.match(bar[1], /background: var\(--bg-primary\)/, 'the bar is opaque');
  assert.match(bar[1], /backdrop-filter/, 'and blurred behind');
  assert.match(css, /\.st-gobar \{[^}]*env\(safe-area-inset-bottom/, 'the phone bar keeps clear of the home indicator');
  assert.match(css, /\.st-gobar \.st-go \{[^}]*min-height: 44px/, 'the phone button is a thumb tall');
});

test('the wheel over the controls column scrolls the page when the column is at its end', { skip: dom.skip }, async () => {
  const env = await page();
  const { doc, win } = env;
  const col = doc.querySelector('.st-controls');
  // The column is a scrollport with room to move.
  Object.defineProperty(col, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(col, 'clientHeight', { configurable: true, value: 400 });
  let top = 100;
  Object.defineProperty(col, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v; } });
  const wheel = (deltaY) => {
    const ev = new win.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
    col.dispatchEvent(ev);
    return ev;
  };
  // The column can still move down: it keeps the wheel.
  assert.equal(wheel(100).defaultPrevented, false, 'the column scrolls itself');
  // At the bottom: the page takes the wheel, so the results move.
  top = 600;
  assert.equal(wheel(100).defaultPrevented, true, 'the page scrolls instead');
  // At the top, the same the other way round.
  top = 0;
  assert.equal(wheel(-100).defaultPrevented, true, 'the page scrolls instead');
  top = 200;
  assert.equal(wheel(-100).defaultPrevented, false, 'the column scrolls itself');
});

test('a wheel over a list inside the controls column scrolls that list, not the page', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc, win } = env;
  const col = doc.querySelector('.st-controls');
  // A tall window: the column is not a scrollport at all, so the column's own
  // metrics cannot decide what a wheel over a list inside it means.
  Object.defineProperty(col, 'scrollHeight', { configurable: true, value: 400 });
  Object.defineProperty(col, 'clientHeight', { configurable: true, value: 400 });
  // Where the page stands, as the browser keeps it.
  const pageBox = doc.scrollingElement || doc.documentElement;
  let pageTop = 0;
  Object.defineProperty(pageBox, 'scrollTop', { configurable: true, get: () => pageTop, set: (v) => { pageTop = v; } });
  // A list inside the column, with room to move: the image server's gallery.
  const list = doc.getElementById('st-workflows');
  assert.ok(col.contains(list), 'the gallery is inside the controls column');
  let listTop = 0;
  Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 600 });
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: 300 });
  Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => listTop, set: (v) => { listTop = v; } });
  const wheel = (target, deltaY) => {
    const ev = new win.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
    target.dispatchEvent(ev);
    return ev;
  };
  // The gallery can still scroll down: the wheel belongs to the gallery.
  const over = wheel(list, 100);
  assert.equal(over.defaultPrevented, false, 'the gallery keeps the wheel');
  assert.equal(pageTop, 0, 'and the page did not scroll');
  // The gallery is at its end: the wheel goes on to the page, and the results move.
  listTop = 300;
  const atEnd = wheel(list, 100);
  assert.equal(atEnd.defaultPrevented, true, 'the page takes the wheel');
  assert.equal(pageTop, 100, 'the page really scrolled');
  // The recent prompts are a list of their own, and they scroll as well.
  const recents = doc.querySelector('.st-recents');
  assert.ok(col.contains(recents), 'the recent prompts are inside the controls column');
  let recentTop = 0;
  Object.defineProperty(recents, 'scrollHeight', { configurable: true, value: 400 });
  Object.defineProperty(recents, 'clientHeight', { configurable: true, value: 180 });
  Object.defineProperty(recents, 'scrollTop', { configurable: true, get: () => recentTop, set: (v) => { recentTop = v; } });
  pageTop = 0;
  const overRecents = wheel(recents, 100);
  assert.equal(overRecents.defaultPrevented, false, 'the recent prompts keep the wheel');
  assert.equal(pageTop, 0, 'and the page did not scroll');
});

test('the page itself is never told not to scroll', () => {
  const css = readFileSync(join(APP, 'static', 'studio.css'), 'utf8');
  assert.doesNotMatch(css, /overscroll-behavior/, 'the column does not keep the wheel to itself');
  assert.doesNotMatch(css, /(?:^|[\s,{])(?:html|body)[^{]*\{[^}]*overflow:\s*hidden/, 'the page keeps scrolling');
});

test('the arrow on a phone is a thumb-sized tap target (the phone rule must out-specify the base rule)', () => {
  // The base rule that sizes the arrow sits AFTER the phone media query, so a
  // phone rule with the same classes would lose: the arrow stayed 26x26 on a
  // phone while every other control in that card was a thumb tall.
  const css = readFileSync(join(APP, 'static', 'studio.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const phoneBlock = /@media\s*\(max-width:\s*860px\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(phoneBlock, 'the phone media query is there');
  const rules = (chunk) => {
    const out = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(chunk))) out.push({ sel: m[1].trim(), body: m[2] });
    return out;
  };
  const phone = rules(phoneBlock[1]).filter((r) => r.sel.endsWith('.st-btn.st-picker-chevron'));
  assert.equal(phone.length, 1, 'the phone media query sizes the arrow once');
  const base = rules(css.replace(phoneBlock[0], '')).filter((r) => r.sel === '.st-btn.st-picker-chevron');
  assert.equal(base.length, 1, 'the base rule sizes the arrow once');
  const classes = (sel) => (sel.match(/\.[\w-]+/g) || []).length;
  assert.ok(classes(phone[0].sel) > classes(base[0].sel),
    `the phone rule (${phone[0].sel}) must out-specify the base rule (${base[0].sel})`);
  assert.match(phone[0].body, /width: 44px/, 'the arrow is 44px wide on a phone');
  assert.match(phone[0].body, /height: 44px/, 'and 44px tall');
  assert.match(phone[0].body, /min-width: 44px/, 'and never smaller than a thumb');
  assert.match(phone[0].body, /min-height: 44px/, 'in either direction');
});

// ------------------------------------------- the rest of the sweep

test('the image server: a failed load is said in the header, so a closed card does not hide it', { skip: dom.skip }, async () => {
  const env = await page({
    state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': () => [500, { detail: 'the image server said no' }] },
  });
  const { doc } = env;
  const note = doc.querySelector('.st-workflows-note');
  assert.equal(note.hidden, false, 'the failure is said');
  assert.match(note.textContent, /the image server said no/);
  // It is in the header: the closed card says it too.
  assert.ok(pickerHead(doc).contains(note), 'the note is in the header');
  assert.equal(pickerBody(doc).hidden, true, 'the card is closed');
  assert.match(pickerHead(doc).textContent, /the image server said no/);
});

test('the image server: while the list loads the card says it is loading, not that it is empty', { skip: dom.skip }, async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = await page({
    state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': async () => { await gate; return [200, WPAGE]; } },
  });
  const { doc } = env;
  const note = doc.querySelector('.st-workflows-note');
  assert.equal(note.hidden, false, 'the card says it is loading');
  assert.match(note.textContent, /Loading/);
  assert.match(pickerHead(doc).textContent, /Loading/, 'and it says it in the header');
  release();
  await flush(); await flush();
  assert.equal(note.hidden, true, 'and the note goes when the list is there');
  assert.equal(wfTiles(doc).length, 3);
});

test('a workflow name does not survive the switch to another provider (and back)', { skip: dom.skip }, async () => {
  const env = await wpage({ state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' } });
  const { doc, win } = env;
  openGallery(doc);
  wfTiles(doc)[0].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-alpha');
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.getElementById('st-model').value, '', 'the workflow name is gone: MiniMax never heard of it');
});

test('a name the new provider offers survives the switch', { skip: dom.skip }, async () => {
  const env = await page();
  const { doc, win } = env;
  setModel(doc, win, 'image-01');
  const sel = doc.getElementById('st-provider');
  sel.value = 'openai';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  // OpenAI lists no models in this state, so the name in use stays.
  assert.equal(modelControl(doc).value, 'image-01');
  assert.equal(doc.getElementById('st-model').hidden, false, 'and a provider with no names gets a text box');
});

test('the arrow keys do nothing while the gallery is closed', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc } = env;
  const arrow = chevron(doc);
  arrow.focus();
  key(env, arrow, { key: 'ArrowDown' });
  assert.equal(doc.activeElement, arrow, 'the focus stays on the arrow');
  assert.notEqual(doc.activeElement, wfTiles(doc)[0]);
});

test('the workflow names never land on another provider (the list can arrive late)', { skip: dom.skip }, async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = await page({
    state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': async () => { await gate; return [200, WPAGE]; } },
  });
  const { doc, win } = env;
  // The person switches to MiniMax while the image server's list is still loading.
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  release();
  await flush(); await flush();
  const models = [...doc.querySelectorAll('#st-model-select option')].map((o) => o.value);
  assert.deepEqual(models, ['image-01', 'image-01-live'], 'MiniMax still offers its own models');
  assert.equal(doc.getElementById('st-model-select').hidden, false, 'and its own dropdown');
});

// ------------------------------------------- follow-up fixes

test('the header follows a name typed by hand: a closed card never names another workflow', { skip: dom.skip }, async () => {
  const env = await wpage();
  const { doc } = env;
  const model = doc.getElementById('st-model');
  const chosen = doc.getElementById('st-picker-chosen');
  openGallery(doc);
  wfTiles(doc)[0].click();
  assert.match(chosen.textContent, /Alpha Portrait/, 'the header names the chosen workflow');
  // A name typed by hand: the tile marking moves, so the header must move too.
  type(env, model, 'wf-beta');
  assert.equal(wfTiles(doc)[1].getAttribute('aria-pressed'), 'true', 'the tile for it is marked');
  assert.match(chosen.textContent, /Beta Landscape/, 'and the header names the typed one');
  assert.doesNotMatch(chosen.textContent, /Alpha Portrait/, 'the old name is gone from the header');
  // Closed, the header still says what the form will use.
  chevron(doc).click();
  assert.equal(pickerBody(doc).hidden, true, 'the card is closed');
  assert.match(chosen.textContent, /Beta Landscape/, 'the closed card names the workflow in use');
});

test('a workflow name never reaches another provider, not even one that lists no models', { skip: dom.skip }, async () => {
  // OpenAI lists no models in this state: the name must still go.
  const env = await wpage({ state: { ...STATE, providers: [WF, PROVIDERS[1]], default: 'workflows' } });
  const { doc, win } = env;
  openGallery(doc);
  wfTiles(doc)[0].click();
  assert.equal(doc.getElementById('st-model').value, 'wf-alpha');
  const sel = doc.getElementById('st-provider');
  sel.value = 'openai';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(doc.getElementById('st-model').value, '', 'the workflow name is gone: OpenAI never heard of it');
  // And it is not sent to the other provider either.
  fill(env, 'a red fox');
  doc.getElementById('st-generate').click();
  await flush();
  const sent = gens(env).pop();
  assert.equal(sent.body.model, '', 'the request carries no workflow name');
});

test('the count line is silent while the workflow list is loading', { skip: dom.skip }, async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = await page({
    state: { ...STATE, providers: [WF, PROVIDERS[0]], default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': async () => { await gate; return [200, WPAGE]; } },
  });
  const { doc } = env;
  const count = doc.querySelector('.st-picker-count');
  assert.equal(count.hidden, true, 'no "0 of 0" beside the loading note');
  assert.equal(count.textContent, '', 'the count line says nothing yet');
  assert.match(pickerHead(doc).textContent, /Loading/, 'and the header says it is loading');
  release();
  await flush(); await flush();
  assert.equal(count.hidden, false, 'the count comes back with the list');
  assert.match(count.textContent, /3 of 3/);
});


// ---- the form is remembered on the SERVER (one draft per profile) -----------

const PK_A = 'a1b2c3d4e5f60718';
const PK_B = '0011223344556677';
const DKEY = (k) => `dispatch-imagestudio-draft:${k}`;
const DRAFT_OBJ = { v: 1, provider: 'minimax', model: 'image-01-live', prompt: 'a red fox', ratio: '16:9', seed: '42', n: 3, optimizer: true };
const DRAFT = JSON.stringify(DRAFT_OBJ);
const draftRoute = (draft, rev = 0) => ({ 'GET /api/apps/imagestudio/draft': () => [200, { draft: draft && { ...draft, rev } }] });
const dcalls = (env, method) => env.calls.filter((c) => c.method === method && c.url.split('?')[0] === '/api/apps/imagestudio/draft');
const typeIn = (env, text) => {
  const box = env.doc.getElementById('st-prompt');
  box.value = text;
  box.dispatchEvent(new env.win.Event('input', { bubbles: true }));
};
const leave = async (env) => { env.win.dispatchEvent(new env.win.Event('pagehide')); await flush(); };

test('a server draft restores provider, model, prompt, ratio, count, seed and optimizer; nothing generates', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, extra: draftRoute(DRAFT_OBJ) });
  const { doc } = env;
  assert.equal(doc.getElementById('st-provider').value, 'minimax');
  assert.equal(modelControl(doc).value, 'image-01-live');
  assert.equal(doc.getElementById('st-prompt').value, 'a red fox');
  assert.equal(doc.getElementById('st-ratio').value, '16:9');
  assert.equal(doc.getElementById('st-count').value, '3');
  assert.equal(doc.getElementById('st-seed').value, '42');
  assert.equal(doc.getElementById('st-optimizer').checked, true);
  assert.equal(gens(env).length, 0);
  assert.equal(dcalls(env, 'PUT').length, 0, 'opening the page writes nothing');
});

test('another profile starts with an empty form, and nobody leaves a draft in the browser for it to read', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_B }, store: { [DKEY(PK_A)]: DRAFT, [`dispatch-imagestudio-last-dismissed:${PK_A}`]: '5' } });
  assert.equal(env.doc.getElementById('st-prompt').value, '');
  assert.equal(env.doc.getElementById('st-ratio').value, '1:1');
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), null, 'the other profile\'s old copy is deleted unread');
  assert.equal(env.win.localStorage.getItem(`dispatch-imagestudio-last-dismissed:${PK_A}`), null);
  assert.equal(dcalls(env, 'PUT').length, 0, 'and it is never sent to the server under this profile');
});

test('an invalid provider is dropped, the prompt still restores', { skip: dom.skip }, async () => {
  const bad = { v: 1, provider: 'xai', model: 'nope', prompt: 'keep me', ratio: '1:1', seed: '', n: 1, optimizer: false };
  const { doc } = await page({ state: { ...STATE, profile_key: PK_A }, extra: draftRoute(bad) });
  assert.equal(doc.getElementById('st-provider').value, 'minimax', 'the unusable provider falls back to the default');
  assert.equal(doc.getElementById('st-prompt').value, 'keep me');
});

test('a draft that could not be put back in full is not rewritten until the user edits', { skip: dom.skip }, async () => {
  const bad = { v: 1, provider: 'xai', model: 'grok-pic', prompt: 'keep me', ratio: '1:1', seed: '', n: 1, optimizer: false };
  const env = await page({ state: { ...STATE, profile_key: PK_A }, extra: draftRoute(bad) });
  await leave(env);
  assert.equal(dcalls(env, 'PUT').length + dcalls(env, 'DELETE').length, 0, 'opening and leaving the page changes nothing');
  typeIn(env, 'keep me, edited');
  await leave(env);
  const puts = dcalls(env, 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.prompt, 'keep me, edited', 'an edit saves the form as it is');
});

test('typing is saved to the server after a pause, in one request, and leaving saves at once', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A } });
  for (const text of ['a', 'a b', 'a blue', 'a blue whale']) typeIn(env, text);
  assert.equal(dcalls(env, 'PUT').length, 0, 'not on every keystroke');
  await sleep(1100);
  await flush();
  const puts = dcalls(env, 'PUT');
  assert.equal(puts.length, 1, 'one request for the whole burst');
  assert.equal(puts[0].body.prompt, 'a blue whale');
  assert.deepEqual(Object.keys(puts[0].body).sort(), ['cfg', 'model', 'n', 'negative', 'optimizer', 'prompt', 'provider', 'ratio', 'rev', 'seed', 'steps', 'v']);
  typeIn(env, 'a blue whale, deep');
  await leave(env);
  assert.equal(dcalls(env, 'PUT').at(-1).body.prompt, 'a blue whale, deep');
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), null, 'nothing is written to the browser');
});

test('Reset clears the form and drops the server draft', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, extra: draftRoute(DRAFT_OBJ) });
  const { doc } = env;
  doc.getElementById('st-reset').click();
  await flush();
  assert.equal(doc.getElementById('st-prompt').value, '');
  assert.equal(dcalls(env, 'DELETE').length, 1, 'the draft is gone on the server');
  assert.equal(doc.activeElement, doc.getElementById('st-prompt'), 'the focus lands on the prompt');
});

test('an old draft in this browser moves to the server once and is then deleted', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, store: { [DKEY(PK_A)]: DRAFT, [DKEY(PK_B)]: DRAFT } });
  await flush();
  assert.equal(env.doc.getElementById('st-prompt').value, 'a red fox', 'the form is as it was left');
  const puts = dcalls(env, 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.prompt, 'a red fox');
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), null, 'deleted after the move');
  assert.equal(env.win.localStorage.getItem(DKEY(PK_B)), null, 'another profile\'s copy is deleted unread');
});

test('when the server already has a draft the old browser copy is just deleted', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, store: { [DKEY(PK_A)]: DRAFT },
    extra: draftRoute({ ...DRAFT_OBJ, prompt: 'the server one' }) });
  assert.equal(env.doc.getElementById('st-prompt').value, 'the server one');
  assert.equal(dcalls(env, 'PUT').length, 0);
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), null);
});

test('when the server cannot be asked the old browser copy is kept and used, never lost', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, store: { [DKEY(PK_A)]: DRAFT },
    extra: { 'GET /api/apps/imagestudio/draft': () => [503, { detail: 'down' }] } });
  assert.equal(env.doc.getElementById('st-prompt').value, 'a red fox');
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), DRAFT, 'kept for next time');
});

test('a failed save never touches what is on screen, and the next edit sends the newest form', { skip: dom.skip }, async () => {
  let n = 0;
  const env = await page({ state: { ...STATE, profile_key: PK_A },
    extra: { 'PUT /api/apps/imagestudio/draft': () => { n += 1; return n === 1 ? [503, { detail: 'down' }] : [200, { ok: true }]; } } });
  typeIn(env, 'first words');
  await leave(env);                                   // the first (failing) request
  await flush();
  assert.equal(env.doc.getElementById('st-prompt').value, 'first words', 'the form is as typed');
  typeIn(env, 'first words and more');
  await leave(env);
  await flush();
  const puts = dcalls(env, 'PUT');
  assert.equal(puts.at(-1).body.prompt, 'first words and more', 'the newest form went out');
  assert.equal(env.doc.getElementById('st-prompt').value, 'first words and more');
});

// ---- Reload last generation (GET /last, the server's per-profile record) -----

const LAST = { v: 1, at: 1763500000, provider: 'minimax', model: 'image-01-live', prompt: 'a red fox in the snow',
  ratio: '16:9', n: 3, seed: 42, optimizer: true, currency: '' };
const lastRoute = (last) => ({ 'GET /api/apps/imagestudio/last': () => [200, { last }] });

test('Reload last generation: the bar shows when the form differs, Reload fills every setting, nothing generates', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST) });
  const { doc } = env;
  await flush();
  const bar = doc.getElementById('st-lastbar');
  assert.equal(bar.hidden, false, 'the bar is offered');
  assert.match(bar.textContent, /Reload last generation\?/);
  assert.match(bar.textContent, /a red fox in the snow/);
  assert.equal(doc.getElementById('st-reload-last').disabled, false);
  doc.getElementById('st-last-reload').click();
  assert.equal(doc.getElementById('st-provider').value, 'minimax');
  assert.equal(modelControl(doc).value, 'image-01-live');
  assert.equal(doc.getElementById('st-prompt').value, 'a red fox in the snow');
  assert.equal(doc.getElementById('st-ratio').value, '16:9');
  assert.equal(doc.getElementById('st-count').value, '3');
  assert.equal(doc.getElementById('st-seed').value, '42');
  assert.equal(doc.getElementById('st-optimizer').checked, true);
  assert.equal(bar.hidden, true, 'the bar goes once the form matches');
  assert.equal(gens(env).length, 0);
  await flush();
  assert.equal(dcalls(env, 'PUT').at(-1).body.prompt, 'a red fox in the snow', 'and it is the saved draft now');
});

test('Reload last: typing after a Reload never brings the bar back over the prompt', { skip: dom.skip }, async () => {
  const { doc, win } = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST) });
  await flush();
  doc.getElementById('st-last-reload').click();
  const box = doc.getElementById('st-prompt');
  box.value = 'a red fox in the snow, at night';
  box.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(doc.getElementById('st-lastbar').hidden, true);
  // Write the pending draft now, inside this test: a debounced save landing
  // during a later test would overwrite that test's seeded draft.
  win.dispatchEvent(new win.Event('pagehide'));
  await flush();
});

test('Reload last: Not now is remembered on this device for that record', { skip: dom.skip }, async () => {
  const a = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST) });
  await flush();
  a.doc.getElementById('st-last-dismiss').click();
  assert.equal(a.win.localStorage.getItem(`dispatch-imagestudio-last-dismissed:${PK_A}`), String(LAST.at));
  const b = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST),
    store: { [`dispatch-imagestudio-last-dismissed:${PK_A}`]: String(LAST.at) } });
  await flush();
  assert.equal(b.doc.getElementById('st-lastbar').hidden, true, 'not offered again for the same generation');
  const c = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute({ ...LAST, at: LAST.at + 60 }),
    store: { [`dispatch-imagestudio-last-dismissed:${PK_A}`]: String(LAST.at) } });
  await flush();
  assert.equal(c.doc.getElementById('st-lastbar').hidden, false, 'a newer generation is offered again');
});

test('Reload last: Not now hides the bar; the button beside Reset still reloads', { skip: dom.skip }, async () => {
  const { doc } = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST) });
  await flush();
  doc.getElementById('st-last-dismiss').click();
  assert.equal(doc.getElementById('st-lastbar').hidden, true);
  doc.getElementById('st-reload-last').click();
  assert.equal(doc.getElementById('st-prompt').value, 'a red fox in the snow');
});

test('Reload last: no bar when the restored form already is the last generation, none without a record', { skip: dom.skip }, async () => {
  const same = { v: 1, provider: 'minimax', model: 'image-01-live', prompt: 'a red fox in the snow', ratio: '16:9', seed: '42', n: 3, optimizer: true };
  const a = await page({ state: { ...STATE, profile_key: PK_A }, extra: { ...lastRoute(LAST), ...draftRoute(same) } });
  await flush();
  assert.equal(a.doc.getElementById('st-lastbar').hidden, true);
  const b = await page({ state: { ...STATE, profile_key: PK_B }, extra: lastRoute(null) });
  await flush();
  assert.equal(b.doc.getElementById('st-lastbar').hidden, true);
  assert.equal(b.doc.getElementById('st-reload-last').disabled, true);
  const call = b.calls.find((c) => c.key === 'GET /api/apps/imagestudio/last');
  assert.ok(call && !/\?/.test(call.url), 'GET /last names no profile: the server answers for the caller');
});

test('Generate makes this form the last generation (no bar after it), and the fan-out sends the whole count', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, extra: lastRoute(LAST) });
  const { doc, win } = env;
  await flush();
  const box = doc.getElementById('st-prompt');
  box.value = 'a new idea';
  box.dispatchEvent(new win.Event('input', { bubbles: true }));
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(gens(env).length, 1);
  assert.equal(doc.getElementById('st-lastbar').hidden, true);
});

test('a 403 from /state reads and writes no draft', { skip: dom.skip }, async () => {
  const env = await page({ extra: { 'GET /api/apps/imagestudio/state': () => [403, { detail: 'no' }] }, store: { [DKEY(PK_A)]: DRAFT } });
  assert.equal(env.win.localStorage.getItem(DKEY(PK_A)), DRAFT, 'untouched');
  assert.equal(env.calls.filter((c) => /\/draft$/.test(c.url)).length, 0, 'the server draft is not even asked for');
  assert.ok(env.doc.querySelector('.st-locked'), 'the page shows the locked note');
  assert.equal(env.doc.getElementById('st-prompt'), null);
});

test('pictures the server is still making are announced', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A, in_flight: 2 } });
  const line = env.doc.querySelector('.st-inflight');
  assert.equal(line.hidden, false);
  assert.equal(line.textContent, '2 pictures are still being made');
});

// ---------------------------------------------------------------- tool window (win SDK)

test('the tool window hears how many pictures are being made, and a finish while minimised asks for attention', { skip: dom.skip }, async () => {
  let live = { ...STATE, in_flight: 2 };
  const env = await page({ state: live, extra: { 'GET /api/apps/imagestudio/state': () => [200, live] } });
  const ops = () => env.posted.map(([m]) => m).filter((m) => m.type === 'dispatch:window');
  assert.deepEqual(ops().filter((m) => m.op === 'busy').pop(), { type: 'dispatch:window', op: 'busy', value: 2 });
  assert.deepEqual(ops().filter((m) => m.op === 'status').pop(), { type: 'dispatch:window', op: 'status', value: '2 making' });
  // jsdom reports the document hidden (no polling then): show it, as a browser would.
  Object.defineProperty(env.win.document, 'hidden', { configurable: true, get: () => false });
  env.win.document.dispatchEvent(new env.win.Event('visibilitychange'));
  // The shell minimises the window, then the server finishes the pictures.
  const ev = new env.win.MessageEvent('message', {
    data: { type: 'dispatch:window-state', state: 'min', layout: 'float' }, origin: env.win.location.origin,
  });
  Object.defineProperty(ev, 'source', { value: env.win.parent });
  env.win.dispatchEvent(ev);
  live = { ...STATE, in_flight: 0 };
  await sleep(4400);
  assert.equal(ops().filter((m) => m.op === 'busy').pop().value, 0);
  assert.equal(ops().filter((m) => m.op === 'status').pop().value, '');
  assert.ok(ops().some((m) => m.op === 'attention' && m.value === true), 'attention while minimised');
  assert.ok(!ops().some((m) => m.op === 'unsaved'), 'the autosaved draft never claims unsaved');
});

// ---- the daily spend notice ----------------------------------------------------

const NEAR = { unit: 'usd', cap: 5, used: 4.2, share: 0.84, near: true };
const CALM = { unit: 'usd', cap: 5, used: 0.5, share: 0.1, near: false };

test('a paid provider near its daily cap shows a one-line notice with the amounts and the midnight reset', { skip: dom.skip }, async () => {
  const { doc } = await page({ state: { ...STATE, spend: { lines: [NEAR], install: [CALM], notice: 'x' } } });
  const line = doc.querySelector('.st-spend');
  assert.equal(line.hidden, false);
  assert.match(line.textContent, /84%/);
  assert.match(line.textContent, /\$4\.20 of \$5\.00/);
  assert.match(line.textContent, /midnight/);
});

test('no notice below 80%, none for a provider with no counter of its own', { skip: dom.skip }, async () => {
  const a = await page({ state: { ...STATE, spend: { lines: [CALM], install: [CALM], notice: '' } } });
  assert.equal(a.doc.querySelector('.st-spend').hidden, true);
  const b = await page({ state: { ...STATE, spend: { lines: [NEAR], install: [] }, default: 'openai' } });
  assert.equal(b.doc.querySelector('.st-spend').hidden, true, 'OpenAI counts pictures, not dollars');
});

test('a refused generate (the cap) shows the server\'s sentence on the job and keeps the form', { skip: dom.skip }, async () => {
  const msg = "Today's limit on picture spending for this profile is $5.00 a day. It starts again at midnight.";
  const env = await page({ state: { ...STATE, profile_key: PK_A }, generate: () => [429, { detail: msg }] });
  const { doc, win } = env;
  typeIn(env, 'keep this prompt');
  doc.getElementById('st-generate').click();
  await flush();
  assert.equal(doc.getElementById('st-prompt').value, 'keep this prompt', 'the form is not lost');
  assert.match(doc.body.textContent, /starts again at midnight/);
  assert.ok(win);
});

// ---- the draft is only ever written for the profile the page belongs to, and survives a down server -------

test('every save names the profile the page belongs to, with an increasing number', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A } });
  typeIn(env, 'one');
  await leave(env);
  typeIn(env, 'one two');
  await leave(env);
  const puts = dcalls(env, 'PUT');
  assert.ok(puts.length >= 2);
  assert.ok(puts.every((c) => c.url.includes(`pk=${PK_A}`)));
  assert.ok(puts[1].body.rev > puts[0].body.rev, 'the later save carries the higher number');
});

test('a 409 (the session is another profile\'s now) stops all saving from this page', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A },
    extra: { 'PUT /api/apps/imagestudio/draft': () => [409, { detail: 'someone else' }] } });
  typeIn(env, 'first');
  await leave(env);
  await flush();
  const n = dcalls(env, 'PUT').length;
  typeIn(env, 'first and second');
  await leave(env);
  await flush();
  assert.equal(dcalls(env, 'PUT').length, n, 'no further request after the refusal');
  assert.equal(env.doc.getElementById('st-prompt').value, 'first and second', 'the form on screen is untouched');
});

test('a form the server never confirmed comes back after a reload and is sent again', { skip: dom.skip }, async () => {
  const pend = JSON.stringify({ rev: 50, d: { ...DRAFT_OBJ, prompt: 'unsaved words' } });
  const env = await page({ state: { ...STATE, profile_key: PK_A }, session: { [`dispatch-imagestudio-pending:${PK_A}`]: pend },
    extra: draftRoute({ ...DRAFT_OBJ, prompt: 'older on the server' }, 10) });
  assert.equal(env.doc.getElementById('st-prompt').value, 'unsaved words');
  await leave(env);
  assert.equal(dcalls(env, 'PUT').at(-1).body.prompt, 'unsaved words');
});

test('an unconfirmed form older than the server\'s copy is dropped, and another profile\'s is deleted unread', { skip: dom.skip }, async () => {
  const env = await page({ state: { ...STATE, profile_key: PK_A }, session: {
    [`dispatch-imagestudio-pending:${PK_A}`]: JSON.stringify({ rev: 5, d: { ...DRAFT_OBJ, prompt: 'stale local' } }),
    [`dispatch-imagestudio-pending:${PK_B}`]: JSON.stringify({ rev: 99, d: { ...DRAFT_OBJ, prompt: 'someone else' } }) },
  extra: draftRoute({ ...DRAFT_OBJ, prompt: 'newer on the server' }, 90) });
  assert.equal(env.doc.getElementById('st-prompt').value, 'newer on the server');
  assert.equal(env.win.sessionStorage.getItem(`dispatch-imagestudio-pending:${PK_B}`), null);
});

// ------------------------------------------- the image server's new API: options, ratios, finer settings

const NSUP = { reference: false, optimizer: true, seed: true, negative: true, steps: true, cfg: true, max_n: 10, batch: false };
const NWF = { ...WF, supports: { reference: false, optimizer: false, seed: false, max_n: 10, batch: false } };
const NROWS = [
  { name: 'wf-one', display_name: 'One', description: 'The first look.', is_default: false, state: '', stale: false, thumb: '', ratios: ['1:1', '16:9'], sizes: { '1:1': '1024x1024' }, default_size: '', steps: 20, cfg: 4 },
  { name: 'wf-two', display_name: 'Two', description: 'The default look.', is_default: true, state: '', stale: false, thumb: '', ratios: ['9:16'], sizes: {}, default_size: '', steps: 28, cfg: 3.5 },
  { name: 'wf-fixed', display_name: 'Fixed', description: '', is_default: false, state: '', stale: false, thumb: '', ratios: [], sizes: {}, default_size: '1096x1536', steps: null, cfg: null },
];
const NWPAGE = { workflows: NROWS, supports: NSUP, options: true };
const optRow = (over) => ({ id: 'gpu.reset', group: 'gpu', label: 'Reset to normal', description: 'Usual placement.', active: false, available: true, reason: '', interrupts: false, params: [], ...over });
const OPTS = {
  available: true,
  status: { can_render: true, reason: '', gpu: 'Card B' },
  groups: [{ id: 'gpu', description: 'Where the server renders.' }, { id: 'tenancy', description: 'Sharing the server.' }],
  rows: [
    optRow({ id: 'gpu.pin.1x-card-a', label: 'Run on GPU A', description: 'Restart on card A.', interrupts: true }),
    optRow({ id: 'gpu.reset', label: 'Reset to normal', active: true, available: false }),
    optRow({ id: 'gpu.fit', label: 'Fit to workflow', available: true, params: [{ name: 'workflow', label: 'Workflow to fit.', type: 'string', required: true, choices: ['wf-one', 'wf-two'] }] }),
    optRow({ id: 'tenancy.free', group: 'tenancy', label: 'Free memory', description: 'Frees memory.', available: false, reason: 'Nothing is loaded.' }),
  ],
  refresh_s: 15, can_invoke: true, invoke_note: '', pins: ['gpu.reset', 'gpu.pin.1x-card-a', 'gone'], pins_max: 3,
};
const OPT = '/api/apps/imagestudio/server-options';
function npage({ opts = OPTS, optsRoute, wf = NWPAGE, state = {}, ...rest } = {}) {
  return page({
    state: { ...STATE, providers: structuredClone([NWF, PROVIDERS[0]]), default: 'workflows', max_in_flight: 10, ...state },
    extra: {
      'GET /api/apps/imagestudio/workflows': () => [200, wf],
      [`GET ${OPT}`]: optsRoute || (() => [200, opts]),
      ...(rest.extra || {}),
    },
  });
}
const pinBtns = (doc) => [...doc.querySelectorAll('#st-server .st-pin')];
const optionsCalls = (env, method) => env.calls.filter((c) => c.key === `${method} ${OPT}`);
const typeInto = (env, el, v) => { el.value = v; el.dispatchEvent(new env.win.Event('input', { bubbles: true })); };

test('the image server strip: status, pinned options in pin order, and nothing for an id the server dropped', { skip: dom.skip }, async () => {
  const { doc } = await npage();
  const strip = doc.getElementById('st-server');
  assert.equal(strip.hidden, false);
  assert.match(strip.querySelector('.st-server-text').textContent, /Rendering on Card B/);
  assert.deepEqual(pinBtns(doc).map((b) => b.textContent), ['Reset to normal', 'Run on GPU A'], 'pin order, "gone" skipped');
  const [reset, a] = pinBtns(doc);
  assert.equal(reset.getAttribute('aria-pressed'), 'true', 'in effect: selected');
  assert.equal(reset.disabled, true, 'and nothing to press');
  assert.equal(strip.querySelector('.st-pin-hint'), null, 'already so is not an error: no reason line');
  assert.equal(a.disabled, false);
  assert.equal(a.getAttribute('aria-pressed'), 'false');
});

test('an older server (no supports, no options) shows nothing new', { skip: dom.skip }, async () => {
  const env = await npage({ wf: { workflows: [{ name: 'wf-a', display_name: 'Workflow A', state: '', stale: false, thumb: '' }] } });
  const { doc } = env;
  assert.equal(doc.getElementById('st-server').hidden, true);
  assert.equal(optionsCalls(env, 'GET').length, 0, 'it is never asked');
  assert.equal(doc.querySelector('.st-advanced').hidden, true);
  assert.equal(doc.getElementById('st-seed').closest('.st-field').hidden, true);
  assert.equal(doc.getElementById('st-ratio').disabled, false);
  assert.equal(doc.getElementById('st-ratio').options.length, 3, 'the page keeps its own ratio list');
  assert.equal(doc.getElementById('st-picker-desc').hidden, true);
});

test('options are asked for only while the image server is chosen', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc, win } = env;
  assert.equal(optionsCalls(env, 'GET').length, 1);
  const sel = doc.getElementById('st-provider');
  sel.value = 'minimax';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush();
  assert.equal(doc.getElementById('st-server').hidden, true, 'another provider: no strip');
  sel.value = 'workflows';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await flush();
  assert.equal(optionsCalls(env, 'GET').length, 2, 'asked again when the image server comes back');
  assert.equal(doc.getElementById('st-server').hidden, false);
});

test('none, refused and unreachable: nothing, nothing, and one muted line', { skip: dom.skip }, async () => {
  const none = await npage({ opts: { available: false } });
  assert.equal(none.doc.getElementById('st-server').hidden, true);
  const refused403 = await npage({ optsRoute: () => [403, { detail: 'no' }] });
  assert.equal(refused403.doc.getElementById('st-server').hidden, true);
  const down = await npage({ optsRoute: () => [502, { detail: 'down' }] });
  const strip = down.doc.getElementById('st-server');
  assert.equal(strip.hidden, false);
  assert.equal(strip.querySelector('.st-server-text').textContent, EN['server.down']);
  assert.equal(down.doc.getElementById('st-options-btn').hidden, true);
});

test('pressing a pinned option sends it once, shows busy, locks the others, and re-renders from the answer', { skip: dom.skip }, async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const answer = { ...OPTS, ok: true, changed: true, label: 'Run on GPU A', status: { can_render: true, reason: '', gpu: 'Card A' },
    rows: OPTS.rows.map((r) => (r.id === 'gpu.pin.1x-card-a' ? { ...r, active: true, available: false } : { ...r, active: false })) };
  const env = await npage({ extra: { [`POST ${OPT}/invoke`]: async () => { await gate; return [200, answer]; } } });
  const { doc } = env;
  doc.querySelector('#st-server .st-pin[aria-pressed="false"]').click();       // Run on GPU A: asks first (interrupts)
  await flush();
  assert.match(doc.querySelector('.st-dlg').textContent, /A render in progress will be stopped\./);
  assert.match(doc.querySelector('.st-dlg').textContent, /Restart on card A\./);
  [...doc.querySelectorAll('.st-dlg button')].find((b) => b.textContent === EN['options.confirm']).click();
  await flush();
  const posts = env.calls.filter((c) => c.key === `POST ${OPT}/invoke`);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { id: 'gpu.pin.1x-card-a' });
  const busy = pinBtns(doc).find((b) => b.getAttribute('aria-busy') === 'true');
  assert.ok(busy, 'the pressed button is busy');
  assert.ok(pinBtns(doc).every((b) => b.disabled), 'every option is locked while it runs');
  release();
  await flush();
  assert.equal(optionsCalls(env, 'GET').length, 1, 'no second request: the answer is the new state');
  assert.match(doc.querySelector('.st-server-text').textContent, /Rendering on Card A/);
  assert.match(doc.querySelector('.st-server-note').textContent, /Done: Run on GPU A/);
  assert.equal(pinBtns(doc).find((b) => b.textContent === 'Run on GPU A').getAttribute('aria-pressed'), 'true');
});

test('an interrupting option is not sent when the person says no', { skip: dom.skip }, async () => {
  const env = await npage({ extra: { [`POST ${OPT}/invoke`]: () => [200, { ...OPTS, changed: true, label: 'x' }] } });
  const { doc } = env;
  pinBtns(doc)[1].click();
  await flush();
  [...doc.querySelectorAll('.st-dlg button')].find((b) => b.textContent === EN['common.cancel']).click();
  await flush();
  assert.equal(env.calls.filter((c) => c.key === `POST ${OPT}/invoke`).length, 0);
  assert.ok(pinBtns(doc).every((b) => b.getAttribute('aria-busy') === 'false'));
});

test('"already set" is said when nothing changed; an error shows its message and the list is reloaded', { skip: dom.skip }, async () => {
  const same = await npage({ opts: { ...OPTS, rows: OPTS.rows.map((r) => (r.interrupts ? { ...r, interrupts: false } : r)) },
    extra: { [`POST ${OPT}/invoke`]: () => [200, { ...OPTS, changed: false, label: 'Run on GPU A' }] } });
  pinBtns(same.doc)[1].click();
  await flush();
  assert.match(same.doc.querySelector('.st-server-note').textContent, /Already set: Run on GPU A/);

  const bad = await npage({ opts: { ...OPTS, rows: OPTS.rows.map((r) => (r.interrupts ? { ...r, interrupts: false } : r)) },
    extra: { [`POST ${OPT}/invoke`]: () => [409, { detail: 'The server is busy.' }] } });
  pinBtns(bad.doc)[1].click();
  await flush();
  assert.match(bad.doc.querySelector('.st-server-note').textContent, /busy/);
  assert.equal(optionsCalls(bad, 'GET').length, 2, 'the list is reloaded after a failure');
  assert.ok(pinBtns(bad.doc).every((b) => b.getAttribute('aria-busy') === 'false'));
});

test('a pinned option with a required value opens the panel at its row instead of running', { skip: dom.skip }, async () => {
  const env = await npage({ opts: { ...OPTS, pins: ['gpu.fit'] } });
  const { doc } = env;
  assert.equal(doc.getElementById('st-server-panel').hidden, true);
  pinBtns(doc)[0].click();
  await flush();
  assert.equal(doc.getElementById('st-server-panel').hidden, false);
  assert.equal(env.calls.filter((c) => c.key === `POST ${OPT}/invoke`).length, 0);
  const select = doc.querySelector('#st-server-panel .st-opt-row[data-id="gpu.fit"] select');
  assert.ok(select);
  assert.equal(select.value, 'wf-two', "the form's workflow (the server's default here) is preselected");
});

test('the panel: groups in order with their words, a reason for what cannot run, the form workflow preselected', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc } = env;
  doc.querySelector('.st-wf-tile[data-name="wf-one"]').click();          // the form's workflow
  doc.getElementById('st-options-btn').click();
  await flush();
  const panel = doc.getElementById('st-server-panel');
  assert.equal(doc.getElementById('st-options-btn').getAttribute('aria-expanded'), 'true');
  assert.deepEqual([...panel.querySelectorAll('.st-opt-grouptitle')].map((h) => h.textContent), ['Where the server renders.', 'Sharing the server.']);
  const free = panel.querySelector('[data-id="tenancy.free"]');
  assert.match(free.querySelector('.st-opt-reason').textContent, /Nothing is loaded\./);
  assert.equal(free.querySelector('.st-opt-act').disabled, true);
  const fit = panel.querySelector('[data-id="gpu.fit"]');
  const act = fit.querySelector('.st-opt-act');
  const sel = fit.querySelector('select');
  assert.equal(sel.value, 'wf-one', 'the workflow chosen in the form is preselected');
  // The required value gates the button.
  sel.value = '';
  sel.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  assert.equal(act.disabled, true, 'a required value is missing');
  sel.value = 'wf-two';
  sel.dispatchEvent(new env.win.Event('change', { bubbles: true }));
  assert.equal(act.disabled, false);
  act.click();
  await flush();
  const post = env.calls.find((c) => c.key === `POST ${OPT}/invoke`);
  assert.deepEqual(post.body, { id: 'gpu.fit', params: { workflow: 'wf-two' } });
});

test('Escape closes the panel and gives the focus back to the Options button', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc } = env;
  doc.getElementById('st-options-btn').click();
  const panel = doc.getElementById('st-server-panel');
  assert.equal(panel.hidden, false);
  key(env, panel.querySelector('.st-opt-act'), { key: 'Escape' });
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, doc.getElementById('st-options-btn'));
});

test('pinning and unpinning: the strip changes at once, the server keeps the list, and the limit is told', { skip: dom.skip }, async () => {
  const env = await npage({ extra: { [`PUT ${OPT}/pins`]: (o) => [200, { pins: JSON.parse(o.body).ids }] } });
  const { doc } = env;
  doc.getElementById('st-options-btn').click();
  const panel = doc.getElementById('st-server-panel');
  const pinOf = (id) => panel.querySelector(`[data-id="${id}"] .st-opt-pin`);
  assert.equal(pinOf('gpu.reset').getAttribute('aria-pressed'), 'true');
  assert.equal(pinOf('gpu.reset').textContent, 'Unpin');
  assert.equal(pinOf('gpu.fit').textContent, 'Pin');
  pinOf('gpu.reset').click();
  assert.deepEqual(pinBtns(doc).map((b) => b.textContent), ['Run on GPU A'], 'gone from the strip at once');
  await flush();
  assert.deepEqual(env.calls.filter((c) => c.key === `PUT ${OPT}/pins`).at(-1).body, { ids: ['gpu.pin.1x-card-a', 'gone'] });
  // pins_max is 3: "gone" counts, so one more fits and the next is refused.
  pinOf('gpu.fit').click();
  await flush();
  assert.equal(pinBtns(doc).length, 2);
  const before = env.calls.filter((c) => c.key === `PUT ${OPT}/pins`).length;
  pinOf('tenancy.free').click();
  await flush();
  assert.equal(env.calls.filter((c) => c.key === `PUT ${OPT}/pins`).length, before, 'nothing is sent past the limit');
  assert.match(doc.querySelector('.st-server-note').textContent, /up to 3 options/);
});

test('a profile that may not press options sees the reason once, all action buttons off, pins still work', { skip: dom.skip }, async () => {
  const env = await npage({ opts: { ...OPTS, can_invoke: false, invoke_note: 'Only the owner may change the server.', pins_max: 6 },
    extra: { [`PUT ${OPT}/pins`]: (o) => [200, { pins: JSON.parse(o.body).ids }] } });
  const { doc } = env;
  assert.equal(doc.querySelectorAll('.st-server-invoke-note:not([hidden])').length, 1);
  assert.ok(pinBtns(doc).every((b) => b.disabled));
  doc.getElementById('st-options-btn').click();
  assert.equal(doc.querySelector('.st-server-invoke-note').hidden, true, 'said once: the strip hands it to the panel');
  const panel = doc.getElementById('st-server-panel');
  assert.match(panel.querySelector('.st-opt-invoke-note').textContent, /Only the owner/);
  assert.ok([...panel.querySelectorAll('.st-opt-act')].every((b) => b.disabled));
  panel.querySelector('[data-id="gpu.fit"] .st-opt-pin').click();
  await flush();
  assert.equal(env.calls.filter((c) => c.key === `PUT ${OPT}/pins`).length, 1);
});

test('text from the server is text: markup in a label or reason never becomes elements', { skip: dom.skip }, async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const env = await npage({ opts: { ...OPTS, rows: [optRow({ id: 'gpu.reset', label: evil, description: evil, available: false, reason: evil })], pins: ['gpu.reset'] } });
  const { doc } = env;
  doc.getElementById('st-options-btn').click();
  assert.equal(doc.querySelectorAll('#st-server img, #st-server-panel img').length, 0);
  assert.ok(doc.getElementById('st-server').textContent.includes(evil));
});

test('the default workflow is preselected; a stored one that no longer exists is replaced; badge and description show', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc } = env;
  assert.equal(doc.getElementById('st-model').value, 'wf-two');
  assert.match(doc.getElementById('st-picker-desc').textContent, /The default look\./);
  const tile = doc.querySelector('.st-wf-tile[data-name="wf-two"]');
  assert.ok(tile.querySelector('.st-wf-default'));
  assert.equal(doc.querySelector('.st-wf-tile[data-name="wf-one"] .st-wf-default'), null);
  assert.match(doc.querySelector('.st-wf-tile[data-name="wf-one"]').title, /The first look\./);
  doc.querySelector('.st-wf-tile[data-name="wf-one"]').click();
  assert.equal(doc.getElementById('st-model').value, 'wf-one', 'a person\'s choice is never overridden');
  const stale = await page({
    state: { ...STATE, profile_key: PK_A, providers: structuredClone([NWF, PROVIDERS[0]]), default: 'workflows' },
    extra: { 'GET /api/apps/imagestudio/workflows': () => [200, NWPAGE], [`GET ${OPT}`]: () => [200, OPTS],
      'GET /api/apps/imagestudio/draft': () => [200, { draft: { v: 1, provider: 'workflows', model: 'wf-gone', prompt: 'hi', ratio: '1:1', seed: '', n: 1, optimizer: false } }] },
  });
  assert.equal(stale.doc.getElementById('st-model').value, 'wf-two');
  assert.equal(stale.doc.getElementById('st-prompt').value, 'hi');
});

test('the ratio control offers only what the chosen workflow supports, with sizes; a fixed workflow switches it off', { skip: dom.skip }, async () => {
  const { doc, win } = await npage();
  const ratio = doc.getElementById('st-ratio');
  const choose = (name) => { doc.querySelector(`.st-wf-tile[data-name="${name}"]`).click(); };
  assert.deepEqual([...ratio.options].map((o) => o.value), ['9:16'], 'the default workflow has one ratio');
  choose('wf-one');
  assert.deepEqual([...ratio.options].map((o) => o.value), ['1:1', '16:9']);
  assert.equal(ratio.options[0].textContent, 'Square (1:1) · 1024x1024', 'labelled with its pixel size');
  assert.equal(ratio.options[1].textContent, 'Wide (16:9)', 'no size known: the name only');
  ratio.value = '16:9';
  ratio.dispatchEvent(new win.Event('change', { bubbles: true }));
  doc.getElementById('st-prompt').dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(ratio.value, '16:9', 'an unrelated edit keeps the choice');
  choose('wf-fixed');
  assert.equal(ratio.disabled, true);
  assert.match(doc.querySelector('.st-rationote').textContent, /one size \(1096x1536\)/);
  choose('wf-one');
  assert.equal(ratio.disabled, false);
  assert.equal(doc.querySelector('.st-rationote').hidden, true);
});

test('Advanced: negative prompt, steps and CFG are sent when set, with the workflow defaults as placeholders; empty is not sent', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc } = env;
  const adv = doc.querySelector('.st-advanced');
  assert.equal(adv.hidden, false);
  assert.equal(adv.open, false, 'collapsed: the form stays clean');
  assert.equal(doc.getElementById('st-steps').placeholder, '28');
  assert.equal(doc.getElementById('st-cfg').placeholder, '3.5');
  typeInto(env, doc.getElementById('st-prompt'), 'a fox');
  doc.getElementById('st-generate').click();
  await flush();
  const plain = gens(env)[0].body;
  assert.deepEqual(['negative', 'steps', 'cfg'].map((k) => k in plain), [false, false, false]);
  typeInto(env, doc.getElementById('st-negative'), 'blurry');
  typeInto(env, doc.getElementById('st-steps'), '30');
  typeInto(env, doc.getElementById('st-cfg'), '4.5');
  doc.getElementById('st-generate').click();
  await flush();
  const body = gens(env)[1].body;
  assert.deepEqual([body.negative, body.steps, body.cfg], ['blurry', 30, 4.5]);
});

test('a seed with a count of three: each job takes the next seed', { skip: dom.skip }, async () => {
  const env = await npage();
  const { doc, win } = env;
  const count = doc.getElementById('st-count');
  count.value = '3';
  count.dispatchEvent(new win.Event('change', { bubbles: true }));
  typeInto(env, doc.getElementById('st-seed'), '100');
  typeInto(env, doc.getElementById('st-prompt'), 'a fox');
  doc.getElementById('st-generate').click();
  await flush();
  assert.deepEqual(gens(env).map((j) => j.body.seed), [100, 101, 102]);
});

test('notes from a generate answer are shown once; the size rides beside the ratio', { skip: dom.skip }, async () => {
  const row = { ...ROWS[0], id: ID('d'), url: `/media/${ID('d')}.png`, ratio: '2:3', size: '1024x1536', provider: 'workflows', model: 'wf-two', seed: 7 };
  const env = await npage({ extra: { 'POST /api/apps/imagestudio/generate': () => [200, { images: [row], asked: 1, notes: ["size 1536x1024 rendered as the workflow's 3:2 ratio"] }] } });
  const { doc, posted } = env;
  typeInto(env, doc.getElementById('st-prompt'), 'a fox');
  doc.getElementById('st-generate').click();
  await flush();
  const toasts = posted.map(([m]) => m).filter((m) => m.type === 'dispatch:toast' && /3:2 ratio/.test(m.text));
  assert.equal(toasts.length, 1);
  assert.match([...doc.querySelectorAll('.ui-gallery__meta')].map((n) => n.textContent).join('|'), /2:3 · 1024x1536/);
});

test('the new fields are saved with the draft', { skip: dom.skip }, async () => {
  const env = await npage({ state: { profile_key: PK_A } });
  const { doc } = env;
  typeInto(env, doc.getElementById('st-negative'), 'blurry');
  typeInto(env, doc.getElementById('st-steps'), '30');
  await sleep(1100);
  await flush();
  const put = env.calls.filter((c) => c.key === 'PUT /api/apps/imagestudio/draft' || c.key.startsWith('PUT /api/apps/imagestudio/draft')).at(-1);
  assert.ok(put, 'a draft was saved');
  assert.deepEqual([put.body.negative, put.body.steps], ['blurry', '30']);
});

test('"Change a part" is there while somebody can do it; an edit is a tile that can be stopped and begun again', { skip: dom.skip }, async () => {
  const tools = (doc) => [...doc.querySelectorAll('.ui-gallery__tile button')].map((b) => b.getAttribute('aria-label') || b.textContent);
  const none = await page({ extra: { 'GET /api/apps/imagestudio/edits': () => [200, { sources: [], jobs: [] }] } });
  assert.equal(tools(none.doc).includes(EN['edit.tile']), false);
  assert.equal(none.doc.getElementById('st-edit-up').closest('.st-field').hidden, true);

  const job = { id: ID('e'), state: 'queued', provider: 'workflows', way: 'w', way_name: 'One', prompt: 'a hat', percent: null, position: 2, away: false, error: '' };
  const env = await page({ extra: {
    'GET /api/apps/imagestudio/edits': () => [200, { sources: [{ id: 'workflows', label: 'Image server', price_note: '', ways: [] }], jobs: job.gone ? [] : [job] }],
    [`POST /api/apps/imagestudio/edits/${ID('e')}/cancel`]: () => { job.state = 'cancelled'; return [200, { job }]; },
    [`POST /api/apps/imagestudio/edits/${ID('e')}/retry`]: () => { job.state = 'running'; return [200, { job }]; },
  } });
  const { doc } = env;
  const press = async (label) => { [...doc.querySelectorAll('.ui-gallery__tile button')].find((b) => (b.getAttribute('aria-label') || b.textContent) === label).click(); await flush(); };
  const lines = () => [...doc.querySelectorAll('.ui-gallery__tile .ui-gallery__words')].map((n) => n.textContent);
  await flush();
  assert.equal(tools(doc).filter((x) => x === EN['edit.tile']).length, ROWS.length);
  assert.equal(doc.getElementById('st-edit-up').closest('.st-field').hidden, false);
  assert.deepEqual(lines(), ['Waiting for the image server, number 2 in line']);
  await press(EN['edit.stop']);
  assert.deepEqual(lines(), [EN['edit.stopped']]);
  await press(EN['pending.retry']);
  assert.deepEqual(lines(), [EN['edit.drawing']]);
  Object.defineProperty(doc, 'hidden', { configurable: true, value: false });      // in view, so it goes on asking
  doc.dispatchEvent(new env.win.Event('visibilitychange'));
  job.gone = true;
  await sleep(1700);
  await flush();
  assert.deepEqual(lines(), []);
});
