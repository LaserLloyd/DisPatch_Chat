// The line that says what a reply is doing, drawn with ThemeForge's waiting line
// (UIComponents.wait, ui-theme/parts/ui-waits.js). main.js decides whether there is a line,
// where it sits and what it says (the app's own words); this turns each phase into one set().
//
// The clock (shown from the tenth second) counts from `since`: the server says how long the turn
// has run (main.js noteTurnStart), so it goes on after a reload and in a second tab. Without that
// word (an older server) a page that joined a running reply shows no clock.

/** The kit's picture for a phase the server names. An unknown phase is plain work. */
const STATES = new Map([
  ['starting_model', 'model'], ['loading_model', 'model'],
  ['waiting_model', 'thinking'], ['streaming', 'drafting'],
]);
export function turnWaitState(phase) {
  if (typeof phase !== 'string') return 'working';
  if (phase.startsWith('tool:')) return 'tool';
  return STATES.get(phase) || 'working';
}

/** One per page: a chat has one reply, so one line. */
export function createTurnLine() {
  let live = null;   // { wait, line, since }
  let watcher = null;

  /** Stop the kit's clock and take its nodes out: the reply ended, the chat changed, a lock. */
  function drop() {
    if (!live) return;
    live.wait.destroy();
    live = null;
  }

  /** Say `text` in `line`. Without the part the words are written there as plain text. */
  function show(line, { phase, text, since }) {
    const UI = window.UIComponents;
    if (!UI || !UI.wait) {
      if (line.textContent !== text) line.textContent = text;
      return;
    }
    if (live && (live.line !== line || live.since !== since)) drop();
    const look = { state: turnWaitState(phase), label: text };
    if (live) { live.wait.set(look); return; }
    line.replaceChildren();
    live = { line, since, wait: UI.wait(line, {
      ...look, size: 'inline', since,
      after: 0,                              // at once on send
      stall: 0,                              // a local model may take minutes: no "too long" words
      long: since ? 10000 : Infinity,
    }) };
    try { watcher?.(live.wait); } catch (e) { console.warn('[turn]', e); }
  }

  /** `fn(wait)` is told of each new line; `current()` is the one there now (a character follows it). */
  return { show, drop, onWait: (fn) => { watcher = fn; }, current: () => (live ? live.wait : null) };
}
