// System notices in the chat list.
//
// A thread is placed in the System notices section when its kind is "system",
// it is not pinned, and it carries no attention_since. Pinned or attention-
// bearing system threads follow the normal Today/Older rules, and chat threads
// are unchanged. The section is collapsed by default and remembered per
// profile.
//
// Run: node --test frontend/tests/system-notices.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');

const {
  bucketThreads, filterSignature, visibleOrder, compareThreads,
  isSystemThread, isSystemId,
} = await import('../static/js/thread-sections.js?v=3');

// 2026-09-15T12:00:00Z — safely mid-day UTC.
const NOW = Date.parse('2026-09-15T12:00:00Z');
const T_TODAY = '2026-09-15T10:00:00Z';
const T_OLD = '2026-09-10T12:00:00Z';

function mk(id, updated_at, opts = {}) {
  return { id, updated_at, is_pinned: false, kind: 'chat', attention_since: null, ...opts };
}

// ===================== bucketing =====================

test('bucketThreads: a system thread goes to System notices', () => {
  const b = bucketThreads([mk('sys', T_OLD, { kind: 'system' })], NOW, 0);
  assert.deepEqual(b.map((s) => s.name), ['today', 'system', 'older']);
  assert.deepEqual(b[1].items.map((t) => t.id), ['sys']);
  assert.equal(b[0].items.length, 0);
  assert.equal(b[2].items.length, 0);
});

test('bucketThreads: a pinned system thread goes to Today', () => {
  const b = bucketThreads([mk('sys', T_OLD, { kind: 'system', is_pinned: true })], NOW, 0);
  assert.deepEqual(b[0].items.map((t) => t.id), ['sys']);
  assert.equal(b[1].items.length, 0);
});

test('bucketThreads: a system thread with attention goes to Today even when old', () => {
  const b = bucketThreads(
    [mk('sys', T_OLD, { kind: 'system', attention_since: '2026-09-10T11:00:00Z' })],
    NOW, 0,
  );
  assert.deepEqual(b[0].items.map((t) => t.id), ['sys']);
  assert.equal(b[1].items.length, 0);
});

test('bucketThreads: ordinary chat threads keep their Today/Older rules', () => {
  const b = bucketThreads([
    mk('chat-today', T_TODAY),
    mk('chat-old', T_OLD),
    mk('chat-attention', T_OLD, { attention_since: '2026-09-10T11:00:00Z' }),
  ], NOW, 0);
  assert.deepEqual(b[0].items.map((t) => t.id), ['chat-today', 'chat-attention']);
  assert.deepEqual(b[1].items, []);
  assert.deepEqual(b[2].items.map((t) => t.id), ['chat-old']);
});

test('bucketThreads: missing kind is treated as an ordinary chat', () => {
  const noKind = { id: 'no-kind', updated_at: T_OLD, is_pinned: false };
  const b = bucketThreads([noKind], NOW, 0);
  assert.deepEqual(b[1].items, []);
  assert.deepEqual(b[2].items.map((t) => t.id), ['no-kind']);
});

test('bucketThreads: section order is today, system, older', () => {
  const b = bucketThreads([
    mk('chat-old', T_OLD),
    mk('sys', T_OLD, { kind: 'system' }),
    mk('chat-today', T_TODAY),
  ], NOW, 0);
  assert.deepEqual(b.map((s) => s.name), ['today', 'system', 'older']);
  assert.deepEqual(b[0].items.map((t) => t.id), ['chat-today']);
  assert.deepEqual(b[1].items.map((t) => t.id), ['sys']);
  assert.deepEqual(b[2].items.map((t) => t.id), ['chat-old']);
});

// ===================== visibleOrder =====================

test('visibleOrder: collapsed System notices skips system rows', () => {
  const sections = bucketThreads([
    mk('chat-today', T_TODAY),
    mk('sys-1', T_OLD, { kind: 'system' }),
    mk('sys-2', T_OLD, { kind: 'system' }),
    mk('chat-old', T_OLD),
  ], NOW, 0);
  assert.deepEqual(visibleOrder(sections, false), ['chat-today', 'chat-old']);
});

test('visibleOrder: open System notices includes system rows in DOM order', () => {
  const sections = bucketThreads([
    mk('chat-today', T_TODAY),
    mk('sys-1', T_OLD, { kind: 'system' }),
    mk('sys-2', T_OLD, { kind: 'system' }),
    mk('chat-old', T_OLD),
  ], NOW, 0);
  assert.deepEqual(visibleOrder(sections, true),
    ['chat-today', 'sys-1', 'sys-2', 'chat-old']);
});

// ===================== filterSignature =====================

test('filterSignature changes when a thread kind changes', () => {
  const chat = [mk('a', T_OLD, { kind: 'chat' })];
  const sys = [mk('a', T_OLD, { kind: 'system' })];
  assert.notEqual(filterSignature(chat, NOW, 0), filterSignature(sys, NOW, 0));
});

test('filterSignature changes when attention is set or cleared', () => {
  const plain = [mk('a', T_OLD, { kind: 'system', attention_since: null })];
  const attended = [mk('a', T_OLD, { kind: 'system', attention_since: '2026-09-10T11:00:00Z' })];
  assert.notEqual(filterSignature(plain, NOW, 0), filterSignature(attended, NOW, 0));
});

// ===================== compareThreads / kind helpers =====================

test('compareThreads sorts system threads last, using the kind', () => {
  const list = [
    mk('sys', '2026-09-15T11:00:00Z', { kind: 'system' }),
    mk('chat', '2026-09-10T11:00:00Z', { kind: 'chat' }),
  ];
  list.sort(compareThreads);
  assert.deepEqual(list.map((t) => t.id), ['chat', 'sys']);
});

test('isSystemThread and isSystemId use kind, never an id pattern', () => {
  assert.equal(isSystemThread({ id: 'system-x-2026-01-01', kind: 'chat' }), false);
  assert.equal(isSystemThread({ id: 'plain', kind: 'system' }), true);
  assert.equal(isSystemId('plain', { plain: 'system' }), true);
  assert.equal(isSystemId('system-x-2026-01-01', { 'system-x-2026-01-01': 'chat' }), false);
});

// ===================== shell source rules =====================

const SECTIONS_SRC = readFileSync(join(STATIC, 'js', 'thread-sections.js'), 'utf8');
const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');

test('the System notices header is a button with aria-expanded', () => {
  assert.match(SECTIONS_SRC, /createElement\('button'\)/);
  assert.match(SECTIONS_SRC, /btn\.type = 'button'/);
  assert.match(SECTIONS_SRC, /setAttribute\('aria-expanded'/);
  assert.match(SECTIONS_SRC, /thread-section-head--system/);
  assert.match(SECTIONS_SRC, /data-section', 'system'/);
});

test('the system open state is stored under the profile-scoped key prefix', () => {
  assert.match(MAIN, /dp-sysnotices-open:/);
  assert.match(MAIN, /localStorage\.getItem\(systemNoticesKey\(\)\)/);
  assert.match(MAIN, /localStorage\.setItem\(systemNoticesKey\(\), open \? '1' : '0'\)/);
});

test('oldestUnreadByBot skips system threads without attention', () => {
  const start = MAIN.indexOf('function oldestUnreadByBot()');
  assert.ok(start >= 0, 'oldestUnreadByBot not found');
  const end = MAIN.indexOf('\n}', start);
  const body = MAIN.slice(start, end);
  assert.match(body, /isSystemId\(tid, state\.threadKind\) && !state\.attention\[tid\]/);
});

test('markThreadRead clears attention and re-renders', () => {
  const start = MAIN.indexOf('function markThreadRead(id)');
  assert.ok(start >= 0, 'markThreadRead not found');
  const end = MAIN.indexOf('\n}', start);
  const body = MAIN.slice(start, end);
  assert.match(body, /delete state\.attention\[id\]/);
  assert.match(body, /renderThreads\(\)/);
});

test('threads not loaded keep kind and attention from the unread endpoint', () => {
  const start = MAIN.indexOf('async function refreshUnread()');
  assert.ok(start >= 0, 'refreshUnread not found');
  const end = MAIN.indexOf('\n}', start);
  const body = MAIN.slice(start, end);
  assert.match(body, /state\.threadKind\[u\.thread_id\] = u\.kind \|\| 'chat'/);
  assert.match(body, /state\.attention\[u\.thread_id\] = u\.attention_since \|\| null/);
});

test('the collapsed section rows are not rendered', () => {
  assert.match(MAIN, /if \(sysOpen\) \{\s*for \(const th of section\.items\) wrap\.append\(threadRowEl\(th, bot\)\);/);
  assert.match(MAIN, /state\._renderedIds = visibleOrder\(sections, sysOpen\)/);
});

// ===================== Follow-up cases =====================

test('a held or locked session forgets the System notices open state', () => {
  const src = readFileSync(join(HERE, '..', 'static', 'js', 'main.js'), 'utf8');
  const body = /function forgetHeldTraces\(\) \{[\s\S]*?\n\}/.exec(src)[0];
  assert.match(body, /k\.startsWith\('dp-sysnotices-open:'\)/);
});

test('the System notices chevron is mirrored in right-to-left layouts', () => {
  const css = readFileSync(join(HERE, '..', 'static', 'app.css'), 'utf8');
  assert.match(css, /\[dir="rtl"\] \.thread-section-head--system\[aria-expanded="false"\] \.thread-section-head__chevron\s*\{\s*transform: scaleX\(-1\);?\s*\}/);
});
