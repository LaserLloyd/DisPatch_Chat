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
  // jsdom hides a [popover] it cannot open (no showPopover), and a hidden row takes no focus.
  if (!win.HTMLElement.prototype.showPopover) win.HTMLElement.prototype.showPopover = function show() { this.removeAttribute('popover'); };
  const names = ['window', 'document', 'globalThis', 'self'];
  for (const src of SOURCES) new Function(...names, src)(win, win.document, win, win);
  return win.UIComponents;
}

/** The rows of the open menu `selector` (its class or #id). */
export const menuRows = (doc, selector) => [...doc.querySelectorAll(`${selector} .ui-menu__item`)];
