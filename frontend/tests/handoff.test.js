// Launch tickets, launcher half (static/js/handoff.js) and the page a ticket
// lands on (static/js/handoff-page.js). Server half: backend/tests/test_app_signin.py.
//
// The branches worth testing:
//   - WHICH links go through a ticket at all: only a DisPatch app or tool page
//     on another origin. Everything else must open exactly as before
//     (noopener, noreferrer), with no request made.
//   - the tab opens INSIDE the click (before the ticket request resolves), or
//     the popup blocker eats it; and the opener link is cut by hand.
//   - every failure ends on the page itself (the sign-in portal), with the
//     profile hint when the server gave one. Nothing fails closed into "no tab".
//   - the landing page takes the ticket out of the address bar, redeems it on
//     its own origin and only ever goes to a server-printed destination.
//
// Run: node --test frontend/tests/handoff.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { domSkip } from './_require-dom.js';

const {
  handoffCandidate, withHint, mintTicket, openWithHandoff, plainClick, HINT_PARAM,
} = await import('../static/js/handoff.js');

const HERE = 'http://127.0.0.1:8765/';
const PAGE = 'https://chatbox.example.ts.net/apps/board/';
const TICKET = 'tk_' + 'a'.repeat(40);

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await tick(); };

/** A fetch stub answering POST /api/auth/handoff. */
function mintFetch(status, body, calls = []) {
  return async (u, opts = {}) => {
    calls.push({ u, opts, body: opts.body ? JSON.parse(opts.body) : null });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}
const okBody = (page = PAGE) => {
  const u = new URL(page);
  return { ok: true, ticket: TICKET, next: u.pathname,
    handoff_url: `${u.origin}/auth/handoff?next=${encodeURIComponent(u.pathname)}&profile=p1`, profile_id: 'p1' };
};

/** A window stand-in that records window.open and what the opened tab was told. */
function fakeWin({ blank = true, fetchImpl = null } = {}) {
  const opens = [];
  const tab = { opener: 'the-opener', replaced: [], closed: false,
    location: { replace(href) { tab.replaced.push(href); } }, close() { tab.closed = true; } };
  const win = {
    location: { href: HERE },
    open(url, target, features) {
      opens.push({ url, target, features });
      if (url === 'about:blank') return blank ? tab : null;
      return null;                                   // noopener: the browser hands nothing back
    },
    fetch: fetchImpl || (async () => { throw new Error('offline'); }),
  };
  return { win, opens, tab };
}

// ---- which links ------------------------------------------------------------

test('candidate: only an app or tool page on ANOTHER origin', () => {
  const yes = (u) => assert.ok(handoffCandidate(u, HERE), u);
  const no = (u) => assert.equal(handoffCandidate(u, HERE), null, u);
  yes(PAGE);
  yes('https://chatbox.example.ts.net/apps/board/index.html?view=2');
  yes('http://203.0.113.44:8765/tools/report/');
  yes('http://localhost:8765/apps/board/');           // same machine, another host string: another cookie jar
  no('http://127.0.0.1:8765/apps/board/');            // this origin: the cookie already goes there
  no('/apps/board/');                                 // relative = this origin
  no('https://chatbox.example.ts.net/');      // DisPatch's home is not a page a ticket is for
  no('https://chatbox.example.ts.net/settings');
  no('https://chatbox.example.ts.net/apps/');
  no('https://chatbox.example.ts.net/apps/Board/');
  no('https://example.com/dashboard');
  no('https://user:pw@chatbox.example.ts.net/apps/board/');   // scrub-ok: a URL with credentials (the refused case), not an email address
  no('javascript:alert(1)');
  no('file:///apps/board/');
  no('not a url at all');
});

test('withHint adds the profile hint and nothing else', () => {
  assert.equal(withHint(`${PAGE}?view=2`, 'p1'), `${PAGE}?view=2&${HINT_PARAM}=p1`);
  assert.equal(withHint(PAGE, ''), PAGE);
  assert.equal(withHint('nonsense', 'p1'), 'nonsense');
});

test('plainClick: only an unmodified primary click is taken over', () => {
  assert.equal(plainClick({ button: 0 }), true);
  for (const mod of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) assert.equal(plainClick({ button: 0, [mod]: true }), false, mod);
  assert.equal(plainClick({ button: 1 }), false);
  assert.equal(plainClick({ button: 0, defaultPrevented: true }), false);
});

// ---- minting ----------------------------------------------------------------

test('mint: a ticket comes back as the handoff address with the ticket in the FRAGMENT', async () => {
  const calls = [];
  const r = await mintTicket(PAGE, { fetchImpl: mintFetch(200, okBody(), calls) });
  assert.equal(r.ok, true);
  const u = new URL(r.url);
  assert.equal(u.origin, new URL(PAGE).origin);
  assert.equal(u.pathname, '/auth/handoff');
  assert.equal(u.hash, `#ticket=${TICKET}`);
  assert.doesNotMatch(u.search, /tk_/, 'the ticket is never in the query (servers log queries)');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].u, '/api/auth/handoff');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.credentials, 'same-origin');
  assert.deepEqual(calls[0].body, { url: PAGE });
});

test('mint: a refusal carries the profile hint only for an address that is ours', async () => {
  // "Your profile may not open that page": the address is this install's, so the portal may preselect.
  const denied = await mintTicket(PAGE, { fetchImpl: mintFetch(403, { profile_id: 'p1' }) });
  assert.deepEqual(denied, { ok: false, profileId: 'p1', reason: '' });
  // Not ours (a reason is named): never say who is signed in here, whatever the answer carries.
  const foreign = await mintTicket(PAGE, { fetchImpl: mintFetch(403, { reason: 'origin_unknown', profile_id: 'p1' }) });
  assert.deepEqual(foreign, { ok: false, profileId: '', reason: 'origin_unknown' });
  const offline = await mintTicket(PAGE, { fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(offline, { ok: false, profileId: '', reason: 'failed' });
  const junk = await mintTicket(PAGE, { fetchImpl: mintFetch(200, { ok: true }) });
  assert.equal(junk.ok, false);
  // The server's address must be the origin that was asked for, with no fragment of its own.
  const elsewhere = await mintTicket(PAGE, { fetchImpl: mintFetch(200, { ...okBody(), handoff_url: 'https://evil.example/auth/handoff?next=%2Fapps%2Fboard%2F' }) });
  assert.equal(elsewhere.ok, false);
  const fragged = await mintTicket(PAGE, { fetchImpl: mintFetch(200, { ...okBody(), handoff_url: `${new URL(PAGE).origin}/auth/handoff#x` }) });
  assert.equal(fragged.ok, false);
});

// ---- the launcher -----------------------------------------------------------

test('launcher: the tab opens inside the click, before the ticket request has answered', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const calls = [];
  const fetchImpl = async (u, opts) => { calls.push(u); await gate; return mintFetch(200, okBody())(u, opts); };
  const { win, opens, tab } = fakeWin({ fetchImpl });
  const how = openWithHandoff(PAGE, { win });
  // Synchronously, with the request still pending: the tab exists already.
  assert.equal(how, 'handoff');
  assert.deepEqual(opens, [{ url: 'about:blank', target: '_blank', features: undefined }],
    'no noopener on the blank tab: it would return null and the tab could not be steered');
  assert.equal(tab.opener, null, 'the opener link is cut by hand, at once');
  assert.deepEqual(tab.replaced, [], 'nowhere to go yet');
  release();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(tab.replaced.length, 1);
  assert.match(tab.replaced[0], /^https:\/\/chatbox\.example\.ts\.net\/auth\/handoff\?next=%2Fapps%2Fboard%2F&profile=p1#ticket=tk_a+$/);
  assert.equal(opens.length, 1, 'one tab, never a second');
});

test('launcher: an address that is not this install\'s opens untouched, with no profile named', async () => {
  const { win, opens, tab } = fakeWin({ fetchImpl: mintFetch(403, { reason: 'origin_unknown' }) });
  assert.equal(openWithHandoff(PAGE, { win }), 'handoff');
  await settle();
  assert.deepEqual(tab.replaced, [PAGE], 'exactly the address the person asked for');
  assert.equal(opens.length, 1);
});

test('launcher: a refused ticket sends the SAME tab to the page, profile preselected', async () => {
  const done = [];
  const { win, opens, tab } = fakeWin({ fetchImpl: mintFetch(403, { profile_id: 'p1' }) });
  assert.equal(openWithHandoff(PAGE, { win, done: (h) => done.push(h) }), 'handoff');
  await settle();
  assert.deepEqual(tab.replaced, [`${PAGE}?${HINT_PARAM}=p1`]);
  assert.deepEqual(done, ['portal']);
  assert.equal(opens.length, 1);
});

test('launcher: a failed request still lands the tab on the page', async () => {
  const { win, tab } = fakeWin();                     // fetch rejects
  assert.equal(openWithHandoff(PAGE, { win }), 'handoff');
  await settle();
  assert.deepEqual(tab.replaced, [PAGE]);
});

test('launcher: a blocked blank tab falls back to the plain open, with no ticket asked for', async () => {
  const calls = [];
  const { win, opens } = fakeWin({ blank: false, fetchImpl: mintFetch(200, okBody(), calls) });
  assert.equal(openWithHandoff(PAGE, { win }), 'blocked');
  await settle();
  assert.deepEqual(opens, [
    { url: 'about:blank', target: '_blank', features: undefined },
    { url: PAGE, target: '_blank', features: 'noopener,noreferrer' },
  ]);
  assert.equal(calls.length, 0, 'a ticket nobody can deliver is never minted');
});

test('launcher: every other address opens exactly as before', async () => {
  for (const url of ['https://example.com/dashboard', 'http://127.0.0.1:8765/apps/board/',
    'https://chatbox.example.ts.net:8452/drafts/']) {
    const calls = [];
    const { win, opens } = fakeWin({ fetchImpl: mintFetch(200, okBody(), calls) });
    assert.equal(openWithHandoff(url, { win }), 'plain', url);
    await settle(2);
    assert.deepEqual(opens, [{ url, target: '_blank', features: 'noopener,noreferrer' }]);
    assert.equal(calls.length, 0);
  }
});

// ---- the link rail ----------------------------------------------------------

const require = createRequire(import.meta.url);
let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch { /* not installed */ }
const dom = { skip: domSkip(JSDOM ? false : 'jsdom is not installed') };

test('link rail: a plain click on a DisPatch page at another address goes through a ticket; other clicks do not', { skip: dom.skip }, async () => {
  const store = new Map();
  const jd = new JSDOM('<!doctype html><div id="rail"><button id="manage-bots"></button></div>', { url: HERE });
  const { win, opens, tab } = fakeWin({ fetchImpl: mintFetch(200, okBody()) });
  const prev = { document: globalThis.document, window: globalThis.window, location: globalThis.location, localStorage: globalThis.localStorage };
  const put = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  put('document', jd.window.document);
  put('location', jd.window.location);
  put('window', win);
  put('localStorage', { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
  try {
    const { addLink, renderLinkRail } = await import(`../static/js/links.js?t=${Math.random()}`);
    addLink({ label: 'Board', url: PAGE });
    addLink({ label: 'Elsewhere', url: 'https://example.com/panel' });
    const rail = jd.window.document.querySelector('#rail');
    renderLinkRail(rail, {});
    await settle(12);                                  // handoff.js is fetched on first draw, not at startup
    const [board, elsewhere] = rail.querySelectorAll('.link-btn');
    // Still a real link: middle-click, ctrl-click and "copy link address" keep working.
    assert.equal(board.getAttribute('href'), PAGE);
    assert.equal(board.getAttribute('rel'), 'noopener noreferrer');

    const click = (node, init = {}) => {
      const ev = new jd.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      node.dispatchEvent(ev);
      return ev;
    };
    assert.equal(click(board, { ctrlKey: true }).defaultPrevented, false, 'ctrl-click is the browser\'s');
    assert.equal(opens.length, 0);
    assert.equal(click(elsewhere).defaultPrevented, false, 'someone else\'s page is never taken over');
    assert.equal(opens.length, 0);
    assert.equal(click(board).defaultPrevented, true);
    assert.deepEqual(opens, [{ url: 'about:blank', target: '_blank', features: undefined }]);
    await settle();
    assert.match(tab.replaced[0], /\/auth\/handoff\?next=%2Fapps%2Fboard%2F&profile=p1#ticket=/);
  } finally {
    for (const [k, v] of Object.entries(prev)) put(k, v);
  }
});

// ---- the landing page ---------------------------------------------------------

globalThis.__DISPATCH_TEST__ = true;
const { ticketFrom, run } = await import('../static/js/handoff-page.js');

function landing({ hash = `#ticket=${TICKET}`, next = '/apps/board/', portal = '/auth/portal?next=%2Fapps%2Fboard%2F&profile=p1' } = {}) {
  const went = [];
  const hist = [];
  const doc = { getElementById: (id) => (id === 'handoff' ? { dataset: { next, portal } } : null) };
  const win = {
    location: { hash, pathname: '/auth/handoff', search: '?next=%2Fapps%2Fboard%2F&profile=p1', replace: (h) => went.push(h) },
    history: { replaceState: (_s, _t, url) => hist.push(url) },
  };
  return { doc, win, went, hist };
}

test('landing: ticketFrom reads only a well-formed ticket', () => {
  assert.equal(ticketFrom(`#ticket=${TICKET}`), TICKET);
  assert.equal(ticketFrom(`#x=1&ticket=${TICKET}&y=2`), TICKET);
  assert.equal(ticketFrom(''), '');
  assert.equal(ticketFrom('#ticket=short'), '');
  assert.equal(ticketFrom('#noticket=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), '');
  assert.equal(ticketFrom('#ticket=<script>alert(1)</script>aaaaaaaaaaaaaaaa'), '');
});

test('landing: redeems on its own origin, clears the address bar, goes to the page', async () => {
  const calls = [];
  const { doc, win, went, hist } = landing();
  const fetchImpl = async (u, opts) => { calls.push({ u, opts, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ ok: true, next: '/apps/board/' }) }; };
  assert.equal(await run({ doc, win, fetchImpl }), 'page');
  assert.deepEqual(hist, ['/auth/handoff?next=%2Fapps%2Fboard%2F&profile=p1'], 'the ticket leaves the address bar before anything else');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].u, '/api/auth/handoff/redeem');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.credentials, 'same-origin');
  assert.deepEqual(calls[0].body, { ticket: TICKET, next: '/apps/board/' });
  assert.deepEqual(went, ['/apps/board/']);
});

test('landing: a refused, failed or mismatched redeem ends on the portal with the profile preselected', async () => {
  const portal = '/auth/portal?next=%2Fapps%2Fboard%2F&profile=p1';
  const cases = {
    refused: async () => ({ ok: false, json: async () => ({}) }),
    offline: async () => { throw new Error('offline'); },
    'another page': async () => ({ ok: true, json: async () => ({ ok: true, next: 'https://evil.example/' }) }),
  };
  for (const [name, fetchImpl] of Object.entries(cases)) {
    const { doc, win, went } = landing();
    assert.equal(await run({ doc, win, fetchImpl }), 'portal', name);
    assert.deepEqual(went, [portal], name);
  }
});

function landingDom() {
  const jd = new JSDOM(`<!doctype html><main id="handoff" data-next="/apps/board/" data-profile="p1"
    data-portal="/auth/portal?next=%2Fapps%2Fboard%2F&amp;profile=p1"><p id="handoff-note">Opening</p>
    <div id="handoff-actions" hidden></div></main>`, { url: 'https://chatbox.example.ts.net/auth/handoff?next=%2Fapps%2Fboard%2F' });
  const went = [];
  const win = {
    location: { hash: `#ticket=${TICKET}`, pathname: '/auth/handoff', search: '?next=%2Fapps%2Fboard%2F', replace: (h) => went.push(h) },
    history: { replaceState: () => {} },
  };
  return { doc: jd.window.document, win, went };
}
const noI18n = async () => {};

test('landing: a browser nobody vouched for is ASKED, and only a click signs it in', { skip: dom.skip }, async () => {
  const { doc, win, went } = landingDom();
  const bodies = [];
  const fetchImpl = async (_u, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    return { ok: true, json: async () => (body.confirmed
      ? { ok: true, next: '/apps/board/' }
      : { ok: false, confirm: true, next: '/apps/board/', profile: { id: 'p1', name: 'Sam' } }) };
  };
  const done = run({ doc, win, fetchImpl, i18n: noI18n, armDelayMs: 400 });
  await settle();
  assert.deepEqual(went, [], 'nothing happens until the person answers');
  assert.deepEqual(bodies, [{ ticket: TICKET, next: '/apps/board/' }]);
  const yes = doc.getElementById('handoff-continue');
  assert.ok(yes, 'the question is on the page');
  // A keystroke or a second click timed to land on a fresh popup must not say yes:
  // the button is not focused and is dead for a moment.
  assert.notEqual(doc.activeElement, yes, 'never focused for the person');
  assert.equal(yes.disabled, true);
  yes.click();
  await settle();
  assert.equal(bodies.length, 1, 'a press before the button is live does nothing');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(yes.disabled, false);
  assert.match(yes.textContent, /Sam/, 'it names the ticket\'s own profile, as the server said');
  assert.equal(doc.getElementById('handoff-actions').hidden, false);
  assert.equal(doc.getElementById('handoff-other').getAttribute('href'), '/auth/portal?next=%2Fapps%2Fboard%2F&profile=p1');
  yes.click();
  assert.equal(await done, 'page');
  assert.deepEqual(bodies[1], { ticket: TICKET, next: '/apps/board/', confirmed: true });
  assert.deepEqual(went, ['/apps/board/']);
});

test('landing: a "yes" the server then refuses ends on the portal', { skip: dom.skip }, async () => {
  const { doc, win, went } = landingDom();
  const fetchImpl = async (_u, opts) => (JSON.parse(opts.body).confirmed
    ? { ok: false, json: async () => ({}) }
    : { ok: true, json: async () => ({ ok: false, confirm: true, next: '/apps/board/', profile: { name: 'Sam' } }) });
  const done = run({ doc, win, fetchImpl, i18n: noI18n, armDelayMs: 0 });
  await settle();
  await new Promise((r) => setTimeout(r, 10));
  doc.getElementById('handoff-continue').click();
  assert.equal(await done, 'portal');
  assert.deepEqual(went, ['/auth/portal?next=%2Fapps%2Fboard%2F&profile=p1']);
});

test('landing: a confirm answer for another page, or with no name, is not a question at all', { skip: dom.skip }, async () => {
  for (const answer of [{ ok: false, confirm: true, next: '/apps/other/', profile: { name: 'Sam' } },
    { ok: false, confirm: true, next: '/apps/board/' }]) {
    const { doc, win, went } = landingDom();
    assert.equal(await run({ doc, win, fetchImpl: async () => ({ ok: true, json: async () => answer }), i18n: noI18n }), 'portal');
    assert.equal(doc.getElementById('handoff-continue'), null);
    assert.equal(went.length, 1);
  }
});

test('landing: no ticket (a reload) or no page means the portal, with no request at all', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return { ok: true, json: async () => ({ ok: true, next: '/apps/board/' }) }; };
  const a = landing({ hash: '' });
  assert.equal(await run({ doc: a.doc, win: a.win, fetchImpl }), 'portal');
  const b = landing({ next: '', portal: '/auth/portal' });
  assert.equal(await run({ doc: b.doc, win: b.win, fetchImpl }), 'portal');
  assert.deepEqual(b.went, ['/auth/portal']);
  assert.equal(called, 0);
});
