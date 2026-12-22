// PWA polish (2026-12 UI round, stage S6).
//
//   1. The home-screen icon offers two shortcuts (New chat, Search), same-origin, handled
//      at the end of boot. No share_target: a share is an OS-started navigation and the
//      session cookie is SameSite=Strict, which is never relaxed for it.
//   2. The installed app's icon shows how many chats wait (navigator.setAppBadge),
//      feature-detected, the same threads that light a bot's dot.
//   3. Coming back (a back-forward-cache restore, a woken phone, a returning network)
//      reconnects the socket at once (ChatSocket.wake).
//   4. After the hidden-tab reload onto a new version, one "DisPatch was updated." note.
//
// Run: node --test frontend/tests/pwa-polish.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const MAIN = read('js/main.js');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];

function fnIn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is defined`);
  const open = src.indexOf(') {', start) + 2;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced ${name}`);
}

test('the manifest has New chat and Search shortcuts on this origin, and no share target', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.ok(Array.isArray(m.shortcuts) && m.shortcuts.length === 2, 'two shortcuts');
  const urls = m.shortcuts.map((s) => s.url);
  assert.deepEqual(urls, ['/?shortcut=new', '/?shortcut=search']);
  for (const s of m.shortcuts) {
    assert.ok(s.url.startsWith('/') && !s.url.startsWith('//'), 'same-origin path');
    assert.ok(s.name && s.short_name);
  }
  assert.equal(m.share_target, undefined, 'no share target (SameSite=Strict is never relaxed for it)');
  assert.match(MAIN, /const shortcut = POPOUT_PARAMS\.get\('shortcut'\);/);
  assert.match(MAIN, /if \(shortcut === 'new'\) void newChatFromTab\(\);\s*else if \(shortcut === 'search'\) openSearch\(\);/);
});

test('the app badge counts the chats that light a dot, and clears at zero', async () => {
  const src = `const POPOUT = false; const privacyEnabled = () => false;\n${fnIn(MAIN, 'unreadBadgeCount')}\nlet appBadgeShown = -1;\n${fnIn(MAIN, 'syncAppBadge')}\nreturn { syncAppBadge };`;
  const calls = [];
  const navigator = {
    setAppBadge: (n) => { calls.push(['set', n]); return Promise.resolve(); },
    clearAppBadge: () => { calls.push(['clear']); return Promise.resolve(); },
  };
  const state = { started: true, unread: { a: 'x', b: 'x', sys: 'x', old: 'stale' }, threadKind: { sys: 'system' }, attention: {} };
  const isFreshUnread = (since) => since !== 'stale';
  const isSystemId = (tid, kinds) => kinds[tid] === 'system';
  const { syncAppBadge } = new Function('navigator', 'state', 'isFreshUnread', 'isSystemId', src)(navigator, state, isFreshUnread, isSystemId);
  syncAppBadge();
  syncAppBadge();                         // unchanged: no second call
  state.attention.sys = 'x';              // a person is needed in the system thread
  syncAppBadge();
  state.unread = {};
  syncAppBadge();
  assert.deepEqual(calls, [['set', 2], ['set', 3], ['clear']]);
  assert.match(fnIn(MAIN, 'renderSidebar'), /syncAppBadge\(\);/);
  assert.match(fnIn(MAIN, 'syncAppBadge'), /if \(typeof navigator\.setAppBadge !== 'function'\) return;/);
  assert.match(fnIn(MAIN, 'syncAppBadge'), /state\.started && !POPOUT && !privacyEnabled\(\) \? unreadBadgeCount\(\) : 0/);
  assert.match(MAIN, /appBadgeShown = -1; syncAppBadge\(\);/, 'a lock or profile switch clears the icon');
  assert.match(MAIN, /POPOUT_PARAMS\.delete\('shortcut'\);/, 'a shortcut runs once per launch');
});

test('ChatSocket.wake reconnects at once when closed, replaces a silent socket, leaves a live one', async () => {
  const sockets = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 0; this.listeners = {}; sockets.push(this); }
    addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
    close() { this.readyState = 3; for (const f of this.listeners.close || []) f({ code: 1006 }); }
    send() {}
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSED = 3;
  globalThis.WebSocket = FakeWS;
  globalThis.location = { protocol: 'http:', host: 'example.test' };
  const { ChatSocket } = await import(pathToFileURL(join(STATIC, 'js', 'ws.js')).href);
  const ws = new ChatSocket({ onMessage() {}, onStatus() {} });
  ws.connect();
  assert.equal(sockets.length, 1);
  sockets[0].readyState = 1; ws.lastAlive = Date.now();
  ws.wake();
  assert.equal(sockets.length, 1, 'a live socket is left alone');
  const sent = [];
  sockets[0].send = (m) => sent.push(m);
  ws.lastAlive = Date.now() - 10 * 60 * 1000;
  ws.wake();                              // quiet for ten minutes: asked first
  assert.deepEqual(sent, ['{"type":"ping"}']);
  assert.equal(sockets[0].readyState, 1, 'not replaced before it had a chance to answer');
  await new Promise((r) => setTimeout(r, 4100));
  assert.equal(sockets[0].readyState, 3, 'no answer: replaced');
  clearTimeout(ws.reconnectTimer); ws.reconnectTimer = null;
  ws.wake();                              // closed: reconnect now, not after the backoff
  assert.equal(sockets.length, 2);
  ws.wake();                              // still connecting: no second socket
  assert.equal(sockets.length, 2);
  ws.stop();
  clearTimeout(ws.reconnectTimer);
  ws.wake();
  assert.equal(sockets.length, 2, 'a stopped (locked) socket stays stopped');
  assert.match(fnIn(MAIN, 'wireWake'), /window\.addEventListener\('pageshow', \(e\) => \{ if \(e\.persisted\) wake\(\); \}\);/);
});

test('after the hidden reload onto a new version the app says so once', () => {
  assert.match(fnIn(MAIN, 'watchForUpdate'), /sessionStorage\.setItem\('dispatch-updated', '1'\)/);
  const note = fnIn(MAIN, 'noteIfUpdated');
  assert.match(note, /sessionStorage\.removeItem\('dispatch-updated'\)/);
  // toast() announces it (and #toast is role=status): a second announce read it out twice (code review L6)
  assert.match(note, /toast\(t\('toast\.updated'\)\);/);
  assert.doesNotMatch(note, /announce\(/);
  for (const lang of LOCALES) {
    const d = JSON.parse(read(`locales/${lang}.json`));
    assert.ok(d.toast.updated, `${lang} toast.updated`);
  }
});
