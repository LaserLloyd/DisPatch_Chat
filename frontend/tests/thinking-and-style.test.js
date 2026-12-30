// A model's reasoning in its box above the reply, the setting for it, and a bot's own text style.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { domSkip } from './_require-dom.js';
import { loadMarkdown } from './helpers/kit.js';

const skip = domSkip();
const MAIN = readFileSync(new URL('../static/js/main.js', import.meta.url), 'utf8');

const MODULE = '../static/js/markdown.js';

async function page() {
  const { JSDOM } = await import('jsdom');
  const win = new JSDOM('<!doctype html><html lang="en"><body><div id="b"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true }).window;
  Object.assign(globalThis, { window: win, document: win.document });
  Object.defineProperty(globalThis, 'localStorage', { value: win.localStorage, configurable: true });
  loadMarkdown(win);
  return { doc: win.document, store: win.localStorage, md: await import(MODULE), close: () => win.close() };
}

test('a stored reply: closed with its stat, open, or no box at all', { skip }, async () => {
  const { store, md, close } = await page();
  const thought = { text: 'I **add**.', seconds: 12, tokens: 812 };
  const box = md.thinkingEl(thought);
  assert.equal(box.open, false);
  assert.match(box.querySelector('summary').textContent, /12/);
  assert.match(box.querySelector('summary').textContent, /812/);
  assert.equal(md.thinkingEl(thought, { only: true }).open, true, 'without an answer it opens by itself');
  md.setThinkingPref('open');
  assert.equal(md.thinkingEl(thought).open, true);
  md.setThinkingPref('hidden');
  assert.equal(md.thinkingEl(thought), null);
  md.setThinkingPref('closed');
  assert.equal(store.getItem(md.THINKING_KEY), null, 'the default leaves nothing behind');
  assert.equal(md.thinkingEl(undefined), null);
  close();
});

test('while it arrives: the box before the first word, done with it, failed when the turn is', { skip }, async () => {
  const { doc, md, close } = await page();
  const el = doc.createElement('div');
  doc.getElementById('b').append(el);
  const s = md.markdownStream(el);
  assert.equal(s.set('', { thinking: 'Let me', live: true }), true);
  const box = doc.querySelector('.ui-think');
  assert.equal(box.nextSibling, el, 'above the text');
  assert.equal(box.dataset.uiState, 'live');
  s.set('It is 4.', { thinking: 'Let me see.', live: false });
  assert.equal(box.dataset.uiState, 'done');
  assert.equal(el.textContent.trim(), 'It is 4.');
  assert.equal(doc.querySelectorAll('.ui-think').length, 1);
  s.set('', { thinking: 'Let me see.', live: true, ended: 'failed' });
  assert.equal(box.dataset.uiState, 'failed');
  s.end();
  close();
});

test('standard is what it was, role play and own rules are the kit\'s', { skip }, async () => {
  const { doc, md, close } = await page();
  const draw = (text, opts) => { const d = doc.createElement('div'); d.innerHTML = md.renderMarkdown(text, opts); return d.firstElementChild; };
  const text = '*waves* "Hello there."';
  assert.equal(draw(text).outerHTML, draw(text, { style: 'standard' }).outerHTML);
  assert.equal(draw(text).dataset.uiMode, 'standard');
  const rp = draw(text, { style: 'roleplay' });
  assert.equal(rp.dataset.uiMode, 'roleplay');
  assert.ok(rp.querySelector('.ui-md-action') && rp.querySelector('.ui-md-speech'));
  const own = draw('A ||plan|| here', { style: { extends: null, rules: [{ name: 'plan', open: '||', close: '||', style: 'accent', hide: true }] } });
  assert.equal(own.textContent.trim(), 'A plan here');
  close();
});

test('the kit says what is wrong with a rule set', { skip }, async () => {
  const { close } = await page();
  const { readRules } = await import('../static/js/text-style.js');
  assert.ok(readRules('{"rules": [').error);
  assert.ok(readRules('7').error);
  const bad = readRules('{"rules":[{"name":"plan","pattern":"(","style":"accent"}]}');
  assert.equal(bad.error, undefined);
  assert.match(bad.problems.join(), /plan/);
  assert.deepEqual(readRules('[]').problems, []);
  close();
});

test('a chat opened in the middle of a reply puts the two halves together', () => {
  const src = MAIN.match(/function catchUp\([\s\S]*?\n\}/)[0];
  const catchUp = new Function(`${src}; return catchUp;`)();
  assert.equal(catchUp('One two', 'two three'), 'One two three');
  assert.equal(catchUp('One two', ''), 'One two');
  assert.equal(catchUp('One', ' two'), 'One two');
  assert.equal(catchUp('One two three', 'two three'), 'One two three');
});
