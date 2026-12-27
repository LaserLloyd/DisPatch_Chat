// The reply's waiting line (js/turn-wait.js on ThemeForge's waits part): one set() per phase,
// the app's own words, a clock only from a start this page saw, nothing left running after.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTurnLine, turnWaitState } from '../static/js/turn-wait.js';
import { dom, setupDom, STATIC } from './helpers/app-test-env.js';
import { loadWaits } from './helpers/kit.js';

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function setup({ kit = true } = {}) {
  const { win } = setupDom('<!doctype html><html lang="en"><body><div class="turn-phase"></div><div class="turn-phase" id="b"></div></body></html>', 'http://127.0.0.1:8765/');
  if (kit) loadWaits(win);
  const line = win.document.querySelector('.turn-phase');
  const text = () => (line.querySelector('.ui-wait__text') || line).textContent;
  const time = () => (line.querySelector('.ui-wait__time') || {}).textContent || '';
  return { win, line, text, time, turn: createTurnLine() };
}

test('each phase the server names has a picture; anything else is plain work', () => {
  assert.equal(turnWaitState('loading_model'), 'model');
  assert.equal(turnWaitState('starting_model'), 'model');
  assert.equal(turnWaitState('waiting_model'), 'thinking');
  assert.equal(turnWaitState('streaming'), 'drafting');
  assert.equal(turnWaitState('tool:brave_search'), 'tool');
  for (const p of ['preparing_context', 'finishing', 'constructor', '__proto__', null, undefined, 7]) {
    assert.equal(turnWaitState(p), 'working', String(p));
  }
});

test('the words show at once, a new phase is one change, the same phase is none', { skip: dom.skip }, async () => {
  const { win, line, text, turn } = setup();
  turn.show(line, { phase: null, text: 'Working…', since: Date.now() });
  assert.equal(text(), 'Working…', 'at once, not after a quiet second');
  assert.equal(line.querySelector('.ui-wait__text').getAttribute('role'), 'status');
  turn.drop();
  const since = Date.now();
  turn.show(line, { phase: 'loading_model', text: 'Loading model…', since });
  const status = line.querySelector('[role="status"]');
  let spoken = 0;
  new win.MutationObserver((l) => { spoken += l.length; }).observe(status, { childList: true, characterData: true, subtree: true });
  turn.show(line, { phase: 'loading_model', text: 'Loading model…', since });
  await wait(1100);
  assert.equal(spoken, 0, 'not said again, not once a second');
  turn.show(line, { phase: 'streaming', text: 'Writing…', since });
  await wait();
  assert.equal(spoken > 0, true);
  assert.equal(line.querySelectorAll('.ui-wait').length, 1);
  assert.equal(line.querySelector('[data-ui-mark]').dataset.uiMark, 'drafting');
  turn.drop();
});

test('the clock goes on from the start this page saw; a page that did not see it shows none', { skip: dom.skip }, () => {
  const { line, time, turn } = setup();
  turn.show(line, { phase: null, text: 'Working…', since: Date.now() - 65_000 });
  assert.equal(time(), '1:05');
  // The line moves from the dots to the streaming reply: the same count.
  const other = line.ownerDocument.getElementById('b');
  turn.show(other, { phase: 'streaming', text: 'Writing…', since: Date.now() - 66_000 });
  assert.equal(other.querySelector('.ui-wait__time').textContent, '1:06');
  assert.equal(line.querySelector('.ui-wait'), null, 'the first one is gone');
  turn.drop();
  turn.show(line, { phase: null, text: 'Working…', since: undefined });
  const real = Date.now;
  try {
    Date.now = () => real() + 120_000;
    turn.show(line, { phase: 'waiting_model', text: 'Waiting for the model…', since: undefined });
    assert.equal(time(), '', 'no number that would start at zero');
  } finally { Date.now = real; }
  assert.equal(line.querySelector('.ui-wait__acts').hidden, true, 'no Retry or Cancel: Stop and Retry are the chat\'s own');
  turn.drop();
});

test('no "taking longer" words however long it takes; drop() leaves nothing behind', { skip: dom.skip }, () => {
  const { line, text, turn } = setup();
  turn.show(line, { phase: 'loading_model', text: 'Loading model…', since: Date.now() - 600_000 });
  assert.equal(text(), 'Loading model…');
  turn.drop();
  assert.equal(line.querySelector('.ui-wait'), null);
  assert.equal(line.hasAttribute('aria-busy'), false);
  assert.doesNotThrow(() => turn.drop());
});

test('without the part the words are still written, and nothing throws', { skip: dom.skip }, () => {
  const { line, turn } = setup({ kit: false });
  turn.show(line, { phase: 'finishing', text: 'Finishing up…', since: Date.now() });
  assert.equal(line.textContent, 'Finishing up…');
  assert.doesNotThrow(() => turn.drop());
});

test('main.js: the line is dropped with the turn and on a lock; the composer does not depend on it', () => {
  const main = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
  const fn = (name) => new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n\\}\\n`).exec(main)[0];
  assert.match(fn('paintTurnPhase'), /if \(!text \|\| !host\) \{ turnLine\.drop\(\);/);
  assert.match(fn('closeAllOverlays'), /turnLine\.drop\(\);/);
  assert.doesNotMatch(fn('reflectStopButton') + fn('updateSendEnabled'), /turnLine|UIComponents/);
  assert.match(main, /if \(on\) \{ noteTurnStart\(data\.thread_id, data\.turn_ms\); state\.turnSince\[data\.thread_id\] \|\|= Date\.now\(\); \}\s+else delete state\.turnSince\[data\.thread_id\];/);
  for (const f of ['parts/ui-waits.js', 'parts/ui-waits.css']) {
    assert.ok(readFileSync(join(STATIC, 'index.html'), 'utf8').includes(`/static/ui-theme/${f}"`), f);
    assert.ok(readFileSync(join(STATIC, 'sw.js'), 'utf8').includes(`'/static/ui-theme/${f}'`), f);
  }
});

test('the server\'s word on how long a turn has run sets the start, and small differences do not move it', () => {
  const main = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
  const src = /function noteTurnStart\([\s\S]*?\n\}/.exec(main)[0];
  const state = { turnSince: {} };
  const note = new Function('state', 'Date', `${src}; return noteTurnStart;`)(state, { now: () => 100000 });
  note('a', undefined);
  assert.deepEqual(state.turnSince, {}, 'an older server says nothing');
  note('a', 30000);
  assert.equal(state.turnSince.a, 70000);
  note('a', 30500);
  assert.equal(state.turnSince.a, 70000, 'the line is not started again for the way a message took');
  note('a', 0);
  assert.equal(state.turnSince.a, 100000, 'a new turn');
  assert.match(main, /if \(th\.status === 'thinking'\) \{ state\.thinking\[th\.id\] = true; noteTurnStart\(th\.id, th\.turn_ms\); \}/);
  assert.match(main, /if \(on\) \{ noteTurnStart\(data\.thread_id, data\.turn_ms\);/);
});
