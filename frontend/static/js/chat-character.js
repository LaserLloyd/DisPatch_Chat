// The bot's talking character in the open chat: it waits, listens, thinks, talks with the reply and
// shows a failure, in its fixed place beside the chat (js/chat-dock.js). Loaded on demand by
// js/chat-character-gate.js, which decides whether there is one. The drawing itself is ThemeForge's
// stage (ui-theme/parts/stage.chat.md).

import { createChatDock } from './chat-dock.js?v=3';
import { characterFor, loadKit, narrowOf, shownAs } from './bot-character.js?v=15';

// ------------------------------------------------------------------ pure decisions

/**
 * How often the kit draws it, by state: often while it talks or thinks, seldom while it only
 * waits, least of all small in the header. The kit reads this as it goes.
 */
export const rates = (small = false) => ({
  idle: small ? 8 : 12, listening: 25, thinking: 25, talking: 25, working: 25, error: 25,
});

/**
 * `rates()` as the kit reads them, but a little more often while it is heard (`heard()`), and at rest it draws as often as when it talks while something
 * moves. `pose()` = the kit's pose of the moment, whose `calm` says that nothing does.
 */
export function liveRates({ small, pose, heard = () => false }) {
  return {
    ...rates(),
    get talking() { return heard() ? 30 : rates().talking; },
    get idle() { return pose() && !pose().calm ? rates().talking : rates(small()).idle; },
  };
}

/** The on-screen keyboard: the field is typed in and the view lost a good part of its height. */
export const keyboardUp = ({ height, full, typing }) => !!typing && full - height > 120;

/**
 * What a frame of a streamed reply adds. `add` = text to say; `baseline` = the whole text so far,
 * to be taken as already said (a resumed stream nobody here saw start, or a repaired one).
 */
export function nextPiece({ raw, text, replace, fromStart }) {
  if (!replace) return { raw: raw + text, add: text };
  if (!fromStart && !raw) return { raw: text, baseline: text };
  if (text.startsWith(raw)) return { raw: text, add: text.slice(raw.length) };
  return { raw: text, baseline: text };
}

// ------------------------------------------------------------------ the drawing in the chat

/**
 * `list` = the chat list; `messages`, `header`, `input`, `app` = the chat's elements; `picture()` = the
 * header picture (main.js replaces it at times). `wait()` = the reply's live waiting line or null.
 * `aloud()` = the replies are read aloud: the sound moves the mouth, not the text. `onAway(away)` = it
 * was put away or asked back; `onFail()` = nothing could be drawn; `onControls(node)`: js/chat-dock.js.
 */
export function createChatCharacter({
  app, list, messages, header, input, picture, isMobile, wait = () => null, aloud = () => false,
  onAway = () => {}, onFail = () => {}, onControls = () => {}, deps = {},
}) {
  const doc = messages.ownerDocument;
  const win = doc.defaultView;
  const find = deps.characterFor || characterFor;
  const kit = deps.loadKit || loadKit;

  let turn = 0;            // a late load for another chat draws nothing
  let dock = null;
  let bot = null;          // the live stage
  let drawn = '';          // the character it is
  let watch = null;        // { stop() }
  let frame = 0;
  let pose = null;         // the kit's pose of the moment, one object it keeps up to date
  const fps = liveRates({ small: () => dock?.place === 'header', pose: () => pose, heard: () => speaking });
  let missed = false;      // it was not on the screen: what was waiting to be said is old
  let full = 0;            // the view's height without a keyboard, at this width
  let width = 0;

  // the reply being said
  let live = null;         // { id, raw }, once its words come
  let reply = null;        // the kit's reply(): thinks, works, talks and reacts; it may begin before `live`
  let speaking = false;    // a sentence of it is heard
  let reader = null;       // what reads its mouth from the sound
  let awaited = false;     // all of it is here, and its first sentence is not heard yet
  let quiet = false;       // Stop was pressed: what still arrives is not said
  let errorTimer = 0;
  let typingTimer = 0;
  const started = new Set();
  const done = new Set();
  const spoken = new Set();   // streams some of whose words were said; kept over close()
  const keep = (set, id) => { set.add(id); if (set.size > 50) set.delete(set.values().next().value); };

  const bubble = (id) => [...messages.querySelectorAll('.msg')].find((n) => n.dataset.id === String(id));

  function hush() {
    awaited = false;
    if (reply) { try { reply.stop(); } catch { /* gone */ } reply = null; }
  }
  const replying = () => (reply ||= bot.reply());
  function say(text) {
    if (!bot || !text) return;
    if (live && text.trim()) keep(spoken, live.id);
    if (!aloud()) replying().push(text);
  }
  function finish() {
    live = null;
    if (aloud() && !speaking) { awaited = !!reply; return; }     // it goes on thinking until it is heard
    if (reply) reply.done();
    reply = null;
  }

  function clearError() {
    if (!errorTimer) return;
    win.clearTimeout(errorTimer);
    errorTimer = 0;
    if (bot) bot.state('auto');
  }
  function clearTyping() {
    if (!typingTimer) return;
    win.clearTimeout(typingTimer);
    typingTimer = 0;
    if (bot) bot.state('auto');
  }

  /** What the server says the turn is doing (`thinking` with no phase yet, a model, a tool). */
  function phase(name) {
    if (!bot || quiet) return;
    clearError();
    clearTyping();
    if (name === 'streaming') return;                   // its words speak for themselves
    if (String(name || '').startsWith('tool:')) replying().tool({ state: 'running' });
    else replying().think();
  }

  // Back on the screen: drop the old words and show what is true now. A reply that is still
  // arriving goes on with its next words. (A hidden tab's time the kit lets go by itself.)
  function catchUp() {
    if (!missed) return;
    missed = false;
    hush();
    bot.stop();
    if (wait() && !quiet) replying().think();
    else if (!errorTimer) bot.state('auto');
  }

  // ---- where it stands

  function layout() {
    frame = 0;
    if (!dock) return;
    const vv = win.visualViewport;
    const height = vv ? vv.height * (vv.scale || 1) : win.innerHeight;
    if (win.innerWidth !== width) { width = win.innerWidth; full = 0; }
    full = Math.max(full, height, win.innerHeight);
    dock.update({ keyboard: keyboardUp({ height, full, typing: doc.activeElement === input }) });
    // Settings, the voice chat and a lock make the app inert; the picture viewer and the dialogs are modal.
    let modal = null;
    try { modal = doc.querySelector('dialog[open]:modal'); } catch { /* an engine without :modal */ }
    const covered = !!app?.inert || !!modal || doc.body.classList.contains('tool-full');
    dock.node.classList.toggle('is-covered', covered);           // not shown, so not drawn
    if (covered || !messages.clientHeight) { missed = true; return; }
    if (bot) catchUp();
  }

  function schedule() {
    if (frame) return;
    frame = (win.requestAnimationFrame || ((fn) => win.setTimeout(fn, 16)))(layout);
  }

  function observe() {
    const stops = [];
    const on = (target, type, fn, options) => {
      if (!target) return;
      target.addEventListener(type, fn, options);
      stops.push(() => target.removeEventListener(type, fn, options));
    };
    on(win, 'resize', schedule);
    on(doc, 'visibilitychange', () => { if (!doc.hidden) schedule(); });
    on(win.visualViewport, 'resize', schedule);
    on(input, 'focus', schedule);
    on(input, 'blur', schedule);
    on(input, 'input', () => typing());
    if (win.ResizeObserver) {
      const sizes = new win.ResizeObserver(schedule);
      sizes.observe(list);
      sizes.observe(header);
      stops.push(() => sizes.disconnect());
    }
    const changes = new win.MutationObserver(schedule);
    changes.observe(header, { childList: true });
    if (app) changes.observe(app, { attributes: true, attributeFilter: ['inert'] });
    changes.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    changes.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-nim', 'lang'] });
    stops.push(() => changes.disconnect());
    const dialogs = new win.MutationObserver(schedule);
    dialogs.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    stops.push(() => dialogs.disconnect());
    return { stop: () => stops.forEach((s) => s()) };
  }

  // ---- open and close

  /** What was being said, and to whom: another chat, or none. */
  function forget() {
    hush();
    live = null;
    speaking = quiet = false;
    win.clearTimeout(errorTimer);
    win.clearTimeout(typingTimer);
    errorTimer = typingTimer = 0;
    missed = false;
    started.clear();
  }

  function undraw() {
    if (bot) { try { bot.destroy(); } catch { /* already gone */ } bot = null; }
    pose = null;
    drawn = '';
  }

  function close() {
    turn += 1;
    forget();
    if (watch) { watch.stop(); watch = null; }
    undraw();
    if (dock) { dock.destroy(); dock = null; }
  }

  /** `problem`: the stage's own { where, word }. */
  function fail(problem) {
    console.warn(`[character] cannot be drawn: ${problem?.where || 'avatar'} ${problem?.word || 'none'}`);
    close();
    onFail();
  }

  async function draw(botRecord, mine) {
    try {
      const got = await find(botRecord, deps);
      if (mine !== turn) return;
      if (!got) { fail(); return; }
      const ui = await kit('stage');
      if (mine !== turn) return;
      // Another copy of the part may have taken the first one's place: ask the stage that is there now.
      const spec = botRecord.rig;
      const rig = spec.kind === 'animal' && ui.stage.rigs && Object.hasOwn(ui.stage.rigs, spec.name) ? ui.stage.rigs[spec.name] : got.rig;
      // A whole picture that is taller than wide gets narrower: the dock's place keeps its height.
      dock.face.style.setProperty('--dp-narrow', String(narrowOf(rig, got.view)));
      const made = ui.stage(dock.face, { avatar: rig, name: botRecord.name, fps, ...shownAs(got.view) });
      bot = made;
      // A drawing that gives up later (not its ears): the header picture and the room go back.
      made.on?.('error', ({ where }) => { if (where !== 'audio' && mine === turn) fail(made.problem); });
      made.on?.('touch', ({ phase }) => { if (phase === 'press' && dock) dock.poked(); });
      const ready = made.ready ? await made.ready : true;
      if (mine !== turn) return;
      if (ready === false) { fail(made.problem); return; }
      pose = made.step?.(0) || null;
      drawn = keyOf(botRecord);
      dock.node.classList.remove('is-loading');
      if (wait()) phase('thinking');
      schedule();
    } catch (e) {
      if (mine === turn) fail({ where: 'load', word: e?.word || e?.message || String(e) });
    }
  }

  const keyOf = (b) => JSON.stringify([b.id, b.name, b.rig]);

  /** The character of `botRecord` for the chat `thread`; `hidden`: it was put away. */
  function open(thread, botRecord, { hidden = false } = {}) {
    if (!thread || !botRecord || !botRecord.rig) { close(); return; }
    turn += 1;
    forget();
    if (!dock) {
      dock = createChatDock({ list, header, picture, phone: () => !!isMobile(), onAway, onControls });
      watch = observe();
    }
    dock.setAway(hidden);
    schedule();
    if (bot && !hidden && drawn === keyOf(botRecord)) {         // the same one in another chat stays as it is
      bot.stop();
      bot.state('auto');
      if (wait()) phase('thinking');
      return;
    }
    undraw();
    dock.node.classList.toggle('is-loading', !hidden);
    if (!hidden) draw(botRecord, turn);
  }

  // ---- what the chat tells it

  function delta(id, text, replace = false) {
    if (done.has(id) || quiet || !bot) return;
    if (!live || live.id !== id) { if (live) hush(); live = { id, raw: '' }; }
    const next = nextPiece({ raw: live.raw, text: text || '', replace, fromStart: started.has(id) });
    live.raw = next.raw;
    if (next.baseline !== undefined) { hush(); return; }      // taken as already said
    if (bubble(id)) say(next.add);
  }

  function typing() {
    if (live && !bubble(live.id)) { keep(done, live.id); hush(); live = null; }     // the list was drawn again under it
    if (!bot || live || speaking || errorTimer || wait()) return;
    if (!typingTimer) bot.state('listening');
    win.clearTimeout(typingTimer);
    typingTimer = win.setTimeout(() => { typingTimer = 0; if (bot) bot.state('auto'); }, 1200);
    bot.hear(0.6);
  }

  return {
    open,
    close,
    refresh: schedule,
    phase,
    typing,
    delta,
    /** A new turn has begun: an earlier Stop no longer holds. */
    turn() { quiet = false; clearError(); },
    /** The turn is over and no word of it came here (an error card, a tool alone). */
    settle() {
      if (live || awaited) return;
      if (reply) reply.done();
      reply = null;
    },
    /** The bubble is there. With no waiting line left, it goes on thinking until a word comes. */
    start(id) {
      keep(started, id);
      if (!bot || quiet || wait()) return;
      replying().think();
    },
    /** A piece of reasoning came for this reply. */
    think(id) { if (bot && !quiet && !done.has(id)) replying().think(); },
    streamDone(id, messageId) {
      if (live && live.id === id) finish();
      keep(done, id);
      if (messageId) keep(done, messageId);
    },
    stopped() {
      quiet = true;
      if (live) keep(done, live.id);
      hush();
      live = null;
      if (bot) bot.stop();
    },
    failed() {
      if (live) keep(done, live.id);
      hush();
      live = null;
      if (!bot) return;
      clearTyping();
      win.clearTimeout(errorTimer);
      bot.state('error');
      errorTimer = win.setTimeout(() => { errorTimer = 0; if (bot) bot.state('auto'); }, 4000);
    },
    /** Can what is drawn speak? */
    hasMouth: () => !!bot?.supports().lips,
    /** A sentence of the reply is heard from now on: the mouth follows the sound at `node`, its shapes come from `lips`. */
    speak({ node, lips }) {
      if (!bot) return;
      hush();
      clearError();
      clearTyping();
      if (!speaking) bot.audio(node);
      if (!speaking || lips !== reader) bot.lips(lips);
      speaking = true;
      reader = lips;
    },
    /** Nothing of it is heard any more. */
    silent() {
      if (awaited) hush();
      if (!speaking) return;
      speaking = false;
      bot.stop();
      bot.lips(null);
      bot.audio(null);
    },
    /** A final reply that was not streamed. Once per id; a notice is not the bot speaking.
     *  `streamId`: it was streamed, but its bubble is gone (a reconnect drew the list again). */
    reply(msg, streamId) {
      if (!msg || !msg.id) return;
      if (streamId && live && live.id === streamId) { this.streamDone(streamId, msg.id); return; }
      // Begun before a reconnect or in an earlier look at this chat: not from the start again.
      if (streamId && spoken.has(streamId)) { keep(done, msg.id); return; }
      if (done.has(msg.id) || quiet || msg.metadata?.notice) return;
      if (reply && live && bubble(live.id)) return;    // the streamed one is being said
      if (!bubble(msg.id)) return;
      keep(done, msg.id);
      hush();
      live = { id: msg.id, raw: '' };
      say(msg.content || '');
      finish();
    },
  };
}
