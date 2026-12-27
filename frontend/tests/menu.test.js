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

test('a row is the part\'s own: what an item carries, on both levels; the same button closes', dom, async () => {
  const { win, m, btn } = await setup();
  const icon = win.document.createElement('i');
  icon.className = 'own';
  let ran = 0;
  const items = [
    { label: 'One', data: { act: 'one', quick: '' }, title: 'First', badge: 'web', icon, run: () => { ran++; } },
    { label: 'Get', href: '/x.txt', download: 'x.txt' },
    { label: 'More', items: [{ label: 'Deep', data: { act: 'deep' }, run: () => {} }] },
  ];
  assert.ok(m.openMenu(items, { at: btn, id: 'x', className: 'x-menu' }));
  assert.ok(document.getElementById('x').classList.contains('x-menu'));
  const [one, get, more] = menuRows(document, '#x');
  assert.deepEqual([one.dataset.act, one.dataset.quick, one.title], ['one', '', 'First']);
  assert.equal(one.querySelector('.ui-menu__badge').textContent, 'web');
  assert.ok(one.querySelector('.own'), 'an element as the icon');
  assert.deepEqual([get.tagName, get.getAttribute('href'), get.getAttribute('download')], ['A', '/x.txt', 'x.txt']);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  more.click();
  assert.ok(document.querySelector('#x [data-act="deep"]'));
  assert.equal(m.openMenu(items, { at: btn }), null);
  assert.equal(document.getElementById('x'), null);
  assert.equal(ran, 0);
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

test('a touch press from a text field opens at once, and the keyboard going away does not close it', dom, async () => {
  const { win, m, btn, field } = await setup();
  field.focus();
  const press = new win.MouseEvent('pointerdown', { bubbles: true });
  Object.defineProperty(press, 'pointerType', { value: 'touch' });
  btn.dispatchEvent(press);
  assert.ok(m.openMenu([{ label: 'A', run: () => {} }], { at: btn, id: 'now' }));
  assert.ok(document.getElementById('now'));
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(document.getElementById('now'));
  assert.equal(m.menuOpen(), true);
});

test('a sheet and a side are the part\'s own; a side given as a function is asked at each placing', dom, async () => {
  const { win, m, btn } = await setup();
  m.openMenu([{ label: 'A', run: () => {} }], { at: btn, id: 'sheet', sheet: true });
  assert.ok(document.getElementById('sheet').classList.contains('ui-menu--sheet'));
  m.closeMenu(btn);
  let asked = 0;
  m.openMenu([{ label: 'A', run: () => {} }], { at: btn, id: 'beside', side: () => { asked += 1; return 'end'; } });
  assert.ok(!document.getElementById('beside').classList.contains('ui-menu--sheet'));
  const first = asked;
  assert.ok(first > 0);
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(asked > first);
  m.closeMenu(btn);
});
