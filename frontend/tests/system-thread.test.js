// The weekly System thread in the chat list.
//
// The machine's one thread of the week is the most frequently updated thread
// there is, so without rules of its own it takes the top of the rail and
// puts a watch line under the title on the home screen — the noise this
// thread was made to move out of the way. These are the rules:
//
//   - it sorts LAST (pinned threads still come first);
//   - its row shows a fixed line, not the last message;
//   - its unread does not light the character's dot.
//
// The sort and the id test are the pure functions in js/thread-sections.js;
// the dot and the preview live in main.js and are pinned by reading it (the
// house way to pin a rule that lives in the shell).
//
// Run: node --test frontend/tests/system-thread.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');

const { isSystemThread, compareThreads } = await import('../static/js/thread-sections.js?v=3');

const SYSTEM = 'system-main-2026-11-23';
const DAILY = 'daily-main-2026-11-29';

const th = (id, updated_at, is_pinned = false) => ({ id, updated_at, is_pinned });

// ===================== isSystemThread =====================

test('the weekly System thread is recognised by its id', () => {
  assert.equal(isSystemThread(SYSTEM), true);
  assert.equal(isSystemThread('system-AI_Sage-2026-11-23'), true);
});

test('an ordinary chat is not a System thread', () => {
  assert.equal(isSystemThread(DAILY), false);
  assert.equal(isSystemThread('system-main'), false);       // no monday
  assert.equal(isSystemThread('system-main-not-a-date'), false);
  assert.equal(isSystemThread(''), false);
  assert.equal(isSystemThread(null), false);
  assert.equal(isSystemThread(undefined), false);
});

// ===================== the order of the list =====================

test('the System thread sorts last, even when it is the newest', () => {
  const list = [
    th(SYSTEM, '2026-11-29T23:00:00Z'),          // the newest thread there is
    th('daily-main-2026-11-29', '2026-11-29T09:00:00Z'),
  ];
  list.sort(compareThreads);
  assert.equal(list[0].id, 'daily-main-2026-11-29');
  assert.equal(list[1].id, SYSTEM);
});

test('a pinned thread still comes first, and the System thread stays last', () => {
  const list = [
    th(SYSTEM, '2026-11-29T23:00:00Z'),
    th('pinned-one', '2020-01-01T00:00:00Z', true),
    th('daily-main-2026-11-29', '2026-11-29T09:00:00Z'),
  ];
  list.sort(compareThreads);
  assert.deepEqual(list.map((x) => x.id),
    ['pinned-one', 'daily-main-2026-11-29', SYSTEM]);
});

test('the order is the server order for ordinary chats', () => {
  const list = [
    th('older', '2026-11-20T00:00:00Z'),
    th('newer', '2026-11-29T00:00:00Z'),
  ];
  list.sort(compareThreads);
  assert.deepEqual(list.map((x) => x.id), ['newer', 'older']);
});

// ===================== the shell rules =====================

const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');

test("the System thread's unread does not light the character's dot", () => {
  assert.match(MAIN, /if \(isSystemThread\(tid\)\) continue;/);
});

test("the System thread's row shows a fixed line, not the last message", () => {
  assert.match(MAIN, /isSystemThread\(th\.id\) \? t\('threads\.system_preview'\)/);
});

test('the fixed line exists in every locale', () => {
  for (const loc of ['en', 'de', 'es', 'fr', 'ja', 'pt', 'zh', 'ar']) {
    const raw = readFileSync(join(STATIC, 'locales', `${loc}.json`), 'utf8');
    assert.match(raw, /"system_preview"/, loc);
  }
});
