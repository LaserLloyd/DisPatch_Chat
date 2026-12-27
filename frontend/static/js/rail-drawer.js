// Tablet (600-1023px): the bot rail as a drawer (S9).
//
// Two panes, the chat list and the chat; the "Switch bot" button in the list header opens the whole
// rail (every bot, tools, settings, profile) over a scrim. app.css draws it (.app.rail-open).
//
// Closed by: picking a bot, a full-page rail button, a row of Tools & more, the scrim, Esc, Back, a
// profile change (main.js closeAllOverlays) or leaving the tablet width. It is modal while open:
// what is under the scrim is inert, focus goes in on open and back to the button on close, and it
// holds one history entry so Back closes it instead of leaving the app.
//
// main.js loads this the first time the window is a tablet's. Nothing runs at import.

const CLOSERS = '.bot-btn:not(#tools-menu-btn), #manage-bots, #theme-toggle, #tasks-btn, #fs-chip, #lock-now, #switch-profile';
// A row of Tools & more leaves the drawer; "Arrange" and a button with a menu of its own do not.
const MENU_CLOSERS = '[role="menuitem"]:not(#tools-arrange):not([aria-haspopup]), .gear-btn:not([aria-haspopup])';
const KEEPS = ['sidebar', 'rail-scrim', 'tools-menu'];

export function createRailDrawer({ app, sidebar, scrim, btn, list, isTablet, mq, historyPush, afterBacks, closeMenus, doc = document }) {
  const win = doc.defaultView;
  let pop = null;        // drops the history entry when the drawer closes by itself
  let held = [];         // what the drawer made inert (never what another overlay did)
  const isOpen = () => app.classList.contains('rail-open');

  function setOpen(open, { focus = true } = {}) {
    const on = !!open && isTablet();
    if (on === isOpen()) return;
    app.classList.toggle('rail-open', on);
    btn.setAttribute('aria-expanded', String(on));
    scrim.hidden = !on;
    if (on) {
      held = [...app.children, ...doc.querySelectorAll('.appwin-layer, .appwin-tray, .appwin-divider')]
        .filter((n) => !KEEPS.includes(n.id) && !n.hasAttribute('inert'));
      held.forEach((n) => n.setAttribute('inert', ''));
      pop = historyPush(null, 'rail', () => { pop = null; setOpen(false); });
      // after the slide starts: a visibility:hidden element cannot take focus
      if (focus) win.requestAnimationFrame(() => (list.querySelector('.bot-btn[aria-pressed="true"]') || list.querySelector('.bot-btn') || sidebar).focus());
      return;
    }
    held.forEach((n) => n.removeAttribute('inert'));
    held = [];
    closeMenus();
    const drop = pop;
    pop = null;
    if (drop) drop();
    if (focus) btn.focus();
  }

  function paint() {
    btn.disabled = !isTablet();
    if (btn.disabled) setOpen(false, { focus: false });
  }

  // Capture: on a tablet the whole header is the button, so the picture's own click-to-zoom does
  // not also fire; elsewhere the button is disabled and the zoom stays.
  btn.addEventListener('click', (e) => {
    if (btn.disabled) return;
    e.stopPropagation();
    setOpen(!isOpen());
  }, true);
  scrim.addEventListener('click', () => setOpen(false));
  // Capture again: the drawer closes first and the click goes on once its history entry is gone.
  // What it opens then starts from a page that is no longer inert, and an entry of its own (Settings
  // pushes one) is not taken by the drawer's back.
  const closeFor = (sel) => (e) => {
    const hit = isOpen() && e.target.closest?.(sel);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false, { focus: false });
    afterBacks(() => hit.click());
  };
  sidebar.addEventListener('click', closeFor(CLOSERS), true);
  doc.getElementById('tools-menu')?.addEventListener('click', closeFor(MENU_CLOSERS), true);
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen() || e.defaultPrevented) return;
    if ([...doc.querySelectorAll('#tools-menu, #profile-menu')].some((m) => !m.hidden)) return;
    e.preventDefault();
    setOpen(false);
  });
  try { win.matchMedia(mq).addEventListener('change', paint); } catch { /* old engine */ }
  paint();
  return { setOpen, isOpen, paint };
}
