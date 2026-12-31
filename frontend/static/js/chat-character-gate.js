// Which chat shows its bot's talking character, and the door to js/chat-character.js, which is
// loaded only then. This small part is on the start-up path because the chat must know before it
// draws whether to leave it room, and a lock must work when the drawing never loaded.

export const SETTING_KEY = 'dispatch-chat-character';          // Appearance: 'off'; absent = on
export const HIDDEN_KEY = 'dispatch-chat-character-hidden';    // '1' = put away

const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
export const settingOn = () => read(SETTING_KEY) !== 'off';
export const switchHidden = () => read(HIDDEN_KEY) === '1';
export function setSetting(on) {
  try { if (on) localStorage.removeItem(SETTING_KEY); else localStorage.setItem(SETTING_KEY, 'off'); } catch { /* private mode */ }
}
export function setSwitchHidden(hidden) {
  try { if (hidden) localStorage.setItem(HIDDEN_KEY, '1'); else localStorage.removeItem(HIDDEN_KEY); } catch { /* private mode */ }
}

/** Is there a character to offer here? (One that was put away counts: its place offers it back.) */
export function isOffered({ thread, bot, noImages, setting, signedIn, barred }) {
  return !!(thread && bot && bot.rig && !noImages && setting && signedIn && !barred);
}

/**
 * `thread()` / `bot()` = the open chat and its bot, or null. `room(on)` keeps its space on the
 * page. `make()` resolves to a createChatCharacter() instance. Nothing here throws.
 */
export function createCharacterGate({ thread, bot, noImages, signedIn, room, make, doc = globalThis.document }) {
  let barred = false;     // a lock: only the person opening a chat lifts it
  let inst = null;
  let loading = null;
  let tries = 0;          // how often the module did not load
  let key = '';
  let failed = '';        // the state nothing could be drawn for: not tried again on its own
  let turn = 0;

  const safe = (fn) => { try { return fn(); } catch (e) { console.warn('[character]', e); return undefined; } };
  const offered = () => !!safe(() => isOffered({
    thread: thread(), bot: bot(), noImages: noImages(), setting: settingOn(), signedIn: signedIn(), barred,
  }));

  function close() {
    turn += 1;
    key = '';
    safe(() => inst && inst.close());
    safe(() => room(false));
  }

  /** What the drawing depends on; a different one is worth another try. */
  function stateKey() {
    const root = doc.documentElement;
    return JSON.stringify([thread().id, bot().id, bot().rig, root.getAttribute('data-avatar-style'), root.getAttribute('lang'), switchHidden()]);
  }

  /** Nothing could be loaded or drawn: no room, and no retry until a chat is opened or a reconnect. */
  function fail() {
    failed = key || failed;
    key = '';
    safe(() => room(false));
  }

  /** Make the chat agree with what is true now. Cheap, and the same state twice does nothing. */
  function sync() {
    if (!offered()) { close(); return; }
    safe(() => {
      const next = stateKey();
      if (next === failed) { if (key) close(); return; }
      if (next === key) return;
      const hidden = switchHidden();
      key = next;
      const mine = turn += 1;
      room(!hidden);
      loading ||= Promise.resolve().then(() => make(tries)).catch((e) => { loading = null; tries += 1; throw e; });
      loading.then((made) => {
        inst = made;
        if (mine !== turn || !offered()) return;
        made.open(thread(), bot(), { hidden });
      }).catch((e) => {
        console.warn('[character]', e);
        if (mine === turn) fail();
      });
    });
  }

  return {
    sync,
    offered,
    /** Are there menu entries? Not for a character that could not be drawn. */
    menu: () => offered() && !!safe(() => stateKey() !== failed),
    fail,
    /** A reconnect: what could not be loaded may load now. */
    retry() { failed = ''; sync(); },
    /** A lock or a profile switch. */
    drop() { barred = true; close(); },
    lift() { barred = false; failed = ''; },
    /** Its own buttons, and their twin in the chat's menu. For every chat on this device. */
    putAway(away) { setSwitchHidden(away); sync(); },
    toggle() { setSwitchHidden(!switchHidden()); sync(); },
    /** Tell or ask the drawing something, if there is one. */
    call(name, ...args) { return safe(() => (!barred && inst ? inst[name](...args) : undefined)); },
  };
}
