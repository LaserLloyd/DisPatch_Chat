// js/menu.js: the app's door to the ThemeForge menus part.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { domSkip } from './_require-dom.js';
import { loadKit, menuRows } from './helpers/kit.js';

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

async function setup() {
  const win = new jsdom.JSDOM('<textarea id="t"></textarea><button id="b" aria-expanded="false">⋯</button>', { url: 'http://localhost/' }).window;
  globalThis.window = win;
  globalThis.document = win.document;
  loadKit(win);
  const m = await import(`../static/js/menu.js?t=${Math.random()}`);
  m.setScreenTest(() => false);
  return { win, m, btn: win.document.getElementById('b'), field: win.document.getElementById('t') };
}

test('rows carry what the app adds, on both levels; the same button closes', dom, async () => {
  const { m, btn } = await setup();
  let ran = 0;
  const items = [
    { label: 'One', id: 'x-one', data: { act: 'one' }, title: 'First', cls: 'mine', run: () => { ran++; } },
    '-',
    { label: 'More', items: [{ label: 'Deep', data: { act: 'deep' }, run: () => {} }] },
  ];
  assert.ok(m.openMenu(items, { at: btn, id: 'x', className: 'x-menu' }));
  const one = document.getElementById('x-one');
  assert.deepEqual([one.dataset.act, one.title, one.classList.contains('mine')], ['one', 'First', true]);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  menuRows(document, '#x')[1].click();
  assert.ok(document.querySelector('#x [data-act="deep"]'), 'the second level is dressed too');
  assert.equal(m.openMenu(items, { at: btn }), null);
  assert.equal(document.getElementById('x'), null);
  assert.equal(ran, 0);
});

test('the back row of a second level is not dressed as the item it came from', dom, async () => {
  const { m, btn } = await setup();
  m.openMenu([{ label: 'Bad', title: 'Why', cls: 'msg-quick', items: [{ label: 'Slow', run: () => {} }] }], { at: btn, id: 'x' });
  menuRows(document, '#x')[0].click();
  const [back, reason] = menuRows(document, '#x');
  assert.equal(back.textContent, 'Bad');
  assert.equal(back.title, '');
  assert.equal(back.classList.contains('msg-quick'), false);
  assert.equal(reason.textContent, 'Slow');
});

test('what waits for the menu runs once, when it has closed', dom, async () => {
  const { m, btn } = await setup();
  let n = 0;
  m.openMenu([{ label: 'A', run: () => {} }], { at: btn });
  assert.equal(m.menuOpen(), true);
  m.afterMenu(() => { n += 1; });
  m.afterMenu(() => { n += 10; });
  assert.equal(n, 0);
  m.closeMenu(btn);
  assert.equal(n, 10);
  assert.equal(m.menuOpen(), false);
});

test('a touch press that takes the focus from a text field opens after the keyboard has gone', dom, async () => {
  const { win, m, btn, field } = await setup();
  field.focus();
  const press = new win.MouseEvent('pointerdown', { bubbles: true });
  Object.defineProperty(press, 'pointerType', { value: 'touch' });
  btn.dispatchEvent(press);
  assert.equal(m.openMenu([{ label: 'A', run: () => {} }], { at: btn, id: 'late' }), null);
  assert.equal(document.getElementById('late'), null, 'not yet: the resize would close it');
  win.dispatchEvent(new win.Event('resize'));       // the keyboard going away
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(document.getElementById('late'));
});
