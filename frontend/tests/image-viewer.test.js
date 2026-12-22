// The one picture viewer (js/image-viewer.js) and its gesture arithmetic (lightbox-nav.js):
// the verdicts a swipe, a pull, a pinch, a wheel and a double tap come to, then the viewer
// itself in jsdom, opened the way Image Studio opens it in its own window (no shell): the
// keys, the buttons, the options sheet, the order Esc and Back close things in, the focus
// coming back, and an action going back to the page that offered it.
// The real browser drive (swipes, pinch arithmetic on screen, sizes, themes) is
// tests/e2e/image_viewer.py.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  keyDirection, swipeDirection, dragAxis, rubberBand, settleSwipe, settleVertical, isDoubleTap,
  pinchView, createWheelGesture, neighbourIndexes, itemAlt, normalizeActions, normalizeGalleryRequest,
  zoomAt, createChrome, neighbourSource, warmNeighbour, wantsSaveData,
} from '../static/js/lightbox-nav.js';
import { dom, setupDom, flush, STATIC } from './helpers/app-test-env.js';

// ---- arithmetic -------------------------------------------------------------

test('right-to-left mirrors the keys and the swipe: ArrowLeft and a finger moving right go to the next picture', () => {
  assert.equal(keyDirection('ArrowRight'), 1);
  assert.equal(keyDirection('ArrowLeft', { rtl: true }), 1);
  assert.equal(keyDirection('ArrowRight', { rtl: true }), -1);
  assert.equal(swipeDirection(-80, 0), 1);
  assert.equal(swipeDirection(80, 0, { rtl: true }), 1);
});

test('a drag picks one axis after a few pixels; zoomed in it always pans', () => {
  assert.equal(dragAxis(4, 3), null);
  assert.equal(dragAxis(20, 5), 'x');
  assert.equal(dragAxis(5, -20), 'y');
  assert.equal(dragAxis(1, 1, { zoomed: true }), 'pan');
});

test('a sideways drag settles: past a quarter or a flick steps, short springs back, never past an end', () => {
  assert.equal(settleSwipe({ dx: -150, width: 400 }), 1, 'far enough left: next');
  assert.equal(settleSwipe({ dx: -60, width: 400 }), 0, 'short: back');
  assert.equal(settleSwipe({ dx: -60, vx: -0.8, width: 400 }), 1, 'a flick');
  assert.equal(settleSwipe({ dx: -60, vx: 0.8, width: 400 }), 0, 'a flick back the other way is not a step');
  assert.equal(settleSwipe({ dx: 150, width: 400 }), -1);
  assert.equal(settleSwipe({ dx: 150, width: 400, canPrev: false }), 0, 'the first picture stays');
  assert.equal(settleSwipe({ dx: -150, width: 400, canNext: false }), 0, 'the last picture stays');
  assert.equal(settleSwipe({ dx: 150, width: 400, rtl: true }), 1, 'RTL: moving right is next');
  assert.ok(Math.abs(rubberBand(300)) <= 80 && rubberBand(30) === 10, 'past an end it moves a third, capped');
});

test('a vertical drag: up brings the options, down closes the sheet first, then the viewer', () => {
  assert.equal(settleVertical({ dy: -80 }), 'sheet');
  assert.equal(settleVertical({ dy: -25, vy: -0.9 }), 'sheet', 'a flick up');
  assert.equal(settleVertical({ dy: 140 }), 'close');
  assert.equal(settleVertical({ dy: 70 }), '', 'a short pull springs back');
  assert.equal(settleVertical({ dy: 70, sheetOpen: true }), 'close-sheet', 'with the sheet open, down puts it away');
  assert.equal(settleVertical({ dy: -200, sheetOpen: true }), '');
});

test('a double tap is two taps close in time and place', () => {
  assert.equal(isDoubleTap({ x: 10, y: 10, t: 0 }, { x: 14, y: 12, t: 200 }), true);
  assert.equal(isDoubleTap({ x: 10, y: 10, t: 0 }, { x: 14, y: 12, t: 500 }), false);
  assert.equal(isDoubleTap({ x: 10, y: 10, t: 0 }, { x: 90, y: 12, t: 100 }), false);
  assert.equal(isDoubleTap(null, { x: 1, y: 1, t: 1 }), false);
});

test('a pinch scales with the fingers and keeps the point between them under them as they move', () => {
  const rect = { left: 100, top: 100, width: 400, height: 300 };   // centre (300, 250)
  const v0 = { s: 1, tx: 0, ty: 0 };
  // Fingers 100 px apart around (200,150), spread to 200 px: 2x about that point.
  assert.deepEqual(pinchView(v0, rect, { x: 200, y: 150 }, 100, { x: 200, y: 150 }, 200), zoomAt(v0, 2, 200, 150, rect));
  // The same pinch, and the hand moved 30 px right: the picture follows.
  const moved = pinchView(v0, rect, { x: 200, y: 150 }, 100, { x: 230, y: 150 }, 200);
  assert.deepEqual(moved, { s: 2, tx: 130, ty: 100 });
  assert.deepEqual(pinchView({ s: 2, tx: 50, ty: 0 }, rect, { x: 0, y: 0 }, 200, { x: 0, y: 0 }, 50), { s: 1, tx: 0, ty: 0 }, 'pinched in past fit: centred at fit');
});

test('the wheel: up zooms in, down zooms out, at fit size scrolling on down brings the options, ctrl+wheel is a pinch', () => {
  let now = 0;
  const w = createWheelGesture({ now: () => now });
  assert.equal(w.feed({ dy: -100 }).kind, 'zoom');
  assert.ok(w.feed({ dy: -100 }).factor > 1);
  now += 1000;
  assert.equal(w.feed({ dy: 100, zoomed: true }).kind, 'zoom');
  assert.ok(w.feed({ dy: 100, zoomed: true }).factor < 1);
  // The zoom-out reached fit inside the same gesture: it never runs on into the sheet.
  assert.equal(w.feed({ dy: 100, zoomed: false }).kind, 'none');
  now += 1000;
  assert.equal(w.feed({ dy: 40 }).kind, 'none', 'a trackpad nudge');
  assert.equal(w.feed({ dy: 60 }).kind, 'sheet', 'scrolled on: the options');
  assert.equal(w.feed({ dy: 100 }).kind, 'none', 'once per gesture');
  now += 1000;
  assert.equal(w.feed({ dy: 120, sheetOpen: true }).kind, 'none', 'already open');
  const pinch = w.feed({ dy: -10, ctrl: true });
  assert.equal(pinch.kind, 'zoom'); assert.ok(pinch.factor > 1);
  now += 1000;
  assert.deepEqual(w.feed({ dx: 40 }), { kind: 'none' });
  assert.deepEqual(w.feed({ dx: 40 }), { kind: 'step', dir: 1 }, 'a trackpad swipe left: next');
  now += 1000;
  w.feed({ dx: 40, rtl: true });
  assert.deepEqual(w.feed({ dx: 40, rtl: true }), { kind: 'step', dir: -1 });
  now += 1000;
  assert.equal(w.feed({ dx: 30, zoomed: true }).kind, 'pan', 'zoomed in, sideways pans');
});

test('neighbours, the text alternative and app actions', () => {
  assert.deepEqual(neighbourIndexes(0, 3), [1]);
  assert.deepEqual(neighbourIndexes(1, 3), [0, 2]);
  assert.deepEqual(neighbourIndexes(0, 1), []);
  assert.equal(itemAlt({ downloadName: 'abc.png', info: { prompt: 'a red fox' } }, 'x'), 'a red fox', 'the prompt, not the file name');
  assert.equal(itemAlt({ downloadName: 'abc.png' }, 'x'), 'abc.png');
  assert.equal(itemAlt({}, 'Full-size image'), 'Full-size image');
  const acts = normalizeActions([
    { id: 'send', label: 'Send to a chat', icon: 'send' },
    { id: 'send', label: 'twice' },
    { id: 'Bad Id', label: 'x' },
    { id: 'clear', label: 'Delete', icon: '<svg>', danger: true },
    { id: 'empty', label: '   ' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, label: `A${i}` })),
  ]);
  assert.deepEqual(acts.slice(0, 2), [
    { id: 'send', label: 'Send to a chat', icon: 'send', danger: false },
    { id: 'clear', label: 'Delete', icon: '', danger: true },
  ]);
  assert.ok(acts.length <= 8);
  const g = normalizeGalleryRequest({ items: [{ src: '/media/a.png', id: 'abc_1' }, { src: '/media/b.png', id: '../x' }], actions: [{ id: 'send', label: 'S' }] });
  assert.equal(g.items[0].id, 'abc_1');
  assert.equal(g.items[1].id, '', 'an id that is not a plain token is dropped');
  assert.equal(g.actions.length, 1);
});

test('pin() keeps the controls up on a touch screen until a tap', () => {
  const seen = [];
  const c = createChrome({ onChange: (v) => seen.push(v), setTimer: () => 1, clearTimer: () => {} });
  c.pin();
  assert.equal(c.visible, true);
  c.leave();
  assert.equal(c.visible, true, 'no timer hides it');
  c.tap();
  assert.equal(c.visible, false);
});

// ---- the viewer in a page of its own ------------------------------------------

const EN = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));
const tEn = (key, vars = {}) => {
  const s = key.split('.').reduce((o, k) => (o && o[k]), EN);
  return typeof s === 'string' ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
};
const ITEMS = [1, 2, 3].map((n) => ({ src: `/media/p${n}.png`, id: `id${n}`, downloadName: `p${n}.png`, info: { prompt: `picture ${n}` } }));

async function viewerPage({ rtl = false, reduce = true } = {}) {
  // A viewer closed at the end of the last test gave its history entries back (async): let
  // that land first, or its popstate would run against this test's window.
  await new Promise((r) => setTimeout(r, 30));
  const env = setupDom('<!doctype html><html><head></head><body><main id="root"><button id="opener">open</button></main></body></html>',
    'http://127.0.0.1:8765/apps/imagestudio/', { 'HEAD /media/p1.png': () => [200, {}], 'HEAD /media/p2.png': () => [200, {}], 'HEAD /media/p3.png': () => [200, {}] });
  const { win } = env;
  if (rtl) win.document.documentElement.setAttribute('dir', 'rtl');
  win.matchMedia = (q) => ({ matches: reduce && q.includes('reduce'), addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(globalThis, 'history', { value: win.history, configurable: true, writable: true });
  const mod = await import(`../static/js/image-viewer.js?t=${Math.random()}`);
  const opener = win.document.getElementById('opener');
  opener.focus();
  return { ...env, mod, doc: win.document, opener };
}
const key = (win, k, init = {}) => {
  const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  win.document.activeElement.dispatchEvent(e);
  return e;
};
const shown = (doc) => doc.querySelector('.iv-slide-cur img').getAttribute('src');

test('the viewer: a named modal dialog, keys and buttons step, the arrows hide at the ends', { skip: dom.skip }, async () => {
  const { win, doc, mod, opener } = await viewerPage();
  const lb = mod.openImageViewer({ items: ITEMS, index: 1 }, { t: tEn });
  assert.equal(lb.getAttribute('role'), 'dialog');
  assert.equal(lb.getAttribute('aria-modal'), 'true');
  assert.equal(lb.getAttribute('aria-label'), 'Picture viewer');
  assert.equal(doc.activeElement, lb, 'the dialog takes the focus');
  assert.ok(doc.getElementById('root').hasAttribute('inert'), 'the page behind is inert');
  assert.equal(shown(doc), '/media/p2.png');
  assert.equal(doc.querySelector('.iv-slide-cur img').alt, 'picture 2', 'the prompt is the text alternative');
  assert.equal(doc.querySelector('.iv-slide-prev img'), null, 'a neighbour with no list copy is a placeholder');
  assert.ok(doc.querySelector('.iv-slide-prev .iv-ph') && doc.querySelector('.iv-slide-next .iv-ph'));
  assert.equal(doc.querySelector('.iv-sr').textContent, 'Picture 2 of 3', 'the position is announced');
  assert.ok(doc.querySelector('link[href^="/static/image-viewer.css"]'), 'the stylesheet came with it');
  key(win, 'ArrowRight');
  assert.equal(shown(doc), '/media/p3.png');
  assert.equal(doc.querySelector('.iv-next').hidden, true, 'nothing after the last: no next arrow');
  key(win, 'ArrowRight');
  assert.equal(shown(doc), '/media/p3.png', 'the end stops');
  doc.querySelector('.iv-prev').click();
  doc.querySelector('.iv-prev').click();
  assert.equal(shown(doc), '/media/p1.png');
  assert.equal(doc.querySelector('.iv-prev').hidden, true);
  key(win, '+');
  assert.equal(doc.querySelector('.iv-zoom-label').textContent, '125%');
  key(win, 'ArrowRight');
  assert.equal(doc.querySelector('.iv-zoom-label').textContent, '100%', 'moving on resets the zoom');
  key(win, 'Escape');
  assert.equal(doc.querySelector('.image-viewer'), null, 'Esc closes');
  assert.equal(doc.activeElement, opener, 'the focus goes back to the opener');
  assert.equal(doc.getElementById('root').hasAttribute('inert'), false);
});

test('right to left: ArrowLeft is next', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage({ rtl: true });
  const lb = mod.openImageViewer({ items: ITEMS, index: 0 }, { t: tEn });
  assert.ok(lb.classList.contains('iv-rtl'));
  key(win, 'ArrowLeft');
  assert.equal(shown(doc), '/media/p2.png');
  lb._close();
});

test('one picture: no arrows, no counter, nothing announced', { skip: dom.skip }, async () => {
  const { doc, mod } = await viewerPage();
  const lb = mod.openImageViewer({ items: [ITEMS[0]] }, { t: tEn });
  assert.equal(doc.querySelector('.iv-nav'), null);
  assert.equal(doc.querySelector('.iv-counter'), null);
  assert.equal(doc.querySelector('.iv-sr').textContent, '');
  lb._close();
});

test('the options: I or Options opens them with the page\'s actions first; Esc closes the sheet, then the viewer', { skip: dom.skip }, async () => {
  const { win, doc, mod, opener } = await viewerPage();
  const calls = [];
  mod.openImageViewer({
    items: ITEMS, index: 0,
    actions: normalizeActions([{ id: 'send', label: 'Send to a chat', icon: 'send' }, { id: 'clear', label: 'Delete from here', icon: 'trash', danger: true }]),
    onAction: (a, item) => calls.push([a, item.id, doc.querySelector('.image-viewer')]),
  }, { t: tEn });
  const toggle = doc.querySelector('.iv-options-toggle');
  assert.equal(toggle.getAttribute('aria-label'), 'Options');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  key(win, 'i');
  const sheet = doc.querySelector('.iv-sheet');
  assert.equal(sheet.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const labels = [...sheet.querySelectorAll('.iv-act')].map((b) => b.textContent);
  assert.deepEqual(labels, ['Send to a chat', 'Copy prompt', 'Download', 'Open original', 'Delete from here'], 'the page\'s actions first, the destructive one last');
  assert.ok(sheet.querySelector('.iv-act-danger'), 'the delete action is marked');
  assert.match(sheet.querySelector('.iv-prompt').textContent, /picture 1/);
  key(win, 'Escape');
  assert.equal(sheet.hidden, true, 'first Esc: the sheet');
  assert.ok(doc.querySelector('.image-viewer'), 'the viewer stays');
  toggle.click();
  sheet.querySelectorAll('.iv-act')[0].click();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), ['send', 'id1']);
  assert.equal(calls[0][2], null, 'the viewer closed before the page ran its action (its dialog shows)');
  assert.equal(doc.activeElement, opener);
});

test('the wheel scrolling on down at fit size brings the options up', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage();
  const lb = mod.openImageViewer({ items: ITEMS, index: 0 }, { t: tEn });
  const ev = new win.WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
  doc.querySelector('.iv-slide-cur img').dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true, 'the page behind never scrolls');
  assert.equal(doc.querySelector('.iv-sheet').hidden, false);
  lb._close();
});

test('Back closes the sheet, then the viewer, and never leaves the page', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage();
  const start = win.history.length;
  mod.openImageViewer({ items: ITEMS, index: 0 }, { t: tEn });
  key(win, 'i');
  assert.equal(win.history.length, start + 2, 'one entry for the viewer, one for the sheet');
  const popped = () => new Promise((r) => win.addEventListener('popstate', () => setTimeout(r, 0), { once: true }));
  let p = popped(); win.history.back(); await p;
  assert.equal(doc.querySelector('.iv-sheet').hidden, true, 'Back: the sheet');
  assert.ok(doc.querySelector('.image-viewer'));
  p = popped(); win.history.back(); await p;
  assert.equal(doc.querySelector('.image-viewer'), null, 'Back again: the viewer');
  assert.equal(win.location.pathname, '/apps/imagestudio/', 'still on the page');
  // Closing with ✕ while the sheet is open takes both entries back.
  mod.openImageViewer({ items: ITEMS, index: 0 }, { t: tEn });
  key(win, 'i');
  doc.querySelector('.iv-close').click();
  await new Promise((r) => setTimeout(r, 50));
  await flush();
  assert.ok(!(win.history.state && win.history.state.ivSeq), 'no entry of the viewer is left to land on');
});

// ---- data: only the picture on screen is downloaded (review M1) ----------------------

test('neighbourSource: the original only once it is in memory, else the list copy, never with data saver', () => {
  const it = { src: '/media/a.png', thumb: '/media/a.png' };
  assert.equal(neighbourSource(it), 'preview');
  assert.equal(neighbourSource({ src: '/media/a.png' }), 'none', 'no list copy: a placeholder, nothing fetched');
  assert.equal(neighbourSource(it, { loaded: true }), 'original', 'it was on screen a moment ago');
  assert.equal(neighbourSource(it, { saveData: true }), 'none');
  assert.equal(neighbourSource(it, { loaded: true, saveData: true }), 'original', 'already in memory costs nothing');
  assert.equal(neighbourSource(it, { video: true }), 'none');
  assert.equal(warmNeighbour(it), true);
  assert.equal(warmNeighbour(it, { saveData: true }), false, 'data saver: no fetch before the step');
  assert.equal(warmNeighbour(it, { video: true }), false);
  assert.equal(wantsSaveData({ connection: { saveData: true } }), true);
  assert.equal(wantsSaveData({}), false);
  assert.equal(wantsSaveData(undefined), false);
});

test('an app\'s list copy (thumb) passes the same same-origin rule as src', () => {
  const g = normalizeGalleryRequest({ items: [{ src: '/media/a.png', thumb: '/media/a.png' }, { src: '/media/b.png', thumb: 'https://elsewhere.example/b.png' }] });
  assert.equal(g.items[0].thumb, '/media/a.png');
  assert.equal(g.items[1].thumb, '', 'another origin is dropped');
});

/** Every <img> the viewer creates, by src: what the browser would download. */
function trackImages(doc) {
  const made = [];
  const orig = doc.createElement.bind(doc);
  doc.createElement = (tag, ...rest) => { const n = orig(tag, ...rest); if (String(tag).toLowerCase() === 'img') made.push(n); return n; };
  return () => made.map((n) => n.getAttribute('src'));
}

test('opening a picture downloads only that original; a neighbour shows the list copy or a placeholder', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage();
  const srcs = trackImages(doc);
  const items = ITEMS.map((it, i) => ({ ...it, thumb: i === 0 ? '/media/t1.png' : '' }));
  const lb = mod.openImageViewer({ items, index: 1 }, { t: tEn });
  assert.deepEqual(srcs().filter((u) => !u.startsWith('/media/t')), ['/media/p2.png'], 'one original: the one on screen');
  assert.equal(doc.querySelector('.iv-slide-prev img').getAttribute('src'), '/media/t1.png', 'the list copy, from the cache');
  assert.equal(doc.querySelector('.iv-slide-next img'), null, 'no list copy: a placeholder');
  // Moving to the next one fetches its original, and still nothing of the one beyond.
  key(win, 'ArrowRight');
  assert.equal(shown(doc), '/media/p3.png');
  assert.deepEqual(srcs().filter((u) => !u.startsWith('/media/t')), ['/media/p2.png', '/media/p3.png']);
  // Back to the middle: its original is still in memory, no second download.
  key(win, 'ArrowLeft');
  assert.deepEqual(srcs().filter((u) => u === '/media/p2.png'), ['/media/p2.png']);
  assert.equal(doc.querySelector('.iv-slide-next img').getAttribute('src'), '/media/p3.png', 'a neighbour already loaded shows its original');
  lb._close();
});

test('data saver: no list copies and no early fetch either; the original comes on the step', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage();
  Object.defineProperty(win.navigator, 'connection', { value: { saveData: true }, configurable: true });
  const srcs = trackImages(doc);
  const items = ITEMS.map((it) => ({ ...it, thumb: it.src }));
  const lb = mod.openImageViewer({ items, index: 1 }, { t: tEn });
  assert.deepEqual(srcs(), ['/media/p2.png']);
  assert.equal(doc.querySelectorAll('.iv-slide img').length, 1);
  key(win, 'ArrowRight');
  assert.deepEqual(srcs(), ['/media/p2.png', '/media/p3.png']);
  lb._close();
});

test('a picture that does not load: a plain message and Retry; the arrows still move on', { skip: dom.skip }, async () => {
  const { win, doc, mod } = await viewerPage();
  const lb = mod.openImageViewer({ items: ITEMS, index: 1 }, { t: tEn });
  doc.querySelector('.iv-slide-cur img').dispatchEvent(new win.Event('error'));
  const err = doc.querySelector('.iv-slide-cur .iv-error');
  assert.ok(err, 'the error state');
  assert.equal(err.getAttribute('role'), 'alert');
  assert.equal(err.querySelector('p').textContent, 'This picture could not be loaded.');
  assert.equal(doc.querySelector('.iv-zoom').hidden, true, 'no zoom for a picture that is not there');
  assert.equal(doc.querySelector('.iv-next').hidden, false);
  err.querySelector('.iv-retry').click();
  assert.equal(shown(doc), '/media/p2.png', 'Retry asks again');
  doc.querySelector('.iv-slide-cur img').dispatchEvent(new win.Event('error'));
  key(win, 'ArrowRight');
  assert.equal(shown(doc), '/media/p3.png', 'the arrows still work');
  lb._close();
});

test('a viewer opened in the same task as another closed stays open (its history entry is not popped)', { skip: dom.skip }, async () => {
  const { doc, mod } = await viewerPage();
  const a = mod.openImageViewer({ items: ITEMS, index: 0 }, { t: tEn });
  await new Promise((r) => setTimeout(r, 20));
  a.querySelector('.iv-close').click();
  const b = mod.openImageViewer({ items: ITEMS, index: 1 }, { t: tEn });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(b.isConnected, 'the new viewer is still open after the first close\'s back landed');
  assert.equal(doc.querySelectorAll('.image-viewer').length, 1);
  b._close();
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(!(history.state && history.state.ivSeq), 'no entry of ours left behind');
});

test('the details say how much of a prompt was sent when an app says so (Image Studio, MiniMax)', async () => {
  const { detailRows } = await import('../static/js/lightbox-nav.js');
  const g = normalizeGalleryRequest({ items: [{ src: '/media/a.png', info: { prompt: 'p', prompt_sent: 'The first 1,500 of 1,800 characters' } }] });
  const rows = detailRows(g.items[0]);
  assert.deepEqual(rows.find((r) => r.key === 'lightbox.d_prompt_sent'), { key: 'lightbox.d_prompt_sent', value: 'The first 1,500 of 1,800 characters' });
});
