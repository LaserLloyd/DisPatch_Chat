// Opening a chat, a reconnect under it and a reply that streams in: openThread(), handleWs() and the wake
// hook of main.js, run for real with everything around them stubbed.
//
// Run: node --test frontend/tests/open-thread.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCachePainter } from '../static/js/store.js';

const MAIN = readFileSync(new URL('../static/js/main.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = MAIN.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  return MAIN.slice(at, MAIN.indexOf('\n}\n', at) + 2);
};
const msg = (id, at, more) => ({ id, thread_id: 'a', role: 'assistant', created_at: at, ...more });

/** The named functions of main.js, in a world where every other name is a do-nothing. */
function world(names, { messages = [], active = 'a', fetch, visible = true, cached = [] } = {}) {
  const read = [];
  const drawn = [];
  const nothing = new Proxy(function none() {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : nothing), apply: () => nothing });
  const state = { messages, activeThreadId: active, activeThread: { id: active }, threads: [{ id: 'a' }, { id: 'b' }], unread: {}, attention: {},
    thinking: {}, failed: {}, scrollPositions: {}, threadBot: {}, started: true };
  const env = { state, read, drawn, nothing, Set, Map, CSS: { escape: (x) => x }, queueMicrotask,
    document: { visibilityState: visible ? 'visible' : 'hidden', listeners: [], addEventListener(type, fn) { this.listeners.push([type, fn]); } },
    window: { addEventListener() {} }, requestAnimationFrame: nothing, setTimeout: nothing, suppressScrollSave: false, sinceFetch: null, lockBusy: false,
    stopRequestedThread: null, cachedPainted: new Set(), socket: null, MESSAGE_CACHE_ROWS: 50, unreadOwed: '',
    api: { messages: fetch, markRead: async (id) => { read.push(id); } }, profileKey: () => 'p', isNearBottom: () => true, isMobile: () => false,
    dom: { messages: { scrollTop: 0, querySelector: () => null }, input: { focus() {} }, 'lock-screen': { classList: { contains: () => true } } },
    ensureLocalStore: () => ({ cacheMessages: async () => {} }), renderMessages: () => drawn.push(state.messages.map((m) => m.id)),
    messageWindow: () => ({ isWindowed: () => false, resync() {} }), appendMessageToView: (m) => state.messages.push(m) };
  env.cachePainter = createCachePainter({ store: { cachedMessages: async () => cached }, paint: (id) => { env.cachedPainted.add(id); drawn.push('cached'); },
    isEmpty: (id) => id === state.activeThreadId && !state.messages.length });
  env.paintCachedIfUseful = (id) => env.cachePainter.paintCached(id);
  env.markThreadFresh = (id) => env.cachePainter.markFresh(id);
  const names_ = ['markThreadRead', ...names].filter((n) => new RegExp(`^(async )?function ${n}\\(`, 'm').test(MAIN));
  const scope = new Proxy(env, { has: (o, k) => typeof k === 'string' && !names_.includes(k), get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : nothing) });
  // A plain Function body, so `with` is allowed: what main.js reads from its module comes from `env`.
  const made = new Function('env', `with (env) { ${names_.map(source).join('\n')}\nreturn { ${names_.join(', ')} }; }`)(scope);
  return Object.assign(env, made);
}

test('a failed fetch keeps the chat that is on screen, and lets a chat opened again offline show its copy', async () => {
  const down = async () => { throw new Error('offline'); };
  const here = world(['openThread', 'releaseScrollSave'], { messages: [msg('1', '1'), msg('2', '2')], fetch: down });
  await here.openThread('a', { background: true });
  assert.deepEqual(here.state.messages.map((m) => m.id), ['1', '2']);
  assert.deepEqual(here.drawn, [], 'nothing is drawn over it');
  // The chat was read before, so its copy on the disk was shut out; offline it is all there is.
  const back = world(['openThread', 'releaseScrollSave'], { messages: [msg('9', '9', { thread_id: 'b' })], active: 'b', fetch: down, cached: [msg('1', '1')] });
  back.cachePainter.markFresh('a');
  await back.openThread('a');
  assert.deepEqual([back.state.messages, back.drawn], [[], ['cached']], 'the other chat is gone, the copy is up');
});

test('a reply that streamed in before your eyes is read on the server too', () => {
  for (const visible of [true, false]) {
    const w = world(['handleWs', 'readIfSeen'], { visible });
    w.handleWs({ type: 'stream_done', thread_id: 'a', message_id: '1', message: msg('1', '1') });
    assert.deepEqual(w.read, visible ? ['a'] : [], visible ? 'seen' : 'nobody is looking');
    w.handleWs({ type: 'stream_done', thread_id: 'b', message_id: '2', message: msg('2', '2', { thread_id: 'b' }) });
    assert.equal(w.state.unread.b, '2', 'another chat stays unread');
  }
});

test('a hidden page marks nothing read until it is looked at again', async () => {
  const w = world(['openThread', 'releaseScrollSave', 'readIfSeen', 'handleWs', 'wireWake'], { visible: false, messages: [msg('1', '1')], fetch: async () => ({ messages: [msg('1', '1'), msg('2', '2')] }) });
  w.wireWake();
  const look = () => { w.document.visibilityState = 'visible'; w.document.listeners.forEach(([, fn]) => fn()); };
  await w.openThread('a', { background: true });          // the line came back while the page was in the background
  assert.deepEqual(w.read, []);
  look();
  assert.deepEqual(w.read, ['a'], 'now it is on a screen somebody sees');
  w.document.visibilityState = 'hidden';
  w.handleWs({ type: 'message', thread_id: 'a', message: msg('3', '3') });
  assert.deepEqual(w.read, ['a']);
  look();
  look();
  assert.deepEqual(w.read, ['a', 'a'], 'once for each time something came');
});

test('messages deleted elsewhere leave after a reconnect; what came meanwhile and older pages stay', async () => {
  const held = [msg('old', '1'), msg('gone', '3'), msg('kept', '4'), msg('last-gone', '9')];
  const answer = (more) => async () => ({ has_more: more, messages: [msg('first', '2'), msg('kept', '4'), msg('new', '8')] });
  const after = async (more, fetch = answer(more)) => {
    const w = world(['openThread', 'releaseScrollSave'], { messages: [...held], fetch: async () => { const r = await fetch(); w.state.messages.push(msg('live', '7')); return r; } });
    await w.openThread('a', { background: true });
    return w.state.messages.map((m) => m.id);
  };
  assert.deepEqual(await after(true), ['old', 'first', 'kept', 'live', 'new'], 'the live one is older than the newest and stays');
  assert.deepEqual(await after(false), ['first', 'kept', 'live', 'new'], 'the answer goes back to the beginning: the old one is gone as well');
  assert.deepEqual(await after(false, async () => ({ messages: [] })), ['live'], 'all of them deleted');
});
