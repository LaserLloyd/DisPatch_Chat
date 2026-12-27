// The bar of bots: ThemeForge's picker behind js/bot-rail.js. Layout, drag and touch need a
// browser; here: what is in the bar, what is marked, what a click and an order do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { domSkip } from './_require-dom.js';
import { loadPicker } from './helpers/kit.js';
import { createBotRail, reorderRoster } from '../static/js/bot-rail.js';

let jsdom = null;
try { jsdom = createRequire(import.meta.url)('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };
const read = (f) => readFileSync(new URL(`../static/${f}`, import.meta.url), 'utf8');

test('an order moves only the bots that were in it; hidden and parked ones keep their places', () => {
  const bots = ['a', 'hidden', 'b', 'house', 'c'].map((id) => ({ id }));
  assert.deepEqual(reorderRoster(bots, ['c', 'a', 'b']).map((b) => b.id), ['c', 'hidden', 'a', 'house', 'b']);
  assert.deepEqual(reorderRoster(bots, ['gone', 'b', 'a']).map((b) => b.id), ['b', 'hidden', 'a', 'house', 'c']);
  assert.deepEqual(bots.map((b) => b.id), ['a', 'hidden', 'b', 'house', 'c'], 'the roster given is not changed');
});

const BOTS = [{ id: 'ada', name: 'Ada', avatar_url: '/a.png' }, { id: 'bo', name: 'Bo' }, { id: 'house', name: 'House' }];

function rail() {
  const { window: win } = new jsdom.JSDOM('<nav><div class="bot-list" id="bot-list"></div></nav>', { pretendToBeVisual: true });
  loadPicker(win);
  const host = win.document.getElementById('bot-list');
  const log = { pick: [], make: 0, order: [], idle: 0, faces: [] };
  const node = (cls) => { const n = win.document.createElement('span'); n.className = cls; return n; };
  const ctl = createBotRail(host, {
    UI: () => win.UIComponents, hue: (b) => b.name.length, makeIcon: () => node('bot-make-icon'),
    face: (b) => { log.faces.push(b.id); return node('bot-avatar'); }, dot: (cls) => node('bot-status-dot' + cls),
    onPick: (id) => log.pick.push(id), onMake: () => { log.make += 1; }, onOrder: (ids) => log.order.push(ids), onIdle: () => { log.idle += 1; },
  });
  const draw = (over = {}, states = {}) => ctl.draw({
    label: 'Bots', orientation: 'vertical', value: null, hint: '',
    make: { group: 'Mine', name: 'Make a bot', label: 'None yet. Make a bot', at: 0 },
    entries: BOTS.map((bot) => ({ bot, group: bot.id === 'house' ? 'Household' : 'Mine', state: states[bot.id] || '', movable: bot.id !== 'house' })), ...over,
  });
  const words = () => [...host.querySelector('.ui-picker__row').children].map((n) => n.getAttribute('aria-label') || n.textContent);
  const bot = (id) => host.querySelector(`.bot-btn[data-id="${id}"]`);
  return { win, host, ctl, log, draw, words, bot };
}

test('headings, the make tile and the bots stand in order; the tile can close its group', dom, () => {
  const { host, draw, words } = rail();
  draw();
  assert.deepEqual(words(), ['Mine', 'None yet. Make a bot', 'Ada', 'Bo', 'Household', 'House']);
  for (const h of host.querySelectorAll('.ui-picker__group')) assert.equal(h.getAttribute('role'), 'heading');
  draw({ orientation: 'grid', make: { group: 'Mine', name: 'Make a bot', label: 'Make a bot', at: 2 }, hint: 'Tap Ada' });
  assert.deepEqual(words(), ['Mine', 'Ada', 'Bo', 'Make a bot', 'Household', 'House', 'Tap Ada']);
  draw({ make: { group: 'Mine', name: 'Make a bot', label: 'Make a bot', at: 0 }, entries: [{ bot: BOTS[2], group: 'Household', state: '', movable: false }] });
  assert.deepEqual(words(), ['Mine', 'Make a bot', 'Household', 'House'], 'no bot of your own yet: the heading and the tile stand');
  assert.equal(host.querySelectorAll('.ui-picker__more:not([hidden])').length, 0);
});

test('the chosen bot is marked, and nothing is when a tool is open', dom, () => {
  const { host, draw, bot, words } = rail();
  const marked = () => [...host.querySelectorAll('[aria-pressed="true"]')].map((n) => n.dataset.id);
  draw({ value: 'bo' });
  assert.deepEqual(marked(), ['bo']);
  assert.ok([...host.querySelectorAll('.bot-btn')].every((n) => n.tabIndex === 0), 'Tab reaches every bot');
  assert.equal(bot('bo').querySelector('.bot-name-label').style.getPropertyValue('--name-hue'), '2');
  draw({ value: 'tool:x' });
  assert.deepEqual(marked(), []);
  assert.equal(words().length, 6, 'nothing extra is left in the bar');
  draw({ value: 'ada' });
  assert.deepEqual(marked(), ['ada']);
  draw({ value: null });
  assert.deepEqual(marked(), []);
});

test('a click opens the bot; the make tile opens its page and is never chosen', dom, () => {
  const { host, draw, bot, log } = rail();
  draw({ value: 'ada' });
  bot('house').click();
  assert.deepEqual(log.pick, ['house']);
  draw({ value: 'house' });
  const make = host.querySelector('.bot-make-btn');
  make.click();
  assert.equal(log.make, 1);
  assert.equal(bot('house').getAttribute('aria-pressed'), 'true');
  assert.equal(host.querySelector('.bot-make-btn').hasAttribute('aria-pressed'), false);
  assert.deepEqual(log.pick, ['house']);
});

test('only what changed is drawn again, and the focus stays', dom, () => {
  const { win, draw, bot, log } = rail();
  draw();
  const ada = bot('ada'), bo = bot('bo');
  bo.focus();
  log.faces.length = 0;
  draw({}, { bo: ' unread' });
  assert.equal(bot('ada'), ada);
  assert.deepEqual(log.faces, ['bo']);
  assert.ok(bot('bo').querySelector('.bot-status-dot.unread'));
  assert.equal(win.document.activeElement, bot('bo'));
  draw({ noImages: true }, { bo: ' unread' });
  assert.ok(log.faces.includes('ada'), 'No-Image Mode asks for every face again');
});

test('Alt and an arrow move a bot that may move, and only those are saved', dom, () => {
  const { win, draw, bot, log } = rail();
  draw();
  const press = (id, key) => bot(id).dispatchEvent(new win.KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));
  press('bo', 'Home');
  assert.deepEqual(log.order, [['bo', 'ada']]);
  press('house', 'Home');
  assert.equal(log.order.length, 1, 'a household bot stays');
});

test('while a bot is held the bar waits; a lock ends the drag', dom, async () => {
  const { win, ctl, draw, bot, words, log } = rail();
  draw();
  bot('ada').setAttribute('data-ui-held', '');
  const one = { entries: [{ bot: BOTS[1], group: 'Mine', state: '', movable: true }] };
  draw(one);
  assert.equal(words().length, 6, 'not changed under the pointer');
  bot('ada').removeAttribute('data-ui-held');
  win.dispatchEvent(new win.Event('pointerup'));
  await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(log.idle, 1);
  bot('ada').setAttribute('data-ui-held', '');
  draw(one);
  ctl.dropDrag();
  assert.deepEqual(words(), ['Mine', 'None yet. Make a bot', 'Bo']);
});

test('without the kit part nothing throws', () => {
  createBotRail({ ownerDocument: { defaultView: {} } }, { UI: () => null }).draw({});
});

test('main.js: a lock ends a drag, and the copy under the pointer lies below the lock screen', () => {
  const main = read('js/main.js');
  assert.match(main.slice(main.indexOf('function closeAllOverlays()')), /^[\s\S]{0,900}botRailCtl\?\.dropDrag\(\);/);
  assert.match(read('app.css'), /\.ui-sort__ghost, \.ui-sort__marker \{ z-index: var\(--dp-z-popover\); \}/);
});
