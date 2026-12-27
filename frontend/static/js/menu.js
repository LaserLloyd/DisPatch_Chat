// The app's one door to ThemeForge's menus (ui-theme/parts/ui-menus.js, window.UIComponents.menu).
// The part builds, places and drives the menu, its rows included, and keeps it at its button when
// the window changes size (a phone putting its keyboard away). This adds when a menu may open, one
// at a time, and what waits for it to close. A menu may carry an `id` and a `className`; `side`
// and `sheet` are the part's own, `side` may also be a function, asked each time it is placed.

let live = null;    // { handle, at }: the part shows one menu at a time
let later = null;   // what waits for the menu to close (the chat's follow of a reply)

// The part draws a menu in the browser's top layer, over everything, the sign-in screen
// included. main.js says whether that screen is up; until it has, no menu opens.
let screenUp = () => true;
export function setScreenTest(fn) { screenUp = fn; }

/** May a menu open at `at` now? Never over the sign-in screen, never for a button nobody can
 *  see (a late opener after Settings was closed). If it cannot tell, no. */
function mayOpen(at) {
  try {
    if (screenUp()) return false;
    if (!at || !at.isConnected || at.closest('[hidden], [inert], .hidden')) return false;
    const box = at.getBoundingClientRect();
    if (!box.width && !box.height) return false;
    return window.getComputedStyle(at).visibility !== 'hidden';
  } catch { return false; }
}

/** Is a menu up? The part closes it when a scroll moves its button. */
export function menuOpen() { return !!live; }

/** Run `fn` when the open menu has closed; only the last one asked for is kept. */
export function afterMenu(fn) { later = fn; }

/** Close the open menu. With `at`, only that button's. */
export function closeMenu(at) {
  if (live && (!at || live.at === at)) live.handle.close();
}

/** Close a menu whose button has left the page (a list was drawn again). */
export function closeStaleMenu() {
  if (live && live.at && !live.at.isConnected) live.handle.close();
}

/** Open `items` at the button `at`; the same button again closes it. Returns the part's handle
 *  ({ node, close }), or null when this press closed the menu or when it may not open (mayOpen).
 *  `onOpen(node)` runs when it is up. */
export function openMenu(items, options = {}) {
  const { at, label, id, className, side, sheet, onOpen, onClose } = options;
  if (!mayOpen(at)) return null;
  const UI = window.UIComponents;
  if (!UI || !UI.menu) return null;
  if (live && live.at === at) { live.handle.close(); return null; }
  // Focus goes back to whatever had it when the menu opened: make that the button (Safari does
  // not focus a clicked button by itself).
  if (at && at.focus && document.activeElement !== at) at.focus({ preventScroll: true });
  let mine = null;
  const closed = () => {
    if (onClose) onClose();
    if (live !== mine) return;
    live = null;
    const fn = later; later = null;
    if (fn) fn();
  };
  const handle = UI.menu(items, {
    at, label, sheet, onClose: closed,
    get side() { return typeof side === 'function' ? side() : side; },
  });
  const node = handle && handle.node;
  if (!node) return null;
  mine = live = { handle, at };
  if (id) node.id = id;
  if (className) node.classList.add(...className.split(' '));
  // Tab leaves the menu from its button, not from the end of the page where the part put it.
  node.addEventListener('keydown', (e) => { if (e.key === 'Tab') handle.close(); });
  if (onOpen) onOpen(node);
  return handle;
}
