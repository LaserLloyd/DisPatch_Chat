// Client hardening (2026-12-23): small behaviours that a page needs when something is wrong, or that a
// person without a mouse, a number-only keyboard or a second monitor needs. What a whole page does when the
// server, the link or the storage goes away is driven in a browser by tests/e2e/resilience.py.
//
// Run: node --test frontend/tests/round2-client.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';
import { loadKit } from './helpers/kit.js';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const MAIN = read('js/main.js');
const EN = JSON.parse(read('locales/en.json'));
const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

async function boot(html = '<main></main>') {
  const win = new jsdom.JSDOM(`<!doctype html><html lang="en"><body>${html}</body></html>`, { url: 'http://127.0.0.1:18765/', pretendToBeVisual: true }).window;
  for (const k of ['window', 'document', 'location', 'navigator', 'localStorage', 'sessionStorage', 'Node', 'HTMLElement', 'CustomEvent', 'NodeFilter', 'Element', 'DocumentFragment']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true });
  }
  globalThis.fetch = async (u) => (String(u).startsWith('/static/locales/en.json')
    ? { ok: true, status: 200, json: async () => EN, headers: new win.Headers() } : { ok: false, status: 404, json: async () => ({}), headers: new win.Headers() });
  const i18n = await import('../static/js/i18n.js?v=5');
  await i18n.init('en');
  return win;
}
const v = (f, m) => new RegExp(`${m.replace('.', '\\.')}\\?v=(\\d+)`).exec(read(f))[1];

test('a code block wider than its box is a named Tab stop; one that fits is not', dom, async () => {
  const win = await boot('<div id="b"><figure class="ui-codeblock"><figcaption class="ui-codeblock__bar"><span>python</span></figcaption><pre><code data-hl="1">x</code></pre></figure></div>');
  let fire = null;
  globalThis.ResizeObserver = win.ResizeObserver = class { constructor(cb) { fire = cb; } observe(n) { this.n = n; } };
  loadKit(win);
  const md = await import(`../static/js/markdown.js?v=${v('js/main.js', 'markdown.js')}`);
  const box = win.document.getElementById('b');
  md.enhanceContent(box, {});
  const pre = box.querySelector('pre');
  const size = (sw, cw) => { Object.defineProperty(pre, 'scrollWidth', { value: sw, configurable: true }); Object.defineProperty(pre, 'clientWidth', { value: cw, configurable: true }); fire([{ target: pre }]); };
  size(300, 300);
  assert.equal(pre.hasAttribute('tabindex'), false);
  size(900, 300);
  assert.equal(pre.getAttribute('tabindex'), '0');
  assert.equal(pre.getAttribute('role'), 'group');
  assert.equal(pre.getAttribute('aria-label'), 'python');
  size(300, 300);
  for (const a of ['tabindex', 'role', 'aria-label']) assert.equal(pre.hasAttribute(a), false, a);
});

test('a PIN may hold letters: the sign-in form can bring up the letters keyboard', dom, async () => {
  const win = await boot('<div id="h"></div>');
  const s = await import(`../static/js/signin.js?v=${v('js/main.js', 'signin.js')}`);
  const host = win.document.getElementById('h');
  s.renderSignIn(host, { profiles: [{ id: 'p', name: 'Avery', role: 'member', credential: 'pin' }], onSubmit: async () => {} });
  host.querySelector('.signin-tile').click();
  const field = host.querySelector('#signin-secret');
  assert.equal(field.getAttribute('inputmode'), 'numeric');
  host.querySelector('.signin-keys').click();
  assert.equal(field.getAttribute('inputmode'), 'text');
  host.querySelector('.signin-keys').click();
  assert.equal(field.getAttribute('inputmode'), 'numeric');
});

test('backups: a failed schedule says when and why, with the server\'s own sentence', dom, async () => {
  await boot();
  const b = await import(`../static/js/backup.js?v=${v('js/main.js', 'backup.js')}`);
  assert.equal(b.scheduleTrouble({ enabled: true, last_error: null }), '');
  assert.equal(b.scheduleTrouble(null), '');
  assert.match(b.scheduleTrouble({ last_error: { at: '2026-12-23T02:00:00Z', message: 'The disk is full.' } }), /^The last scheduled backup failed \(.*2026.*\): The disk is full\.$/);
});

test('the program key: how long the old one lives is the person\'s choice, and is shown', dom, async () => {
  const win = await boot('<div id="h"></div>');
  const m = await import(`../static/js/machine-access.js?v=${v('js/connections.js', 'machine-access.js')}`);
  const asked = [];
  const make = async (info) => {
    const g = await m.machineAccessGroup({ api: { apiTokenInfo: async () => info, rotateApiToken: async (h) => { asked.push(h); return { api_token: 'test-key' }; } }, isProtected: true });
    win.document.getElementById('h').replaceChildren(g);
    return g;
  };
  let g = await make({ has_token: true, machine_scopes: [] });
  assert.equal(g.querySelector('#cxn-machine-keep'), null, 'an older server cannot do it, so it is not offered');
  g = await make({ has_token: true, machine_scopes: [], previous_until: null });
  g.querySelector('#cxn-machine-keep').value = '24';
  g.querySelector('#cxn-machine-rotate').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(asked, [24]);
  assert.match(g.querySelector('.people-machine-status').textContent, /The old key works until/);
});

test('setup wizard: three offers, nothing changes unless ticked, and this address is allowed before the list counts', dom, async () => {
  const win = await boot();
  const w = await import(`../static/js/wizard.js?v=${v('js/main.js', 'wizard.js')}`);
  const run = async (tick) => {
    const calls = [];
    const api = { patchSettings: async (s) => { calls.push(s); }, settings: async () => ({ values: { 'people.allowed_hosts': { value: ['chat.example.net'] } } }), wizardFinish: async () => { calls.push('finish'); }, wizard: async () => ({}) };
    const c = w.openWizard({ claimed: true, steps: ['connection', 'network'].map((id) => ({ id, done: true, title: id })) }, { api });
    assert.equal(c.step, 'done');
    for (const id of ['devices', 'backup', 'hosts']) {
      const box = win.document.getElementById(`wz-offer-${id}`);
      assert.equal(box.checked, false, `${id} is off`);
      if (tick) box.click();
    }
    win.document.querySelector('.wizard .btn-primary').click();
    await new Promise((r) => setTimeout(r, 30));
    return calls;
  };
  assert.deepEqual(await run(false), ['finish']);
  assert.deepEqual(await run(true), [{ 'people.remember_device_days': 90 }, { 'system.encrypted_backup_enabled': true },
    { 'people.allowed_hosts': ['chat.example.net', '127.0.0.1'] }, { 'people.host_check': 'enforce' }, 'finish']);
});

// The card's own functions out of main.js, over a real box and stand-ins for the rest of the page.
function cards(win, { view = 'chat', mobile = false, near = true } = {}) {
  const from = MAIN.indexOf('/** The last thing said in the open chat'), to = MAIN.indexOf('// ===================== Scroll handling');
  const box = win.document.getElementById('messages');
  const el = (tag, attrs = {}, kids = []) => {
    const n = win.document.createElement(tag);
    if (attrs.class) n.className = attrs.class;
    if (attrs.text) n.textContent = attrs.text;
    n.append(...[].concat(kids).filter(Boolean));
    return n;
  };
  const x = { sent: [], scrolled: 0, settings: false, pending: false,
    state: { activeThreadId: 'c1', activeThread: null, thinking: {}, failed: {}, messages: [], threads: [{ id: 'c1', status: 'idle' }] } };
  const deps = {
    state: x.state, dom: { messages: box, app: { dataset: { view } } }, el, document: win.document, t: (k) => k,
    pendingFor: () => x.pending, classifyNotice: (m) => !!m.metadata?.notice, iconLabel: (_i, s) => [s], RAIL_ICONS: {},
    socket: { send: (f) => x.sent.push(f) }, reflectComposerState() {}, toast() {}, settingsOpen: () => x.settings,
    isMobile: () => mobile, isNearBottom: () => near, scrollToBottom: () => { x.scrolled += 1; },
  };
  const fns = new Function(...Object.keys(deps), `${MAIN.slice(from, to)}; return { paintFailure, chatOnScreen };`)(...Object.values(deps));
  return Object.assign(x, fns, { box, card: () => box.querySelectorAll('.msg.error') });
}
const said = (id, role, metadata) => ({ id, role, content: id, created_at: `2026-12-23T10:00:0${id.slice(1)}Z`, metadata });

test('a failed reply: one card with its reason and Retry; it leaves when an answer is there', dom, async () => {
  const x = cards(await boot('<div id="messages"></div>'));
  x.state.messages = [said('m1', 'user')];
  x.state.failed.c1 = { text: 'It failed.', detail: 'status 500' };
  x.paintFailure({ live: true }); x.paintFailure({ live: true });
  assert.equal(x.card().length, 1);
  assert.match(x.card()[0].textContent, /It failed\.status 500/);
  x.box.querySelector('.retry-btn').click();
  assert.deepEqual(x.sent, [{ type: 'retry', thread_id: 'c1' }]);
  assert.equal(x.card().length, 0);
  // the late answer, or the reply a failed Regenerate put back
  x.state.thinking = {}; x.state.failed.c1 = { text: 'It failed.' };
  x.paintFailure();
  assert.equal(x.card().length, 1);
  x.state.messages.push(said('m2', 'assistant'));
  x.paintFailure();
  assert.equal(x.card().length, 0, 'an answered question offers no Retry');
  assert.equal(x.state.failed.c1, undefined);
});

test('a failed reply is still there after a reload, and after a restart notice', dom, async () => {
  const x = cards(await boot('<div id="messages"></div>'));
  x.state.messages = [said('m1', 'user')];
  x.paintFailure();
  assert.equal(x.card().length, 0, 'a question still waiting is not a failure');
  x.state.threads[0].status = 'error';
  x.paintFailure();
  assert.equal(x.card().length, 1);
  x.state.threads[0].status = 'idle';
  x.state.messages.push({ ...said('m2', 'assistant', { notice: { level: 'warn' } }), content: 'DisPatch restarted before it could answer. Please send your message again.' });
  x.paintFailure();
  assert.equal(x.card().length, 1);
  x.pending = true; x.paintFailure();
  assert.equal(x.card().length, 0, 'not while a new message is on its way');
});

test('a repaint with a failure card moves nobody; a failure just now follows a reader at the end only', dom, async () => {
  const win = await boot('<div id="messages"></div>');
  for (const [near, live, want] of [[true, false, 0], [true, true, 1], [false, true, 0]]) {
    const x = cards(win, { near });
    x.state.messages = [said('m1', 'user')]; x.state.failed.c1 = { text: 'no' };
    x.paintFailure({ live });
    assert.equal(x.scrolled, want, `near=${near} live=${live}`);
  }
});

test('the toast is dropped only where the card can be seen', dom, async () => {
  const win = await boot('<div id="messages"></div>');
  assert.equal(cards(win).chatOnScreen(), true);
  assert.equal(cards(win, { mobile: true }).chatOnScreen(), true);
  assert.equal(cards(win, { mobile: true, view: 'threads' }).chatOnScreen(), false, 'a phone back on its list');
  const x = cards(win); x.settings = true;
  assert.equal(x.chatOnScreen(), false, 'Settings over the chat');
  win.document.body.className = 'tool-full';
  assert.equal(cards(win).chatOnScreen(), false, 'a full-page tool');
  assert.match(MAIN, /if \(!turnFailed \|\| !open \|\| !chatOnScreen\(\) \|\| !isNearBottom\(\)\) toast\(data\.message/);
  assert.match(MAIN, /if \(state\.thinking\[state\.activeThreadId\]\) box\.append\(typingEl\(\)\);\s*else paintFailure\(\);/, 'every repaint keeps the card');
});

test('setup wizard: a refused offer leaves the saved ones locked, and the next try sends only the rest', dom, async () => {
  const win = await boot();
  const w = await import(`../static/js/wizard.js?v=${v('js/main.js', 'wizard.js')}`);
  const calls = []; let refuse = true;
  const api = { patchSettings: async (s) => { if (refuse && s['people.host_check']) throw new Error('409: set by the environment'); calls.push(...Object.keys(s)); },
    settings: async () => ({ values: {} }), wizardFinish: async () => { calls.push('finish'); }, wizard: async () => ({}) };
  w.openWizard({ claimed: true, steps: [{ id: 'connection', done: true, title: 'c' }] }, { api });
  const box = (id) => win.document.getElementById(`wz-offer-${id}`);
  const finish = async () => { [...win.document.querySelectorAll('.wizard .btn-primary')].at(-1).click(); await new Promise((r) => setTimeout(r, 30)); };
  assert.equal(box('hosts').closest('label').querySelector('.muted').textContent, EN.wiz.offer_hosts_hint_local, 'on this computer: other devices use another address');
  box('devices').click(); box('hosts').click();
  await finish();
  assert.deepEqual(calls, ['people.remember_device_days', 'people.allowed_hosts']);
  assert.equal(box('devices').disabled, true);
  assert.equal(box('hosts').disabled, false);
  box('hosts').click(); refuse = false;
  await finish();
  assert.deepEqual(calls, ['people.remember_device_days', 'people.allowed_hosts', 'finish']);
});

test('a chat\'s messages may take longer than other calls: a slow first start must not open it empty', () => {
  assert.match(read('js/api.js'), /messages: \(tid, beforeId[\s\S]{0,400}timeoutMs: 60_000/);
});
