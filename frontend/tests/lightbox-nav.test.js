// The lightbox's navigation + auto-hiding chrome (js/lightbox-nav.js): the
// order the arrows step in, where they stop, the over-the-picture rule, the touch
// toggle and the swipe verdict. The DOM half (openLightbox in main.js) is
// pinned by source below and driven in a real browser by the release check.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clampIndex, createGallery, keyDirection, overMedia, swipeDirection,
  createChrome, safeGalleryUrl, normalizeGalleryRequest, generatedInfo,
} from '../static/js/lightbox-nav.js';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
const CSS = readFileSync(join(STATIC, 'app.css'), 'utf8');
const VIEWER = readFileSync(join(STATIC, 'js', 'image-viewer.js'), 'utf8');
const VCSS = readFileSync(join(STATIC, 'image-viewer.css'), 'utf8');

// ---- stepping -------------------------------------------------------------

test('a gallery is oldest -> newest: forward is newer, back is older, both stop at the ends', () => {
  const g = createGallery(['a', 'b', 'c'], 1);
  assert.equal(g.current(), 'b');
  assert.equal(g.step(1), true);  assert.equal(g.current(), 'c');          // newer
  assert.equal(g.step(1), false); assert.equal(g.current(), 'c');          // newest: stays
  assert.equal(g.step(-1), true); assert.equal(g.current(), 'b');          // older
  g.go(0);
  assert.equal(g.step(-1), false); assert.equal(g.current(), 'a');         // oldest: stays
  assert.equal(g.canStep(-1), false);
  assert.equal(g.canStep(1), true);
});

test('the counter reads "n / total" and is empty for a single picture', () => {
  assert.equal(createGallery(['a', 'b', 'c'], 2).label(), '3 / 3');
  assert.equal(createGallery(['a'], 0).label(), '');
});

test('the start index is clamped, junk becomes 0, an empty list is safe', () => {
  assert.equal(clampIndex(9, 3), 2);
  assert.equal(clampIndex(-4, 3), 0);
  assert.equal(clampIndex('x', 3), 0);
  assert.equal(clampIndex(1, 0), 0);
  const g = createGallery([], 5);
  assert.equal(g.current(), undefined);
  assert.equal(g.step(1), false);
});

test('ArrowRight is newer (+1), ArrowLeft older (-1), nothing else steps', () => {
  assert.equal(keyDirection('ArrowRight'), 1);
  assert.equal(keyDirection('ArrowLeft'), -1);
  for (const k of ['ArrowUp', 'Enter', 'Escape', 'a', 'PageDown']) assert.equal(keyDirection(k), 0);
});

test('swiping left reveals the newer picture, right the older; zoomed or vertical never steps', () => {
  assert.equal(swipeDirection(-120, 10), 1);
  assert.equal(swipeDirection(120, -10), -1);
  assert.equal(swipeDirection(-30, 0), 0, 'too short');
  assert.equal(swipeDirection(-120, 100), 0, 'mostly vertical');
  assert.equal(swipeDirection(-300, 0, { zoomed: true }), 0, 'a zoomed picture pans instead');
});

// ---- over the picture ----------------------------------------------------

test('the controls show only while the pointer is over the picture', () => {
  const r = { left: 100, right: 900, top: 100, bottom: 700, width: 800, height: 600 };
  assert.equal(overMedia(500, 400, r), true);
  assert.equal(overMedia(100, 100, r), true, 'the edge counts');
  assert.equal(overMedia(50, 400, r), false, 'beside the picture');
  assert.equal(overMedia(500, 760, r), false, 'below the picture');
  assert.equal(overMedia(500, 400, null), false);
  assert.equal(overMedia(500, 400, { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }), false);
});

// ---- the chrome state machine --------------------------------------------

function fakeTimers() {
  let now = 0; let nextId = 1; const pending = new Map();
  return {
    setTimer: (fn, ms) => { const id = nextId++; pending.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => pending.delete(id),
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) if (t.at <= now) { pending.delete(id); t.fn(); }
    },
    get count() { return pending.size; },
  };
}

function chromeHarness() {
  const tm = fakeTimers(); const log = [];
  const c = createChrome({ onChange: (v) => log.push(v), delay: 1500, setTimer: tm.setTimer, clearTimer: tm.clearTimer });
  return { c, tm, log };
}

test('the chrome shows over the picture or on a control, and fades 1.5 s (default) after the pointer leaves', () => {
  const { c, tm, log } = chromeHarness();
  assert.equal(c.visible, false);
  c.pointer(false, false);                 // away from the zone while hidden: nothing happens
  assert.equal(c.visible, false);
  c.pointer(true, false);                  // lower zone
  assert.equal(c.visible, true);
  c.pointer(false, false);                 // left it
  tm.advance(1499); assert.equal(c.visible, true);
  tm.advance(2);    assert.equal(c.visible, false);
  c.pointer(false, true);                  // on a control
  assert.equal(c.visible, true);
  assert.deepEqual(log, [true, false, true]);
});

test('moving back into the zone cancels the pending fade', () => {
  const { c, tm } = chromeHarness();
  c.pointer(true); c.pointer(false);
  tm.advance(1000); c.pointer(true);
  tm.advance(5000);
  assert.equal(c.visible, true);
  assert.equal(tm.count, 0);
});

test('a touch tap toggles the chrome and it STAYS (no hover on a phone, so no timer)', () => {
  const { c, tm } = chromeHarness();
  c.tap();
  assert.equal(c.visible, true); assert.equal(c.sticky, true);
  tm.advance(60000); assert.equal(c.visible, true);
  c.tap();
  assert.equal(c.visible, false); assert.equal(c.sticky, false);
});

test('keyboard focus on a control keeps it up; blur lets it fade', () => {
  const { c, tm } = chromeHarness();
  c.focusIn();
  assert.equal(c.visible, true);
  c.pointer(false); tm.advance(10000);
  assert.equal(c.visible, true, 'focused: no fade');
  c.focusOut(); tm.advance(1501);
  assert.equal(c.visible, false);
});

test('flash() shows it once at open and lets it fade like a pointer that left', () => {
  const { c, tm } = chromeHarness();
  c.flash();
  assert.equal(c.visible, true);
  tm.advance(1501);
  assert.equal(c.visible, false);
});

test('dispose() clears the timer', () => {
  const { c, tm } = chromeHarness();
  c.flash(); c.dispose();
  assert.equal(tm.count, 0);
});

// ---- a gallery request from an app page ----------------------------------

test('only same-origin paths are showable', () => {
  assert.equal(safeGalleryUrl('/media/a.png'), true);
  for (const bad of ['https://evil.example/x.png', '//evil.example/x.png', 'javascript:alert(1)', '', '/a\\b', null, 42]) {
    assert.equal(safeGalleryUrl(bad), false, String(bad));
  }
});

test('a gallery request is validated, capped and its index follows the items that survive', () => {
  const g = normalizeGalleryRequest({
    items: [{ src: 'https://x/y.png' }, { src: '/media/a.png', caption: 'one' }, { src: '/media/b.png' }],
    index: 2,
  });
  assert.equal(g.items.length, 2);
  assert.equal(g.index, 1, 'the dropped first item shifts the index');
  assert.equal(g.items[g.index].src, '/media/b.png');
  assert.equal(g.items[0].downloadUrl, '/media/a.png');
  assert.equal(normalizeGalleryRequest({ items: [{ src: 'http://x' }] }), null);
  assert.equal(normalizeGalleryRequest(null), null);
  const many = normalizeGalleryRequest({ items: Array.from({ length: 500 }, (_, i) => ({ src: `/media/${i}.png` })), index: 499 });
  assert.equal(many.items.length, 200);
  assert.equal(many.index, 199);
});

// ---- wiring (source pins) ---------------------------------------------------

test('chat images open the lightbox with every picture of the open thread, in message order', () => {
  const fn = /function chatGalleryFor\(thumb\) \{[\s\S]*?\n\}\n/.exec(MAIN);
  assert.ok(fn, 'chatGalleryFor exists');
  assert.match(fn[0], /nimEnabled\(\)/, 'No-Image Mode gets no gallery');
  assert.match(fn[0], /closest\('#messages'\)/);
  assert.match(fn[0], /querySelectorAll\('\.msg-media img\[data-full\], \.bubble img\[data-full\]'\)/, 'message pictures only (not avatars), document order');
  assert.match(MAIN, /const chat = chatGalleryFor\(thumb\);/);
});

test('the one viewer: main.js hands every picture to image-viewer.js, which steps with keys, buttons and a swipe', () => {
  const lb = /function openLightbox\([\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(lb, /const useGallery = [^;]*!nimEnabled\(\)/, 'No-Image Mode never gets a gallery');
  assert.match(lb, /toggleThreadMenu\(false\)/, 'opening the viewer closes the thread menu');
  assert.match(lb, /openImageViewer\(/);
  assert.match(lb, /import\('\.\/image-viewer\.js\?v=\d+'\)/, 'loaded on the first picture, not in the startup graph');
  assert.doesNotMatch(MAIN, /^import [^\n]*image-viewer\.js/m);
  assert.match(MAIN, /historyPush: \(tag, onBack\) => historyPush\(null, tag, onBack\)/, 'Back closes the viewer in the shell');
  assert.match(VIEWER, /keyDirection\(e\.key, \{ rtl \}\)/);
  assert.match(VIEWER, /settleSwipe\(/);
  assert.match(VIEWER, /prevBtn\.addEventListener\('click'/);
  assert.match(VIEWER, /nextBtn\.addEventListener\('click'/);
  assert.match(VIEWER, /chrome\.tap\(\)/, 'a touch tap toggles the chrome');
  assert.match(VIEWER, /chrome\.focusIn\(\)/);
  assert.doesNotMatch(VIEWER, /innerHTML|outerHTML|insertAdjacentHTML/, 'no HTML is written');
});

test('Esc: the viewer takes it in the capture phase (sheet first, then the viewer); ✕ keeps the class the shell fallback clicks', () => {
  assert.match(VIEWER, /if \(e\.key !== 'Escape' \|\| !topmost\(\)\) return;\s*if \(document\.querySelector\('dialog\[open\]'\)\) return;\s*e\.preventDefault\(\); e\.stopImmediatePropagation\(\);\s*if \(sheetOpen\) setSheet\(false\); else close\(\);\s*\}, true\);/);
  assert.match(VIEWER, /iconBtn\('lightbox-close iv-close'/);
  assert.match(VIEWER, /lb\._close = /, 'closeAllOverlays can run the real close');
  assert.match(MAIN, /if \(e\.key === 'Escape'\) \{\s*\n\s*const lb = \[\.\.\.document\.querySelectorAll\('\.lightbox'\)\]\.at\(-1\);/);
});

test('an app page gets the same viewer: dispatch:lightbox -> openAppGallery, validated, refused in No-Image Mode, actions answered by id', () => {
  assert.match(MAIN, /lightbox: openAppGallery,/);
  const fn = /function openAppGallery\(req, reply\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(fn, /nimEnabled\(\)/);
  assert.match(fn, /normalizeGalleryRequest\(req\)/);
  assert.match(fn, /reply\(\{ type: 'dispatch:lightbox-action', action, id: item\.id \}\)/);
  const tools = readFileSync(join(STATIC, 'js', 'tools.js'), 'utf8');
  assert.match(tools, /case 'dispatch:lightbox':/);
  assert.match(tools, /frameWin\.postMessage\(m, location\.origin\)/, 'the answer goes to that frame, our origin only');
  const sdk = readFileSync(join(STATIC, 'js', 'app-sdk.js'), 'utf8');
  assert.match(sdk, /export function lightbox\(items, index = 0, \{ actions = \[\] \} = \{\}\)/);
});

test('the CSS hides the controls unless .chrome-on or focused, moves nothing under reduced motion, and both files are precached and linked', () => {
  assert.match(VCSS, /\.image-viewer:not\(\.chrome-on\) \.iv-chrome:not\(:focus-visible\):not\(:focus-within\) \{ opacity: 0; pointer-events: none; \}/);
  assert.match(VCSS, /@media \(prefers-reduced-motion: reduce\) \{\s*\n\s*\.iv-chrome, \.iv-track\.iv-anim, \.iv-slide-cur\.iv-anim \{ transition: none; \}/);
  assert.match(VCSS, /touch-action: none/);
  const sw = readFileSync(join(STATIC, 'sw.js'), 'utf8');
  for (const f of ['/static/js/lightbox-nav.js', '/static/js/image-viewer.js', '/static/image-viewer.css']) assert.ok(sw.includes(`'${f}'`), f);
  assert.match(readFileSync(join(STATIC, 'index.html'), 'utf8'), /<link rel="stylesheet" href="\/static\/image-viewer\.css\?v=\d+" \/>/);
});

test('a mouse press never focuses a viewer control (a later key would pin the faded chrome)', () => {
  assert.match(VIEWER, /addEventListener\('mousedown', \(e\) => \{ if \(e\.target\.closest\('button, a'\)\) e\.preventDefault\(\); \}\)/);
});

test('RTL: the counter is ltr numbers inside the page direction, positions are logical, the arrows mirror', () => {
  assert.match(VIEWER, /el\('bdi', \{ dir: 'ltr', text: nav\.label\(\) \}\)/);
  assert.match(VCSS, /\.iv-prev \{ inset-inline-start: 12px; \}/);
  assert.match(VCSS, /\.iv-next \{ inset-inline-end: 12px; \}/);
  assert.match(VCSS, /\.iv-rtl \.iv-nav \.rail-icon \{ transform: scaleX\(-1\); \}/);
  assert.doesNotMatch(VCSS, /\b(left|right): \d+px/, 'no physical side offsets');
});

test('the Options toggle has a name when its text is hidden on a phone', () => {
  assert.match(VIEWER, /tool\('iv-options-toggle', t\('lightbox\.options'\)/);
  assert.match(VIEWER, /const tool = \(cls, label, kids, extra = \{\}\) => el\('button', \{\s*class: `iv-tool \$\{cls\}`, type: 'button', 'aria-label': label/);
});

test('a viewer button tapped right after a pan answers its own tap (Chrome sends no click then)', () => {
  assert.match(VIEWER, /lb\.addEventListener\('touchend', \(e\) => \{[\s\S]{0,600}e\.preventDefault\(\);\s*s\.ctl\.click\(\);/);
});




// ---- zoom and details (4.0) ------------------------------------------------

import {
  clampZoom, zoomAt, clampPan, zoomLabel, formatBytes, fileNameFromUrl, typeLabel,
  detailRows, itemPrompt, cleanInfo, normalizeGalleryRequest as normGallery, ZOOM_MAX,
} from '../static/js/lightbox-nav.js';

test('zooming about a point keeps that point still', () => {
  const rect = { left: 100, top: 100, width: 400, height: 300 };
  const v = zoomAt({ s: 1, tx: 0, ty: 0 }, 2, 200, 150, rect);
  // The point (200,150) is 100 px left / 100 px up of the centre (300,250): at 2x it must
  // still be under the cursor, so the picture moves by the same offset.
  assert.deepEqual(v, { s: 2, tx: 100, ty: 100 });
  const zoomed = { left: 100 + 100 - 200, top: 100 + 100 - 150, width: 800, height: 600 };
  const back = zoomAt(v, 1, 200, 150, zoomed);
  assert.deepEqual(back, { s: 1, tx: 0, ty: 0 }, 'back to fit is centred');
  assert.equal(clampZoom(99), ZOOM_MAX);
  assert.equal(clampZoom(0.2), 1);
  assert.equal(zoomLabel(2.5), '250%');
});

test('a zoomed picture can only be panned as far as it sticks out', () => {
  const base = { w: 400, h: 300 }, vp = { w: 1000, h: 800 };
  assert.deepEqual(clampPan({ s: 2, tx: 500, ty: -500 }, base, vp), { s: 2, tx: 0, ty: 0 }, 'still fits: centred');
  assert.deepEqual(clampPan({ s: 4, tx: 9999, ty: -9999 }, base, vp), { s: 4, tx: 300, ty: -200 });
});

test('the details rows say what is known, in order, and drop the rest', () => {
  const item = { src: '/media/ab%20c.png?x=1', info: { prompt: 'a red fox', model: 'img-1', seed: '42', source: 'Chat' } };
  const rows = detailRows(item, { width: 1024, height: 768, bytes: 2048, mime: 'image/png' });
  assert.deepEqual(rows.map((r) => r.key), ['lightbox.d_file', 'lightbox.d_size', 'lightbox.d_source', 'lightbox.d_model', 'lightbox.d_seed']);
  assert.equal(rows[0].value, 'ab c.png');
  assert.equal(rows[1].value, '1024 × 768 · 2.0 KB · PNG');
  assert.equal(itemPrompt(item), 'a red fox');
  assert.equal(itemPrompt({ caption: ' just a caption ' }), 'just a caption');
  assert.equal(formatBytes(-1), null);
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(typeLabel('image/jpeg'), 'JPEG');
  assert.equal(fileNameFromUrl(42), '');
});

test('an app page can send details, strings only and capped', () => {
  const g = normGallery({ items: [{ src: '/media/a.png', info: { prompt: 'x'.repeat(5000), seed: 7, evil: { a: 1 }, bot: ['no'] } }] });
  assert.equal(g.items[0].info.prompt.length, 4000);
  assert.equal(g.items[0].info.seed, '7');
  assert.ok(!('evil' in g.items[0].info) && !('bot' in g.items[0].info));
  assert.deepEqual(cleanInfo(null), {});
});

// ---- review #2 (LB-1..LB-6) -------------------------------------------------


test('copy confirmations show above the viewer', () => {
  // z-index values are --dp-z-* steps in theme.css since S8; resolve the step to its number
  const THEME_CSS = readFileSync(join(STATIC, 'theme.css'), 'utf8');
  const step = (name) => Number(new RegExp(`${name}:\\s*(\\d+)`).exec(THEME_CSS)[1]);
  const z = (sel) => {
    const v = new RegExp(`\\n${sel.replace('.', '\\.')} \\{[^}]*z-index: ([^;]+);`).exec(CSS)[1].trim();
    const m = /^var\((--dp-z-[a-z-]+)/.exec(v);
    return m ? step(m[1]) : Number(v);
  };
  assert.ok(z('.toast') > z('.lightbox'), 'toast z-index must beat .lightbox');
});





// ---- a generated picture's details in a chat -------------------------------

test('Details for a picture sent from Image Studio carry its prompt, model and seed', () => {
  const meta = { source: 'image-studio', image_id: 'x', prompt: 'a red fox', model: 'minimax · image-01', seed: 7 };
  assert.deepEqual(generatedInfo(meta), { prompt: 'a red fox', model: 'minimax · image-01', seed: '7' });
});

test('Details for a chat [[pic:]] job carry prompt, workflow and seed; other messages carry none', () => {
  assert.deepEqual(generatedInfo({ kind: 'image_job', prompt: 'p', workflow: 'w', seed: 0 }), { prompt: 'p', workflow: 'w', seed: '0' });
  assert.deepEqual(generatedInfo({ kind: 'notice' }), null);
  assert.deepEqual(generatedInfo({ source: 'image-studio', prompt: 'p', optimizer: true }), { prompt: 'p', optimizer: true }, 'the optimizer flag travels');
  assert.equal(generatedInfo({ source: 'image-studio', prompt: 'p', optimizer: 'yes' }).optimizer, undefined);
  assert.equal(generatedInfo({ kind: 'image_job', prompt: 'p', optimizer: true }).optimizer, undefined);
  assert.deepEqual(generatedInfo(null), null);
  assert.equal(generatedInfo({ source: 'image-studio', prompt: 'x'.repeat(5000) }).prompt.length, 4000);
});

test('the chat details read the one helper, so studio and [[pic:]] pictures cannot drift', () => {
  assert.match(MAIN, /generatedInfo\(meta\)/);
});
