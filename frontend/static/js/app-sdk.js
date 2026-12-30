// DisPatch app SDK — the ONE module an app page (or an app's thread hook)
// imports from the shell.
//
// Contract: docs/design/2026-09-25-apps.md, "Frontend contract". An app is a
// trusted package under apps/<id>/: its page is served at /apps/<id>/ and
// framed by the shell WITHOUT a sandbox (same origin), so it can call its own
// API with the operator's session cookie. Everything that page needs from the
// shell comes through here, so the shell's internals (api.js, i18n.js,
// main.js) can change without breaking an app:
//
//   api(path, {method, body, query, signal})   same-origin JSON fetch
//   DecoyError                                  deprecated, never thrown
//   t(key, vars) / ready() / has(key)           the app's own locale files
//   theme()                                     the shell's palette + light/dark
//   openThread(id, hint?) / close() / toast(text, isError?) / setTitle(text)
//                                               asks the shell (postMessage)
//   onMessage(fn)                               messages FROM the shell
//   ownWindow()                                 ties a page in its own window to the sign-in
//   win.setStatus/setBadge/attention/setUnsaved/setBusy/minimize/onState/state
//                                               the tool window (docs/design/app-windows.md)
//
// Plus a few DOM helpers re-exported from the shell's util.js (el, railIcon,
// iconLabel, RAIL_ICONS) so an app's chrome is drawn with the same line icons
// as the rail — and a date formatter that follows the shell's language.
//
// Two ways this module runs:
//   1. Inside an app page (/apps/<id>/…): the app id comes from the path, the
//      module-level t()/ready() load /apps/<id>/locales/<lang>.json.
//   2. Inside the SHELL, imported by main.js and by an app's thread hook: the
//      path says nothing about an app, so main.js builds a bound instance with
//      forApp(id) and hands it to the hook's mount().
// Nothing runs at import time except reading location.pathname: no fetch, no
// listener, no DOM write (it is in the sw.js SHELL and imported by main.js).

import { el, railIcon, iconLabel, RAIL_ICONS } from './util.js?v=25';
import { createWakeCover, onSessionNews } from './wake-cover.js?v=1';

export { el, railIcon, iconLabel, RAIL_ICONS };

// ---------------------------------------------------------------------------
// Shared settings — the SAME keys the shell uses. Kept literal (not imported
// from i18n.js/theme.js) so this module never pulls the shell's runtime into
// an app page; tests/app-sdk.test.js pins them against index.html.
// ---------------------------------------------------------------------------

/** localStorage key the shell's language choice lives under (js/i18n.js). */
export const LANG_KEY = 'dispatch-lang';
/** localStorage key the shell's palette lives under (index.html's
 *  ui-theme.js `data-storage-key`). */
export const PALETTE_KEY = 'dispatch-palette';
/** The shell's default palette (index.html's ui-theme.js `data-default`). */
const DEFAULT_PALETTE = 'glacier';
/** The eight shipped languages, same list as i18n.js and the no-FOUC script. */
export const SUPPORTED_LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];
const RTL = new Set(['ar', 'he', 'fa', 'ur', 'yi', 'dv', 'ckb']);
/** Stylesheets an app page needs to look like the shell, in index.html order
 *  (tokens + the DisPatch adapter). app.css is deliberately NOT here: it is
 *  the shell's own layout, not a theme. */
const THEME_CSS = [
  '/static/theme.css?v=13',
  '/static/ui-theme/ui-theme.css',
  '/static/ui-theme/adapters/dispatch-extra.css',
];
const THEME_ATTRS = ['data-palette', 'data-theme', 'data-contrast-profile'];
/** Text size and Motion (js/display-prefs.js; rules in theme.css): a page sized in rem follows. */
const PREF_ATTRS = ['data-text-size', 'data-motion'];
const PREF_KEYS = { 'data-text-size': ['dispatch-text-size', ['large', 'larger']], 'data-motion': ['dispatch-motion', ['reduce']] };
const ID_RE = /^[a-z0-9-]{1,40}$/;

/** `/apps/<id>/…` → `<id>`, else null. */
export function appIdFromPath(pathname) {
  const m = /^\/apps\/([a-z0-9-]{1,40})(?:\/|$)/.exec(String(pathname || ''));
  return m ? m[1] : null;
}

const HERE = (() => {
  try { return typeof location !== 'undefined' ? location : null; } catch { return null; }
})();
/** This page's app id, or null inside the shell. */
export const APP_ID = HERE ? appIdFromPath(HERE.pathname) : null;

// ---------------------------------------------------------------------------
// api()
// ---------------------------------------------------------------------------

/** DEPRECATED (3.x): the old Safe-Mode 403. 4.0 has no Restricted tier, so api() never
 *  throws it any more; the class stays exported (here and by ext-sdk.js) because it is
 *  public add-on API, and `err instanceof DecoyError` in an older add-on simply never
 *  matches. A refused call is a plain Error with `status` 403. */
export class DecoyError extends Error {
  constructor(message = 'Unlock for full access') {
    super(message);
    this.name = 'DecoyError';
    this.status = 403;
    this.decoy = true;
  }
}

function detailText(body, status) {
  const d = body && body.detail;
  if (typeof d === 'string' && d) return d;
  if (Array.isArray(d) && d.length) {
    return d.map((x) => (x && (x.msg || x.message)) || JSON.stringify(x)).join('; ');
  }
  if (d && typeof d === 'object') return d.message || JSON.stringify(d);
  if (body && typeof body.message === 'string' && body.message) return body.message;
  return `HTTP ${status}`;
}

/** Same-origin JSON request. Resolves to the parsed body (null for 204);
 *  throws an Error carrying `status`,
 *  `body` and the server's `detail` as its message. A network failure throws
 *  the platform's TypeError with `status` undefined. */
export async function api(path, { method = 'GET', body, query, signal, headers } = {}) {
  const p = String(path || '');
  // Relative to THIS origin only: an absolute or protocol-relative URL here
  // would carry the session cookie's authority to somewhere else.
  if (!p.startsWith('/') || p.startsWith('//')) throw new Error(`api(): path must start with "/": ${p}`);
  let url = p;
  if (query) {
    const qs = query instanceof URLSearchParams ? query : new URLSearchParams(
      Object.entries(query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]),
    );
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }
  const init = { method: String(method).toUpperCase(), credentials: 'same-origin', headers: { Accept: 'application/json', ...(headers || {}) } };
  if (signal) init.signal = signal;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch { data = null; }
  }
  if (res.ok) return data;
  const err = new Error(detailText(data, res.status));
  err.status = res.status;
  err.body = data;
  throw err;
}

// ---------------------------------------------------------------------------
// i18n — an app's own locale files, flat keys, English fallback.
// ---------------------------------------------------------------------------

function pickLang(tag) {
  const base = String(tag || '').toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGS.includes(base) ? base : null;
}

/** The shell's language: the stored choice, then the browser's list, then en.
 *  The same resolution index.html's no-FOUC script and i18n.js perform. */
export function shellLang() {
  let lang = null;
  try { lang = pickLang(localStorage.getItem(LANG_KEY)); } catch { /* storage blocked */ }
  if (!lang && typeof navigator !== 'undefined') {
    const prefs = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || 'en'];
    for (const p of prefs) { lang = pickLang(p); if (lang) break; }
  }
  return lang || 'en';
}

function interpolate(str, vars, lang) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return whole;
    const v = vars[name];
    if (v == null) return '';
    if (typeof v === 'number' && Number.isFinite(v)) {
      try { return new Intl.NumberFormat(lang).format(v); } catch { return String(v); }
    }
    return String(v);
  });
}

/** An i18n instance for one app. `t` never throws and never returns blank:
 *  active language → English → the key itself. */
export function createI18n(appId) {
  const st = { lang: 'en', dict: null, en: null, loading: null, loadedFor: null };
  const listeners = new Set();
  const base = appId && ID_RE.test(appId) ? `/apps/${appId}/locales/` : null;

  async function fetchDict(lang) {
    if (!base) return null;
    try {
      const r = await fetch(`${base}${lang}.json`, { credentials: 'same-origin' });
      if (!r.ok) return null;
      const d = await r.json();
      return d && typeof d === 'object' ? d : null;
    } catch { return null; }
  }

  let seq = 0;
  function load(lang) {
    const want = pickLang(lang) || 'en';
    if (st.loadedFor === want && st.dict && !st.loading) return Promise.resolve(api_);
    if (st.loading && st.loading.lang === want) return st.loading.p;
    const mine = ++seq;
    const p = (async () => {
      const en = st.en || await fetchDict('en');
      const dict = want === 'en' ? en : await fetchDict(want);
      // A newer load() superseded this one while it was out: the newest
      // request wins, whatever order the responses arrive in.
      if (mine !== seq) return api_;
      st.en = en;
      st.dict = dict || en;
      st.lang = want;
      st.loadedFor = want;
      st.loading = null;
      for (const fn of listeners) { try { fn(want); } catch { /* a listener is not our problem */ } }
      return api_;
    })();
    // The IIFE may already have finished synchronously (everything cached);
    // only record it as in flight while it actually is.
    if (st.loadedFor !== want || mine !== seq) st.loading = { lang: want, p };
    return p;
  }

  function lookup(dict, key) {
    if (!dict || !Object.prototype.hasOwnProperty.call(dict, key)) return null;
    return dict[key];
  }

  function pick(value, vars) {
    // A plural object ({one, other, …}) is chosen by `count`, like the shell.
    if (value && typeof value === 'object' && !Array.isArray(value) && 'other' in value) {
      const n = vars && typeof vars.count === 'number' ? vars.count : null;
      if (n == null) return value.other;
      let cat = 'other';
      try { cat = new Intl.PluralRules(st.lang).select(Math.abs(n)); } catch { /* keep other */ }
      return value[cat] != null ? value[cat] : value.other;
    }
    return value;
  }

  const api_ = {
    t(key, vars) {
      if (!key) return '';
      let raw = pick(lookup(st.dict, key), vars);
      if (raw == null) raw = pick(lookup(st.en, key), vars);
      if (raw == null) return String(key);
      return interpolate(String(raw), vars, st.lang);
    },
    has(key) { return lookup(st.dict, key) != null; },
    /** Load the dictionaries for `lang` (default: the shell's). */
    ready(lang) { return load(lang || shellLang()); },
    lang() { return st.lang; },
    dir() { return RTL.has(st.lang) ? 'rtl' : 'ltr'; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Locale-aware date + time for an ISO string (empty for garbage). */
    dateTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      try {
        return new Intl.DateTimeFormat(st.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
      } catch { return d.toISOString(); }
    },
  };
  return api_;
}

/** A bound {api, t, has, ready, lang, dateTime} for app `id` — what main.js
 *  hands to an app's thread hook, which runs in the shell document where the
 *  path names no app. */
export function forApp(id) {
  const i18n = createI18n(id);
  return {
    appId: id,
    api,
    t: i18n.t,
    has: i18n.has,
    ready: i18n.ready,
    lang: i18n.lang,
    dateTime: i18n.dateTime,
  };
}

const pageI18n = createI18n(APP_ID);

/** Translate a key from this app's locale files. */
export const t = (key, vars) => pageI18n.t(key, vars);
/** True when the active language (not just English) has the key. */
export const has = (key) => pageI18n.has(key);
/** The active language code. */
export const lang = () => pageI18n.lang();
/** Locale-aware date + time. */
export const dateTime = (iso) => pageI18n.dateTime(iso);

/** Load this app's dictionaries for the shell's language and stamp
 *  <html lang/dir>. Await it before the first render. Safe to call again. */
export async function ready(language) {
  await pageI18n.ready(language);
  if (APP_ID && typeof document !== 'undefined') {
    document.documentElement.setAttribute('lang', pageI18n.lang());
    document.documentElement.setAttribute('dir', pageI18n.dir());
  }
  wirePage();
  wireWindow();
  return pageI18n;
}

// ---------------------------------------------------------------------------
// Messaging — app page ⇄ shell. Same origin only, parent only.
// ---------------------------------------------------------------------------

function inFrame() {
  try { return typeof window !== 'undefined' && window.parent && window.parent !== window; } catch { return false; }
}

function post(name, payload = {}) {
  if (!inFrame()) return false;
  try {
    // targetOrigin is OUR origin: the message is never delivered to a parent
    // that is somebody else's page framing this one.
    window.parent.postMessage({ ...payload, type: `dispatch:${name}` }, location.origin);
    return true;
  } catch { return false; }
}

const handlers = new Set();
let messageWired = false;
function wireMessages() {
  if (messageWired || typeof window === 'undefined') return;
  messageWired = true;
  window.addEventListener('message', async (ev) => {
    // Only the shell that framed us, and only from our own origin.
    if (ev.origin !== location.origin) return;
    if (!inFrame() || ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || !msg.type.startsWith('dispatch:')) return;
    if (msg.type === 'dispatch:theme') applyTheme(msg);
    // The shell switched language: load the new dictionaries BEFORE telling
    // the page, so a handler that re-renders reads the new strings.
    if (msg.type === 'dispatch:lang' && APP_ID) {
      const want = pickLang(msg.lang);
      if (!want || want === pageI18n.lang()) return;
      await ready(want);
    }
    for (const fn of handlers) { try { fn(msg); } catch (e) { console.error('[app-sdk] onMessage handler', e); } }
  });
}

/** Subscribe to messages from the shell: `dispatch:theme`, `dispatch:lang`
 *  (after this module has already switched the dictionaries) and
 *  `dispatch:frame` (a live `app:<id>:*` WebSocket frame). Returns an
 *  unsubscribe function. */
export function onMessage(fn) {
  wireMessages();
  handlers.add(fn);
  return () => handlers.delete(fn);
}

let pageWired = false;
function wirePage() {
  if (pageWired || !APP_ID) return;
  pageWired = true;
  wireMessages();
}

/** Ask the shell to close this app and open a chat thread. `hint` is a small
 *  JSON object handed to the thread's hook (e.g. {job_id}). */
export function openThread(threadId, hint) {
  if (!threadId) return false;
  const msg = { threadId: String(threadId) };
  if (hint && typeof hint === 'object') msg.hint = hint;
  return post('open-thread', msg);
}
/** Ask the shell to open its own picture viewer (zoom, pan, swipe and arrow keys,
 *  download, options, Esc, Back, No-Image Mode) on a picture set, in list order. Each item
 *  is {src, id?, name?, caption?, downloadUrl?, info?} with a same-origin path; `info` feeds the
 *  details: {prompt, model, workflow, seed, created, source, bot}, strings. `actions`
 *  ([{id, label, icon?, danger?}], at most 8) are buttons in the options sheet: the shell
 *  answers a press with {type: 'dispatch:lightbox-action', action, id} (onMessage), and the
 *  page runs the action itself. */
export function lightbox(items, index = 0, { actions = [] } = {}) {
  const list = (Array.isArray(items) ? items : []).map((it) => {
    const row = {
      src: String(it && it.src || ''), name: String(it && it.name || ''),
      caption: String(it && it.caption || ''), downloadUrl: String(it && it.downloadUrl || ''),
      id: String(it && it.id || ''),
      // The copy the page's own list has loaded: the viewer shows it for a neighbour instead
      // of downloading that neighbour's original.
      thumb: String(it && it.thumb || ''),
    };
    if (it && it.info && typeof it.info === 'object') {
      row.info = {};
      for (const [k, v] of Object.entries(it.info)) {
        if (typeof v === 'string' || typeof v === 'number') row.info[k] = String(v);
      }
    }
    return row;
  });
  const acts = (Array.isArray(actions) ? actions : []).slice(0, 8).map((a) => ({
    id: String(a && a.id || ''), label: String(a && a.label || ''), icon: String(a && a.icon || ''), danger: !!(a && a.danger),
  }));
  return list.length ? post('lightbox', { items: list, index: Number(index) || 0, actions: acts }) : false;
}
/** Ask the shell to close this app's pane. */
export function close() { return post('close'); }
/** Ask the shell to show a toast. */
export function toast(text, isError = false) { return post('toast', { text: String(text || ''), error: !!isError }); }
/** Ask the shell to retitle this app's pane header. */
export function setTitle(text) { return post('set-title', { text: String(text || '') }); }

// ---------------------------------------------------------------------------
// win — the tool-window SDK (docs/design/app-windows.md, section 6). Frame -> shell
// {type:'dispatch:window', op, value}; shell -> frame {type:'dispatch:window-state',
// state:'open'|'min', layout}. Every call is a quiet no-op when not framed.
// ---------------------------------------------------------------------------

const WIN_STATES = ['open', 'min'];
const WIN_LAYOUTS = ['float', 'left', 'right', 'full', 'sheet'];
const WIN_STATUS_MAX = 40;
let winState = null;
const winListeners = new Set();
let winWired = false;

function winOp(op, value) { return post('window', { op, value }); }
function winCount(n) {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v > 0 ? Math.min(v, 999999) : 0;
}

function wireWindow() {
  if (winWired || typeof window === 'undefined') return;
  winWired = true;
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin) return;
    if (!inFrame() || ev.source !== window.parent) return;
    const m = ev.data;
    if (!m || typeof m !== 'object' || m.type !== 'dispatch:window-state') return;
    if (!WIN_STATES.includes(m.state) || !WIN_LAYOUTS.includes(m.layout)) return;
    winState = { state: m.state, layout: m.layout };
    for (const fn of winListeners) { try { fn({ ...winState }); } catch (e) { console.error('[app-sdk] win.onState handler', e); } }
  });
}

export const win = {
  /** Short status on the pill and under the title (<= 40 chars; '' clears). */
  setStatus(text) { return winOp('status', String(text == null ? '' : text).slice(0, WIN_STATUS_MAX)); },
  /** A count on the pill (null/0 clears). */
  setBadge(n) { return winOp('badge', n == null ? null : winCount(n)); },
  /** A dot on the pill while minimised. */
  attention() { return winOp('attention', true); },
  /** Close asks first while true. */
  setUnsaved(flag) { return winOp('unsaved', !!flag); },
  /** Running jobs (0 = idle); Close asks first while busy. */
  setBusy(n) { return winOp('busy', winCount(n)); },
  /** The app's own "back to chat". */
  minimize() { return winOp('minimize', true); },
  /** Subscribe to {state, layout} changes; returns an unsubscribe function. */
  onState(fn) {
    wireWindow();
    winListeners.add(fn);
    // Subscribed after the shell's post-load message: hear the known state now.
    if (winState) { try { fn({ ...winState }); } catch (e) { console.error('[app-sdk] win.onState handler', e); } }
    return () => winListeners.delete(fn);
  },
  /** Last known {state, layout}, or null. */
  state() { wireWindow(); return winState ? { ...winState } : null; },
};

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

// Ground → data-theme, as ui-theme.js derives it. Only used when the page is
// opened on its own (a new tab): framed, the shell's own attributes are copied.
const DATA_THEME = { oled: 'amoled', dark: 'dark', light: 'light' };
let groundBySlug = null;
let profileBySlug = null;   // slug -> contrastProfile (standard|high|night), from themes.json

function readShellTheme() {
  // Framed by the shell: copy exactly what its theme runtime stamped.
  if (inFrame()) {
    try {
      const root = window.parent.document.documentElement;
      const out = {};
      for (const a of [...THEME_ATTRS, ...PREF_ATTRS]) out[a] = root.getAttribute(a);
      return out;
    } catch { /* not readable — fall through to storage */ }
  }
  let slug = null;
  try { slug = localStorage.getItem(PALETTE_KEY); } catch { /* blocked */ }
  slug = slug || DEFAULT_PALETTE;
  const ground = groundBySlug && groundBySlug[slug];
  const prefs = {};
  for (const [a, [key, ok]] of Object.entries(PREF_KEYS)) {
    let v = null;
    try { v = localStorage.getItem(key); } catch { /* blocked */ }
    prefs[a] = ok.includes(v) ? v : null;
  }
  return {
    ...prefs,
    // Purple is the :root base in ui-theme.css and carries no attribute.
    'data-palette': slug === 'purple' ? null : slug,
    'data-theme': DATA_THEME[ground] || 'dark',
    'data-contrast-profile': (profileBySlug && profileBySlug[slug]) || (slug === 'night-red' ? 'night' : 'standard'),
  };
}

/** Put a theme on this document. Accepts either the attribute map or the
 *  shell's `dispatch:theme` message ({palette, theme, contrast, textSize, motion}; an absent
 *  textSize or motion is left as it is). */
export function applyTheme(src) {
  if (typeof document === 'undefined' || !src) return;
  const attrs = 'palette' in src || 'theme' in src
    ? { 'data-palette': src.palette, 'data-theme': src.theme, 'data-contrast-profile': src.contrast, 'data-text-size': src.textSize, 'data-motion': src.motion }
    : src;
  const root = document.documentElement;
  for (const a of [...THEME_ATTRS, ...PREF_ATTRS]) {
    const v = attrs[a];
    if (v === undefined && PREF_ATTRS.includes(a)) continue;
    if (v == null || v === '') root.removeAttribute(a);
    else root.setAttribute(a, String(v));
  }
}

function ensureThemeLinks() {
  const head = document.head;
  if (!head) return;
  // Before the page's own stylesheets, so the app's rules win ties — the same
  // order index.html uses (tokens, then components).
  const first = head.querySelector('link[rel="stylesheet"]');
  for (const href of THEME_CSS) {
    if (head.querySelector(`link[data-app-sdk-theme="${href}"]`)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.appSdkTheme = href;
    if (first) head.insertBefore(link, first); else head.append(link);
  }
}

let themeWired = false;
/** Theme this page like the shell and keep it in step: a palette change in
 *  the shell arrives as a `storage` event (another same-origin document wrote
 *  the key) and as a `dispatch:theme` message. */
export function theme() {
  if (typeof document === 'undefined') return;
  ensureThemeLinks();
  applyTheme(readShellTheme());
  if (themeWired) return;
  themeWired = true;
  wireMessages();
  window.addEventListener('storage', (ev) => {
    if (ev.key === null || ev.key === PALETTE_KEY || Object.values(PREF_KEYS).some(([k]) => k === ev.key)) applyTheme(readShellTheme());
  });
  if (!inFrame()) {
    // Standalone: learn each palette's ground so light palettes read light.
    fetch('/static/ui-theme/themes.json', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || !Array.isArray(j.themes)) return;
        groundBySlug = Object.fromEntries(j.themes.map((x) => [x.slug, x.ground]));
        profileBySlug = Object.fromEntries(j.themes.map((x) => [x.slug, x.contrastProfile]));
        applyTheme(readShellTheme());
      })
      .catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// A window of its own
// ---------------------------------------------------------------------------

const COVER_CSS = '/static/wake-cover.css?v=1';
/** How often a page in view asks whether its session still stands. The status call is not "use"
 *  (it does not keep a session alive), and it is the only word such a page gets when no DisPatch
 *  tab is open. */
const ASK_EVERY_MS = 30000;

const hasSignIn = (s) => !!(s.claimed || s.pin_set);
const who = (s) => JSON.stringify([hasSignIn(s), !!s.signed_in, (s.profile && s.profile.id) || '']);

/**
 * Tie this page to the DisPatch sign-in when it is on its own (a tab or window; framed, the shell
 * covers and locks the whole page and this does nothing). Coming back to it, or a lock, sign-out
 * or profile switch in another tab, covers the page until the server has said who this is. The
 * same profile: it is shown again. Anybody else: it stays covered and is loaded again, and the
 * server sends whoever may not open it to the sign-in page (/auth/portal). Call it once, before
 * the page draws anything of the profile.
 */
export function ownWindow({ restart = () => window.location.reload(), every = ASK_EVERY_MS, pause = 1500 } = {}) {
  if (typeof document === 'undefined' || inFrame()) return null;
  if (!document.head.querySelector(`link[href="${COVER_CSS}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = COVER_CSS;
    document.head.append(link);
  }
  const ask = async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store', signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  // Whose page this is. If that cannot be learned, or somebody signed in or out while it was being
  // asked, the next check starts the page over.
  let mine = null;
  let open = false;            // an install without a sign-in has nothing to cover, yet
  let news = false;
  const first = (async () => {
    for (let tries = 0; tries < 3 && !news; tries += 1) {
      if (tries) await new Promise((r) => setTimeout(r, pause));
      const s = await ask().catch(() => null);
      if (s && !news) { mine = who(s); open = !hasSignIn(s); return; }
    }
  })();
  const wake = createWakeCover({
    ask,
    restart,
    settled: async (s) => {
      await first;
      if (who(s) !== mine) throw new Error('the session changed');
    },
  });
  // Without the cover: only an answer that this is somebody else (or that there is a sign-in now) matters.
  const quietly = async () => {
    const s = await ask().catch(() => null);
    await first;
    if (s && who(s) !== mine && !wake.covered()) wake.check();
  };
  const again = () => { if (open) quietly(); else wake.check(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') again(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) again(); });
  onSessionNews(() => { if (mine === null) news = true; again(); });
  const asking = setInterval(() => { if (!document.hidden && !wake.covered()) quietly(); }, every);
  asking.unref?.();            // under Node (the tests) it keeps no process alive
  return wake;
}

// Test hook: reset module state between jsdom cases.
export function _resetForTest() {
  handlers.clear();
  messageWired = false;
  pageWired = false;
  winWired = false;
  winState = null;
  winListeners.clear();
  themeWired = false;
  groundBySlug = null;
  profileBySlug = null;
}
