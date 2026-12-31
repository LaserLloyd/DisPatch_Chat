// The ThemeForge scripts the page loads before the app's modules, run in a test's jsdom window:
// window.UIComponents with the menus part, as index.html has it. jsdom has no popover, so a menu
// is just an element in the page until it is closed (arrow keys need layout: the browser run covers them).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'ui-theme');
const SOURCES = ['ui-components.js', 'parts/ui-menus.js'].map((f) => readFileSync(join(KIT, f), 'utf8'));

export function loadKit(win) {
  if (win.UIComponents && win.UIComponents.menu) return win.UIComponents;
  // jsdom lays nothing out: every element has a box unless a test says otherwise (js/menu.js
  // refuses a button nobody can see).
  win.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 });
  win.Element.prototype.scrollIntoView ||= () => {};
  // jsdom hides a [popover] it cannot open (no showPopover), and a hidden row takes no focus.
  if (!win.HTMLElement.prototype.showPopover) win.HTMLElement.prototype.showPopover = function show() { this.removeAttribute('popover'); };
  // jsdom draws no frames unless told to pretend (a menu follows its button frame by frame). Node's
  // own timer, unref'd: a menu a test leaves open must not keep the run alive.
  win.requestAnimationFrame ||= (fn) => { const id = setTimeout(() => fn(win.performance.now()), 16); id.unref(); return id; };
  win.cancelAnimationFrame ||= (id) => clearTimeout(id);
  // CustomEvent is named too: the kit's own events must be this window's, not node's.
  const names = ['window', 'document', 'globalThis', 'self', 'CustomEvent'];
  for (const src of SOURCES) new Function(...names, src)(win, win.document, win, win, win.CustomEvent);
  return win.UIComponents;
}

const VIEWER = ['parts/ui-layers.js', 'parts/ui-viewer.js'].map((f) => readFileSync(join(KIT, f), 'utf8'));

/** The same, with the picture viewer. jsdom has no modal dialog and its window has no
 *  fetch: stand-ins for the two (the browser run covers the real ones). */
export function loadViewer(win) {
  const UI = loadKit(win);
  if (UI.viewer) return UI;
  const dialog = win.HTMLDialogElement.prototype;
  if (!dialog.showModal) {
    dialog.showModal = function showModal() { this.setAttribute('open', ''); };
    dialog.close = function close() {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      win.setTimeout(() => this.dispatchEvent(new win.Event('close')), 0);
    };
  }
  win.fetch ||= (...a) => globalThis.fetch(...a);
  const names = ['window', 'document', 'globalThis', 'self'];
  for (const src of VIEWER) new Function(...names, src)(win, win.document, win, win);
  return win.UIComponents;
}

const GALLERY = readFileSync(join(KIT, 'parts/ui-gallery.js'), 'utf8');

/** The same, with the grid of pictures. jsdom lays nothing out: the grid is 1000 by 1000 px. */
export function loadGallery(win) {
  const UI = loadViewer(win);
  if (UI.gallery) return UI;
  win.ResizeObserver ||= class { observe() {} disconnect() {} };
  win.IntersectionObserver ||= class { observe() {} disconnect() {} };
  Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.classList.contains('ui-gallery__view') ? 1000 : 0; } });
  const { getBoundingClientRect } = win.Element.prototype;
  win.Element.prototype.getBoundingClientRect = function rect() {
    return /ui-gallery__(view|canvas)/.test(this.className) ? { x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 } : getBoundingClientRect.call(this);
  };
  new Function('window', 'document', 'globalThis', 'self', 'CustomEvent', GALLERY)(win, win.document, win, win, win.CustomEvent);
  return UI;
}

const FILES = readFileSync(join(KIT, 'parts/ui-files.js'), 'utf8');

/** The same, with the files part (drop, paste, chooser). */
export function loadFiles(win) {
  const UI = loadKit(win);
  if (!UI.dropZone) new Function('window', 'document', 'globalThis', 'self', 'CustomEvent', FILES)(win, win.document, win, win, win.CustomEvent);
  return win.UIComponents;
}

const BOX = ['parts/ui-layers.js', 'parts/ui-files.js', 'parts/ui-composer.js'].map((f) => readFileSync(join(KIT, f), 'utf8'));

/** The same, with the message box. */
export function loadComposer(win) {
  const UI = loadKit(win);
  const names = ['window', 'document', 'globalThis', 'self', 'CustomEvent'];
  if (!UI.composer) for (const src of BOX) new Function(...names, src)(win, win.document, win, win, win.CustomEvent);
  return win.UIComponents;
}

const WAITS = readFileSync(join(KIT, 'parts/ui-waits.js'), 'utf8');

/** The same, with the waiting line. */
export function loadWaits(win) {
  const UI = loadKit(win);
  if (!UI.wait) new Function('window', 'document', 'globalThis', 'self', WAITS)(win, win.document, win, win);
  return win.UIComponents;
}

const PICKER = ['parts/ui-layers.js', 'parts/ui-lists.js', 'parts/ui-picker.js'].map((f) => readFileSync(join(KIT, f), 'utf8'));

/** The same, with the bar of characters. */
export function loadPicker(win) {
  const UI = loadKit(win);
  const names = ['window', 'document', 'globalThis', 'self', 'CustomEvent'];
  if (!UI.picker) for (const src of PICKER) new Function(...names, src)(win, win.document, win, win, win.CustomEvent);
  return win.UIComponents;
}

/** The rows of the open menu `selector` (its class or #id). */
export const menuRows = (doc, selector) => [...doc.querySelectorAll(`${selector} .ui-menu__item`)];

/** Tell js/menu.js there is no sign-in screen (main.js does in the page; alone it opens nothing).
 *  The module instance the app's own modules import: the same ?v= as main.js names. */
export async function allowMenus() {
  const v = /'\.\/menu\.js\?v=(\d+)'/.exec(readFileSync(join(KIT, '..', 'js', 'main.js'), 'utf8'))[1];
  (await import(`../../static/js/menu.js?v=${v}`)).setScreenTest(() => false);
}

const TEXT = ['vendor/marked/marked.umd.js', 'vendor/dompurify/purify.min.js', 'parts/ui-thinking.js', 'parts/ui-markdown.js']
  .map((f) => readFileSync(join(KIT, f), 'utf8'));

/** The same, with the message text part and its two libraries, as index.html loads them. */
export function loadMarkdown(win) {
  const UI = loadKit(win);
  if (!UI.markdown?.modes) {
    const names = ['window', 'document', 'globalThis', 'self'];
    for (const src of TEXT) new Function(...names, src)(win, win.document, win, win);
  }
  return win.UIComponents;
}

const APPROVALS = ['parts/ui-diff.js', 'parts/ui-approvals.js'].map((f) => readFileSync(join(KIT, f), 'utf8'));

/** The same, with the approval cards and the view of a changed file. */
export function loadApprovals(win) {
  const UI = loadKit(win);
  const names = ['window', 'document', 'globalThis', 'self', 'CustomEvent'];
  if (!UI.approvals) for (const src of APPROVALS) new Function(...names, src)(win, win.document, win, win, win.CustomEvent);
  return win.UIComponents;
}
