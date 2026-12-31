// The message box (js/message-box.js): the kit's part `composer` as DisPatch wants it. The keys,
// Stop and Send in one place, the unsent words of each chat, what a file becomes in the message,
// the two menus. How it looks and how it feels is driven in a browser (tests/e2e/ui_fit.py).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageBox, fileRefs, kindOf } from '../static/js/message-box.js';
import { dom, setupDom } from './helpers/app-test-env.js';
import { loadComposer } from './helpers/kit.js';

const PAGE = `<!doctype html><body><div id="composer-files" hidden></div><div id="composer-box"><form>
  <button id="attach-btn">c</button><textarea id="input"></textarea><button id="stop">s</button><button id="send">g</button></form></div></body>`;
const pause = (ms = 0) => new Promise((ok) => { setTimeout(ok, ms); });

function setup({ touch = false, upload, answer = true, noPictures = () => true, actions } = {}) {
  const { win } = setupDom(PAGE, 'http://127.0.0.1:8765/');
  win.matchMedia = (q) => ({ matches: touch && q === '(pointer: coarse)' });
  loadComposer(win);
  win.Element.prototype.scrollIntoView ||= () => {}; win.URL.createObjectURL ||= () => 'blob:x'; win.URL.revokeObjectURL ||= () => {};
  const $ = (id) => win.document.getElementById(id), sent = [], kept = new Map(), said = [], ran = [];
  const box = createMessageBox({
    host: $('composer-box'), use: { field: $('input'), attach: $('attach-btn'), send: $('send'), stop: $('stop') }, fileHost: $('composer-files'),
    noPictures, touchOnly: () => touch, toast: (m) => said.push(m),
    upload: upload || (async (f) => ({ url: `/media/${f.name}`, id: `id-${f.name}` })),
    drafts: { get: async (id) => kept.get(id), set: (id, { text }) => { kept.set(id, text); }, clear: (id) => { kept.delete(id); } },
    actions: () => actions || [{ id: 'proof', label: 'Proof this', hint: 'Paste the text' }, { id: 'tr', label: 'Translate', hint: 'etc' }], onAction: (a) => ran.push(a.id),
    agents: () => [{ name: 'code-reviewer', label: 'Code Reviewer', hint: 'Reads code' }],
    onSend: (m) => { sent.push(m); return answer; }, onStop: () => { box.stopping = true; },
  });
  box.chat = 'one';
  const key = (k, more) => { const e = new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }); $('input').dispatchEvent(e); return e.defaultPrevented; };
  const type = (text) => { $('input').focus(); $('input').value = text; $('input').setSelectionRange(text.length, text.length); $('input').dispatchEvent(new win.Event('input', { bubbles: true })); };
  const menu = () => [...win.document.querySelectorAll('.ui-composer__menu [role=option]')].map((o) => o.textContent);
  return { win, $, box, sent, kept, said, ran, key, type, menu };
}

test('with a mouse: Enter sends, Shift, Ctrl and Cmd break the line, an input method\'s Enter does nothing', { skip: dom.skip }, async () => {
  const { box, sent, key, type } = setup();
  await pause();
  type('にほん');
  assert.equal(key('Enter', { isComposing: true }), false);
  assert.equal(key('Enter', { shiftKey: true }), false, 'the browser breaks the line');
  assert.equal(sent.length, 0);
  type('a');
  for (const more of [{ ctrlKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true }]) assert.equal(key('Enter', more), true);
  assert.equal(box.text, 'a\n\n\n');
  key('Enter');
  type('b'); key('Enter', { altKey: true });
  assert.deepEqual(sent.map((m) => m.text), ['a', 'b']);
  assert.equal(box.text, '');
});

test('writing Japanese: no key of the input method sends, breaks the line or picks from a menu; then Enter sends once', { skip: dom.skip }, async () => {
  const { win, $, box, sent, ran, key, type, menu } = setup({ actions: [{ id: 'ja', label: '文章を翻訳' }] });
  await pause();
  const comp = (t) => $('input').dispatchEvent(new win.CompositionEvent(t, { bubbles: true }));
  const half = { isComposing: true, keyCode: 229 };
  comp('compositionstart'); type('にほんご');
  for (const more of [half, { ...half, ctrlKey: true }, { keyCode: 229 }, { keyCode: 229, altKey: true }]) assert.equal(key('Enter', more), false);
  comp('compositionend');
  assert.equal(key('Enter', { keyCode: 229 }), false, 'Safari ends the word before it tells of the key');
  assert.deepEqual([box.text, sent.length], ['にほんご', 0]);
  key('Enter');
  assert.deepEqual(sent.map((m) => m.text), ['にほんご']);
  type('/'); assert.equal(menu().length, 1);
  comp('compositionstart'); type('/ほ'); assert.equal(menu().length, 0);
  assert.equal(key('Enter', half), false);
  type('/翻訳'); comp('compositionend');
  assert.equal(menu().length, 1, 'found by a word in the middle of its name');
  key('Enter');
  assert.deepEqual([ran, box.text], [['ja'], '']);
});

test('with a finger only: Enter breaks the line, Ctrl or Cmd and Enter sends, and the keyboard says so', { skip: dom.skip }, async () => {
  const { $, sent, key, type } = setup({ touch: true });
  await pause();
  assert.equal($('input').getAttribute('enterkeyhint'), 'enter');
  type('a');
  assert.equal(key('Enter'), false);
  assert.equal(key('Enter', { altKey: true }), false);
  assert.equal(sent.length, 0);
  key('Enter', { ctrlKey: true });
  type('b'); key('Enter', { metaKey: true });
  assert.deepEqual(sent.map((m) => m.text), ['a', 'b']);
});

test('while a reply runs Stop stands in Send\'s place, typed text brings Send back, and it still sends', { skip: dom.skip }, async () => {
  const { $, box, sent, key, type } = setup();
  await pause();
  const seen = () => [!$('stop').hidden, !$('send').hidden, $('stop').disabled];
  assert.deepEqual(seen(), [false, true, false]);
  box.busy = true;
  assert.deepEqual(seen(), [true, false, false]);
  type('one more');
  assert.deepEqual(seen(), [true, true, false]);
  key('Enter');
  assert.equal(sent.length, 1);
  $('stop').click();
  assert.deepEqual(seen(), [true, false, true], 'pressed: it waits until the reply has ended');
  box.busy = false;
  assert.deepEqual(seen(), [false, true, false]);
});

test('unsent words stay with their chat, are cleared when sent, and none are written for a person who left', { skip: dom.skip }, async () => {
  const { box, kept, key, type } = setup();
  await pause();
  type('first'); box.chat = 'two';
  assert.equal(kept.get('one'), 'first');
  assert.equal(box.text, '');
  box.chat = 'one'; await pause();
  assert.equal(box.text, 'first');
  key('Enter');
  assert.equal(kept.has('one'), false);
  type('a secret'); box.reset(); await pause(500);
  assert.deepEqual([box.text, kept.size], ['', 0]);
});

test('files: what they are in the message, one too large is refused in words, one that failed waits', { skip: dom.skip }, async () => {
  assert.deepEqual(['image/png', 'video/mp4', 'application/pdf', ''].map((type) => kindOf({ type })), ['image', 'video', 'document', 'document']);
  assert.equal(fileRefs([{ kind: 'image', url: '/m/1', name: 'a.png' }, { kind: 'video', url: '/m/2', name: 'b.mp4' }, { kind: 'document', id: 'd3', name: 'c.pdf' }]),
    '![a.png](/m/1)\n[[media:/m/2|b.mp4]]\n[[doc:d3|c.pdf]]');
  let fail = true;
  const { win, box, sent, said, key } = setup({ upload: async (f) => { if (f.name === 'bad.txt' && fail) throw new Error('no room'); return { url: '/m/x', id: 'x' }; } });
  await pause();
  const big = new win.File(['x'], 'big.png', { type: 'image/png' }); Object.defineProperty(big, 'size', { value: 25 * 1048576 + 1 });
  box.take([big, new win.File(['x'], 'bad.txt', { type: 'text/plain' })]);
  await pause(20);
  assert.equal(said.length, 1);
  assert.deepEqual(box.files.items.map((x) => [x.file.name, x.state]), [['bad.txt', 'failed']]);
  key('Enter'); assert.equal(sent.length, 0);
  fail = false;
  win.document.querySelector('.ui-attachment .ui-btn').click();
  await pause(20);
  key('Enter');
  assert.deepEqual(sent, [{ text: '', files: [{ url: '/m/x', id: 'x', kind: 'document', name: 'bad.txt' }] }]);
  assert.equal(box.files.items.length, 0);
});

test('what sending refuses stays in the box, files too', { skip: dom.skip }, async () => {
  const { win, box, key, type } = setup({ answer: false });
  await pause();
  box.take([new win.File(['x'], 'a.txt', { type: 'text/plain' })]); await pause(20);
  type('@code-reviewer look'); key('Enter');
  assert.deepEqual([box.text, box.files.items.length], ['@code-reviewer look', 1]);
});

test('"/" lists the quick actions and "@" the agents; a path and an address are plain text', { skip: dom.skip }, async () => {
  const { box, sent, ran, key, type, menu } = setup();
  await pause();
  type('/'); assert.equal(menu().length, 2);
  type('/t'); assert.deepEqual(menu().map((x) => x.slice(0, 5)), ['Proof', 'Trans'], 'any word of the name may start with it');
  type('/tr'); key('Enter');
  assert.deepEqual([ran, box.text, sent.length], [['tr'], '', 0]);
  type('/etc'); assert.deepEqual(menu(), []); key('Enter');
  type('me@example.com'); assert.deepEqual(menu(), []); key('Enter');
  type('hello @code'); assert.deepEqual(menu(), [], 'only at the start: there it becomes a task'); key('Enter');
  assert.deepEqual(sent.map((m) => m.text), ['/etc', 'me@example.com', 'hello @code']);
  type('@rev'); key('Enter');
  assert.equal(box.text, '@code-reviewer ');
});
