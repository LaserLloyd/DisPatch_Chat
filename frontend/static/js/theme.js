// Appearance: the Settings → Appearance theme gallery and the rail button's icon.
//
// The THEME itself is not this module's any more. ui-theme.js — a generated,
// vendored runtime loaded as the first, blocking <script> in index.html —
// owns the stored pick (`dispatch-palette`), stamps <html data-palette /
// data-theme / data-contrast-profile> and <meta name="theme-color"> before
// first paint, and exposes window.UITheme. This module only renders what that
// runtime offers:
//
//   1. the gallery, built from UITheme.list() so the picker can never list a
//      theme the stylesheet does not define (or miss one it does);
//   2. the selection state, kept in step through UITheme.onChange — which
//      also fires when another tab changes the theme;
//   3. the theme revision line under the gallery;
//   4. the rail button's icon. The button OPENS the gallery (wired in
//      main.js); there is no toggle.
//
// Theme names are proper nouns and are deliberately NOT translated.
import { applyDom, hasDictionary } from './i18n.js?v=5';
import { el, railIcon, RAIL_ICONS, spriteIcon } from './util.js?v=24';

// The badge labels are the only translated strings on a card. Literal keys,
// never `t('theme.mode_' + mode)`: the i18n guard test reads keys out of the
// source, and a concatenated one reads as dead and missing at once.
const MODE_KEY = { dark: 'theme.mode_dark', light: 'theme.mode_light' };
const MODE_FALLBACK = { dark: 'Dark', light: 'Light' };
// Same attribute the runtime derives for <html> from a theme's ground. A
// preview card carries it too, so the card resolves the adapter's
// [data-theme="light"] surfaces exactly as the page would.
const DATA_THEME = { oled: 'amoled', dark: 'dark', light: 'light' };

// The rail button's glyph: a painter's palette (RAIL_ICONS.palette). Until 3.2
// it was a local four-square swatch, which read as an "apps" grid.
let grid = null;
let moreGrid = null;   // the opt-in themes, behind "More themes"

/** The runtime, or null when it failed to load. Everything below degrades to
 *  "no gallery" rather than throwing: the page still paints with whatever
 *  theme the stylesheet's :root base gives it. */
function runtime() {
  const ui = window.UITheme;
  return ui && typeof ui.list === 'function' ? ui : null;
}

/** One miniature of the app: rail, thread list, and a bot/user bubble pair.
 *
 *  The card element carries the theme's own `data-palette` (plus the
 *  data-theme / data-contrast-profile the runtime would put on <html>), so
 *  the miniature is painted by the THEME'S OWN token block — the same CSS the
 *  real app uses. No colour is copied into this file. */
function snip() {
  const dot = (accent) => el('span', { class: accent ? 'snip-dot snip-dot-accent' : 'snip-dot' });
  const line = (w) => el('span', { class: `snip-line snip-line-${w}` });
  return el('span', { class: 'theme-snip', 'aria-hidden': 'true' }, [
    el('span', { class: 'snip-rail' }, [dot(false), dot(false), dot(true)]),
    el('span', { class: 'snip-list' }, [line('w'), line('m'), line('w'), line('s')]),
    el('span', { class: 'snip-chat' }, [
      el('span', { class: 'snip-bubble snip-bot' }, [line('w'), line('m')]),
      el('span', { class: 'snip-bubble snip-user' }, [line('m')]),
      el('span', { class: 'snip-send' }),
    ]),
  ]);
}

function card(ui, t) {
  const mode = t.ground === 'light' ? 'light' : 'dark';
  return el('button', {
    class: 'theme-card',
    type: 'button',
    role: 'radio',
    'data-palette': t.slug,
    'data-theme': DATA_THEME[t.ground] || 'dark',
    'data-contrast-profile': t.contrastProfile || 'standard',
    'aria-checked': 'false',
    tabindex: '-1',
    onclick: () => ui.set(t.slug),
  }, [
    snip(),
    el('span', { class: 'theme-card-meta' }, [
      el('span', { class: 'theme-card-name', text: t.name }),
      el('span', { class: 'theme-card-mode', 'data-i18n': MODE_KEY[mode], text: MODE_FALLBACK[mode] }),
    ]),
    el('span', { class: 'theme-check', 'aria-hidden': 'true' }, [spriteIcon('check', 12)]),
  ]);
}

/** Move the checked state to `slug`. The checked card is the tab stop; the
 *  rest are reachable with the arrow keys, radio-group style. */
function paintSelection(slug) {
  for (const g of galleries()) {
    const cards = [...g.querySelectorAll('.theme-card')];
    const has = cards.some((b) => b.dataset.palette === slug);
    // The theme in use is never hidden in a closed drop-down, also when it was set elsewhere.
    if (has && g === moreGrid) document.getElementById('theme-more').open = true;
    cards.forEach((b, i) => {
      const on = b.dataset.palette === slug;
      b.setAttribute('aria-checked', String(on));
      // A group with nothing chosen is entered at its first card.
      b.tabIndex = on || (!has && i === 0) ? 0 : -1;
    });
  }
}

function buildGallery(ui) {
  grid = document.getElementById('theme-grid');
  if (!grid) return;
  const themes = ui.list();
  const core = themes.filter((t) => t.set === 'core');
  const extra = themes.filter((t) => t.set !== 'core');
  moreGrid = document.getElementById('theme-grid-more');
  const more = document.getElementById('theme-more');
  // Without the drop-down (an older page) every theme stays in the one grid.
  const split = !!(moreGrid && more && core.length && extra.length);
  // Each card previews its theme by its own data-palette, Purple included: since ThemeForge
  // 2.1 the base theme has its own [data-palette="purple"] block, so the card no longer
  // inherits the page's palette and needs no tokens copied onto it.
  grid.replaceChildren(...(split ? core : themes).map((t) => card(ui, t)));
  // The opt-in themes wait behind "More themes", named in its line, so the six DisPatch has
  // always shipped are the choice you see. It starts open when one of the others is in use.
  if (split) {
    moreGrid.replaceChildren(...extra.map((t) => card(ui, t)));
    const names = document.getElementById('theme-more-names');
    if (names) names.textContent = extra.map((t) => t.name).join(', ');
    more.hidden = false;
  } else {
    moreGrid = null;
  }
  paintSelection(ui.current());
  // theme.js runs from <head>, before any dictionary exists, so the badges
  // carry English until the boot pass translates the document. Translating the
  // grid here covers the case where this module rebuilds it later.
  for (const g of galleries()) {
    if (hasDictionary()) applyDom(g);
    wireKeys(ui, g);
  }
}

/** The grids on screen: the core themes, and the opt-in ones when they have their own. */
const galleries = () => [grid, moreGrid].filter(Boolean);

function wireKeys(ui, group) {
  // ←/→ (or ↑/↓) walk the group and apply as they go, the way a radio group
  // behaves; Home/End jump. Direction follows the writing direction so an RTL
  // locale's "next" is left, matching wireSettingsTabs().
  group.addEventListener('keydown', (e) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const slugs = [...group.querySelectorAll('.theme-card')].map((c) => c.dataset.palette);
    const rtl = document.documentElement.getAttribute('dir') === 'rtl';
    const fwd = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
    const back = e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
    const on = e.target && e.target.dataset ? slugs.indexOf(e.target.dataset.palette) : -1;
    const cur = Math.max(0, on >= 0 ? on : slugs.indexOf(ui.current()));
    let next = cur;
    if (fwd) next = (cur + 1) % slugs.length;
    else if (back) next = (cur - 1 + slugs.length) % slugs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = slugs.length - 1;
    e.preventDefault();
    ui.set(slugs[next]);
    const b = group.querySelector(`.theme-card[data-palette="${slugs[next]}"]`);
    if (b) b.focus();
  });
}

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
  const b = document.getElementById('theme-toggle');
  if (b) b.replaceChildren(railIcon(RAIL_ICONS.palette));
  const ui = runtime();
  if (!ui) return;
  buildGallery(ui);
  fillRevision(ui);
  ui.onChange((detail) => paintSelection(detail.slug));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
