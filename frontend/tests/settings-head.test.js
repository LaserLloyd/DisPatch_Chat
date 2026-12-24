// Settings: the open section's name and the links to its parts (js/settings-head.js),
// the theme groups, and the desktop chat column's CSS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentPart, MIN_PARTS } from '../static/js/settings-head.js';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');

let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skipped below */ }
if (!JSDOM && process.env.CI_REQUIRE_DOM) throw new Error('jsdom is required in CI');
const skip = JSDOM ? false : 'jsdom not installed';

test('currentPart: the last part whose top passed the line; the last one at the very end', () => {
  assert.equal(currentPart([], 0), -1);
  assert.equal(currentPart([60, 300, 900], 48), 0);          // nothing passed yet: the first
  assert.equal(currentPart([-400, 40, 500], 48), 1);
  assert.equal(currentPart([-400, 60, 500], 48, true), 2);   // a short last part still gets its turn
});

const PANE = `
  <div class="settings-pane-head"><h3 id="title"></h3><nav id="toc" hidden></nav></div>
  <div id="pane" class="settings-pane">
    <section class="dev-group"><h3 class="dev-group-title">First</h3>
      <details class="settings-sub"><summary><span>Inside first</span></summary></details></section>
    <section class="dev-group" hidden><h3 class="dev-group-title">Hidden</h3></section>
    <details class="settings-sub" id="drop"><summary><span>Drop <span class="settings-sub-hint">with a hint</span></span></summary><div>x</div></details>
    <div hidden><section class="dev-group"><h3 class="dev-group-title">In a hidden host</h3></section></div>
    <section class="dev-group"><h3 class="dev-group-title">Third</h3></section>
    <details class="settings-adv"><summary><span>Advanced</span></summary></details>
  </div>
  <div id="short" class="settings-pane"><section class="dev-group"><h3 class="dev-group-title">Only</h3></section></div>
  <button><span id="lab" data-i18n="settings.sec_system">System</span></button>`;

async function setup(height = 3000) {
  const dom = new JSDOM(`<body>${PANE}</body>`);
  const w = dom.window;
  Object.assign(globalThis, { document: w.document, window: w, Node: w.Node, MutationObserver: w.MutationObserver,
    requestAnimationFrame: (f) => setTimeout(f, 0) });
  w.HTMLElement.prototype.getClientRects = () => [1];
  w.HTMLElement.prototype.scrollTo = function scrollTo(o) { this.scrolledTo = o.top; };
  const $ = (id) => w.document.getElementById(id);
  for (const p of ['pane', 'short']) {
    Object.defineProperty($(p), 'clientHeight', { value: 600 });
    Object.defineProperty($(p), 'scrollHeight', { value: p === 'pane' ? height : 200 });
  }
  const { mountSettingsHead } = await import('../static/js/settings-head.js');
  const head = mountSettingsHead({ title: $('title'), toc: $('toc') });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { $, head, settle, links: () => [...$('toc').children].map((b) => b.textContent) };
}

test('a long page: its name, and one link per visible top-level part', { skip }, async () => {
  const { $, head, settle, links } = await setup();
  head.show($('pane'), $('lab'));
  await settle();
  assert.equal($('title').textContent, 'System');
  assert.equal($('title').getAttribute('data-i18n'), 'settings.sec_system');   // a language switch repaints it
  assert.equal($('toc').hidden, false);
  assert.deepEqual(links(), ['First', 'Drop', 'Third', 'Advanced']);          // no hint text, no nested or hidden part
  assert.ok(links().length >= MIN_PARTS);
});

test('a link opens a closed drop-down, scrolls to it, is marked, and takes the keyboard along', { skip }, async () => {
  const { $, head, settle } = await setup();
  head.show($('pane'), $('lab'));
  await settle();
  const b = $('toc').children[1];
  b.click();
  assert.equal($('drop').open, true);
  assert.equal(typeof $('pane').scrolledTo, 'number');
  assert.equal(b.getAttribute('aria-current'), 'true');
  assert.equal($('toc').querySelectorAll('[aria-current]').length, 1);
  assert.equal(document.activeElement, $('drop').querySelector('summary'));
});

test('a part added later gets a link; a short page has none', { skip }, async () => {
  const { $, head, settle, links } = await setup();
  head.show($('pane'), $('lab'));
  await settle();
  const s = document.createElement('section');
  s.className = 'dev-group';
  s.innerHTML = '<h3 class="dev-group-title">From an add-on</h3>';
  $('pane').append(s);
  await settle();
  assert.equal(links().at(-1), 'From an add-on');
  head.show($('short'), $('lab'));
  await settle();
  assert.equal($('toc').hidden, true);
  assert.deepEqual(links(), []);
  head.show(null, null);                                                       // the phone's list
  await settle();
});

test('the strip follows the part being read, and is left alone while that stays the same', { skip }, async () => {
  const { $, head, settle } = await setup();
  let moves = 0;
  Object.defineProperty($('toc'), 'scrollLeft', { get: () => 0, set: () => { moves += 1; }, configurable: true });
  Object.defineProperty($('toc'), 'scrollWidth', { value: 900 });
  Object.defineProperty($('toc'), 'clientWidth', { value: 300 });
  head.show($('pane'), $('lab'));
  await settle();
  const before = moves;
  for (let i = 0; i < 3; i += 1) { $('pane').append(document.createElement('p')); await settle(); }   // a page that repaints itself
  assert.equal(moves, before);
});

test('a pressed part stays marked and in place while the page fills, until the person moves', { skip }, async () => {
  const { $, head, settle } = await setup();
  head.show($('pane'), $('lab'));
  await settle();
  const b = $('toc').children[1];
  b.click();
  $('pane').dispatchEvent(new window.Event('scroll'));                         // the page's own scroll does not unmark it
  assert.equal(b.getAttribute('aria-current'), 'true');
  $('drop').getBoundingClientRect = () => ({ top: 400 });                      // what it opened pushed it down
  $('drop').append(document.createElement('p'));
  await settle();
  assert.equal($('pane').scrolledTo, 388 + $('pane').scrollTop);
  document.dispatchEvent(new window.Event('wheel', { bubbles: true }));
  $('pane').scrolledTo = null;
  $('drop').append(document.createElement('p'));
  await settle();
  assert.equal($('pane').scrolledTo, null);                                    // from here on the page is the person's
});

test('a page that nearly fits its window has no links', { skip }, async () => {
  const { $, head, settle } = await setup(700);
  head.show($('pane'), $('lab'));
  await settle();
  assert.equal($('toc').hidden, true);
});

test('wiring: the head follows every section change, in the shell and precached', () => {
  const main = read('js/main.js');
  assert.match(main, /settingsHead\(\)\.show\(settingsListView \? null : settingsPane\(settingsTab\)/);
  assert.match(read('index.html'), /id="settings-pane-title"[\s\S]{0,120}id="settings-toc"/);
  const sw = read('sw.js');
  assert.ok(sw.includes("'/static/js/settings-head.js', "));
  assert.ok(sw.includes("'/static/js/settings-head.js': '1'"));
});

test('themes: the opt-in set has its own radio group behind More themes', () => {
  const html = read('index.html');
  assert.match(html, /<details class="set-more theme-more" id="theme-more" hidden>[\s\S]*?id="theme-grid-more" role="radiogroup"[\s\S]*?<\/details>/);
  const js = read('js/theme.js');
  assert.match(js, /if \(has && g === moreGrid\) document\.getElementById\('theme-more'\)\.open = true;/);
});

test('app.css: from 900px the chat and the message box share one centred column', () => {
  assert.match(read('app.css'), /@media \(min-width: 900px\) \{\n  \.messages, \.composer \{ padding-inline: max\(16px, \(100% - 864px\) \/ 2\); \}/);
});

test('the empty chat screen offers the visible bots, or New chat for the chosen one', () => {
  const main = read('js/main.js');
  const fn = main.slice(main.indexOf('function homeParts()'), main.indexOf('function homeParts()') + 1600);
  assert.match(fn, /const bots = visibleBots\(\);/);                           // the same list the bar shows, so locked bots stay out
  assert.match(fn, /onclick: \(\) => newChat\(\)/);
  assert.match(fn, /onclick: \(\) => selectBot\(b\.id\)/);
  assert.match(fn, /if \(homeLoading === picked\.id\) return face;/);          // no "New chat" before its chats are known
  // Its pictures wear .bot-avatar, the class No-Image Mode and "names instead of pictures" hide.
  assert.deepEqual([...fn.matchAll(/avatarNode\(\w+, '([^']+)'\)/g)].map((m) => m[1]), ['bot-avatar', 'bot-avatar']);
  assert.match(main, /syncAppBadge\(\);\n  refreshHome\(\);/);             // follows every repaint of the bar
});
