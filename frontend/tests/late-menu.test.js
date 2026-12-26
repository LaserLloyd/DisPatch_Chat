// What the branch review found (2026-12): a menu that opened by itself over the sign-in screen
// or over the chat, a palette that ran an action for a bot's name, and a picture click that did
// nothing without the viewer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dom, setupDom, STATIC } from './helpers/app-test-env.js';
import { loadKit, loadViewer } from './helpers/kit.js';
import { openGallery } from '../static/js/gallery.js';

const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
const EN = JSON.parse(readFileSync(join(STATIC, 'locales', 'en.json'), 'utf8'));
const tEn = (key) => key.split('.').reduce((o, k) => (o && o[k]), EN) || key;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fnSource = (name) => {
  const m = new RegExp(`\\n(?:async )?function ${name}\\([\\s\\S]*?\\n\\}\\n`).exec(MAIN);
  assert.ok(m, name);
  return m[0];
};

async function menus({ allow = true } = {}) {
  const { win } = setupDom('<!doctype html><html lang="en"><body><textarea id="t"></textarea><div id="box"><button id="b" aria-expanded="false">⋯</button></div></body></html>', 'http://127.0.0.1:8765/');
  loadKit(win);
  const m = await import(`../static/js/menu.js?t=${Math.random()}`);
  const screen = { up: false };
  if (allow) m.setScreenTest(() => screen.up);
  const $ = (id) => win.document.getElementById(id);
  const open = () => m.openMenu([{ label: 'Delete', run: () => {} }], { at: $('b'), id: 'menu' });
  const touchWhileTyping = () => {
    $('t').focus();
    const e = new win.MouseEvent('pointerdown', { bubbles: true });
    Object.defineProperty(e, 'pointerType', { value: 'touch' });
    $('b').dispatchEvent(e);
  };
  return { win, m, $, screen, open, touchWhileTyping, up: () => !!$('menu') };
}

test('no menu before the app has said whether the sign-in screen is up, and none while it is', { skip: dom.skip }, async () => {
  const shut = await menus({ allow: false });
  assert.equal(shut.open(), null);
  assert.equal(shut.up(), false, 'it cannot tell: it does not open');
  const x = await menus();
  x.screen.up = true;
  assert.equal(x.open(), null);
  assert.equal(x.up(), false);
  x.screen.up = false;
  assert.ok(x.open());
  x.m.closeMenu();
  x.m.setScreenTest(() => { throw new Error('boom'); });
  assert.equal(x.open(), null);
});

test('no menu for a button nobody can see', { skip: dom.skip }, async () => {
  const x = await menus();
  const b = x.$('b');
  for (const [name, hide, show] of [
    ['hidden ancestor', () => x.$('box').classList.add('hidden'), () => x.$('box').classList.remove('hidden')],
    ['hidden attribute', () => { x.$('box').hidden = true; }, () => { x.$('box').hidden = false; }],
    ['inert ancestor', () => x.$('box').setAttribute('inert', ''), () => x.$('box').removeAttribute('inert')],
    ['no box', () => { b.getBoundingClientRect = () => ({ width: 0, height: 0 }); }, () => { delete b.getBoundingClientRect; }],
    ['invisible', () => { b.style.visibility = 'hidden'; }, () => { b.style.visibility = ''; }],
    ['not in the page', () => b.remove(), () => x.$('box').append(b)],
  ]) {
    hide();
    assert.equal(x.m.openMenu([{ label: 'A', run: () => {} }], { at: b, id: 'menu' }), null, name);
    assert.equal(x.up(), false, name);
    show();
  }
  assert.ok(x.open());
});

test('a menu waiting for the keyboard is forgotten by closeMenu(), and a lock in the gap stops it', { skip: dom.skip }, async () => {
  const a = await menus();
  a.touchWhileTyping();
  a.open();
  a.m.closeMenu();                       // what closeAllOverlays() does
  await wait(600);
  assert.equal(a.up(), false, 'cancelled');
  const b = await menus();
  b.touchWhileTyping();
  b.open();
  b.screen.up = true;                    // the sign-in screen came while it waited
  await wait(600);
  assert.equal(b.up(), false);
  const c = await menus();
  c.touchWhileTyping();
  c.open();
  await wait(600);
  assert.equal(c.up(), true, 'and left alone it opens');
});

test('"New household bot": a lock or a closed Settings while the list is fetched opens nothing', { skip: dom.skip }, async () => {
  for (const between of ['nothing', 'closed', 'locked', 'refused-and-locked']) {
    const { win } = setupDom('<!doctype html><body><button id="chars-add" aria-expanded="false">New</button></body>', 'http://127.0.0.1:8765/');
    let answer;
    const fetched = new Promise((resolve, reject) => { answer = between === 'refused-and-locked' ? () => reject(new Error('401')) : () => resolve({ packs: [] }); });
    const opened = [];
    const state = { gen: 0, signIn: false };
    const stubs = {
      document: win.document, schemaApi: { starterPacks: () => fetched, connections: async () => ({ connections: [] }) },
      openMenu: (items) => opened.push(items), closeMenu: () => {}, t: tEn, signInUp: () => state.signIn,
      showAddCharacter: () => {}, showPackSheet: () => {}, state,
    };
    const src = fnSource('wireCharactersToolbar').replace(/overlayGen/g, 'state.gen');
    new Function(...Object.keys(stubs), `let charsToolbarWired = false;${src}wireCharactersToolbar();`)(...Object.values(stubs));
    win.document.getElementById('chars-add').click();
    if (between === 'closed') state.gen += 1;
    if (between === 'locked' || between === 'refused-and-locked') { state.gen += 1; state.signIn = true; }
    answer();
    await wait(20);
    assert.equal(opened.length, between === 'nothing' ? 1 : 0, between);
  }
  assert.match(fnSource('closeBotManager'), /overlayGen \+= 1;/);
  assert.match(fnSource('closeAllOverlays'), /overlayGen \+= 1;/);
  assert.match(fnSource('closeAllOverlays'), /\n  closeMenu\(\);/);
});

test('typing a bot\'s name in the palette puts the bot first and Enter opens it, not an action', { skip: dom.skip }, async () => {
  const { win } = setupDom('<!doctype html><html lang="en"><body></body></html>', 'http://127.0.0.1:8765/');
  loadKit(win);
  win.HTMLDialogElement.prototype.showModal ||= function showModal() { this.setAttribute('open', ''); };
  win.HTMLDialogElement.prototype.close ||= function close() { this.removeAttribute('open'); this.dispatchEvent(new win.Event('close')); };
  win.Element.prototype.scrollIntoView = () => {};
  const ran = [];
  const noop = (name) => () => ran.push(name);
  const stubs = {
    window: win, document: win.document, localStorage: win.localStorage, t: tEn,
    canAdmin: () => true, sessionCan: () => true, canStopReply: () => false, lockOffered: () => false, lockLabel: () => 'Lock',
    state: { selectedBotId: 'x', threads: [] }, isToolId: () => false, searchIsApple: false, signInUp: () => false,
    ICON_MAP: {}, PALETTE_MAX: 40, viewerRecent: () => [], visibleBots: () => [{ id: 'ion', name: 'Ion' }, { id: 'act', name: 'Act' }],
    botModelLine: () => '', threadTitle: (x) => x.title, el: () => null,
    newChat: noop('new-chat'), openSettingsTab: noop('settings'), openSearch: noop('search'), openRecovery: noop('recovery'),
    showThreadsView: noop('archived'), openFileServer: noop('files'), openLocalPath: noop('local'), stopReply: noop('stop'), lockNow: noop('lock'),
    selectBot: (id) => ran.push(`bot:${id}`), openThread: noop('thread'),
  };
  const src = ['paletteCommands', 'paletteSource', 'syncCommands', 'openPalette'].map(fnSource).join('');
  const app = new Function(...Object.keys(stubs), `${src}return { openPalette };`)(...Object.values(stubs));
  const key = (node, k) => node.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const type = async (words) => {
    app.openPalette();
    await wait(20);
    const input = win.document.querySelector('.ui-pick__field');
    input.value = words;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    await wait(20);
    const first = win.document.querySelector('.ui-pick [aria-selected="true"] .ui-menu__text').firstChild.textContent;
    key(input, 'Enter');
    await wait(20);
    return first;
  };
  // An action used once must not come back under "Recent", whose heading is searched too.
  assert.equal(await type('New chat'), 'New chat');
  for (const [words, name, id] of [['ion', 'Ion', 'ion'], ['act', 'Act', 'act']]) {
    ran.length = 0;
    assert.equal(await type(words), name, words);
    assert.deepEqual(ran, [`bot:${id}`], words);
  }
  app.openPalette();
  await wait(20);
  const input = win.document.querySelector('.ui-pick__field');
  input.value = 'cent';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  await wait(20);
  assert.equal(win.document.querySelectorAll('.ui-pick [role="option"]').length, 0, 'no action matches a heading\'s letters');
  win.document.querySelector('dialog.ui-pick').close();
});

test('without the viewer a picture opens in a new tab; with pictures off it says so', { skip: dom.skip }, () => {
  const { win } = setupDom('<!doctype html><body></body>', 'http://127.0.0.1:8765/');
  const opened = [];
  win.open = (...a) => opened.push(a);
  const items = [{ src: '/media/a.png' }, { src: '/media/b.png' }];
  openGallery({ items, index: 1 }, { t: tEn });
  assert.deepEqual(opened, [['http://127.0.0.1:8765/media/b.png', '_blank', 'noopener,noreferrer']]);
  let said = 0;
  openGallery({ items }, { t: tEn, hidden: true, onHidden: () => { said += 1; } });
  openGallery({ items: [{ src: 'javascript:alert(1)' }] }, { t: tEn });
  openGallery({ items: [] }, { t: tEn });
  assert.equal(opened.length, 1);
  assert.equal(said, 1);
  loadViewer(win);
  openGallery({ items }, { t: tEn });
  assert.equal(opened.length, 1, 'with the viewer, no tab');
  win.UIComponents.layers.closeAll();
  assert.match(fnSource('openLightbox'), /hidden: nimEnabled\(\), onHidden: \(\) => toast\(t\('lightbox\.nim_blocked'\)\)/);
});
