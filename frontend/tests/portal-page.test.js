// The sign-in portal (static/js/portal-page.js): the page a browser lands on
// when it opens an app or tool page at an address where it is not signed in.
// Server half: backend/tests/test_app_signin.py.
//
// What must hold:
//   - it signs in through the EXISTING routes (login; switch when this browser
//     already has a session here) and has no credential path of its own;
//   - a profile hint preselects that tile, so only the PIN is typed, and a hint
//     never signs anybody in (a tile with no PIN is not auto-picked);
//   - after the sign-in it goes to the server-printed return path and nowhere else.
//
// Run: node --test frontend/tests/portal-page.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EN = JSON.parse(readFileSync(join(HERE, '..', 'static', 'locales', 'en.json'), 'utf8'));

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed - DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await tick(); };

const TILES = [
  { id: 'o1', name: 'Boss', role: 'admin', protected: true, avatar: '', credential: 'pin_or_password' },
  { id: 'm1', name: 'Sam', role: 'user', avatar: '', credential: 'pin' },
  { id: 'd1', name: 'DisPatch', role: 'user', avatar: '', credential: 'none', shared: true },
];

/** The page as the server prints it (backend/app/app_signin.py portal_page). */
function pageHtml({ next = '/apps/board/?view=2', profile = '', code = 'signin_required', page = '1' } = {}) {
  return `<!doctype html><html><head><title>DisPatch: sign in</title></head><body>
    <main class="portal" id="portal" data-next="${next}" data-profile="${profile}" data-code="${code}" data-page="${page}">
      <div class="lock-card portal-card"><h1 id="portal-title">x</h1><p id="portal-sub">x</p>
      <div id="portal-tiles"></div><p><a id="portal-home" href="/">x</a></p></div></main></body></html>`;
}

/** A sessionStorage stand-in. */
function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

async function boot(opts = {}, status = {}, startOpts = {}) {
  const win = new jsdom.JSDOM(pageHtml(opts), { url: 'https://chatbox.example.ts.net/auth/portal' }).window;
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  for (const [k, v] of Object.entries({ window: win, document: win.document, location: win.location,
    navigator: win.navigator, localStorage: win.localStorage, Node: win.Node, HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement, CustomEvent: win.CustomEvent })) put(k, v);
  globalThis.__DISPATCH_TEST__ = true;
  globalThis.fetch = async (u) => {
    if (String(u).startsWith('/static/locales/')) return { ok: true, status: 200, json: async () => EN, headers: new win.Headers() };
    return { ok: false, status: 404, statusText: '404', headers: new win.Headers(), json: async () => ({}), clone() { return this; } };
  };
  const calls = [];
  const went = [];
  const apiImpl = {
    authStatus: async () => ({ profiles: TILES, signed_in: false, profile: null, ...status }),
    login: async (id, o) => { calls.push({ how: 'login', id, o }); if (apiImpl.fail) throw apiImpl.fail; },
    switchProfile: async (id, o) => { calls.push({ how: 'switch', id, o }); if (apiImpl.fail) throw apiImpl.fail; },
  };
  const mod = await import(`../static/js/portal-page.js?t=${Math.random()}`);
  const i18n = await import('../static/js/i18n.js?v=5');
  const ctl = await mod.start({ doc: win.document, apiImpl, navigate: (h) => went.push(h), i18n: () => i18n.init('en'),
    framed: false, storage: memStore(), ...startOpts });
  await settle();
  return { win, doc: win.document, mod, ctl, calls, went, apiImpl };
}

const typePin = (doc, pin) => {
  const input = doc.getElementById('signin-secret');
  input.value = pin;
  doc.querySelector('.signin-form').dispatchEvent(new doc.defaultView.Event('submit', { bubbles: true, cancelable: true }));
};

test('portal: shows the tiles and says what it is for', { skip: dom.skip }, async () => {
  const { doc } = await boot();
  assert.equal(doc.getElementById('portal-title').textContent, EN.portal.title);
  assert.equal(doc.getElementById('portal-sub').textContent, EN.portal.sub);
  assert.equal(doc.getElementById('portal-home').textContent, EN.portal.open_dispatch);
  assert.equal(doc.querySelectorAll('#portal-tiles .signin-tile').length, 3);
  assert.equal(doc.getElementById('signin-secret'), null, 'no hint: nobody is preselected');
});

test('portal: a refused profile is told so', { skip: dom.skip }, async () => {
  const { doc } = await boot({ code: 'permission_denied' });
  assert.equal(doc.getElementById('portal-sub').textContent, EN.portal.sub_denied);
});

test('portal: a profile hint preselects the tile, so only the PIN is typed', { skip: dom.skip }, async () => {
  const byId = await boot({ profile: 'o1' });
  assert.ok(byId.doc.getElementById('signin-secret'), 'the PIN form is already up');
  assert.match(byId.doc.querySelector('.signin-who').textContent, /Boss/);
  const byName = await boot({ profile: 'sam' });
  assert.match(byName.doc.querySelector('.signin-who').textContent, /Sam/);
  const unknown = await boot({ profile: 'nobody-here' });
  assert.equal(unknown.doc.getElementById('signin-secret'), null);
  assert.equal(unknown.doc.querySelectorAll('.signin-tile').length, 3);
});

test('portal: a hint never signs anybody in (a tile with no PIN is not auto-picked)', { skip: dom.skip }, async () => {
  const { doc, calls, went } = await boot({ profile: 'd1' });
  await settle();
  assert.deepEqual(calls, [], 'no sign-in happened because of a link');
  assert.deepEqual(went, []);
  assert.equal(doc.querySelectorAll('.signin-tile').length, 3);
});

test('portal: the PIN goes to the existing login route, then on to the return path', { skip: dom.skip }, async () => {
  const { doc, calls, went } = await boot({ profile: 'm1' });
  typePin(doc, '4321');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].how, 'login');
  assert.equal(calls[0].id, 'm1');
  assert.equal(calls[0].o.pin, '4321');
  assert.equal(calls[0].o.password, undefined);
  assert.equal('remember' in calls[0].o, false, 'the portal never asks to be remembered');
  assert.deepEqual(went, ['/apps/board/?view=2'], 'the server-printed return path, exactly');
});

test('portal: signed in here already (the cookie did not travel with the link): straight to the page, once', { skip: dom.skip }, async () => {
  const storage = memStore();
  const { doc, calls, went, mod } = await boot({ next: '/apps/board/' }, { signed_in: true, profile: { id: 'o1', name: 'Boss' } }, { storage });
  assert.deepEqual(went, ['/apps/board/'], 'this same-origin page can open it: no PIN asked');
  assert.deepEqual(calls, []);
  assert.equal(doc.querySelectorAll('.signin-tile').length, 0);
  assert.equal(storage.getItem(mod.TRIED_KEY), '/apps/board/', 'remembered, so a refusal cannot loop');
});

test('portal: signed in here, but the link carries a query string: it waits for a press', { skip: dom.skip }, async () => {
  // SameSite=Strict keeps another site from loading a signed-in page with input it chose.
  // The portal must not hand that back: a query string only travels after a real click.
  const storage = memStore();
  const { doc, calls, went } = await boot({ next: '/apps/board/?do=something' },
    { signed_in: true, profile: { id: 'o1', name: 'Boss' } }, { storage });
  assert.deepEqual(went, [], 'nothing opens by itself');
  assert.equal(doc.querySelectorAll('.signin-tile').length, 0);
  assert.equal(doc.getElementById('portal-sub').textContent, EN.portal.signed_in_as.replace('{name}', 'Boss'));
  const cont = doc.getElementById('portal-continue');
  assert.equal(cont.textContent, EN.portal.continue_page);
  cont.click();
  assert.deepEqual(went, ['/apps/board/?do=something']);
  assert.deepEqual(calls, [], 'no credential was asked for or sent');
});

test('portal: a browser already signed in here as someone who may not open the page SWITCHES', { skip: dom.skip }, async () => {
  // Second visit: the page was tried with this session and the gate still refused.
  const storage = memStore({ 'dp-portal-tried': '/apps/board/?view=2' });
  const { doc, calls, went } = await boot({ code: 'permission_denied' },
    { signed_in: true, profile: { id: 'm1', name: 'Sam' } }, { storage });
  assert.deepEqual(went, [], 'no second try');
  assert.equal(storage.getItem('dp-portal-tried'), null);
  assert.equal(doc.getElementById('portal-sub').textContent, EN.portal.sub_denied);
  assert.equal(doc.querySelector('[data-profile="m1"]').getAttribute('aria-current'), 'true');
  doc.querySelector('[data-profile="o1"]').click();
  typePin(doc, '2468');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].how, 'switch');
  assert.equal(calls[0].id, 'o1');
  assert.deepEqual(went, ['/apps/board/?view=2']);
});

test('portal: a wrong PIN stays on the page and goes nowhere', { skip: dom.skip }, async () => {
  const b = await boot({ profile: 'o1' });
  const e = new Error('401: Incorrect PIN or password'); e.status = 401; e.code = 'incorrect_credential';
  b.apiImpl.fail = e;
  typePin(b.doc, '0000');
  await settle();
  assert.deepEqual(b.went, []);
  assert.equal(b.doc.getElementById('signin-cred-error').textContent, EN.signin.wrong);
  assert.equal(b.doc.getElementById('signin-secret').value, '');
});

test('portal: inside a frame there is never a sign-in, only the note and a way to a real tab', { skip: dom.skip }, async () => {
  let asked = 0;
  const { doc, went, ctl } = await boot({ profile: 'o1' }, {}, { framed: true,
    apiImpl: { authStatus: async () => { asked += 1; return { profiles: TILES }; } } });
  assert.equal(ctl, null);
  assert.equal(doc.querySelectorAll('.signin-tile').length, 0);
  assert.equal(doc.getElementById('signin-secret'), null);
  assert.equal(doc.getElementById('portal-sub').textContent, EN.portal.framed);
  const open = doc.getElementById('portal-open-tab');
  assert.equal(open.getAttribute('href'), '/apps/board/?view=2');
  assert.equal(open.getAttribute('target'), '_blank');
  assert.equal(asked, 0);
  assert.deepEqual(went, []);
});

test('portal: with no page to go back to it signs in to DisPatch itself', { skip: dom.skip }, async () => {
  const { doc, went } = await boot({ next: '/', page: '', profile: 'm1' });
  assert.equal(doc.getElementById('portal-title').textContent, EN.portal.title_home);
  typePin(doc, '4321');
  await settle();
  assert.deepEqual(went, ['/']);
});

test('portal: the script never reads a destination from the address bar', () => {
  const src = readFileSync(join(HERE, '..', 'static', 'js', 'portal-page.js'), 'utf8');
  assert.doesNotMatch(src, /location\.(search|hash|href)|URLSearchParams|searchParams/);
  const land = readFileSync(join(HERE, '..', 'static', 'js', 'handoff-page.js'), 'utf8');
  assert.doesNotMatch(land, /URLSearchParams|searchParams|location\.href/);
});
