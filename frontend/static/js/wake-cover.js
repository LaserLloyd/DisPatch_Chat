// The cover over a page that comes back from the background (wake-cover.css: body.revalidating).
// One piece for the shell (main.js) and for an app's page in a window of its own (app-sdk.js,
// ownWindow): cover first, ask the server who this is, and show the page again only when nothing
// of an ended session is left on it. Until the server answers, the cover stays (it retries);
// keys do not act on what is hidden.

/** Same-origin pages tell each other here that the session may have changed. No data travels:
 *  whoever hears it asks the server. */
const CHANNEL = 'dispatch-session';
export function announceSession() {
  try { const c = new BroadcastChannel(CHANNEL); c.postMessage(1); c.close(); } catch { /* an old browser */ }
}
export function onSessionNews(fn) {
  try { const c = new BroadcastChannel(CHANNEL); c.onmessage = () => fn(); c.unref?.(); return () => c.close(); } catch { return () => {}; }
}

/**
 * ask()       resolves with the server's /api/auth/status; a rejection is asked again
 * settled(s)  resolves when the page may be seen (at once for the same session, after the lock
 *             otherwise); if it rejects, the page starts over
 * before()    runs as the cover comes up; its value is handed to focus()
 * focus(mark, had) puts the focus back; `had` is what had it before
 * inPage      typing in a field inside this element goes on under the cover
 */
export function createWakeCover({ ask, settled, before = () => {}, focus = refocus, inPage = null,
  restart = () => window.location.reload() }) {
  let seq = 0;
  let timer = null;
  let had = null;
  let mark;
  const covered = () => document.body.classList.contains('revalidating');
  const cover = () => {
    if (covered()) return;
    mark = before();
    had = document.activeElement;
    document.body.classList.add('revalidating');
    // The sheet did not load (or not yet): nothing of the page is drawn at all, its top layer included.
    if (window.getComputedStyle(document.body).getPropertyValue('--wake-cover').trim() !== '1') {
      document.body.style.setProperty('display', 'none', 'important');
    }
  };
  const uncover = () => {
    document.body.style.removeProperty('display');
    document.body.classList.remove('revalidating');
    focus(mark, had);
    had = mark = null;
  };
  // No key acts on what the cover hides (an open picture steps, closes, downloads). Shortcuts of
  // the browser (a reload) keep working.
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (e) => {
      if (!covered()) return;
      const at = e.target;
      if (inPage && at && at.closest && at.closest(inPage) && at.matches('input, textarea, [contenteditable="true"]') && e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(e.key)) e.preventDefault();
    }, true);
  }
  const check = (attempt = 0) => {
    const mine = ++seq;
    if (timer) { clearTimeout(timer); timer = null; }
    cover();
    ask()
      .then(async (s) => {
        if (mine !== seq) return;
        try {
          await settled(s);
        } catch (e) {
          console.warn('[lock]', e);
          restart();
          await new Promise(() => {});
        }
      })
      .then(() => {
        if (mine === seq) uncover();
      })
      .catch(() => {
        if (mine !== seq) return;
        timer = setTimeout(() => check(attempt + 1), Math.min(30000, 2000 * (2 ** attempt)));
      });
  };
  window.addEventListener('online', () => {
    if (covered()) check();
  });
  return { covered, check };
}

/** What was hidden lost the focus: give it back. */
export function refocus(_mark, had) {
  if (had && had.isConnected && document.activeElement === document.body) had.focus({ preventScroll: true });
}
