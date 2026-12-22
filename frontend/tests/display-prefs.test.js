// S8 slice 3: Settings -> Appearance -> Text size and Motion (js/display-prefs.js).
//
// Device settings stamped on <html>: data-text-size (large 112.5 %, larger 125 % of the
// browser's own size; every text size is rem, type-scale.test.js) and data-motion="reduce"
// (the app's reduce-motion rules and ThemeForge's zero durations). The <head> no-FOUC script
// applies the same keys before first paint, so a reload never shows a frame at the old size.
//
// Run: node --test frontend/tests/display-prefs.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8');
const HTML = read('index.html');
const APP = read('app.css');

function fakeDoc() {
  const attrs = new Map();
  return { documentElement: { getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null), setAttribute: (k, v) => attrs.set(k, String(v)), removeAttribute: (k) => attrs.delete(k) }, attrs };
}
function fakeStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

const P = await import('../static/js/display-prefs.js');

test('setTextSize / setMotion store per device and stamp <html>; standard and device leave no trace', () => {
  const store = fakeStore();
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true });
  const doc = fakeDoc();
  assert.equal(P.setTextSize('larger', doc), 'larger');
  assert.equal(doc.attrs.get('data-text-size'), 'larger');
  assert.equal(store.m.get(P.TEXT_SIZE_KEY), 'larger');
  assert.equal(P.setMotion('reduce', doc), 'reduce');
  assert.equal(doc.attrs.get('data-motion'), 'reduce');
  assert.equal(doc.attrs.get('data-text-size'), 'larger', 'one setting never clears the other');
  assert.equal(P.setTextSize('huge', doc), 'standard', 'an unknown value is the standard size');
  assert.equal(doc.attrs.has('data-text-size'), false);
  assert.equal(store.m.has(P.TEXT_SIZE_KEY), false);
  assert.equal(P.setMotion('device', doc), 'device');
  assert.equal(doc.attrs.has('data-motion'), false);
  assert.equal(store.m.has(P.MOTION_KEY), false);
  assert.equal(P.reducedMotion(doc), false);
  doc.documentElement.setAttribute('data-motion', 'reduce');
  assert.equal(P.reducedMotion(doc), true);
});

test('the <head> no-FOUC script applies the same keys and values before first paint', () => {
  const noComments = HTML.replace(/<!--[\s\S]*?-->/g, '');
  const head = [...noComments.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    .find((s) => s.includes(P.TEXT_SIZE_KEY));
  assert.ok(head, 'a head script reads the text size key');
  for (const [stored, want] of [[{}, {}], [{ [P.TEXT_SIZE_KEY]: 'large', [P.MOTION_KEY]: 'reduce' }, { 'data-text-size': 'large', 'data-motion': 'reduce' }],
    [{ [P.TEXT_SIZE_KEY]: 'larger' }, { 'data-text-size': 'larger' }], [{ [P.TEXT_SIZE_KEY]: 'giant', [P.MOTION_KEY]: 'no' }, {}]]) {
    const doc = fakeDoc();
    vm.runInNewContext(head, { localStorage: fakeStore(stored), document: doc });
    const got = Object.fromEntries([...doc.attrs].filter(([k]) => k === 'data-text-size' || k === 'data-motion'));
    assert.deepEqual(got, want, JSON.stringify(stored));
    // and the module agrees
    Object.defineProperty(globalThis, 'localStorage', { value: fakeStore(stored), configurable: true, writable: true });
    const d2 = fakeDoc(); P.applyDisplayPrefs(d2);
    assert.deepEqual(Object.fromEntries(d2.attrs), want);
  }
});

test('Appearance has the two rows, labelled, with an option for every value; main.js wires them', () => {
  for (const [id, values] of [['bm-text-size', P.TEXT_SIZES], ['bm-motion', P.MOTIONS]]) {
    const sel = new RegExp(`<select class="ui-select" id="${id}">([\\s\\S]*?)</select>`).exec(HTML);
    assert.ok(sel, id);
    assert.deepEqual([...sel[1].matchAll(/value="([^"]+)"/g)].map((m) => m[1]), values);
    assert.ok(HTML.includes(`for="${id}"`), `${id} has a label`);
  }
  const main = read('js/main.js');
  // loaded on first use of Appearance, not in the startup graph (the head script paints the prefs)
  assert.match(main, /import\('\.\/display-prefs\.js\?v=\d+'\)/);
  assert.doesNotMatch(main, /from '\.\/display-prefs\.js/);
  assert.match(main, /dom\['bm-text-size'\]\?\.addEventListener\('change'/);
  assert.match(main, /dom\['bm-motion'\]\?\.addEventListener\('change'/);
});

test('app.css: the root carries the text size; Motion: Reduce gets the device rule', () => {
  assert.match(read('theme.css'), /html\[data-text-size="large"\] \{ font-size: 112\.5%; \}/);
  assert.match(read('theme.css'), /html\[data-text-size="larger"\] \{ font-size: 125%; \}/);
  assert.match(read('theme.css'), /html\[data-motion="reduce"\] \*, html\[data-motion="reduce"\] \*::before, html\[data-motion="reduce"\] \*::after \{\s*animation-duration: \.001ms !important;/);
  for (const f of ['js/appwin.js', 'js/reactions.js']) {
    assert.match(read(f), /getAttribute\('data-motion'\) === 'reduce'/, `${f} honours the setting in JS motion`);
  }
});

test('every new string is in all eight locales', () => {
  const keys = ['text_size', 'text_size_desc', 'text_size_standard', 'text_size_large', 'text_size_larger', 'motion', 'motion_desc', 'motion_device', 'motion_reduce'];
  for (const lang of ['en', 'ja', 'zh', 'es', 'fr', 'de', 'pt', 'ar']) {
    const L = JSON.parse(read(`locales/${lang}.json`));
    for (const k of keys) assert.ok(L.settings[k], `${lang}: settings.${k}`);
  }
});
