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

/** The base theme (Purple) has no `[data-palette="…"]` block: its tokens are the `:root`
 *  defaults, so its card inherited whatever palette was active and showed a light
 *  preview under a light theme. Its card gets those `:root` tokens from the stylesheet
 *  itself (CSSOM, so CSP and the no-copied-colours rule both hold). */
function eachStyleRule(rules, fn, inMedia = false) {
  for (const r of rules) {
    if (r.cssRules && !r.selectorText) {
      // @layer always; @media only when it applies now (prefers-contrast: more re-points
      // every palette's lines, and the base card must follow it like the others).
      if (!r.media) eachStyleRule(r.cssRules, fn, inMedia);
      else if (window.matchMedia(r.media.mediaText).matches) eachStyleRule(r.cssRules, fn, true);
    } else if (r.selectorText) fn(r, inMedia);
  }
}
function paintBaseCards(cards) {
  const own = new Set();
  let base = null;
  const every = [];                       // rules for every palette inside a matching @media
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    eachStyleRule(rules, (r, inMedia) => {
      for (const m of r.selectorText.matchAll(/\[data-palette="([^"]+)"\]/g)) own.add(m[1]);
      if (!base && !inMedia && r.selectorText.trim() === ':root' && r.style.getPropertyValue('--surface-0')) base = r.style;
      else if (inMedia && /\[data-palette\](?!=)/.test(r.selectorText)) every.push(r.style);
    });
  }
  if (!base) return;
  for (const c of cards) {
    if (own.has(c.dataset.palette)) continue;
    for (const style of [base, ...every]) {
      for (const prop of style) if (prop.startsWith('--')) c.style.setProperty(prop, style.getPropertyValue(prop));
    }
  }
}

/** Move the checked state to `slug`. The checked card is the tab stop; the
 *  rest are reachable with the arrow keys, radio-group style. */
function paintSelection(slug) {
  if (!grid) return;
  for (const b of grid.querySelectorAll('.theme-card')) {
    const on = b.dataset.palette === slug;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
}

function buildGallery(ui) {
  grid = document.getElementById('theme-grid');
  if (!grid) return;
  const themes = ui.list();
  const nodes = [];
  themes.forEach((t, i) => {
    // The opt-in themes follow the core set behind a labelled rule, so the
    // six DisPatch has always shipped read as the main choice.
    if (t.set !== 'core' && (i === 0 || themes[i - 1].set === 'core')) {
      nodes.push(el('h4', {
        class: 'set-card-title', role: 'presentation',
        'data-i18n': 'settings.theme_more', text: 'More themes',
      }));
    }
    nodes.push(card(ui, t));
  });
  grid.replaceChildren(...nodes);
  paintBaseCards(grid.querySelectorAll('.theme-card'));
  paintSelection(ui.current());
  // theme.js runs from <head>, before any dictionary exists, so the badges
  // carry English until the boot pass translates the document. Translating the
  // grid here covers the case where this module rebuilds it later.
  if (hasDictionary()) applyDom(grid);

  // ←/→ (or ↑/↓) walk the group and apply as they go, the way a radio group
  // behaves; Home/End jump. Direction follows the writing direction so an RTL
  // locale's "next" is left, matching wireSettingsTabs().
  grid.addEventListener('keydown', (e) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const slugs = ui.list().map((t) => t.slug);
    const rtl = document.documentElement.getAttribute('dir') === 'rtl';
    const fwd = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
    const back = e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
    const cur = Math.max(0, slugs.indexOf(ui.current()));
    let next = cur;
    if (fwd) next = (cur + 1) % slugs.length;
    else if (back) next = (cur - 1 + slugs.length) % slugs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = slugs.length - 1;
    e.preventDefault();
    ui.set(slugs[next]);
    const b = grid.querySelector(`.theme-card[data-palette="${slugs[next]}"]`);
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
