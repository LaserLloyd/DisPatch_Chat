// The reply's status and the composer's one slot (2026-12 UI round, stage S2).
//
//   1. While the bot works, a line in words sits beside its dots: the server's named
//      phase, or "Working…" when it names none. The composer foot no longer repeats
//      "Waiting for response…" (it keeps the offline note).
//   2. Stop and Send share one slot: with an empty field Stop stands where Send was;
//      a typed follow-up brings Send back beside it (sends queue while a reply runs).
//   3. A reply the user stopped says "Reply stopped." where it was.
//   4. On a touch-only device Enter is a new line and Send sends; enterkeyhint says so.
//
// The geometry and behaviour are driven in a browser by tests/e2e/ui_fit.py
// --only composer,enter; this file pins the rules in the source.
//
// Run: node --test frontend/tests/composer-slot.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const MAIN = read('js/main.js');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];

/** The source of one top-level function of main.js. */
function fn(name) {
  const start = MAIN.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `main.js defines ${name}()`);
  let depth = 0;
  for (let i = MAIN.indexOf('{', start); i < MAIN.length; i++) {
    if (MAIN[i] === '{') depth++;
    else if (MAIN[i] === '}' && --depth === 0) return MAIN.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

test('the working bot always has a status line in words', () => {
  assert.match(fn('paintTurnPhase'),
    /turnPhaseText\(phase\) \|\| \(box\.querySelector\('\.typing-col'\) \? t\('turn\.phase_generic'\) : ''\)/);
});

test('the composer foot keeps only the offline note', () => {
  const f = fn('reflectComposerState');
  assert.match(f, /dom\['waiting'\]\.hidden = !offline;/);
  assert.doesNotMatch(f, /composer\.waiting/);
});

test('Stop and Send share one slot', () => {
  const slot = fn('reflectSendSlot');
  assert.match(slot, /const hide = canStopReply\(\) && !hasContent;/);
  assert.match(slot, /dom\['send'\]\.classList\.toggle\('hidden', hide\)/);
  assert.match(fn('reflectStopButton'), /reflectSendSlot\(\);/);
  assert.match(fn('updateSendEnabled'), /reflectSendSlot\(\);/);
});

test('a stopped reply says so, in every locale', () => {
  // Nothing kept: a line where the reply was. Text kept: the server marks the row `stopped`.
  assert.match(MAIN, /const stoppedByUser = !fullMsg && stopRequestedThread === data\.thread_id;/);
  assert.match(MAIN, /if \(stoppedByUser\) noteReplyStopped\(data\.thread_id\);/);
  assert.match(MAIN, /if \(meta\.stopped\) timeLine\.append\(el\('span', \{ class: 'msg-stopped', text: ` · \$\{t\('turn\.stopped'\)\}` \}\)\);/);
  // only when no row came back after the Stop (code review L1: a finished reply, or the kept part with its own stamp)
  assert.match(MAIN, /if \(!on && stopRequestedThread === data\.thread_id\s*&& \(state\.messages\[state\.messages\.length - 1\]\?\.id \?\? null\) === stopRequestedLastId\) noteReplyStopped\(data\.thread_id\);/);
  assert.match(MAIN, /stopRequestedThread = tid;\s*stopRequestedLastId = state\.messages\[state\.messages\.length - 1\]\?\.id \?\? null;/);
  assert.match(fn('noteReplyStopped'), /t\('turn\.stopped'\)/);
  for (const l of LOCALES) {
    const d = JSON.parse(read(`locales/${l}.json`));
    assert.equal(typeof d.turn.stopped, 'string', `${l}: turn.stopped`);
    if (l !== 'en') assert.notEqual(d.turn.stopped, 'Reply stopped.', `${l}: translated`);
  }
});

test('Enter is a new line on a touch-only device; Ctrl/Cmd+Enter sends there; IME Enter never sends', () => {
  assert.match(MAIN, /const touchOnly = \(\) => window\.matchMedia\('\(pointer: coarse\)'\)\.matches && !window\.matchMedia\('\(any-pointer: fine\)'\)\.matches;/);
  const key = MAIN.slice(MAIN.indexOf("dom['input'].addEventListener('keydown'"));
  const body = key.slice(0, key.indexOf('\n  });') + 6);
  assert.match(body, /if \(e\.key !== 'Enter' \|\| e\.isComposing\) return;/);
  assert.match(body, /const touch = touchOnly\(\);/);
  // the modifier branch sends on touch-only (a tablet with a keyboard and no trackpad, code review M1)
  assert.match(body, /if \(e\.ctrlKey \|\| e\.metaKey\) \{\s*e\.preventDefault\(\);\s*if \(touch\) \{ sendMessage\(\); return; \}/);
  assert.ok(body.indexOf('if (touch) return;') > body.indexOf('if (e.shiftKey) return;'),
    'touch-only returns before sendMessage()');
  assert.ok(body.lastIndexOf('if (touch) return;') < body.lastIndexOf('sendMessage();'));
  assert.match(MAIN, /dom\['input'\]\.setAttribute\('enterkeyhint', touchOnly\(\) \? 'enter' : 'send'\);/);
});

test('the newest message and the status line stay in view (keyboard opening, a new status line)', () => {
  assert.match(MAIN, /new ResizeObserver\(\(\) => \{ if \(msgAtEnd && !menuOpen\(\)\) dom\['messages'\]\.scrollTop = dom\['messages'\]\.scrollHeight; \}\)\.observe\(dom\['messages'\]\);/);
  assert.match(fn('paintTurnPhase'), /const pinned = isNearBottom\(220\);[\s\S]*if \(pinned\) scrollToBottom\(true\);/);
});
