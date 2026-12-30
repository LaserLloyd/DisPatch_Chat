// The picture viewer: ThemeForge's (UIComponents.viewer) with js/gallery.js, which holds what is
// DisPatch's own: what an app page may send (it crosses a postMessage), what is said about a
// picture, and the wiring of main.js. The behaviour the app relies on is driven here in jsdom
// through openGallery(); gestures on a real screen are tests/e2e/image_viewer.py.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  safeGalleryUrl, normalizeActions, normalizeGalleryRequest, cleanInfo, generatedInfo, itemPrompt,
  viewerItem, openGallery, adoptDetailsChoice,
} from '../static/js/gallery.js';
import { dom, setupDom, STATIC } from './helpers/app-test-env.js';
import { loadViewer } from './helpers/kit.js';

const read = (p) => readFileSync(join(STATIC, p), 'utf8');
const MAIN = read('js/main.js');
const EN = JSON.parse(read('locales/en.json'));
const KIT_EN = JSON.parse(read('ui-theme/locales/en.json'));
const tEn = (key) => key.split('.').reduce((o, k) => (o && o[k]), EN) || key;
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ITEMS = [1, 2, 3].map((n) => ({ src: `/media/p${n}.png`, id: `id${n}`, downloadName: `p${n}.png`, info: { prompt: `picture ${n}` } }));

// ---- what an app page may send -----------------------------------------------------------

test('only same-origin paths are showable', () => {
  assert.equal(safeGalleryUrl('/media/a.png'), true);
  for (const bad of ['https://evil.example/x.png', '//evil.example/x.png', 'javascript:alert(1)', '', '/a\\b', null, 42]) {
    assert.equal(safeGalleryUrl(bad), false, String(bad));
  }
});

test('a gallery request is validated, capped and its index follows the items that survive', () => {
  const g = normalizeGalleryRequest({
    items: [{ src: 'https://x/y.png' }, { src: '/media/a.png', caption: 'one', thumb: 'https://elsewhere.example/b.png' }, { src: '/media/b.png', thumb: '/media/b.png', id: '../x' }],
    index: 2,
  });
  assert.equal(g.items.length, 2);
  assert.equal(g.index, 1, 'the dropped first item shifts the index');
  assert.equal(g.items[g.index].src, '/media/b.png');
  assert.equal(g.items[0].downloadUrl, '/media/a.png');
  assert.equal(g.items[0].thumb, '', 'a list copy from another origin is dropped');
  assert.equal(g.items[1].thumb, '/media/b.png');
  assert.equal(g.items[1].id, '', 'an id that is not a plain token is dropped');
  assert.equal(normalizeGalleryRequest({ items: [{ src: 'http://x' }] }), null);
  assert.equal(normalizeGalleryRequest(null), null);
  const many = normalizeGalleryRequest({ items: Array.from({ length: 500 }, (_, i) => ({ src: `/media/${i}.png` })), index: 499 });
  assert.equal(many.items.length, 200);
  assert.equal(many.index, 199);
});

test('app actions are text and known icons only, at most 8; details are strings only and capped', () => {
  const acts = normalizeActions([
    { id: 'send', label: 'Send to a chat', icon: 'send' }, { id: 'send', label: 'twice' }, { id: 'Bad Id', label: 'x' },
    { id: 'clear', label: 'Delete', icon: '<svg>', danger: true }, { id: 'empty', label: '   ' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, label: `A${i}` })),
  ]);
  assert.deepEqual(acts.slice(0, 2), [
    { id: 'send', label: 'Send to a chat', icon: 'send', danger: false },
    { id: 'clear', label: 'Delete', icon: '', danger: true },
  ]);
  assert.ok(acts.length <= 8);
  const g = normalizeGalleryRequest({ items: [{ src: '/media/a.png', info: { prompt: 'x'.repeat(5000), seed: 7, evil: { a: 1 }, bot: ['no'] } }] });
  assert.equal(g.items[0].info.prompt.length, 4000);
  assert.equal(g.items[0].info.seed, '7');
  assert.ok(!('evil' in g.items[0].info) && !('bot' in g.items[0].info));
  assert.deepEqual(cleanInfo(null), {});
});

test('a picture becomes a kit item: the prompt is the text alternative, the details are named and in order', () => {
  const v = viewerItem({ src: '/media/a.png', downloadName: 'a.png', info: { seed: '42', prompt: 'a red fox', source: 'Chat', prompt_sent: 'The first 1,500 of 1,800 characters' } }, tEn);
  assert.equal(v.alt, 'a red fox');
  assert.equal(v.text, 'a red fox');
  assert.equal(v.textLabel, 'Prompt');
  assert.equal(v.copyLabel, 'Copy prompt');
  assert.deepEqual(v.details.map((d) => d.label), ['From', 'Seed', 'Prompt sent']);
  assert.equal(viewerItem({ src: '/x.png', caption: ' a caption ' }, tEn).textLabel, 'Caption');
  assert.equal(viewerItem({ src: '/x.png', downloadName: 'abc.png' }, tEn).alt, 'abc.png');
  assert.equal(viewerItem({ src: '/x.png' }, tEn).alt, 'Full-size image');
  assert.equal(itemPrompt({ caption: ' just a caption ' }), 'just a caption');
  assert.equal(viewerItem({ src: '/x.mp4' }, tEn, () => true).video, true);
  assert.equal('video' in viewerItem({ src: '/files/1/raw' }, tEn, () => false), false, 'unsaid: the kit reads the type');
  const known = viewerItem({ src: '/files/1/raw', mime: 'audio/ogg', size: 12, type: 'audio' }, tEn);
  assert.deepEqual([known.mime, known.size, known.type], ['audio/ogg', 12, 'audio']);
});

test('what a generated picture says about itself: studio and [[pic:]] jobs, nothing else', () => {
  assert.deepEqual(generatedInfo({ source: 'image-studio', image_id: 'x', prompt: 'a red fox', model: 'minimax · image-01', seed: 7 }),
    { prompt: 'a red fox', model: 'minimax · image-01', seed: '7' });
  assert.deepEqual(generatedInfo({ kind: 'image_job', prompt: 'p', workflow: 'w', seed: 0 }), { prompt: 'p', workflow: 'w', seed: '0' });
  assert.equal(generatedInfo({ kind: 'notice' }), null);
  assert.equal(generatedInfo(null), null);
  assert.deepEqual(generatedInfo({ source: 'image-studio', prompt: 'p', optimizer: true }), { prompt: 'p', optimizer: true });
  assert.equal(generatedInfo({ source: 'image-studio', prompt: 'p', optimizer: 'yes' }).optimizer, undefined);
  assert.equal(generatedInfo({ kind: 'image_job', prompt: 'p', optimizer: true }).optimizer, undefined);
  assert.equal(generatedInfo({ source: 'image-studio', prompt: 'x'.repeat(5000) }).prompt.length, 4000);
});

// ---- the viewer --------------------------------------------------------------------------

async function viewerPage({ rtl = false, store = {} } = {}) {
  await wait();   // the last test's history entries are given back asynchronously
  const env = setupDom('<!doctype html><html lang="en"><head></head><body><button id="opener">open</button></body></html>', 'http://127.0.0.1:8765/', {});
  const { win } = env;
  if (rtl) win.document.documentElement.style.direction = 'rtl';
  win.matchMedia = (q) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} });
  for (const [k, v] of Object.entries(store)) win.localStorage.setItem(k, v);
  loadViewer(win);
  const doc = win.document;
  const opener = doc.getElementById('opener');
  opener.focus();
  const open = (req, deps) => openGallery(req, { t: tEn, ...deps });
  const key = (k) => {
    const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
    doc.activeElement.dispatchEvent(e);
    return e;
  };
  const shown = () => doc.querySelector('.ui-viewer-slide-cur img').getAttribute('src');
  return { ...env, doc, opener, open, key, shown };
}

test('the viewer: a named modal dialog, keys and buttons step, the ends stop, focus comes back', { skip: dom.skip }, async () => {
  const { doc, opener, open, key, shown } = await viewerPage();
  const lb = open({ items: ITEMS, index: 1 });
  assert.equal(lb.tagName, 'DIALOG');
  assert.equal(lb.getAttribute('aria-label'), KIT_EN.viewerDialog);
  assert.equal(shown(), '/media/p2.png');
  assert.equal(doc.querySelector('.ui-viewer-slide-cur img').alt, 'picture 2');
  key('ArrowRight');
  assert.equal(shown(), '/media/p3.png');
  assert.equal(doc.querySelector('.ui-viewer-next').hidden, true);
  key('ArrowRight');
  assert.equal(shown(), '/media/p3.png', 'the end stops');
  doc.querySelector('.ui-viewer-prev').click();
  doc.querySelector('.ui-viewer-prev').click();
  assert.equal(shown(), '/media/p1.png');
  assert.equal(doc.querySelector('.ui-viewer-download').getAttribute('download'), 'p1.png', 'saved under its own name');
  key('Escape');
  assert.equal(doc.querySelector('.ui-viewer'), null, 'Esc closes');
  assert.equal(doc.activeElement, opener, 'the focus goes back to the opener');
});

test('right to left: ArrowLeft is next; one picture has no arrows or counter', { skip: dom.skip }, async () => {
  const a = await viewerPage({ rtl: true });
  a.open({ items: ITEMS, index: 0 });
  a.key('ArrowLeft');
  assert.equal(a.shown(), '/media/p2.png');
  a.key('Escape');
  const b = await viewerPage();
  b.open({ items: [ITEMS[0]] });
  assert.deepEqual([...b.doc.querySelectorAll('.ui-viewer-nav')].filter((n) => !n.hidden), []);
  assert.equal(b.doc.querySelector('.ui-viewer-counter')?.textContent || '', '');
  b.key('Escape');
});

test('the options: the page\'s actions first, destructive last; Esc closes them first; an action runs after closing', { skip: dom.skip }, async () => {
  const { doc, opener, open, key } = await viewerPage();
  const calls = [];
  open({
    items: ITEMS, index: 0,
    actions: normalizeActions([{ id: 'send', label: 'Send to a chat', icon: 'send' }, { id: 'clear', label: 'Delete from here', icon: 'trash', danger: true }]),
    onAction: (a, item) => calls.push([a, item.id, doc.querySelector('.ui-viewer')]),
  });
  key('i');
  const sheet = doc.querySelector('.ui-viewer-sheet');
  assert.equal(sheet.hidden, false);
  assert.deepEqual([...sheet.querySelectorAll('.ui-viewer-act')].map((b) => b.textContent),
    ['Send to a chat', 'Copy prompt', 'Download', 'Open original', 'Delete from here']);
  assert.equal(sheet.querySelector('a[download]').getAttribute('download'), 'p1.png');
  assert.match(sheet.querySelector('.ui-viewer-text').textContent, /picture 1/);
  key('Escape');
  assert.equal(sheet.hidden, true, 'first Esc: the options');
  assert.ok(doc.querySelector('.ui-viewer'));
  doc.querySelector('.ui-viewer-options-toggle').click();
  sheet.querySelectorAll('.ui-viewer-act')[0].click();
  assert.deepEqual(calls, [['send', 'id1', null]], 'the viewer closed before the page ran its action');
  assert.equal(doc.activeElement, opener);
});

test('the choice to keep the options open is carried over from the former viewer, once', { skip: dom.skip }, async () => {
  const { win, doc, open, key } = await viewerPage({ store: { 'dispatch-lightbox-details': '1' } });
  open({ items: ITEMS, index: 0 });
  assert.equal(win.localStorage.getItem('dispatch-lightbox-details'), null);
  assert.equal(win.localStorage.getItem('ui-viewer-details'), '1');
  assert.equal(doc.querySelector('.ui-viewer-sheet').hidden, false, 'open beside the picture, as it was left');
  key('Escape');
  key('Escape');
  win.localStorage.setItem('dispatch-lightbox-details', '1');
  win.localStorage.setItem('ui-viewer-details', '0');
  adoptDetailsChoice();
  assert.equal(win.localStorage.getItem('ui-viewer-details'), '0', 'the newer choice wins');
});

/** Every <img> the viewer creates, by src: what the browser would download. */
function trackImages(doc) {
  const made = [];
  const orig = doc.createElement.bind(doc);
  doc.createElement = (tag, ...rest) => { const n = orig(tag, ...rest); if (String(tag).toLowerCase() === 'img') made.push(n); return n; };
  return () => made.map((n) => n.getAttribute('src'));
}

test('opening a picture downloads only that original; a neighbour shows the list copy, none with data saver', { skip: dom.skip }, async () => {
  const a = await viewerPage();
  let srcs = trackImages(a.doc);
  a.open({ items: ITEMS.map((it, i) => ({ ...it, thumb: i === 0 ? '/media/t1.png' : '' })), index: 1 });
  assert.deepEqual([...new Set(srcs().filter((u) => !u.startsWith('/media/t')))], ['/media/p2.png']);
  assert.equal(a.doc.querySelector('.ui-viewer-slide-prev img').getAttribute('src'), '/media/t1.png');
  assert.equal(a.doc.querySelector('.ui-viewer-slide-next img'), null, 'no list copy: a placeholder');
  a.key('Escape');
  const b = await viewerPage();
  Object.defineProperty(b.win.navigator, 'connection', { value: { saveData: true }, configurable: true });
  srcs = trackImages(b.doc);
  b.open({ items: ITEMS.map((it) => ({ ...it, thumb: it.src })), index: 1 });
  assert.deepEqual([...new Set(srcs())], ['/media/p2.png']);
  b.key('Escape');
});

test('a picture that does not load: a plain message and Retry; the arrows still move on', { skip: dom.skip }, async () => {
  const { win, doc, open, key, shown } = await viewerPage();
  open({ items: ITEMS, index: 1 });
  doc.querySelector('.ui-viewer-slide-cur img').dispatchEvent(new win.Event('error'));
  const err = doc.querySelector('.ui-viewer-slide-cur .ui-viewer-error');
  assert.equal(err.getAttribute('role'), 'alert');
  err.querySelector('.ui-viewer-retry').click();
  assert.equal(shown(), '/media/p2.png');
  key('ArrowRight');
  assert.equal(shown(), '/media/p3.png');
  key('Escape');
});

test('Back closes the options, then the viewer; a lock closes it at once', { skip: dom.skip }, async () => {
  const { win, doc, open, key } = await viewerPage();
  open({ items: ITEMS, index: 0 });
  key('i');
  await wait();
  win.history.back(); await wait();
  assert.equal(doc.querySelector('.ui-viewer-sheet').hidden, true, 'Back: the options');
  win.history.back(); await wait();
  assert.equal(doc.querySelector('.ui-viewer'), null, 'Back again: the viewer');
  open({ items: ITEMS, index: 0 });
  win.UIComponents.layers.closeAll();     // closeAllOverlays() does this first
  assert.equal(doc.querySelector('.ui-viewer'), null);
});

test('a viewer opened in the same task as another closed stays open, and no history entry is left', { skip: dom.skip }, async () => {
  const { win, doc, open, key } = await viewerPage();
  const first = open({ items: ITEMS, index: 0 });
  await wait();
  first.querySelector('.ui-viewer-close').click();
  const second = open({ items: ITEMS, index: 1 });
  await wait(150);
  assert.ok(second.isConnected && second.open, 'the first one\'s Back did not close it');
  assert.equal(doc.querySelectorAll('.ui-viewer').length, 1);
  key('Escape');
  await wait(150);
  assert.ok(!(win.history.state && win.history.state.uiLayers));
});

// ---- wiring (source pins) ----------------------------------------------------------------

test('chat images open the viewer with every picture of the open thread; No-Image Mode never gets a gallery', () => {
  const chat = /function chatGalleryFor\(thumb\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(chat, /nimEnabled\(\)/);
  assert.match(chat, /closest\('#messages'\)/);
  assert.match(chat, /querySelectorAll\('\.msg-media img\[data-full\], \.bubble img\[data-full\]'\)/);
  const lb = /function openLightbox\([\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(lb, /const useGallery = [^;]*!nimEnabled\(\)/);
  assert.match(lb, /closeMenu\(\)/);
  assert.match(lb, /openGallery\(/);
  assert.match(MAIN, /generatedInfo\(meta\)/);
  const lock = /function closeAllOverlays\(\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(lock, /window\.UIComponents\?\.layers\?\.closeAll\?\.\(\)/, 'a lock closes the viewer');
});

test('a lock goes on when the kit\'s layers did not load, or throw', () => {
  const lock = /function closeAllOverlays\(\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  const line = lock.split('\n').find((l) => l.includes('layers?.closeAll'));
  const run = new Function('window', 'console', line);
  const quiet = { warn() {} };
  for (const UIComponents of [undefined, {}, { layers: {} }, { layers: { closeAll() { throw new Error('x'); } } }]) {
    assert.doesNotThrow(() => run({ UIComponents }, quiet));
  }
  let closed = 0;
  run({ UIComponents: { layers: { closeAll() { closed += 1; } } } }, quiet);
  assert.equal(closed, 1);
});

test('a File Server thumbnail keeps its own click, so Download saves the file under its name', () => {
  const fn = /function installThumbnailLightbox\(\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(fn, /if \(thumb\.closest\('\.fs-thumb'\)\) return;/);
  assert.match(MAIN, /thumb\.onclick = \(\) => openFile\(f\);/);
});

test('every File Server file has an item for the viewer, under its name; No-Image Mode asks for no picture', () => {
  const fn = /function fileViewerItem\(f, img\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0]
    + /const EXT_MIME = \{[\s\S]*?\n\};\n/.exec(MAIN)[0];
  const item = (name, mime, nim = false) => new Function('nimEnabled', 't', 'textNode', 'mediaHidden', 'noLocalPaths',
    `${fn}; return fileViewerItem;`)(() => nim, (k) => k, () => {}, () => nim, () => false)({ id: '7', name, mime, size: 3 });
  const of = (name, mime, nim) => [item(name, mime, nim).type, item(name, mime, nim).src.split('/').pop()];
  assert.deepEqual(of('a.gif', 'image/gif'), ['image', 'raw']);
  assert.deepEqual(of('a.webm', 'video/webm'), ['video', 'raw']);
  assert.deepEqual(of('a.ogg', 'audio/ogg'), ['audio', 'download']);
  assert.deepEqual(of('a.md', 'text/markdown'), ['view', 'download']);
  assert.deepEqual(of('a.log', 'application/octet-stream'), ['view', 'download']);
  assert.deepEqual(of('a.pdf', 'application/pdf'), ['pdf', 'raw']);
  assert.deepEqual(of('a.pdf', ''), ['pdf', 'raw'], 'no type: the name says it');
  assert.deepEqual(of('a.svg', 'image/svg+xml'), ['file', 'download']);
  assert.deepEqual(of('a.gif', 'image/gif', true), ['file', 'download']);
  assert.deepEqual(of('a.webm', 'video/webm', true), ['file', 'download']);
  assert.equal(item('a.zip', 'application/zip').downloadName, 'a.zip');
});

test('an app page gets the same viewer: validated, refused in No-Image Mode, actions answered by id', () => {
  assert.match(MAIN, /lightbox: openAppGallery,/);
  const fn = /function openAppGallery\(req, reply\) \{[\s\S]*?\n\}\n/.exec(MAIN)[0];
  assert.match(fn, /nimEnabled\(\)/);
  assert.match(fn, /normalizeGalleryRequest\(req\)/);
  assert.match(fn, /reply\(\{ type: 'dispatch:lightbox-action', action, id: item\.id \}\)/);
  assert.match(read('js/tools.js'), /frameWin\.postMessage\(m, location\.origin\)/);
});

test('the kit\'s viewer is loaded by the shell and by Image Studio, and precached', () => {
  const sw = read('sw.js');
  for (const f of ['parts/ui-layers.js', 'parts/ui-viewer.js', 'parts/ui-viewer.css']) {
    assert.ok(read('index.html').includes(`/static/ui-theme/${f}"`), f);
    assert.ok(sw.includes(`'/static/ui-theme/${f}'`), f);
    assert.ok(readFileSync(join(STATIC, '..', '..', 'apps', 'imagestudio', 'static', 'index.html'), 'utf8').includes(`/static/ui-theme/${f}"`), f);
  }
});

test('a toast still shows above the local file viewer', () => {
  const css = read('app.css');
  const theme = read('theme.css');
  const step = (name) => Number(new RegExp(`${name}:\\s*(\\d+)`).exec(theme)[1]);
  const z = (sel) => {
    const v = new RegExp(`\\n\\${sel} \\{[^}]*z-index: ([^;]+);`).exec(css)[1].trim();
    const m = /^var\((--dp-z-[a-z-]+)/.exec(v);
    return m ? step(m[1]) : Number(v);
  };
  assert.ok(z('.toast') > z('.lightbox'));
});
