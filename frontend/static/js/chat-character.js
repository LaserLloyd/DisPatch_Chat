// The bot's talking character in the open chat: a round drawing over the top corner of the message
// column that waits, listens, thinks, talks with the reply and shows a failure. Loaded on demand by
// js/chat-character-gate.js, which decides whether there is one; this draws it and keeps it out of
// the way of reading. The drawing itself is ThemeForge's stage (ui-theme/parts/stage.chat.md).

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { characterFor, loadKit } from './bot-character.js?v=2';

// ------------------------------------------------------------------ pure decisions

/**
 * Milliseconds between drawings. The kit's page clock wakes sixty times a second for as long as a
 * character exists, which a phone pays for, so this one is drawn by a timer of our own: often
 * while it talks or thinks, seldom while it only waits, least of all in the header picture.
 */
export const pace = (state, tucked) => (state && state !== 'idle' ? 40 : tucked ? 125 : 83);

const HYSTERESIS = 8;   // px a tucked character wants to be clear before it comes back

export const overlaps = (a, b, pad = 0) => a.left < b.right + pad && a.right > b.left - pad
  && a.top < b.bottom + pad && a.bottom > b.top - pad;

/**
 * Does the character go into the header picture? Judged against the fixed large slot, never the
 * drawn element (which moves). `rows` are the boxes of what is said and must stay clear: the last
 * exchange at the end of the chat, everything in view above it.
 */
export function shouldTuck({ slot, rows = [], phone, scrolled, keyboard, tucked }) {
  if (phone && (scrolled || keyboard)) return true;
  return rows.some((r) => overlaps(slot, r, tucked ? HYSTERESIS : 0));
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

// A word ends at white space, and after any character of a script written without spaces.
const WORD_END = /[\s\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g;

/**
 * Markdown to what a mouth should move to, in pieces as they come: no fenced code, no addresses,
 * no markup signs. The last unfinished word waits for the next piece.
 */
export function createSpeechFilter() {
  let pending = '';
  let fence = '';
  let lineStart = true;
  let skipLine = false;

  function take(part) {
    let out = '';
    for (const word of part.match(/\s+|\S+/g) || []) {
      if (/^\s/.test(word)) {
        if (word.includes('\n')) { skipLine = false; lineStart = true; if (!fence) out += '\n'; }
        else if (!fence && !skipLine) out += ' ';
        continue;
      }
      if (skipLine) continue;
      const mark = lineStart && /^>*(`{3,}|~{3,})/.exec(word);
      if (!/^>+$/.test(word)) lineStart = false;
      if (mark) {
        if (!fence) fence = mark[1][0]; else if (mark[1][0] === fence) fence = '';
        skipLine = true;
        continue;
      }
      if (fence) continue;
      out += word
        .replace(/\]\([^)\s]*\)?/g, ' ')                                   // a link's address
        .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:|data:)[^\s<>]*/gi, '')
        .replace(/<\/?[a-zA-Z][^>]*>?|!(?=\[)/g, '')
        .replace(/^[-=:|+]+$/, '')                                          // rules and list marks
        .replace(/[*_`~#>|[\]]+/g, '');
    }
    return out;
  }

  return {
    add(chunk) {
      pending += String(chunk ?? '');
      let cut = 0;
      WORD_END.lastIndex = 0;
      while (WORD_END.exec(pending)) cut = WORD_END.lastIndex;
      if (!cut) return '';
      const head = pending.slice(0, cut);
      pending = pending.slice(cut);
      return take(head);
    },
    end() { const rest = pending; pending = ''; return take(rest); },
  };
}

// ------------------------------------------------------------------ the drawing in the chat

/**
 * `messages`, `header`, `input`, `app` = the chat's elements; `picture()` = the header picture
 * (main.js replaces it at times). `wait()` = the reply's live waiting line or null. `onToggle()` =
 * the header switch was pressed; `onFail()` = nothing could be drawn.
 */
export function createChatCharacter({
  app, messages, header, input, picture, isMobile, wait = () => null,
  onToggle = () => {}, onFail = () => {}, deps = {},
}) {
  const doc = messages.ownerDocument;
  const win = doc.defaultView;
  const find = deps.characterFor || characterFor;
  const kit = deps.loadKit || loadKit;

  let turn = 0;            // a late load for another chat draws nothing
  let host = null;
  let slot = null;
  let face = null;
  let button = null;
  let bot = null;          // the live stage
  let watch = null;        // { stop() }
  let frame = 0;
  let tick = 0;            // the drawing timer
  let drawnAt = 0;
  let slept = false;       // out of sight since the last drawing: what was waiting to be said is old
  let mood = 'idle';
  let tucked = false;
  let full = 0;            // the view's height without a keyboard, at this width
  let width = 0;

  // the reply being said
  let live = null;         // { id, raw, filter }
  let voice = null;
  let quiet = false;       // Stop was pressed: what still arrives is not said
  let awaiting = false;    // the reply's bubble is up and no word of it yet
  let errorTimer = 0;
  let typingTimer = 0;
  const started = new Set();
  const done = new Set();
  const spoken = new Set();   // streams some of whose words were said; kept over close()
  const keep = (set, id) => { set.add(id); if (set.size > 50) set.delete(set.values().next().value); };

  const bubble = (id) => [...messages.querySelectorAll('.msg')].find((n) => n.dataset.id === String(id));

  function hush() {
    if (voice) { try { voice.stop(); } catch { /* gone */ } voice = null; }
  }
  /** Words are here, or will not come: give the stage its own guess back. */
  function awaited() {
    if (!awaiting) return;
    awaiting = false;
    if (bot) bot.state('auto');
  }
  function say(text) {
    if (!bot || !text.trim()) return;
    if (live) keep(spoken, live.id);
    awaited();
    if (typeof bot.read !== 'function') { bot.state('talking'); return; }   // an older stage
    voice ||= bot.read();
    voice.add(text);
  }
  function finish() {
    if (live) say(live.filter.end());
    awaited();
    if (voice) voice.end();
    else if (bot && typeof bot.read !== 'function') bot.state('auto');
    voice = null;
    live = null;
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

  function follow(w) {
    clearError();
    clearTyping();
    awaiting = false;
    if (!bot || !w) return;
    if (typeof bot.follow === 'function') { bot.follow(w, { working: 'thinking' }); return; }
    bot.state('thinking');
    if (typeof w.on === 'function') w.on('end', () => { if (bot) bot.state('auto'); });
  }

  // ---- when it is drawn

  // Nobody can see it: a hidden page, something over the chat, the chat off screen.
  const resting = () => !bot || !host || doc.hidden || !messages.clientHeight
    || host.classList.contains('is-covered') || host.classList.contains('is-away');

  function beat() {
    tick = 0;
    if (resting()) { slept = true; return; }
    const now = win.performance.now();
    try { bot.step(Math.min(now - drawnAt, 500)); } catch (e) { console.warn('[character]', e); return; }
    drawnAt = now;
    tick = win.setTimeout(beat, pace(mood, tucked));
  }
  function wake() {
    if (tick || resting() || typeof bot.step !== 'function') return;
    if (slept) { catchUp(); if (tick || !bot) return; }
    drawnAt = win.performance.now();
    tick = win.setTimeout(beat, pace(mood, tucked));
  }
  function rest() {
    win.clearTimeout(tick);
    tick = 0;
  }
  function sleep() { rest(); slept = true; }
  // Back in sight: its clock stood still, so drop the old words and show what is true now.
  // A reply that is still arriving goes on with its next words.
  function catchUp() {
    slept = false;
    hush();
    bot.stop();
    const w = wait();
    if (w && !quiet) follow(w);
    else if (!errorTimer) bot.state(awaiting ? 'thinking' : 'auto');
  }

  // ---- where it stands

  function placeSwitch() {
    if (!button) return;
    const pic = picture();
    if (!pic) return;
    if (button.previousElementSibling !== pic) pic.after(button);
    Object.assign(button.style, {
      left: `${pic.offsetLeft}px`, top: `${pic.offsetTop}px`, width: `${pic.offsetWidth}px`, height: `${pic.offsetHeight}px`,
    });
  }

  function setTucked(on, pic) {
    tucked = on;
    host.classList.toggle('is-tucked', on);
    header.classList.toggle('has-tucked-character', on && !!pic);
    if (on && pic) {
      const at = host.getBoundingClientRect();
      const to = pic.getBoundingClientRect();
      Object.assign(face.style, { left: `${to.left - at.left}px`, top: `${to.top - at.top}px`, width: `${to.width}px`, height: `${to.height}px` });
      face.style.setProperty('--ui-stage-size', `${to.width}px`);
    } else {
      for (const p of ['left', 'top', 'width', 'height', '--ui-stage-size']) face.style.removeProperty(p);
    }
  }

  const said = (row) => (row.querySelector('.msg-col, .typing-col') || row).getBoundingClientRect();

  function layout() {
    frame = 0;
    placeSwitch();
    if (button) button.title = t('chat.character');
    if (button) button.setAttribute('aria-label', t('chat.character'));
    if (!host) return;
    // Settings, the voice chat and a lock make the app inert; the picture viewer and the dialogs are modal.
    let modal = null;
    try { modal = doc.querySelector('dialog[open]:modal'); } catch { /* an engine without :modal */ }
    const covered = !!app?.inert || !!modal || doc.body.classList.contains('tool-full');
    host.classList.toggle('is-covered', covered);
    if (covered) sleep();
    if (covered || !bot || !messages.clientHeight) return;       // nothing to measure against
    wake();
    const box = slot.getBoundingClientRect();
    if (!box.width) return;

    const phone = !!isMobile();
    const vv = win.visualViewport;
    const height = vv ? vv.height * (vv.scale || 1) : win.innerHeight;
    if (win.innerWidth !== width) { width = win.innerWidth; full = 0; }
    full = Math.max(full, height, win.innerHeight);
    const atEnd = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;

    const nodes = [...messages.querySelectorAll(':scope > .msg, :scope > .typing')];
    // At the end: from the person's latest message on, with every part and card of the answer.
    const asked = nodes.findLastIndex((n) => n.classList.contains('user'));
    const from = !atEnd ? 0 : asked < 0 ? nodes.length - 1 : asked;
    const rows = [];
    for (let i = nodes.length - 1; i >= Math.max(from, 0); i -= 1) {
      const r = nodes[i].getBoundingClientRect();
      if (r.bottom < box.top - HYSTERESIS) break;
      if (r.top < box.bottom + HYSTERESIS) rows.push(said(nodes[i]));
    }

    const want = shouldTuck({
      slot: box, rows, phone, tucked,
      scrolled: messages.scrollTop > (tucked ? 4 : 24),
      keyboard: keyboardUp({ height, full, typing: doc.activeElement === input }),
    });
    const pic = picture();
    const seen = !!pic && pic.getBoundingClientRect().width > 0;
    // "Names only" has no header picture to go into: then it steps aside altogether.
    host.classList.toggle('is-away', want && !seen);
    setTucked(want, seen ? pic : null);
    if (host.classList.contains('is-away')) sleep(); else wake();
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
    on(messages, 'scroll', schedule, { passive: true });
    on(messages, 'load', schedule, true);                       // a picture decoded and moved rows
    on(win, 'resize', schedule);
    on(doc, 'visibilitychange', () => { if (doc.hidden) sleep(); else schedule(); });
    on(win.visualViewport, 'resize', schedule);
    on(input, 'focus', schedule);
    on(input, 'blur', schedule);
    on(input, 'input', () => typing());
    if (win.ResizeObserver) {
      const sizes = new win.ResizeObserver(schedule);
      sizes.observe(messages);
      sizes.observe(header);
      stops.push(() => sizes.disconnect());
    }
    const changes = new win.MutationObserver(schedule);
    changes.observe(messages, { childList: true, subtree: true, characterData: true });
    changes.observe(header, { childList: true });
    if (app) changes.observe(app, { attributes: true, attributeFilter: ['inert'] });
    changes.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    changes.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-nim', 'data-avatar-style', 'data-text-size'] });
    stops.push(() => changes.disconnect());
    const dialogs = new win.MutationObserver(schedule);
    dialogs.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    stops.push(() => dialogs.disconnect());
    return { stop: () => stops.forEach((s) => s()) };
  }

  // ---- open and close

  function close() {
    turn += 1;
    hush();
    live = null;
    quiet = awaiting = false;
    win.clearTimeout(errorTimer);
    win.clearTimeout(typingTimer);
    errorTimer = typingTimer = 0;
    if (watch) { watch.stop(); watch = null; }
    rest();
    slept = false;
    started.clear();
    mood = 'idle';
    if (bot) { try { bot.destroy(); } catch { /* already gone */ } bot = null; }
    if (host) host.remove();
    if (button) button.remove();
    host = slot = face = button = null;
    tucked = false;
    header.classList.remove('has-tucked-character');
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
      slot = el('div', { class: 'chat-character__slot' });
      face = el('div', { class: 'chat-character__face' });
      host = el('div', { class: 'chat-character is-loading', 'aria-hidden': 'true' }, [slot, face]);
      messages.before(host);
      const made = ui.stage(face, { avatar: rig, name: botRecord.name, clock: 'manual' });
      bot = made;
      made.on?.('state', ({ state }) => {
        const faster = pace(state, tucked) < pace(mood, tucked);
        mood = state;
        if (faster) { rest(); wake(); }
      });
      // A drawing that gives up later (not its ears): the header picture and the room go back.
      made.on?.('error', ({ where }) => { if (where !== 'audio' && mine === turn) fail(made.problem); });
      const ready = made.ready ? await made.ready : true;
      if (mine !== turn) return;
      if (ready === false) { fail(made.problem); return; }
      host.classList.remove('is-loading');
      made.step?.(16);
      follow(wait());
      schedule();
    } catch (e) {
      if (mine === turn) fail({ where: 'load', word: e?.word || e?.message || String(e) });
    }
  }

  function open(thread, botRecord, { hidden = false } = {}) {
    const focused = !!button && doc.activeElement === button;   // the switch was pressed by keyboard
    close();
    const mine = turn;
    if (!thread || !botRecord || !botRecord.rig) return;
    button = el('button', {
      type: 'button', class: 'ch-character-switch', 'aria-pressed': String(!hidden),
      'aria-label': t('chat.character'), title: t('chat.character'), onclick: () => onToggle(),
    });
    picture()?.after(button);
    if (focused) { placeSwitch(); button.focus({ preventScroll: true }); }
    watch = observe();
    schedule();
    if (!hidden) draw(botRecord, mine);
  }

  // ---- what the chat tells it

  function delta(id, text, replace = false) {
    if (done.has(id) || quiet) return;
    if (!live || live.id !== id) { hush(); live = { id, raw: '', filter: createSpeechFilter() }; }
    const next = nextPiece({ raw: live.raw, text: text || '', replace, fromStart: started.has(id) });
    live.raw = next.raw;
    if (next.baseline !== undefined) {
      hush();
      live.filter = createSpeechFilter();
      live.filter.add(next.baseline);
      return;
    }
    const words = live.filter.add(next.add);
    if (bubble(id)) say(words);
  }

  function typing() {
    if (live && !bubble(live.id)) { keep(done, live.id); hush(); live = null; }     // the list was drawn again under it
    if (!bot || live || errorTimer || wait()) return;
    if (!typingTimer) bot.state('listening');
    win.clearTimeout(typingTimer);
    typingTimer = win.setTimeout(() => { typingTimer = 0; if (bot) bot.state('auto'); }, 1200);
    bot.hear(0.6);
  }

  return {
    open,
    close,
    refresh: schedule,
    follow,
    typing,
    delta,
    /** A new turn has begun: an earlier Stop no longer holds. */
    turn() { quiet = false; clearError(); },
    /** The bubble is there. With no waiting line left, it goes on thinking until a word comes. */
    start(id) {
      keep(started, id);
      if (!bot || quiet || wait()) return;
      awaiting = true;
      bot.state('thinking');
    },
    streamDone(id, messageId) {
      if (live && live.id === id) finish();
      keep(done, id);
      if (messageId) keep(done, messageId);
    },
    stopped() {
      quiet = true;
      awaited();
      if (live) keep(done, live.id);
      hush();
      live = null;
      if (!bot) return;
      // Let go of the waiting line too, or its talking pose stays while the line is still up.
      if (typeof bot.follow === 'function') bot.follow(null); else bot.state('auto');
      bot.stop();
    },
    failed() {
      if (live) keep(done, live.id);
      hush();
      live = null;
      awaiting = false;
      if (!bot) return;
      clearTyping();
      win.clearTimeout(errorTimer);
      bot.state('error');
      errorTimer = win.setTimeout(() => { errorTimer = 0; if (bot) bot.state('auto'); }, 4000);
    },
    /** A final reply that was not streamed. Once per id; a notice is not the bot speaking.
     *  `streamId`: it was streamed, but its bubble is gone (a reconnect drew the list again). */
    reply(msg, streamId) {
      if (!msg || !msg.id) return;
      if (streamId && live && live.id === streamId) { this.streamDone(streamId, msg.id); return; }
      // Begun before a reconnect or in an earlier look at this chat: not from the start again.
      if (streamId && spoken.has(streamId)) { keep(done, msg.id); return; }
      if (done.has(msg.id) || quiet || msg.metadata?.notice) return;
      if (voice && live && bubble(live.id)) return;    // the streamed one is being said
      if (!bubble(msg.id)) return;
      keep(done, msg.id);
      hush();
      live = { id: msg.id, raw: '', filter: createSpeechFilter() };
      say(live.filter.add(msg.content || ''));
      finish();
    },
  };
}
