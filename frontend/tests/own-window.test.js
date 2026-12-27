// ownWindow() of js/app-sdk.js: an app's page in a window of its own is tied to the sign-in. The real page is
// driven by tests/e2e/studio_own_window.py; here the answers of the server are played one by one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, setupDom } from './helpers/app-test-env.js';

const PAGE = '<!doctype html><html><head></head><body><button id="b">x</button></body></html>';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const as = (id, claimed = true) => ({ claimed, pin_set: claimed, signed_in: !!id, profile: id ? { id } : null });

/** A page on its own; `answers.now` is what the server says (null: it cannot be asked). */
async function page(now, options = {}) {
  const { win } = setupDom(PAGE, 'http://127.0.0.1:8765/apps/demo/');
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(win.document, 'hidden', { configurable: true, value: false });
  const world = { now, asked: 0, restarts: 0, win };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/auth\/status$/);
    world.asked += 1;
    if (!world.now) throw new Error('offline');
    return { ok: true, json: async () => world.now };
  };
  const { ownWindow } = await import(`../static/js/app-sdk.js?t=${Math.random()}`);
  world.wake = ownWindow({ restart: () => { world.restarts += 1; }, every: 100000, pause: 5, ...options });
  world.covered = () => win.document.body.classList.contains('revalidating');
  world.back = () => win.document.dispatchEvent(new win.Event('visibilitychange'));
  await wait(10);
  return world;
}

test('the same profile sees its page again, with the focus where it was', { skip: dom.skip }, async () => {
  const p = await page(as('a'));
  const b = p.win.document.getElementById('b');
  b.focus();
  p.back();
  assert.equal(p.covered(), true, 'covered at once, before any answer');
  assert.equal(p.win.document.body.style.display, 'none', 'and without its sheet nothing is drawn');
  await wait(20);
  assert.equal(p.covered(), false);
  assert.equal(p.win.document.body.style.display, '');
  assert.equal(p.win.document.activeElement, b);
  assert.equal(p.restarts, 0);
});

test('anybody else, or nobody: covered for good and started over', { skip: dom.skip }, async () => {
  for (const next of [as(''), as('b')]) {
    const p = await page(as('a'));
    p.now = next;
    p.back();
    await wait(20);
    assert.deepEqual([p.covered(), p.restarts], [true, 1]);
  }
});

test('no answer: it stays covered', { skip: dom.skip }, async () => {
  const p = await page(as('a'));
  p.now = null;
  p.back();
  await wait(30);
  assert.deepEqual([p.covered(), p.restarts], [true, 0]);
  p.now = as('a');
  p.win.dispatchEvent(new p.win.Event('online'));
  await wait(20);
  assert.deepEqual([p.covered(), p.restarts], [false, 0], 'and is asked again when the network is back');
});

test('a window from before there was a sign-in: no cover, until there is one', { skip: dom.skip }, async () => {
  const p = await page(as('', false));
  p.back();
  assert.equal(p.covered(), false);
  await wait(20);
  assert.equal(p.restarts, 0);
  p.now = as('');                      // an Owner was made, and DisPatch was locked
  p.back();
  await wait(30);
  assert.deepEqual([p.covered(), p.restarts], [true, 1]);
});

test('in view it asks by itself', { skip: dom.skip }, async () => {
  const p = await page(as('a'), { every: 15 });
  await wait(40);
  assert.deepEqual([p.covered(), p.restarts], [false, 0], 'nothing to see while all is well');
  p.now = as('');
  await wait(60);
  assert.deepEqual([p.covered(), p.restarts], [true, 1]);
});

test('a first question that fails is asked again, and costs nobody the page', { skip: dom.skip }, async () => {
  const p = await page(null, { pause: 20 });
  p.now = as('a');
  await wait(60);
  p.back();
  await wait(20);
  assert.deepEqual([p.covered(), p.restarts], [false, 0]);
});

test('framed it does nothing: no question, no listener', { skip: dom.skip }, async () => {
  const { win } = setupDom(PAGE, 'http://127.0.0.1:8765/apps/demo/');
  Object.defineProperty(win, 'parent', { configurable: true, get: () => ({}) });
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; throw new Error('no'); };
  const { ownWindow } = await import(`../static/js/app-sdk.js?t=${Math.random()}`);
  assert.equal(ownWindow(), null);
  win.document.dispatchEvent(new win.Event('visibilitychange'));
  assert.deepEqual([asked, win.document.body.className], [0, '']);
});

test('what closes as the cover comes up does so before the focus is noted', { skip: dom.skip }, async () => {
  const { win } = setupDom('<!doctype html><html><head></head><body><button id="opener"></button><div id="menu" tabindex="-1"></div></body></html>', 'http://127.0.0.1:8765/');
  const $ = (id) => win.document.getElementById(id);
  const { createWakeCover } = await import('../static/js/wake-cover.js?v=1');
  $('menu').focus();
  let had = null;
  const wake = createWakeCover({ ask: async () => ({}), settled: async () => {},
    before: () => { $('menu').remove(); $('opener').focus(); }, focus: (_m, h) => { had = h; } });
  wake.check();
  await wait(10);
  assert.equal(had, $('opener'));
});
