// System threads in the chat list.
//
// A system thread is a thread made by a program. Its rules:
//   - its kind (not its id) marks it as a system thread;
//   - it sorts last (pinned threads still come first);
//   - its row shows a fixed neutral icon, not the character's avatar;
//   - its unread does not light the character's dot unless attention is set.
//
// The sort and kind helpers are the pure functions in js/thread-sections.js;
// the dot and avatar rules live in main.js and are pinned by reading it (the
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

const { isSystemThread, isSystemId, compareThreads } = await import('../static/js/thread-sections.js?v=3');

const th = (id, updated_at, is_pinned = false, kind = 'chat') => ({ id, updated_at, is_pinned, kind });

// ===================== isSystemThread / isSystemId =====================

test('a system thread is recognised by its kind', () => {
  assert.equal(isSystemThread({ id: 's1', kind: 'system' }), true);
  assert.equal(isSystemThread({ id: 'c1', kind: 'chat' }), false);
  assert.equal(isSystemThread({ id: 'c1' }), false);
  assert.equal(isSystemThread(null), false);
  assert.equal(isSystemThread(undefined), false);
  assert.equal(isSystemThread(''), false);
});

test('a thread with a system-looking id is still a chat when its kind says chat', () => {
  assert.equal(isSystemThread({ id: 'system-main-2026-11-23', kind: 'chat' }), false);
  assert.equal(isSystemThread({ id: 'system-main' }), false);
});

test('isSystemId looks a thread id up in a kind map', () => {
  assert.equal(isSystemId('s1', { s1: 'system' }), true);
  assert.equal(isSystemId('c1', { c1: 'chat' }), false);
  assert.equal(isSystemId('missing', { s1: 'system' }), false);
  assert.equal(isSystemId('s1', null), false);
  assert.equal(isSystemId('', {}), false);
});

// ===================== the order of the list =====================

test('the system thread sorts last, even when it is the newest', () => {
  const list = [
    th('system-a', '2026-11-29T23:00:00Z', false, 'system'),
    th('daily-a', '2026-11-29T09:00:00Z'),
  ];
  list.sort(compareThreads);
  assert.deepEqual(list.map((x) => x.id), ['daily-a', 'system-a']);
});

test('a pinned thread still comes first, and the system thread stays last', () => {
  const list = [
    th('system-a', '2026-11-29T23:00:00Z', false, 'system'),
    th('pinned-one', '2020-01-01T00:00:00Z', true),
    th('daily-a', '2026-11-29T09:00:00Z'),
  ];
  list.sort(compareThreads);
  assert.deepEqual(list.map((x) => x.id),
    ['pinned-one', 'daily-a', 'system-a']);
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

test("a system thread's unread does not light the character's dot", () => {
  assert.match(MAIN, /if \(isSystemId\(tid, state\.threadKind\) && !state\.attention\[tid\]\) continue;/);
});

test("a system thread's row shows the neutral icon instead of the avatar", () => {
  assert.match(MAIN, /thread-avatar thread-avatar--system/);
  assert.match(MAIN, /railIcon\(RAIL_ICONS\.gear\)/);
});

test("the chat header uses the thread's kind to pick the system icon", () => {
  assert.match(MAIN, /key === 'ch-avatar' && isSystemThread\(thread\)/);
});

test('the old fixed preview special case is gone', () => {
  assert.doesNotMatch(MAIN, /threads\.system_preview/);
  assert.match(MAIN, /const preview = thinking \? t\('threads\.preview_thinking'\)/);
});

test('the old fixed preview key is gone from every locale', () => {
  for (const loc of ['en', 'de', 'es', 'fr', 'ja', 'pt', 'zh', 'ar']) {
    const raw = readFileSync(join(STATIC, 'locales', `${loc}.json`), 'utf8');
    assert.doesNotMatch(raw, /"system_preview"/, loc);
  }
});
