// How a file comes into the app besides the chat's two-target overlay (tests/chatdrop.test.js):
// the paperclip, a pasted picture and the File Server, caught by ThemeForge's files part
// (js/message-box.js, js/chatdrop.js catchFiles), and the guard that keeps a stray drop from leaving the app.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchFiles } from '../static/js/chatdrop.js';
import { createMessageBox } from '../static/js/message-box.js';
import { dom, setupDom, STATIC } from './helpers/app-test-env.js';
import { loadComposer } from './helpers/kit.js';

const PAGE = `<!doctype html><body><nav id="rail"><p id="stray">rail</p></nav>
  <div id="composer-box"><form><button id="clip">attach</button><textarea id="input"></textarea><button id="stop"></button><button id="send"></button></form></div>
  <div id="composer-files" hidden></div><div class="fs-modal"><button id="up">Upload</button><p id="in-fs">files</p></div>
  <input type="file" id="visible"></body>`;

function setup() {
  const { win } = setupDom(PAGE, 'http://127.0.0.1:8765/');
  win.matchMedia ||= () => ({ matches: false });
  loadComposer(win);
  const $ = (id) => win.document.getElementById(id);
  const got = [];
  const names = (list) => list.map((f) => f.name);
  const files = createMessageBox({
    host: $('composer-box'), use: { field: $('input'), attach: $('clip'), send: $('send'), stop: $('stop') }, fileHost: $('composer-files'),
    noPictures: () => true, touchOnly: () => false, drafts: false, toast: () => {}, upload: async () => ({}),
  });
  catchFiles({ fsModal: win.document.querySelector('.fs-modal'), fsButton: $('up'), onShare: (l) => got.push(['share', names(l)]) });
  const file = (name, type) => new win.File(['x'], name, { type });
  const send = (target, type, key, data) => {
    const e = new win.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, key, { value: data });
    target.dispatchEvent(e);
    return e;
  };
  const drag = (target, type, list, types = ['Files']) => send(target, type, 'dataTransfer', { types, files: list, items: [], dropEffect: '' });
  const paste = (list) => send($('input'), 'paste', 'clipboardData', { files: list, items: [] });
  const attached = () => names(files.files.items.map((x) => x.file));
  return { win, $, got, files, file, drag, paste, attached };
}

test('the paperclip and the quick menu open the same chooser; any type and several at once come in', { skip: dom.skip }, async () => {
  const { win, $, attached, files, file } = setup();
  const input = $('composer-files').querySelector('input[type="file"]');
  assert.ok(input.multiple);
  assert.equal(input.getAttribute('accept'), null, 'what is allowed is decided by the box and the server');
  let opened = 0;
  input.click = () => { opened += 1; };
  $('clip').click();
  files.choose();
  assert.equal(opened, 2);
  $('clip').disabled = true;
  $('clip').click();
  assert.equal(opened, 2, 'a disabled paperclip opens nothing');
  Object.defineProperty(input, 'files', { value: [file('a.pdf', 'application/pdf'), file('b.png', 'image/png')] });
  input.dispatchEvent(new win.Event('change'));
  assert.deepEqual(attached(), ['a.pdf', 'b.png']);
});

test('a pasted picture is attached; pasted text stays text; another pasted file is not attached', { skip: dom.skip }, () => {
  const { attached, file, paste } = setup();
  assert.equal(paste([]).defaultPrevented, false, 'text goes into the box');
  assert.equal(paste([file('image.png', 'image/png')]).defaultPrevented, true);
  paste([file('notes.pdf', 'application/pdf')]);
  assert.deepEqual(attached(), ['image.png']);
});

test('the File Server takes a drop and its Upload button; the composer hosts are no drop target', { skip: dom.skip }, () => {
  const { win, $, got, file, drag } = setup();
  const modal = win.document.querySelector('.fs-modal');
  drag($('in-fs'), 'dragenter', []);
  assert.ok(modal.hasAttribute('data-ui-over'), 'the kit draws the overlay');
  assert.equal(drag($('in-fs'), 'drop', [file('a.txt', 'text/plain'), file('b.txt', 'text/plain')]).defaultPrevented, true);
  assert.equal(modal.hasAttribute('data-ui-over'), false);
  assert.deepEqual(got, [['share', ['a.txt', 'b.txt']]]);
  let opened = 0;
  modal.querySelector(':scope > input[type="file"]').click = () => { opened += 1; };
  $('up').click();
  assert.equal(opened, 1);
  assert.equal(drag($('stray'), 'drop', [file('a.txt', 'text/plain')]).defaultPrevented, false, 'no zone took it (that is the guard\'s job)');
  assert.equal(got.length, 1);
});

test('a drop nothing took never navigates, a link neither; dragged text is left alone', { skip: dom.skip }, () => {
  const { win, $, got, file, drag } = setup();
  win.UIComponents.dropGuard({ links: true });   // as main.js does
  const f = [file('a.txt', 'text/plain')];
  assert.equal(drag($('stray'), 'dragover', f).defaultPrevented, true);
  assert.equal(drag($('stray'), 'drop', f).defaultPrevented, true);
  assert.equal(drag($('stray'), 'drop', [], ['text/uri-list', 'text/plain']).defaultPrevented, true, 'a link over the chat');
  assert.equal(drag($('in-fs'), 'drop', [], ['text/uri-list']).defaultPrevented, true, 'a link over the File Server, as before');
  assert.equal(drag($('input'), 'drop', [], ['text/plain']).defaultPrevented, false, 'dragged text still drops into the box');
  assert.equal(drag($('visible'), 'drop', f).defaultPrevented, false, 'a file field keeps its own drop');
  assert.deepEqual(got, []);
});

test('a page without the part does not throw', { skip: dom.skip }, () => {
  const { win } = setupDom(PAGE, 'http://127.0.0.1:8765/');
  assert.doesNotThrow(() => catchFiles({ fsModal: win.document.querySelector('.fs-modal'), fsButton: win.document.getElementById('up') }));
});

test('main.js: one place sends, the guard is up before the sign-in screen, the part is loaded and precached', () => {
  const read = (p) => readFileSync(join(STATIC, p), 'utf8');
  const main = read('js/main.js');
  assert.match(main, /async function init\(\) \{\n(  \/\/[^\n]*\n)*  window\.UIComponents\?\.dropGuard\?\.\(\{ links: true \}\);/);
  assert.match(main, /onShare: \(list\) => \{ uploadToFileServer\(list\); \},/);
  assert.match(main, /upload: \(\.\.\.file\) => api\.upload\(\.\.\.file\)/);
  assert.doesNotMatch(main, /dom\['input'\]\.addEventListener\('paste'|drop-hot|fs-file-input|dom\['file-input'\]/);
  for (const f of ['parts/ui-files.js', 'parts/ui-files.css', 'parts/ui-composer.js', 'parts/ui-composer.css']) {
    assert.ok(read('index.html').includes(`/static/ui-theme/${f}"`), f);
    assert.ok(read('sw.js').includes(`'/static/ui-theme/${f}'`), f);
  }
});
