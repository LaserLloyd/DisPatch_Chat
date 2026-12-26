// The app's one door to ThemeForge's menus (ui-theme/parts/ui-menus.js, window.UIComponents.menu).
// The part builds, places and drives the menu; this adds what an app item may carry besides:
// `id` / `data` / `title` on its row, `cls` (a class), `lead` / `tail` (a node before / after).

let live = null;   // { handle, at }: the part shows one menu at a time
let later = null;  // what waits for the menu to close (the chat's follow of a reply)

/** Is a menu up? The part closes it when anything scrolls or the window changes size. */
export function menuOpen() { return !!live; }

/** Run `fn` when the open menu has closed; only the last one asked for is kept. */
export function afterMenu(fn) { later = fn; }

// The part also closes a menu on a window resize, and on a phone the on-screen keyboard going
// away is one. So when a press on a button takes the focus from a text field, the menu waits for
// the keyboard to be gone. Read at pointerdown: by the click the field has lost the focus.
let typedUntil = 0;
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('pointerdown', (e) => {
    const field = document.activeElement;
    typedUntil = e.pointerType === 'touch' && field && field.matches && field.matches('textarea, input, [contenteditable="true"]')
      ? Date.now() + 1500 : 0;
  }, true);
}
function whenKeyboardGone(fn) {
  let timer = 0;
  const go = () => { clearTimeout(timer); window.removeEventListener('resize', soon); fn(); };
  const soon = () => { clearTimeout(timer); timer = setTimeout(go, 80); };
  window.addEventListener('resize', soon);
  timer = setTimeout(go, 450);   // a hardware keyboard: no resize comes
}

/** Close the open menu. With `at`, only the one that button opened. */
export function closeMenu(at) {
  if (live && (!at || live.at === at)) live.handle.close();
}

/** Close a menu whose button has left the page (a list was drawn again). */
export function closeStaleMenu() {
  if (live && live.at && !live.at.isConnected) live.handle.close();
}

function flatten(items, out = []) {
  for (const it of items) {
    if (!it || it === '-' || it.heading) continue;
    out.push(it);
    if (it.items) flatten(it.items, out);
  }
  return out;
}

/** Open `items` at the button `at`; the same button again closes it. Returns the part's handle
 *  ({ node, close }), or null when this press closed the menu (or it opens a moment later, see
 *  above). `onOpen(node)` runs when it is up. */
export function openMenu(items, options = {}) {
  const { at, label, id, className, onOpen } = options;
  if (Date.now() < typedUntil) {
    typedUntil = 0;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    whenKeyboardGone(() => { if (!at || at.isConnected) openMenu(items, options); });
    return null;
  }
  const UI = window.UIComponents;
  if (!UI || !UI.menu) return null;
  if (live && live.at === at) { live.handle.close(); return null; }
  // Focus goes back to whatever had it when the menu opened: make that the button (Safari does
  // not focus a clicked button by itself).
  if (at && at.focus && document.activeElement !== at) at.focus({ preventScroll: true });
  let mine = null;
  const closed = () => {
    if (live !== mine) return;
    live = null;
    const fn = later; later = null;
    if (fn) fn();
  };
  const handle = UI.menu(items, { at, label, onClose: closed });
  const node = handle && handle.node;
  if (!node) return null;
  mine = live = { handle, at };
  if (id) node.id = id;
  if (className) node.classList.add(...className.split(' '));
  const all = flatten(items);
  const dress = () => {
    const left = all.slice();
    for (const row of node.querySelectorAll('.ui-menu__item')) {
      const text = row.querySelector('.ui-menu__text');
      const i = left.findIndex((it) => text && text.firstChild && text.firstChild.textContent === it.label);
      if (i < 0) continue;   // the "back" row of a second level
      const [it] = left.splice(i, 1);
      if (row.dataset.dressed) continue;
      row.dataset.dressed = '1';
      if (it.id) row.id = it.id;
      if (it.title) row.title = it.title;
      if (it.cls) row.classList.add(...it.cls.split(' '));
      Object.assign(row.dataset, it.data || {});
      if (it.lead) row.prepend(it.lead);
      if (it.tail) row.append(it.tail);
    }
  };
  dress();
  node.addEventListener('click', dress);   // a second level draws its rows anew
  // Tab leaves the menu from its button, not from the end of the page where the part put it.
  node.addEventListener('keydown', (e) => { if (e.key === 'Tab') handle.close(); });
  if (onOpen) onOpen(node);
  return handle;
}
