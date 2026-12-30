// What DisPatch adds to ThemeForge's picture viewer (UIComponents.viewer, ui-theme/parts/ui-viewer.js):
// which pictures and words an app page may send it, what the details say about a picture, and the
// words for them on a page that is not the shell. The viewer itself (stepping, zoom, swipe, the
// options sheet, download, Back, Escape) is the kit's. Used by main.js and by Image Studio.

/** The kit's own name for "the options stay open beside the picture". */
export const DETAILS_KEY = 'ui-viewer-details';

/** Carry the choice the app's former viewer stored over to the kit's key, once. */
export function adoptDetailsChoice() {
  try {
    const old = localStorage.getItem('dispatch-lightbox-details');
    if (old === null) return;
    if (localStorage.getItem(DETAILS_KEY) === null) localStorage.setItem('ui-viewer-details', old);
    localStorage.removeItem('dispatch-lightbox-details');
  } catch { /* storage off: a nicety */ }
}

// ---- what an app page may send (it crosses a postMessage) -----------------------------------

/** Is `url` something the shell may be asked to show: a same-origin path. */
export function safeGalleryUrl(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')
    && !/[\u0000-\u001f\\]/.test(url) && url.length <= 2048;
}

const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ACTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** The icons an app may name for its actions (ThemeForge sprite symbols). */
export const ACTION_ICONS = ['send', 'user', 'paperclip', 'trash', 'copy', 'download', 'pencil',
  'refresh-cw', 'sparkles', 'image', 'link', 'external-link'];

/**
 * An app page's per-picture actions for the viewer's options sheet (Image Studio: use as
 * reference, send to a chat, set as an avatar, delete from here). The viewer only shows them
 * and hands the chosen id back to the page, which runs its own code with its own server
 * checks: an action is a button, never a privilege. At most 8; text only.
 */
export function normalizeActions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const a of raw.slice(0, 8)) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !ACTION_ID_RE.test(a.id) || seen.has(a.id)) continue;
    const label = typeof a.label === 'string' ? a.label.trim().slice(0, 60) : '';
    if (!label) continue;
    seen.add(a.id);
    out.push({ id: a.id, label, icon: ACTION_ICONS.includes(a.icon) ? a.icon : '', danger: a.danger === true });
  }
  return out;
}

/**
 * An app page's gallery request, validated: at most 200 same-origin items, a clamped index,
 * short text. Returns null when there is nothing showable.
 */
export function normalizeGalleryRequest(msg) {
  const raw = msg && Array.isArray(msg.items) ? msg.items.slice(0, 200) : [];
  const items = [];
  const want = Math.trunc(Number(msg && msg.index)) || 0;
  let index = want;
  raw.forEach((it, i) => {
    const src = it && it.src;
    if (!safeGalleryUrl(src)) { if (i < want) index -= 1; return; }
    items.push({
      src,
      // The size the page's list already shows (and has loaded), for the neighbours' preview.
      thumb: safeGalleryUrl(it.thumb) ? it.thumb : '',
      id: typeof it.id === 'string' && ITEM_ID_RE.test(it.id) ? it.id : '',
      downloadUrl: safeGalleryUrl(it.downloadUrl) ? it.downloadUrl : src,
      downloadName: typeof it.name === 'string' ? it.name.slice(0, 120) : '',
      caption: typeof it.caption === 'string' ? it.caption.slice(0, 1500) : '',
      info: cleanInfo(it.info),
    });
  });
  if (!items.length) return null;
  return { items, index: Math.min(items.length - 1, Math.max(0, index)), actions: normalizeActions(msg && msg.actions) };
}

// ---- what is said about a picture -----------------------------------------------------------

/** A gallery item's `info` from an app page (Image Studio), strings only and capped. */
export function cleanInfo(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, cap] of [['prompt', 4000], ['model', 120], ['workflow', 120], ['seed', 40],
    ['created', 40], ['source', 60], ['bot', 60], ['prompt_sent', 120]]) {
    const v = raw[k];
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) out[k] = String(v).slice(0, cap);
  }
  return out;
}

/** What a chat message's metadata says about how its picture was made, as `info` fields:
 *  a [[pic:]] job (`kind: image_job`: prompt, workflow, seed) or a picture sent from Image
 *  Studio (`source: image-studio`: prompt, model, seed). null for any other message. One
 *  helper, so the two kinds read the same way and cannot drift. */
export function generatedInfo(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const keys = meta.kind === 'image_job' ? ['prompt', 'workflow', 'seed']
    : meta.source === 'image-studio' ? ['prompt', 'model', 'seed'] : null;
  if (!keys) return null;
  const out = cleanInfo(Object.fromEntries(keys.filter((k) => meta[k] != null).map((k) => [k, meta[k]])));
  // A Studio picture made with the provider's optimizer on: the drawn prompt may differ from this one.
  if (meta.source === 'image-studio' && meta.optimizer === true) out.optimizer = true;
  return out;
}

/** The prompt to show and copy: the generation prompt, else the caption. */
export function itemPrompt(item) {
  return String((item && item.info && item.info.prompt) || (item && item.caption) || '').trim();
}

const DETAIL_KEYS = ['created', 'source', 'bot', 'model', 'workflow', 'seed', 'prompt_sent'];

/** One of the app's picture records as an item of the kit's viewer. `t` names the details. */
export function viewerItem(item, t, isVideoUrl) {
  const info = item.info || {};
  const prompt = itemPrompt(item);
  const name = item.downloadName || '';
  // What a record knows about its kind goes through; the kit reads the address
  // and name for the rest. `video` only when it is known: unsaid is not "no".
  const known = {};
  for (const k of ['mime', 'size', 'type', 'render', 'note']) if (item[k] != null && item[k] !== '') known[k] = item[k];
  if (item.video != null) known.video = !!item.video;
  else if (isVideoUrl && isVideoUrl(item.src)) known.video = true;
  return {
    ...known,
    src: item.src,
    thumb: item.thumb || '',
    href: item.downloadUrl || item.src,
    name,
    // The text alternative: the prompt or caption, else the file name.
    alt: (prompt.length > 300 ? `${prompt.slice(0, 299)}…` : prompt) || name || t('msg.fullsize_alt'),
    text: prompt,
    textLabel: prompt ? t(info.prompt ? 'lightbox.d_prompt' : 'lightbox.d_caption') : '',
    copyLabel: t('lightbox.copy_prompt'),
    details: DETAIL_KEYS.filter((k) => info[k] != null && String(info[k]).trim() !== '')
      .map((k) => ({ label: t(`lightbox.d_${k}`), value: String(info[k]) })),
    data: item,
  };
}

function openInTab(src) {
  let url;
  try { url = new URL(src || '', window.location.href); } catch { return; }
  if (src && /^(https?|blob):$/.test(url.protocol)) window.open(url.href, '_blank', 'noopener,noreferrer');
}

/**
 * Show `items` in the kit's viewer, starting at `index`. `actions` are normalizeActions() rows;
 * `onAction(actionId, item)` gets the record back after the viewer has closed. Returns the
 * viewer's dialog, or null when there is nothing to show.
 */
export function openGallery({ items, index = 0, actions = [], onAction = null }, { t, isVideoUrl, hidden = false, onHidden } = {}) {
  const UI = window.UIComponents;
  if (!UI || !UI.viewer) {
    // The viewer did not load: the picture's own address in a new tab, so the click still
    // shows it. With pictures switched off (`hidden`) it says so instead.
    if (hidden) { if (onHidden) onHidden(); } else openInTab(items[index] && items[index].src);
    return null;
  }
  adoptDetailsChoice();
  return UI.viewer({
    items: items.map((it) => viewerItem(it, t, isVideoUrl)),
    index,
    actions: actions.map((a) => ({ ...a, icon: a.icon || 'sparkles' })),
    onAction: (id, record) => {
      if (!onAction) return;
      try { onAction(id, record); } catch (e) { console.warn('[viewer] action', e); }
    },
  });
}

// ---- words outside the shell ----------------------------------------------------------------
//
// The kit brings its own words. The details' names are the app's: a page on its own (Image
// Studio in its own window) reads them from the shell's locale file, English underneath.

const SUPPORTED = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];
const stringCache = new Map();

async function fetchLocale(lang) {
  try {
    const r = await fetch(`/static/locales/${lang}.json`, { credentials: 'same-origin' });
    if (!r.ok) return {};
    const all = await r.json();
    return { lightbox: all.lightbox || {}, msg: all.msg || {} };
  } catch { return {}; }
}

/** A t(key) for the names viewerItem() asks for. */
export async function loadViewerStrings(lang = 'en') {
  const want = SUPPORTED.includes(lang) ? lang : 'en';
  if (!stringCache.has(want)) {
    stringCache.set(want, (async () => {
      const en = await fetchLocale('en');
      const own = want === 'en' ? en : await fetchLocale(want);
      const pick = (dict, key) => key.split('.').reduce((o, k) => o && o[k], dict);
      return (key) => pick(own, key) || pick(en, key) || key.split('.').pop().replace(/_/g, ' ');
    })());
  }
  return stringCache.get(want);
}
