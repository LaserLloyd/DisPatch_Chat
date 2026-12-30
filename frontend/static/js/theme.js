// Appearance: the rail button's icon and the theme revision line.
//
// The theme itself, its cards, a person's own colour and the reading settings are ThemeForge's:
// ui-theme.js (the blocking script in index.html, storage key `dispatch-palette`) and its parts
// themes, colour and comfort, which build themselves in Settings -> Appearance.
import { applyDom, hasDictionary } from './i18n.js?v=5';
import { railIcon, RAIL_ICONS } from './util.js?v=25';

/** "Theme revision 1.2.0" under the gallery (UITheme.version). The date goes in through
 *  data-i18n-vars so a later language switch re-renders it. */
function fillRevision(ui) {
  const p = document.getElementById('theme-revision');
  if (!p) return;
  const rev = typeof ui.revision === 'function' ? ui.revision() : (ui.version || '');
  if (!rev) { p.hidden = true; return; }
  p.setAttribute('data-i18n-vars', JSON.stringify({ date: rev }));
  p.textContent = `Theme revision ${rev}`;
  if (hasDictionary()) applyDom(p);
}

function init() {
  // The button OPENS the gallery (wired in main.js); there is no toggle.
  const b = document.getElementById('theme-toggle');
  if (b) b.replaceChildren(railIcon(RAIL_ICONS.palette));
  if (window.UITheme) fillRevision(window.UITheme);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
