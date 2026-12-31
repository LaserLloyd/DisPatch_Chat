// The bot's talking character in the chat (js/chat-character-gate.js, js/chat-character.js): when
// there is one, what a lock does, where it stands, what it says, and the wiring into the shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSkip } from './_require-dom.js';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8');
const MAIN = read('js/main.js');
const fnSource = (name) => new RegExp(`\\n(?:async )?function ${name}\\([\\s\\S]*?\\n\\}\\n`).exec(MAIN)[0];

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 10) => { for (let i = 0; i < n; i += 1) await tick(); };

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
};
if (jsdom) {
  // util.js builds elements with the global document.
  const w = new jsdom.JSDOM('<!doctype html><body></body>').window;
  globalThis.window ??= w; globalThis.document ??= w.document; globalThis.Node ??= w.Node;
}
const G = await import('../static/js/chat-character-gate.js?v=1');
const C = await import('../static/js/chat-character.js?v=4');

// ------------------------------------------------------------------ eligibility and the lock

const RIG = { kind: 'animal', source: 'pack', name: 'owl' };
const yes = { thread: { id: 't1' }, bot: { id: 'b', rig: RIG }, noImages: false, setting: true, signedIn: true, barred: false };

test('offered only with a chat, a character, pictures allowed, the setting on, signed in and no lock', () => {
  assert.equal(G.isOffered(yes), true);
  for (const off of [{ thread: null }, { bot: null }, { bot: { id: 'b', rig: null } }, { bot: { id: 'b' } },
    { noImages: true }, { setting: false }, { signedIn: false }, { barred: true }]) {
    assert.equal(G.isOffered({ ...yes, ...off }), false, JSON.stringify(off));
  }
});

const root = () => ({ documentElement: { getAttribute: () => null } });
function gate(over = {}) {
  mem.clear();
  const log = [];
  const inst = { open: (th, b, o) => log.push(`open ${th.id} ${o.hidden}`), close: () => log.push('close'), delta: () => log.push('delta') };
  const world = { thread: { id: 't1' }, bot: { id: 'b', rig: RIG }, nim: false };
  const g = G.createCharacterGate({
    thread: () => world.thread, bot: () => world.bot, noImages: () => world.nim, signedIn: () => true,
    room: (on) => log.push(`room ${on}`), make: async () => { log.push('make'); return inst; }, doc: root(), ...over,
  });
  return { g, log, inst, world };
}

test('the room is left at once, the drawing follows, and the same state twice does nothing', async () => {
  const { g, log } = gate();
  g.sync();
  assert.deepEqual(log, ['room true'], 'before anything is loaded');
  await settle();
  assert.deepEqual(log, ['room true', 'make', 'open t1 false']);
  g.sync(); g.sync();
  await settle();
  assert.equal(log.length, 3);
});

test('a changed character, chat or header switch draws again; the switch off keeps no room', async () => {
  const { g, log, world } = gate();
  g.sync(); await settle(); log.length = 0;
  world.bot = { id: 'b', rig: { ...RIG, name: 'frog' } };
  g.sync(); await settle();
  assert.deepEqual(log, ['room true', 'open t1 false']);
  log.length = 0;
  g.toggle(); await settle();
  assert.equal(mem.get(G.HIDDEN_KEY), '1');
  assert.deepEqual(log, ['room false', 'open t1 true']);
});

test('after a lock a bots frame or a background chat open draws nothing; only the person opening a chat does', async () => {
  const { g, log, world } = gate();
  g.sync(); await settle(); log.length = 0;
  g.drop();
  assert.deepEqual(log, ['close', 'room false']);
  log.length = 0;
  world.thread = { id: 't2' };
  world.bot = { id: 'b', rig: { ...RIG, name: 'frog' } };
  g.sync();                       // what a bots frame, a resync and openThread(background) all do
  g.call('delta', 'x', 'words');
  await settle();
  assert.deepEqual(log.filter((l) => l !== 'close' && l !== 'room false'), [], 'nothing opened, nothing said');
  assert.equal(g.offered(), false, 'and no menu entry');
  g.lift(); g.sync(); await settle();
  assert.ok(log.includes('open t2 false'));
});

test('a lock while the module is still loading draws nothing when it arrives', async () => {
  let arrive;
  const { g, log, inst } = gate({ make: () => new Promise((r) => { arrive = () => r(inst); }) });
  g.sync();
  await settle();
  g.drop();
  arrive();
  await settle();
  assert.ok(!log.some((l) => l.startsWith('open')), log.join(', '));
});

test('nothing on the lock path throws when the module or the drawing is missing or broken', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    const gone = gate({ make: async () => { throw new Error('offline'); } });
    gone.g.sync(); await settle();
    assert.deepEqual(gone.log, ['room true', 'room false'], 'the room goes when the drawing cannot come');
    assert.doesNotThrow(() => { gone.g.drop(); gone.g.sync(); gone.g.call('stopped'); });
    const broken = gate();
    broken.inst.close = () => { throw new Error('boom'); };
    broken.g.sync(); await settle();
    assert.doesNotThrow(() => broken.g.drop());
    assert.equal(broken.log.at(-1), 'room false', 'the rest of the teardown still ran');
    const blind = gate({ room: () => { throw new Error('no list'); }, thread: () => { throw new Error('no state'); } });
    assert.doesNotThrow(() => { blind.g.sync(); blind.g.drop(); });
  } finally { console.warn = warn; }
});

test('main.js: the lock takes it down first; only a foreground open lifts the bar', () => {
  assert.match(fnSource('closeAllOverlays'), /^\nfunction closeAllOverlays\(\) \{\n(?:\s*\/\/[^\n]*\n)?\s*try \{ chatCharacter\.drop\(\); \}/);
  assert.match(fnSource('openThread'), /if \(!background && !lockBusy\) chatCharacter\.lift\(\);[\s\S]*renderChatHeader\(\);/);
  assert.equal(MAIN.match(/chatCharacter\.lift\(\)/g).length, 1);
  assert.match(fnSource('renderChatHeader'), /chatCharacter\.sync\(\);/);
  assert.match(fnSource('clearChatView'), /chatCharacter\.sync\(\);/);
  assert.match(MAIN.slice(MAIN.indexOf("    case 'bots':"), MAIN.indexOf("    case 'thread_created':")), /chatCharacter\.sync\(\);/);
});

// ------------------------------------------------------------------ where it stands

const box = (top, bottom, left = 0, right = 100) => ({ top, bottom, left, right });

test('tuck rule: what must stay clear touching the slot; a phone when scrolled or typing', () => {
  const slot = box(0, 148, 700, 848);
  const clear = { slot, phone: false, scrolled: false, keyboard: false, tucked: false };
  const under = box(100, 200, 0, 800);
  const beside = box(100, 200, 0, 600);
  assert.equal(C.shouldTuck({ ...clear, rows: [beside, under] }), true);
  assert.equal(C.shouldTuck({ ...clear, rows: [beside] }), false, 'free gutter: it stays large');
  assert.equal(C.shouldTuck({ ...clear, scrolled: true, keyboard: true }), false, 'a desktop does not care');
  assert.equal(C.shouldTuck({ ...clear, phone: true, scrolled: true }), true);
  assert.equal(C.shouldTuck({ ...clear, phone: true, keyboard: true }), true);
  const near = box(152, 200, 0, 800);
  assert.equal(C.shouldTuck({ ...clear, rows: [near] }), false);
  assert.equal(C.shouldTuck({ ...clear, rows: [near], tucked: true }), true, 'a few pixels of hysteresis');
});

test('drawn often while it talks or thinks, seldom while it waits, least in the header', () => {
  const large = C.rates(false);
  assert.ok(large.talking > large.idle && large.idle > C.rates(true).idle);
  assert.ok(large.idle <= 16, 'not sixty times a second');
  assert.equal(large.thinking, large.talking);
});

test('at rest it is drawn often while something moves and a moment after, not in the header', () => {
  const pose = { calm: true };
  let time = 0;
  let tucked = false;
  const fps = C.liveRates({ tucked: () => tucked, pose: () => pose, now: () => time });
  assert.equal(fps.idle, C.rates().idle);
  assert.equal(fps.talking, C.rates().talking);
  assert.ok(C.liveRates({ tucked: () => false, pose: () => pose, heard: () => true }).talking > C.rates().talking);
  pose.calm = false;
  assert.equal(fps.idle, C.rates().talking);
  pose.calm = true;
  time = 500;
  assert.equal(fps.idle, C.rates().talking, 'its hair still swings');
  time = 1500;
  assert.equal(fps.idle, C.rates().idle);
  pose.calm = false;
  tucked = true;
  assert.equal(fps.idle, C.rates(true).idle);
});

test('the kit draws it on its own clock at those rates', { ...dom }, async () => {
  const c = chat();
  Object.defineProperty(c.d.querySelector('.messages'), 'clientHeight', { value: 500 });
  c.inst.open(c.thread, c.bot);
  await settle();
  assert.equal(c.stages[0].o.clock, undefined, 'not stepped by hand');
  assert.deepEqual(c.stages[0].o.fps, C.rates());
  c.inst.close();
});

test('what covers the chat takes it off the screen, so the kit draws nothing', { ...dom }, () => {
  assert.match(read('app.css'), /\.chat-character\.is-covered, \.chat-character\.is-away,[^{]*\{ display: none; \}/);
});

test('the keyboard: a focused field and a view that lost its height', () => {
  assert.equal(C.keyboardUp({ height: 500, full: 844, typing: true }), true);
  assert.equal(C.keyboardUp({ height: 500, full: 844, typing: false }), false);
  assert.equal(C.keyboardUp({ height: 800, full: 844, typing: true }), false, 'a browser bar, not a keyboard');
});

// ------------------------------------------------------------------ what it says


test('a replaced stream: only what is new; one nobody saw start is taken as already said', () => {
  assert.deepEqual(C.nextPiece({ raw: 'a ', text: 'b', replace: false }), { raw: 'a b', add: 'b' });
  assert.deepEqual(C.nextPiece({ raw: 'a ', text: 'a b', replace: true, fromStart: true }), { raw: 'a b', add: 'b' });
  assert.deepEqual(C.nextPiece({ raw: '', text: 'old words', replace: true, fromStart: false }), { raw: 'old words', baseline: 'old words' });
  assert.deepEqual(C.nextPiece({ raw: '', text: 'all', replace: true, fromStart: true }), { raw: 'all', add: 'all' });
  assert.deepEqual(C.nextPiece({ raw: 'one two', text: 'other', replace: true, fromStart: true }), { raw: 'other', baseline: 'other' });
});

// ------------------------------------------------------------------ the drawing

function chat({ kitFails = false, find, ready = true, wait, aloud } = {}) {
  const w = new jsdom.JSDOM(`<!doctype html><body><div id="app"><section class="chatview">
    <header><img id="face"><div></div></header><div class="messages">
    <div class="msg" data-id="run:1"></div><div class="msg" data-id="m2"></div></div><textarea></textarea></section></div></body>`).window;
  globalThis.document = w.document;
  const d = w.document;
  const log = [];
  const stages = [];
  const ui = {
    stage: Object.assign((host, o) => {
      const reply = () => ({
        push: (s) => { if (s.trim()) log.push(`say ${s.trim()}`); }, think: () => log.push('think'), tool: ({ state }) => log.push(`tool ${state}`),
        done: () => log.push('end'), stop: () => log.push('cut'),
      });
      const bot = {
        o, ready: Promise.resolve(ready), problem: ready ? null : { where: 'avatar', word: 'load' },
        state: (s) => log.push(`state ${s}`), stop: () => log.push('stop'), hear: () => log.push('hear'), destroy: () => log.push('destroy'),
        on: (type, fn) => { bot.handlers[type] = fn; }, handlers: {}, reply,
        supports: () => ({ lips: true }), audio: (n) => log.push(`listen ${n}`), lips: (l) => log.push(`lips ${l}`),
      };
      stages.push(bot);
      return bot;
    }, { rigs: { owl: { n: 'owl' } } }),
  };
  const calls = { fail: 0, toggle: 0 };
  const inst = C.createChatCharacter({
    app: d.getElementById('app'), messages: d.querySelector('.messages'), header: d.querySelector('header'),
    input: d.querySelector('textarea'), picture: () => d.getElementById('face'), isMobile: () => false, wait, aloud,
    onFail: () => { calls.fail += 1; }, onToggle: () => { calls.toggle += 1; },
    deps: {
      characterFor: find || (async () => ({ rig: { n: 'got' }, source: 'pack' })),
      loadKit: async () => { if (kitFails) throw new Error('no script'); return ui; },
    },
  });
  return { w, d, inst, log, stages, calls, bot: { id: 'b', name: 'Robin', rig: RIG }, thread: { id: 't' } };
}
const quietly = async (fn) => { const warn = console.warn; console.warn = () => {}; try { await fn(); } finally { console.warn = warn; } };

test('drawn over the list, decoration only, with the header switch; closed leaves nothing', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  const host = c.d.querySelector('.chat-character');
  assert.equal(host.getAttribute('aria-hidden'), 'true');
  assert.equal(host.nextElementSibling, c.d.querySelector('.messages'));
  assert.equal(c.stages[0].o.avatar.n, 'owl', 'the animal is looked up on the stage that is there now');
  const button = c.d.querySelector('.ch-character-switch');
  assert.equal(button.previousElementSibling.id, 'face', 'the picture itself is untouched');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.ok(button.getAttribute('aria-label'));
  button.click();
  assert.equal(c.calls.toggle, 1);
  c.inst.close();
  assert.equal(c.d.querySelector('.chat-character, .ch-character-switch'), null);
  assert.ok(c.log.includes('destroy'));
});

test('the switch keeps the focus when the chat is drawn again', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.d.querySelector('.ch-character-switch').focus();
  c.inst.open(c.thread, c.bot, { hidden: true });
  assert.equal(c.d.activeElement, c.d.querySelector('.ch-character-switch'));
  c.inst.close();
});

test('switched off in the header: the switch only, and nothing is fetched', { ...dom }, async () => {
  let asked = 0;
  const c = chat({ find: async () => { asked += 1; return null; } });
  c.inst.open(c.thread, c.bot, { hidden: true });
  await settle();
  assert.equal(c.d.querySelector('.ch-character-switch').getAttribute('aria-pressed'), 'false');
  assert.equal(c.d.querySelector('.chat-character'), null);
  assert.equal(asked, 0);
});

test('a character that cannot be drawn says where and why, in one line', { ...dom }, async () => {
  const lines = [];
  const warn = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    const c = chat({ ready: false });
    c.inst.open(c.thread, c.bot);
    await settle();
  } finally { console.warn = warn; }
  assert.deepEqual(lines, ['[character] cannot be drawn: avatar load']);
});

test('nothing to draw, a part that does not load, a picture the stage refuses: all gone, picture stays', { ...dom }, async () => {
  await quietly(async () => {
    for (const over of [{ find: async () => null }, { kitFails: true }, { ready: false }]) {
      const c = chat(over);
      c.inst.open(c.thread, c.bot);
      await settle();
      assert.equal(c.d.querySelector('.chat-character, .ch-character-switch'), null, JSON.stringify(Object.keys(over)));
      assert.equal(c.calls.fail, 1);
      assert.doesNotThrow(() => { c.inst.delta('run:1', 'x '); c.inst.failed(); c.inst.stopped(); c.inst.phase('thinking'); c.inst.close(); });
    }
  });
});

test('a late load for another chat draws nothing', { ...dom }, async () => {
  let release;
  const c = chat({ find: () => new Promise((r) => { release = r; }) });
  c.inst.open(c.thread, c.bot);
  const first = release;
  c.inst.open({ id: 'u' }, c.bot, { hidden: true });
  first({ rig: {}, source: 'own' });
  await settle();
  assert.equal(c.stages.length, 0);
});

test('a streamed reply is said piece by piece, ends once, and is not said again', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.start('run:1');
  c.inst.delta('run:1', 'Hello ');
  c.inst.delta('run:1', 'Hello there ', true);
  c.inst.delta('gone', 'no bubble ');
  assert.deepEqual(c.log, ['think', 'say Hello', 'say there', 'cut']);
  c.log.length = 0;
  c.inst.start('run:1');
  c.inst.delta('run:1', 'again ');
  c.inst.streamDone('run:1', 'm2');
  c.inst.reply({ id: 'm2', content: 'the same reply' });
  c.inst.delta('run:1', 'late ');
  assert.deepEqual(c.log, ['think', 'cut', 'say again', 'end']);   // the other stream's reply is let go
});

test('one reply thinks, works and talks: reasoning, a tool and the words; a turn with no words ends', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.turn();
  c.inst.phase('thinking');
  c.inst.phase('tool:search');
  c.inst.think('run:1');
  c.inst.phase('streaming');
  c.inst.delta('run:1', 'Found it ');
  c.inst.settle();                            // words came: the stream's own end closes it
  c.inst.streamDone('run:1');
  assert.deepEqual(c.log, ['think', 'tool running', 'think', 'say Found it', 'end']);
  c.log.length = 0;
  c.inst.turn();
  c.inst.phase('waiting_model');
  c.inst.settle();
  assert.deepEqual(c.log, ['think', 'end']);
});

test('a resumed stream nobody saw start is silent until new words come', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.delta('run:1', 'everything so far ', true);
  c.inst.delta('run:1', 'more ');
  assert.deepEqual(c.log, ['say more']);
});

test('a reply that was not streamed is said once; a notice is not', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.reply({ id: 'm2', content: 'notice', metadata: { notice: { code: 'x' } } });
  c.inst.reply({ id: 'm2', content: '**Done.**' });
  c.inst.reply({ id: 'm2', content: '**Done.**' });
  assert.deepEqual(c.log, ['say **Done.**', 'end'], 'the kit leaves the marks out itself');
});

test('read aloud: it thinks until the first sentence is heard, and the sound moves the mouth, not the text', { ...dom }, async () => {
  const c = chat({ aloud: () => true });
  c.inst.open(c.thread, c.bot);
  await settle();
  assert.equal(c.inst.hasMouth(), true);
  c.log.length = 0;
  c.inst.start('run:1');
  c.inst.delta('run:1', 'One is here. ');
  c.inst.speak({ node: 'n', lips: 'one' });
  c.inst.delta('run:1', 'Two is there.');
  c.inst.streamDone('run:1', 'm9');
  c.inst.typing();
  c.inst.speak({ node: 'n', lips: 'one' });
  c.inst.speak({ node: 'n', lips: 'two' });
  c.inst.silent();
  c.inst.silent();
  assert.deepEqual(c.log, ['think', 'cut', 'listen n', 'lips one', 'lips two', 'stop', 'lips null', 'listen null']);
  c.log.length = 0;
  c.inst.start('run:2');
  c.inst.delta('run:2', 'All of it at once.');
  c.inst.streamDone('run:2', 'm10');
  c.inst.settle();
  assert.deepEqual(c.log, ['think'], 'it is not idle while its voice is on the way');
  c.inst.silent();
  assert.deepEqual(c.log, ['think', 'cut']);
});

test('Stop cuts it off and what still arrives is not said, until the next turn', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.inst.delta('run:1', 'one ');
  c.log.length = 0;
  c.inst.stopped();
  c.inst.delta('run:1', 'two ');
  c.inst.reply({ id: 'm2', content: 'three' });
  assert.deepEqual(c.log, ['cut', 'stop']);
  c.log.length = 0;
  c.inst.turn();
  c.inst.reply({ id: 'm2', content: 'three' });
  assert.deepEqual(c.log, ['say three', 'end']);
});

test('a failed reply shows the error pose, cleared by the next phase', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.failed();
  assert.deepEqual(c.log, ['state error']);
  c.inst.phase('thinking');
  assert.deepEqual(c.log, ['state error', 'state auto', 'think']);
  c.inst.close();
});

test('typing in the composer is heard', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.d.querySelector('textarea').dispatchEvent(new c.w.Event('input'));
  assert.deepEqual(c.log, ['state listening', 'hear']);
  c.inst.close();
  c.log.length = 0;
  c.d.querySelector('textarea').dispatchEvent(new c.w.Event('input'));
  assert.deepEqual(c.log, [], 'the listener went with it');
});

test('hidden while something covers the page', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.d.getElementById('app').setAttribute('inert', '');
  c.d.getElementById('app').inert = true;
  await new Promise((r) => setTimeout(r, 60));
  c.inst.refresh();
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(c.d.querySelector('.chat-character').classList.contains('is-covered'));
  c.inst.close();
});

// ------------------------------------------------------------------ after the review

const wipe = (c) => c.d.querySelectorAll('.msg').forEach((n) => n.remove());

test('a reconnect drew the list again mid-reply: the stream is finished, nothing stays stuck', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.inst.delta('run:1', 'half a ');
  wipe(c);
  c.d.querySelector('.messages').insertAdjacentHTML('beforeend', '<div class="msg" data-id="m9"></div>');
  c.log.length = 0;
  c.inst.reply({ id: 'm9', content: 'half a reply' }, 'run:1');
  assert.deepEqual(c.log, ['end']);
  c.log.length = 0;
  c.d.querySelector('textarea').dispatchEvent(new c.w.Event('input'));
  assert.deepEqual(c.log, ['state listening', 'hear'], 'not deaf');
  c.inst.close();
});

test('a streamed bubble that is gone does not silence a later reply, or the typing', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.inst.delta('run:1', 'half a ');
  wipe(c);
  c.log.length = 0;
  c.d.querySelector('textarea').dispatchEvent(new c.w.Event('input'));
  assert.deepEqual(c.log, ['cut', 'state listening', 'hear']);
  c.inst.delta('run:2', 'x ');
  c.d.querySelector('.messages').insertAdjacentHTML('beforeend', '<div class="msg" data-id="run:3"></div><div class="msg" data-id="m9"></div>');
  c.inst.delta('run:3', 'three ');
  wipe(c);
  c.d.querySelector('.messages').insertAdjacentHTML('beforeend', '<div class="msg" data-id="m9"></div>');
  c.log.length = 0;
  c.inst.reply({ id: 'm9', content: 'Later.' });
  assert.deepEqual(c.log, ['cut', 'say Later.', 'end']);
  c.inst.close();
});

test('back in sight it says nothing old; a reply still arriving goes on', { ...dom }, async () => {
  const c = chat();
  Object.defineProperty(c.d.querySelector('.messages'), 'clientHeight', { value: 500 });
  Object.defineProperty(c.d, 'hidden', { value: false, configurable: true });
  c.inst.open(c.thread, c.bot);
  await settle();
  const app = c.d.getElementById('app');
  const look = async () => { c.inst.refresh(); await new Promise((r) => setTimeout(r, 80)); };
  await look();
  app.inert = true; await look();
  c.inst.delta('run:1', 'said while covered ');
  c.log.length = 0;
  app.inert = false; await look();
  assert.deepEqual(c.log, ['cut', 'stop', 'state auto']);
  c.log.length = 0;
  c.inst.delta('run:1', 'fresh ');
  assert.deepEqual(c.log, ['say fresh']);
  c.inst.close();
});

test('a drawing that gives up later goes; its ears failing does not take it', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.stages[0].handlers.error({ where: 'audio' });
  assert.ok(c.d.querySelector('.chat-character'));
  c.stages[0].handlers.error({ where: 'drawing' });
  assert.equal(c.d.querySelector('.chat-character, .ch-character-switch'), null);
  assert.equal(c.calls.fail, 1);
});

test('a closed chat forgets which streams it saw start', { ...dom }, async () => {
  const c = chat();
  c.inst.open(c.thread, c.bot);
  await settle();
  c.inst.start('run:1');
  c.inst.open(c.thread, c.bot);
  await settle();
  c.log.length = 0;
  c.inst.delta('run:1', 'all of it again ', true);
  assert.deepEqual(c.log, []);
  c.inst.close();
});

test('a failed load is final for the chat until one is opened or the link comes back; no menu entry', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    let tries = 0;
    const { g, log, world } = gate({ make: async () => { tries += 1; throw new Error('offline'); } });
    g.sync(); await settle();
    log.length = 0;
    g.sync(); g.sync(); await settle();
    assert.equal(tries, 1, 'no loop');
    assert.deepEqual(log, []);
    assert.equal(g.menu(), false);
    g.lift(); g.sync(); await settle();
    assert.equal(tries, 2, 'opening a chat tries again');
    g.retry(); await settle();
    assert.equal(tries, 3, 'so does a reconnect');
    // a drawing that reports it could not: the same
    const made = gate();
    made.g.sync(); await settle();
    assert.equal(made.g.menu(), true);
    made.g.fail(); made.log.length = 0;
    made.g.sync(); await settle();
    assert.deepEqual(made.log, []);
    assert.equal(made.g.menu(), false);
    made.world.thread = { id: 't2' };
    assert.equal(made.g.menu(), true, 'another chat is another matter');
    world.thread = { id: 't1' };
  } finally { console.warn = warn; }
  assert.match(MAIN, /onFail: \(\) => chatCharacter\.fail\(\)/);
  assert.match(MAIN, /onReconnect: \(\) => \{[^}]*chatCharacter\.retry\(\);/);
  assert.match(MAIN, /replyEvent\('reply', fullMsg, streamId\);/);
});

test('the last exchange stays clear, every part of it; at the end older rows may be stood over', { ...dom }, async () => {
  const across = (top, bottom) => box(top, bottom, 0, 800);
  // id -> [class, box]; the slot is 0 to 148 at the right
  const tucked = async (rows, scroll = {}) => {
    const c = chat();
    const list = c.d.querySelector('.messages');
    list.innerHTML = Object.entries(rows).map(([id, [cls]]) => `<div class="msg ${cls}" data-id="${id}"></div>`).join('');
    for (const [k, v] of Object.entries({ clientHeight: 500, scrollHeight: 500, ...scroll })) Object.defineProperty(list, k, { value: v });
    c.w.Element.prototype.getBoundingClientRect = function rect() {
      const r = this.className === 'chat-character__slot' ? box(0, 148, 700, 848) : rows[this.dataset.id]?.[1] || box(0, 0, 0, 0);
      return { ...r, width: r.right - r.left, height: r.bottom - r.top };
    };
    c.inst.open(c.thread, c.bot);
    await settle();
    c.inst.refresh();
    await new Promise((r) => setTimeout(r, 80));
    const on = c.d.querySelector('.chat-character').classList.contains('is-tucked');
    c.inst.close();
    return on;
  };
  assert.equal(await tucked({ q: ['user', across(40, 100)], a: ['assistant', across(300, 900)] }), true, 'the question');
  assert.equal(await tucked({ q: ['user', across(-90, -20)], a: ['assistant', across(0, 200)], e: ['error', across(210, 300)] }), true, 'an answer with an error card under it');
  const old = { q0: ['user', across(20, 60)], a0: ['assistant', across(70, 140)], q: ['user', across(200, 260)], a: ['assistant', across(300, 480)] };
  assert.equal(await tucked(old), false, 'only older rows under it, at the end');
  assert.equal(await tucked(old, { scrollHeight: 2000 }), true, 'the same rows while reading back');
});

test('a reply begun before a reconnect is not said again from the start', { ...dom }, async () => {
  const c = chat();
  const list = c.d.querySelector('.messages');
  const again = (html) => { wipe(c); list.insertAdjacentHTML('beforeend', html); c.log.length = 0; };
  c.inst.open(c.thread, c.bot);
  await settle();
  c.inst.delta('run:1', 'one two ');
  again('<div class="msg" data-id="m9"></div>');
  c.d.querySelector('textarea').dispatchEvent(new c.w.Event('input'));   // a letter typed meanwhile
  c.inst.delta('run:1', 'one two three ', true);
  c.inst.reply({ id: 'm9', content: 'one two three four' }, 'run:1');
  assert.deepEqual(c.log.filter((l) => l.startsWith('say')), []);
  // the same when the chat was left and opened again in between
  list.insertAdjacentHTML('beforeend', '<div class="msg" data-id="run:2"></div>');
  c.inst.start('run:2');
  c.inst.delta('run:2', 'five six ');
  c.inst.close();
  c.inst.open(c.thread, c.bot);
  await settle();
  again('<div class="msg" data-id="m10"></div>');
  c.inst.reply({ id: 'm10', content: 'five six seven' }, 'run:2');
  assert.deepEqual(c.log.filter((l) => l.startsWith('say')), []);
  c.inst.close();
});

// ------------------------------------------------------------------ the shell around it

test('both device keys are wiped with the rest', async () => {
  const { APP_KEYS } = await import('../static/js/privacy.js?v=30');
  for (const k of [G.SETTING_KEY, G.HIDDEN_KEY]) assert.ok(APP_KEYS.includes(k), k);
});

test('setting: absent is on, "off" is off', () => {
  mem.clear();
  assert.equal(G.settingOn(), true);
  G.setSetting(false);
  assert.equal(mem.get('dispatch-chat-character'), 'off');
  assert.equal(G.settingOn(), false);
  G.setSetting(true);
  assert.equal(mem.size, 0);
});

test('menu entries, the Appearance row, the voice hand-over and the words', () => {
  const menu = fnSource('threadMenuItems');
  assert.match(menu, /chatCharacter\.menu\(\) \? \[[\s\S]*'chat\.show_picture'[\s\S]*'chat\.character_show' : 'chat\.character_hide'/);
  assert.match(fnSource('threadAction'), /act === 'picture'[\s\S]*openLightbox[\s\S]*act === 'character'[\s\S]*chatCharacter\.toggle\(\)/);
  assert.match(MAIN, /label: t\('settings\.chat_character'\), hint: t\('settings\.chat_character_desc'\)/);
  assert.match(MAIN, /rig: nimEnabled\(\) \? null : \(own \? own\.rig \|\| null : undefined\),\n\s*loadStage: \(\) => import\('\.\/bot-character\.js\?v=5'\)\.then\(\(m\) => m\.loadKit\('stage'\)\),/);
  assert.match(MAIN, /const own = bot \? botById\(bot\.id\) : null;/);
  const en = JSON.parse(read('locales/en.json'));
  const get = (o, k) => o[k] ?? k.split('.').reduce((x, p) => x?.[p], o);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh']) {
    const words = JSON.parse(read(`locales/${lang}.json`));
    for (const k of ['settings.chat_character', 'settings.chat_character_desc', 'chat.character', 'chat.character_show', 'chat.character_hide', 'chat.show_picture']) {
      assert.ok(get(words, k), `${lang} ${k}`);
      if (lang !== 'en') assert.notEqual(get(words, k), get(en, k), `${lang} ${k} is translated`);
    }
  }
});

test('both modules are in the offline shell; only the gate is on the start-up path', async () => {
  const sw = read('sw.js');
  assert.ok(sw.includes("'/static/js/chat-character-gate.js'") && sw.includes("'/static/js/chat-character.js'"));
  const { startupGraph } = await import('../scripts/startup-graph.mjs');
  const paths = startupGraph().map((m) => m.path);
  assert.ok(paths.includes('/static/js/chat-character-gate.js'));
  assert.ok(!paths.includes('/static/js/chat-character.js'));
});
