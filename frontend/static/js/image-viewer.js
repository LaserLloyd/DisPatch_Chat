// The picture viewer: the one viewer for the whole app (2026-12).
//
// The chat's pictures (one picture, or every picture of the open thread), the File Server's
// thumbnails, avatars and Image Studio's results all open here. main.js opens it in the shell
// (openLightbox), and Image Studio opens the same module in its own window or tab, where the
// shell is not around. The arithmetic (stepping, zoom, the gesture verdicts) is
// lightbox-nav.js's, so the tests pin it without a DOM. The gesture choices and why:
// docs/design/image-viewer-2026-12.md.
//
//   Move          ← / → keys (mirrored in a right-to-left page), the side arrows, a sideways
//                 swipe that follows the finger and settles, a trackpad's sideways swipe.
//                 The ends stop (no wrap-around); an arrow with nothing behind it is hidden.
//   Zoom          wheel up/down and a trackpad pinch (ctrl+wheel) about the pointer, a
//                 two-finger pinch about the fingers, double-click / double-tap, + / − / the
//                 percentage (back to fit) on the toolbar, keys + - 0. Zoomed in, a drag pans
//                 and never further than the picture sticks out; moving on resets the zoom.
//   Options       "Options" on the toolbar, the I key, scrolling on down at fit size (the
//                 wheel), or a finger moving UP (a phone's "scroll down"): a sheet at the
//                 bottom of a phone, a panel at the side of a wider window, with the opener's
//                 actions (Image Studio: use as reference, send to a chat, set as avatar,
//                 delete from here), copy prompt / copy image / download / open original, then
//                 the details. A finger moving down closes it.
//   Close         ✕, Esc, Back (the sheet first, then the viewer), a click on the backdrop
//                 with a mouse, a finger pulling the picture down.
//   Controls      A tap on the picture shows or hides them; with a mouse they show while the
//                 pointer is over the picture; keyboard focus shows them.
//
// The root keeps the `.lightbox` class, `_close` on the node and `.lightbox-close` on ✕: the
// shell's Esc fallback and closeAllOverlays() (lock, sign-out) find every viewer by them.
// No HTML is written anywhere here: every node is built with el().

import { el, railIcon, spriteIcon, RAIL_ICONS } from './util.js?v=24';
import {
  createGallery, createChrome, keyDirection, overMedia, clampPan, zoomAt, zoomLabel,
  ZOOM_MIN, ZOOM_MAX, ZOOM_STEP, detailRows, itemPrompt, itemAlt, dragAxis, rubberBand,
  settleSwipe, settleVertical, isDoubleTap, pinchView, createWheelGesture, neighbourIndexes,
  neighbourSource, warmNeighbour, wantsSaveData, ACTION_ICONS,
} from './lightbox-nav.js?v=7';

export const VIEWER_CSS = '/static/image-viewer.css?v=2';
const DETAILS_KEY = 'dispatch-lightbox-details';
const GAP = 24;           // px between two pictures while one slides in
const ANIM_MS = 240;

/** The viewer's stylesheet, once per document (the shell links it in index.html already). */
export function ensureViewerStyles(doc = document) {
  const path = VIEWER_CSS.split('?')[0];
  if ([...doc.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').split('?')[0] === path)) return;
  doc.head.append(el('link', { rel: 'stylesheet', href: VIEWER_CSS }));
}

// ---- strings outside the shell ------------------------------------------------
//
// In the shell the viewer uses the shell's t(). A page on its own (Image Studio in its own
// window) has only its own dictionary, so it loads the viewer's strings from the shell's
// locale file: the `lightbox` and `common` sections, English underneath.

const SUPPORTED = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];
const stringCache = new Map();

function pick(dict, key) {
  let v = dict;
  for (const part of key.split('.')) { if (!v || typeof v !== 'object') return undefined; v = v[part]; }
  return typeof v === 'string' ? v : undefined;
}

async function fetchLocale(lang) {
  try {
    const r = await fetch(`/static/locales/${lang}.json`, { credentials: 'same-origin' });
    if (!r.ok) return {};
    const all = await r.json();
    return { lightbox: all.lightbox || {}, common: all.common || {}, msg: { fullsize_alt: all.msg && all.msg.fullsize_alt } };
  } catch { return {}; }
}

/** A t(key, vars) for the viewer's own keys, for a page outside the shell. */
export async function loadViewerStrings(lang = 'en') {
  const want = SUPPORTED.includes(lang) ? lang : 'en';
  if (!stringCache.has(want)) {
    stringCache.set(want, (async () => {
      const en = await fetchLocale('en');
      const own = want === 'en' ? en : await fetchLocale(want);
      return (key, vars = {}) => {
        const s = pick(own, key) ?? pick(en, key) ?? key.split('.').pop().replace(/_/g, ' ');
        return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
      };
    })());
  }
  return stringCache.get(want);
}

// ---- small helpers --------------------------------------------------------------

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through to the old way */ }
  const ta = el('textarea', { readonly: '', class: 'copy-buffer iv-copy-buffer', 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

/** Copying a picture needs the async clipboard (https or localhost) and ClipboardItem. */
function canCopyImage() {
  return !!(window.isSecureContext && navigator.clipboard && navigator.clipboard.write
    && typeof window.ClipboardItem === 'function');
}

async function copyImage(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let blob = await res.blob();
  if (blob.type !== 'image/png') {
    // Browsers only take PNG on the clipboard: redraw anything else.
    const bmp = await globalThis.createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  }
  await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
}

const media = (q) => { try { return !!(window.matchMedia && window.matchMedia(q).matches); } catch { return false; } };
// the device's setting, or Settings -> Appearance -> Motion: Reduce
const reducedMotion = () => document.documentElement.getAttribute('data-motion') === 'reduce' || media('(prefers-reduced-motion: reduce)');
const narrow = () => media('(max-width: 720px)');

// History for a page outside the shell (the shell passes its own historyPush, the same
// contract): push(tag, onBack) adds one entry and returns pop(); Back runs onBack; pop() takes
// the entry back when the viewer closed by itself. An entry left behind (two closed at once)
// is stepped over, never landed on; nothing here ever goes below the page's own entry.
const localStack = [];
let localSeq = 0;
let localWired = false;
let localBacks = 0;              // history.back() calls of ours whose popstate has not landed
let localQueue = [];             // pushes waiting for those to land
const flushLocalQueue = () => { const q = localQueue; localQueue = []; q.forEach((f) => f()); };
const localBack = () => {
  localBacks += 1;
  window.history.back();
  // A browser that never answers (no entry to go back to) must not hold later pushes forever.
  setTimeout(() => { if (localBacks) { localBacks = 0; flushLocalQueue(); } }, 400);
};
function localHistoryPush(tag, onBack) {
  if (!localWired) {
    localWired = true;
    window.addEventListener('popstate', (e) => {
      const cur = (e.state && e.state.ivSeq) || 0;
      if (localBacks > 0) {
        // Our own back (a viewer or sheet closed by itself): nothing to tell anyone, except
        // that a stale entry it landed on is stepped over too.
        localBacks -= 1;
        if (cur && !localStack.some((x) => x.seq === cur && x.pushed)) { localBack(); return; }
        if (!localBacks) flushLocalQueue();
        return;
      }
      for (let i = localStack.length - 1; i >= 0; i--) {
        const entry = localStack[i];
        if (!entry.pushed) continue;
        if (entry.seq <= cur) break;
        localStack.splice(i, 1);
        entry.active = false;
        try { entry.onBack(); } catch (err) { console.warn('[viewer] back', err); }
      }
      if (cur && !localStack.some((x) => x.seq === cur)) localBack();
    });
  }
  const entry = { seq: ++localSeq, onBack, active: true, pushed: false };
  const doPush = () => {
    if (!entry.active) return;
    try { window.history.pushState({ ...(window.history.state || {}), ivSeq: entry.seq, ivTag: String(tag) }, ''); entry.pushed = true; } catch { /* no history */ }
  };
  localStack.push(entry);
  // A viewer opened right after another closed (in the same task) waits for that close's own
  // back to land; pushing first would make that back pop the new entry and close it again.
  if (localBacks) localQueue.push(doPush); else doPush();
  return () => {
    if (!entry.active) return;
    entry.active = false;
    const i = localStack.indexOf(entry);
    if (i >= 0) localStack.splice(i, 1);
    if (entry.pushed && window.history.state && window.history.state.ivSeq === entry.seq) localBack();
  };
}

/** `inert` on everything beside the viewer (a page outside the shell; the shell passes its
 *  ref-counted acquireInert). Returns the release. */
function inertSiblings(lb) {
  const set = [];
  for (const n of document.body.children) {
    if (n === lb || n.hasAttribute('inert') || n.tagName === 'SCRIPT') continue;
    n.setAttribute('inert', '');
    set.push(n);
  }
  return () => set.forEach((n) => n.removeAttribute('inert'));
}

/** `inert` on the elements with these ids (those not inert already). Returns the release. */
function inertOnly(ids) {
  const set = [];
  for (const id of ids) {
    const n = document.getElementById(id);
    if (!n || n.hasAttribute('inert')) continue;
    n.setAttribute('inert', '');
    set.push(n);
  }
  return () => set.forEach((n) => n.removeAttribute('inert'));
}

const FOCUSABLE = 'button:not([disabled]):not([hidden]), a[href]:not([hidden]), video[controls], [tabindex]:not([tabindex="-1"])';

/**
 * Open the viewer.
 *   items     [{src, thumb?, video?, downloadUrl?, downloadName?, caption?, info?, id?}], in list
 *             order; `thumb` is the size the opener's list already shows and has loaded
 *   index     the one to show first
 *   actions   [{id, label, icon?, danger?}] (normalizeActions) for the options sheet
 *   onAction  (actionId, item) => void, called after the viewer has closed
 * deps (all optional): t, toast(text, isError), isVideoUrl(url), historyPush(tag, onBack),
 *   acquireInert(), releaseInert(token). Returns the dialog node.
 */
export function openImageViewer({ items, index = 0, actions = [], onAction = null } = {}, deps = {}) {
  const t = deps.t || ((k) => k);
  const nav = createGallery(items, index);
  if (!nav.size) return null;
  ensureViewerStyles();
  const multi = nav.size > 1;
  const isVideo = (it) => !!(it && (it.video != null ? it.video : (deps.isVideoUrl ? deps.isVideoUrl(it.src) : false)));
  const failed = new Set();     // indexes whose original did not load
  const isPic = () => !isVideo(nav.current()) && !failed.has(nav.index);
  const rtl = window.getComputedStyle(document.documentElement).direction === 'rtl'
    || document.documentElement.getAttribute('dir') === 'rtl';
  const appActions = Array.isArray(actions) ? actions : [];

  // ---- the parts -----------------------------------------------------------------
  const chromeCls = 'iv-chrome';
  const iconBtn = (cls, label, icon, extra = {}) => el('button', {
    class: `${cls} ${chromeCls}`, type: 'button', 'aria-label': label, title: label, ...extra }, [icon]);
  const closeBtn = iconBtn('lightbox-close iv-close', t('common.close'), railIcon(RAIL_ICONS.close));
  const prevBtn = iconBtn('iv-nav iv-prev', t('lightbox.previous'), spriteIcon('chevron-left', 22));
  const nextBtn = iconBtn('iv-nav iv-next', t('lightbox.next'), spriteIcon('chevron-right', 22));
  const counter = el('div', { class: `iv-counter ${chromeCls}`, 'aria-hidden': 'true' });
  const live = el('div', { class: 'iv-sr', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const note = el('div', { class: 'iv-note', role: 'status', hidden: '' });

  const tool = (cls, label, kids, extra = {}) => el('button', {
    class: `iv-tool ${cls}`, type: 'button', 'aria-label': label, title: label, ...extra }, kids);
  const zoomOut = tool('iv-zoom-out', t('lightbox.zoom_out'), [railIcon(['M5 12h14'])]);
  const zoomFit = tool('iv-zoom-label', t('lightbox.zoom_fit'), [], { dir: 'ltr' });
  const zoomIn = tool('iv-zoom-in', t('lightbox.zoom_in'), [spriteIcon('plus', 18)]);
  const zoomGroup = el('div', { class: 'iv-group iv-zoom' }, [zoomOut, zoomFit, zoomIn]);
  const panelId = `iv-sheet-${Math.random().toString(36).slice(2, 8)}`;
  const optionsBtn = tool('iv-options-toggle', t('lightbox.options'),
    [spriteIcon('ellipsis', 18), el('span', { class: 'iv-tool-text', text: t('lightbox.options') })],
    { 'aria-expanded': 'false', 'aria-controls': panelId });
  const dl = el('a', { class: 'iv-tool iv-download', 'aria-label': t('common.download'), title: t('common.download') },
    [spriteIcon('download', 18), el('span', { class: 'iv-tool-text', text: t('common.download') })]);
  const bar = el('div', { class: `iv-bar ${chromeCls}`, role: 'toolbar', 'aria-label': t('lightbox.toolbar') },
    [zoomGroup, optionsBtn, dl]);

  const slidePrev = el('div', { class: 'iv-slide iv-slide-prev', 'aria-hidden': 'true' });
  const slideCur = el('div', { class: 'iv-slide iv-slide-cur' });
  const slideNext = el('div', { class: 'iv-slide iv-slide-next', 'aria-hidden': 'true' });
  const track = el('div', { class: 'iv-track' }, [slidePrev, slideCur, slideNext]);
  const stage = el('div', { class: 'iv-stage' }, [track, closeBtn, ...(multi ? [prevBtn, nextBtn, counter] : []), bar]);

  const sheetTitle = el('h2', { class: 'iv-sheet-title', text: t('lightbox.options') });
  const sheetClose = el('button', { class: 'iv-tool iv-sheet-close', type: 'button',
    'aria-label': t('lightbox.hide_options'), title: t('lightbox.hide_options') }, [railIcon(RAIL_ICONS.close)]);
  const sheetHead = el('div', { class: 'iv-sheet-head' }, [el('span', { class: 'iv-handle', 'aria-hidden': 'true' }), sheetTitle, sheetClose]);
  const sheetBody = el('div', { class: 'iv-sheet-body' });
  const sheet = el('section', { class: 'iv-sheet', id: panelId, 'aria-label': t('lightbox.options'), hidden: '' }, [sheetHead, sheetBody]);

  const lb = el('div', {
    class: `lightbox image-viewer${rtl ? ' iv-rtl' : ''}`,
    role: 'dialog', 'aria-modal': 'true', 'aria-label': t('lightbox.dialog'), tabindex: '-1',
  }, [stage, sheet, live, note]);

  for (const n of [bar, closeBtn, prevBtn, nextBtn, counter, sheet]) {
    // A mouse press must not focus a control: Chrome makes a mouse-focused button
    // :focus-visible on the next key press, which pins the faded controls on screen.
    n.addEventListener('mousedown', (e) => { if (e.target.closest('button, a')) e.preventDefault(); });
  }

  // ---- open / close --------------------------------------------------------------
  const cleanups = [];
  const listen = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); cleanups.push(() => target.removeEventListener(type, fn, opts)); };
  const returnFocus = document.activeElement;
  const chrome = createChrome({ delay: 700, onChange: (on) => lb.classList.toggle('chrome-on', on) });
  const push = deps.historyPush || localHistoryPush;
  let popViewer = null;
  let popSheet = null;
  let closed = false;
  let current = null;            // the media element on screen

  const close = ({ fromHistory = false } = {}) => {
    if (closed) return;
    closed = true;
    try { if (current && current.tagName === 'VIDEO') current.pause(); } catch { /* gone */ }
    chrome.dispose();
    cleanups.forEach((f) => f());
    lb.remove();
    const ps = popSheet; popSheet = null;
    const pv = popViewer; popViewer = null;
    if (ps) ps();
    if (pv && !fromHistory) pv();
    if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') {
      try { returnFocus.focus(); } catch { /* best effort */ }
    }
  };
  lb._close = () => close();
  closeBtn.addEventListener('click', () => close());

  const say = (text, isError = false) => {
    if (deps.toast) { deps.toast(text, isError); return; }
    note.textContent = text;
    note.hidden = false;
    clearTimeout(say.timer);
    say.timer = setTimeout(() => { note.hidden = true; }, 2500);
  };

  // ---- zoom / pan ------------------------------------------------------------------
  let view = { s: 1, tx: 0, ty: 0 };
  const stageSize = () => ({ w: stage.clientWidth || window.innerWidth, h: stage.clientHeight || window.innerHeight });
  const setView = (next) => {
    if (!current) return;
    view = clampPan(next, { w: current.offsetWidth, h: current.offsetHeight }, stageSize());
    current.style.transform = view.s === 1 && !view.tx && !view.ty ? '' : `translate(${view.tx}px, ${view.ty}px) scale(${view.s})`;
    current.classList.toggle('iv-zoomed', view.s > 1);
    lb.classList.toggle('iv-is-zoomed', view.s > 1);
    zoomFit.textContent = zoomLabel(view.s);
    zoomOut.disabled = view.s <= ZOOM_MIN;
    zoomIn.disabled = view.s >= ZOOM_MAX;
  };
  const zoomTo = (s, px, py) => {
    if (!isPic() || !current) return;
    const r = current.getBoundingClientRect();
    const x = px == null ? r.left + r.width / 2 : px;
    const y = py == null ? r.top + r.height / 2 : py;
    setView(zoomAt(view, s, x, y, r));
  };
  const toggleZoomAt = (x, y) => { if (view.s > 1) setView({ s: 1, tx: 0, ty: 0 }); else zoomTo(2.5, x, y); };
  zoomIn.addEventListener('click', () => zoomTo(view.s * ZOOM_STEP));
  zoomOut.addEventListener('click', () => zoomTo(view.s / ZOOM_STEP));
  zoomFit.addEventListener('click', () => setView({ s: 1, tx: 0, ty: 0 }));

  // ---- the pictures ----------------------------------------------------------------
  // Only the picture on screen is loaded at full size. A neighbour shows what the opener's list
  // already has (neighbourSource): its preview, or a placeholder. Its original is fetched when
  // the person moves to it or starts a swipe toward it, never ahead of time with data saver on.
  // Originals are kept by index while they are on screen or a neighbour, so a step back does not
  // fetch again.
  const imgs = new Map();
  const imgFor = (i) => {
    let im = imgs.get(i);
    if (!im) {
      const it = nav.items[i];
      im = el('img', { src: it.src, draggable: 'false', decoding: 'async', class: 'iv-media',
        alt: itemAlt(it, t('msg.fullsize_alt')) });
      im.addEventListener('load', () => { failed.delete(i); if (im === current) { renderSheet(); setView(view); } });
      im.addEventListener('error', () => {
        failed.add(i);
        imgs.delete(i);
        if (im === current) show();
      });
      imgs.set(i, im);
    }
    im.style.transform = '';
    im.classList.remove('iv-zoomed');
    return im;
  };
  /** The picture on screen that did not load: a plain message and Retry; the arrows still work. */
  const errorFor = (i) => {
    const retry = el('button', { class: 'iv-act iv-retry', type: 'button' }, [spriteIcon('refresh-cw', 18), el('span', { text: t('common.retry') })]);
    retry.addEventListener('click', () => { failed.delete(i); imgs.delete(i); show(); lb.focus(); });
    return el('div', { class: 'iv-error', role: 'alert' }, [el('p', { text: t('lightbox.load_error') }), retry]);
  };
  const mediaFor = (i) => {
    const it = nav.items[i];
    if (failed.has(i)) return errorFor(i);
    if (!isVideo(it)) return imgFor(i);
    return el('video', { src: it.src, controls: '', autoplay: '', loop: '', playsinline: '', class: 'iv-media' });
  };
  const neighbourFor = (i) => {
    const it = nav.items[i];
    const how = neighbourSource(it, { video: isVideo(it), loaded: imgs.has(i), saveData: wantsSaveData(window.navigator) });
    if (how === 'original') return imgFor(i);
    if (how === 'preview') return el('img', { src: it.thumb, alt: '', draggable: 'false', decoding: 'async', class: 'iv-media iv-preview' });
    return el('div', { class: 'iv-ph' }, isVideo(it) ? [spriteIcon('play', 40)] : []);
  };
  /** Start loading the original one step in `dir` (a swipe toward it, or a step to it). */
  const warm = (dir) => {
    const j = nav.index + dir;
    if (j < 0 || j >= nav.size || imgs.has(j) || failed.has(j)) return;
    const it = nav.items[j];
    if (warmNeighbour(it, { video: isVideo(it), saveData: wantsSaveData(window.navigator) })) imgFor(j);
  };

  const renderPosition = () => {
    counter.replaceChildren(...(nav.label() ? [el('bdi', { dir: 'ltr', text: nav.label() })] : []));
    live.textContent = multi ? t('lightbox.position', { n: nav.index + 1, total: nav.size }) : '';
    const atStart = !nav.canStep(-1), atEnd = !nav.canStep(1);
    const lost = (atStart && document.activeElement === prevBtn) || (atEnd && document.activeElement === nextBtn);
    prevBtn.hidden = atStart;
    nextBtn.hidden = atEnd;
    if (lost) ((atStart ? nextBtn : prevBtn).hidden ? lb : (atStart ? nextBtn : prevBtn)).focus();
  };

  const show = () => {
    const i = nav.index;
    try { if (current && current.tagName === 'VIDEO') current.pause(); } catch { /* gone */ }
    const shown = mediaFor(i);
    current = shown.classList.contains('iv-media') ? shown : null;
    slideCur.replaceChildren(shown);
    const [before, after] = [i - 1, i + 1];
    slidePrev.replaceChildren(...(before >= 0 ? [neighbourFor(before)] : []));
    slideNext.replaceChildren(...(after < nav.size ? [neighbourFor(after)] : []));
    const keep = new Set([i, ...neighbourIndexes(i, nav.size)]);
    for (const k of [...imgs.keys()]) if (!keep.has(k)) imgs.delete(k);
    view = { s: 1, tx: 0, ty: 0 };
    setView(view);
    zoomGroup.hidden = !isPic();
    const it = nav.current();
    // The same address as the sheet's Download (a video too: it is a file like any other).
    const href = it.downloadUrl || it.src;
    dl.hidden = !href;
    if (href) { dl.setAttribute('href', href); dl.setAttribute('download', it.downloadName || ''); }
    renderPosition();
    renderSheet();
  };

  // ---- moving: the track slides, then the list steps ---------------------------------
  let animating = false;
  const setTrack = (px, animate) => {
    track.classList.toggle('iv-anim', !!animate && !reducedMotion());
    track.style.transform = px ? `translateX(${px}px)` : '';
  };
  const stepBy = (dir, { flash = false } = {}) => {
    if (animating || !nav.canStep(dir)) { if (!animating) setTrack(0, true); return false; }
    warm(dir);
    const finish = () => { animating = false; setTrack(0, false); nav.step(dir); show(); if (flash) chrome.flash(); };
    if (reducedMotion() || !track.isConnected) { finish(); return true; }
    animating = true;
    const w = stage.clientWidth || window.innerWidth;
    // Next lies after the picture in reading order: to the right (left in RTL), so the
    // track moves the other way.
    setTrack((rtl ? 1 : -1) * dir * (w + GAP), true);
    let done = false;
    const end = () => { if (done) return; done = true; track.removeEventListener('transitionend', end); finish(); };
    track.addEventListener('transitionend', end);
    setTimeout(end, ANIM_MS + 80);
    return true;
  };
  prevBtn.addEventListener('click', () => stepBy(-1));
  nextBtn.addEventListener('click', () => stepBy(1));

  // ---- the options sheet ---------------------------------------------------------------
  const probes = new Map();     // src -> {bytes, mime} from one HEAD request
  let sheetOpen = false;
  const probeFor = (it) => {
    const p = { ...(probes.get(it.src) || {}) };
    if (current && current.tagName === 'IMG' && current.naturalWidth) { p.width = current.naturalWidth; p.height = current.naturalHeight; }
    return p;
  };
  const fetchProbe = (it) => {
    if (probes.has(it.src)) return;
    probes.set(it.src, {});
    fetch(it.src, { method: 'HEAD', credentials: 'same-origin' }).then((r) => {
      if (!r.ok) return;
      const n = Number(r.headers.get('content-length'));
      probes.set(it.src, { bytes: Number.isFinite(n) && n > 0 ? n : null, mime: r.headers.get('content-type') || '' });
      if (nav.current() === it) renderSheet();
    }).catch(() => {});
  };
  const actBtn = (label, icon, onclick, cls = '') => {
    const b = el('button', { class: `iv-act ${cls}`.trim(), type: 'button' }, [icon, el('span', { text: label })]);
    b.addEventListener('click', onclick);
    return b;
  };
  function renderSheet() {
    if (!sheetOpen) return;
    const it = nav.current();
    fetchProbe(it);
    const focusedIdx = [...sheetBody.querySelectorAll('button, a')].indexOf(document.activeElement);
    const acts = el('div', { class: 'iv-acts' });
    // The page's own actions first, the viewer's after them, anything destructive last.
    const appBtn = (a) => actBtn(a.label, spriteIcon(ACTION_ICONS.includes(a.icon) ? a.icon : 'sparkles', 18), () => {
        const item = nav.current();
        close();
        if (typeof onAction === 'function') { try { onAction(a.id, item); } catch (e) { console.warn('[viewer] action', e); } }
      }, a.danger ? 'iv-act-danger' : '');
    acts.append(...appActions.filter((a) => !a.danger).map(appBtn));
    const prompt = itemPrompt(it);
    const href = it.downloadUrl || it.src;
    if (prompt) {
      acts.append(actBtn(t('lightbox.copy_prompt'), spriteIcon('copy', 18), async () => {
        say(t(await copyText(prompt) ? 'lightbox.prompt_copied' : 'lightbox.copy_failed'));
      }));
    }
    if (isPic() && canCopyImage()) {
      acts.append(actBtn(t('lightbox.copy_image'), spriteIcon('image', 18), async () => {
        try { await copyImage(href); say(t('lightbox.image_copied')); } catch { say(t('lightbox.copy_failed'), true); }
      }));
    }
    acts.append(
      el('a', { class: 'iv-act', href, download: it.downloadName || '' },
        [spriteIcon('download', 18), el('span', { text: t('common.download') })]),
      el('a', { class: 'iv-act', href, target: '_blank', rel: 'noopener noreferrer' },
        [spriteIcon('external-link', 18), el('span', { text: t('lightbox.open_original') })]),
      ...appActions.filter((a) => a.danger).map(appBtn));
    const rows = el('dl', { class: 'iv-rows' });
    for (const r of detailRows(it, probeFor(it))) rows.append(el('dt', { text: t(r.key) }), el('dd', { text: r.value, dir: 'auto' }));
    const kids = [acts, el('h3', { class: 'iv-sub', text: t('lightbox.details') }), rows];
    if (prompt) {
      kids.push(el('h3', { class: 'iv-sub', text: t(it.info && it.info.prompt ? 'lightbox.d_prompt' : 'lightbox.d_caption') }),
        el('p', { class: 'iv-prompt', text: prompt, dir: 'auto' }));
    }
    sheetBody.replaceChildren(...kids);
    // A re-render (the next picture, a size that arrived) keeps the focus on the same control.
    if (focusedIdx >= 0) { const b = sheetBody.querySelectorAll('button, a')[focusedIdx]; if (b) b.focus(); }
  }
  const setSheet = (on, { remember = true, fromHistory = false, focus = true } = {}) => {
    on = !!on;
    if (on === sheetOpen) return;
    sheetOpen = on;
    sheet.hidden = !on;
    sheet.style.transform = '';
    lb.classList.toggle('iv-sheet-open', on);
    optionsBtn.setAttribute('aria-expanded', String(on));
    if (remember && !narrow()) { try { localStorage.setItem(DETAILS_KEY, on ? '1' : '0'); } catch { /* a nicety */ } }
    if (on) {
      renderSheet();
      if (!popSheet && !fromHistory) popSheet = push('image-viewer-options', () => { popSheet = null; setSheet(false, { fromHistory: true }); });
      // On a phone the toolbar hides under the sheet: the focus moves into the sheet.
      if (focus && (document.activeElement === optionsBtn || !lb.contains(document.activeElement) || document.activeElement === lb)
          && narrow()) (sheetBody.querySelector('button, a') || sheetClose).focus();
    } else {
      const ps = popSheet; popSheet = null;
      if (ps && !fromHistory) ps();
      if (sheet.contains(document.activeElement) || document.activeElement === document.body) {
        (optionsBtn.offsetParent !== null ? optionsBtn : lb).focus();
      }
    }
    (window.requestAnimationFrame || setTimeout)(() => setView(view));   // the picture area changed size
  };
  optionsBtn.addEventListener('click', () => setSheet(!sheetOpen));
  sheetClose.addEventListener('click', () => setSheet(false));

  // ---- keyboard: ← → (mirrored in RTL), + - 0, I; Esc in the capture phase -----------------
  const topmost = () => [...document.querySelectorAll('.lightbox')].at(-1) === lb;
  listen(window, 'keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !topmost()) return;
    if (e.target && e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.key === 'Tab') {
      // Keep Tab inside the viewer (the page behind is inert, but the browser's own
      // toolbar would take it otherwise).
      const f = [...lb.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(view.s * ZOOM_STEP); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomTo(view.s / ZOOM_STEP); return; }
    if (e.key === '0') { e.preventDefault(); setView({ s: 1, tx: 0, ty: 0 }); return; }
    if (e.key === 'i' || e.key === 'I') { e.preventDefault(); setSheet(!sheetOpen); return; }
    const dir = keyDirection(e.key, { rtl });
    if (!dir || !multi) return;
    e.preventDefault();
    stepBy(dir, { flash: true });
  });
  // Esc closes one layer: the sheet first, then the viewer. Capture phase, so the page's own
  // Esc handlers (Image Studio's, the shell's) never see it while the viewer is on top.
  listen(window, 'keydown', (e) => {
    if (e.key !== 'Escape' || !topmost()) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (sheetOpen) setSheet(false); else close();
  }, true);

  // ---- wheel and trackpad ------------------------------------------------------------------
  const wheel = createWheelGesture();
  lb.addEventListener('wheel', (e) => {
    if (sheet.contains(e.target)) return;          // the sheet scrolls itself
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (window.innerHeight || 800) : 1;
    const r = wheel.feed({ dx: e.deltaX * k, dy: e.deltaY * k, ctrl: e.ctrlKey, zoomed: view.s > 1, sheetOpen, rtl });
    if (r.kind === 'zoom') zoomTo(view.s * r.factor, e.clientX, e.clientY);
    else if (r.kind === 'pan') setView({ s: view.s, tx: view.tx + r.dx, ty: view.ty + r.dy });
    else if (r.kind === 'sheet') setSheet(true);
    else if (r.kind === 'step' && multi) stepBy(r.dir);
  }, { passive: false });

  // ---- pointers: swipe, pull, pan, pinch, tap, double tap ---------------------------------
  const pts = new Map();
  let g = null;               // the gesture in progress
  let lastTap = null;
  let lastType = 'mouse';
  let suppressClick = false;
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  const slideTo = (dy, animate) => {
    slideCur.classList.toggle('iv-anim', !!animate && !reducedMotion());
    slideCur.style.transform = dy ? `translateY(${dy}px)` : '';
    lb.style.setProperty('--iv-dim', String(dy > 0 ? Math.max(0.35, 1 - dy / 500) : 1));
  };
  stage.addEventListener('pointerdown', (e) => {
    lastType = e.pointerType || 'mouse';
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest(`button, a, .${chromeCls}`)) return;
    if (current && current.tagName === 'VIDEO' && e.target === current) return;   // its own controls
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* not every pointer can be captured */ }
    if (pts.size === 2 && isPic() && current) {
      setTrack(0, false); slideTo(0, false);
      g = { kind: 'pinch', v0: view, rect0: current.getBoundingClientRect(), m0: mid(), d0: spread() };
      return;
    }
    if (pts.size > 2) return;
    const now = performance.now();
    const base = { x0: e.clientX, y0: e.clientY, lx: e.clientX, ly: e.clientY, lt: now, t0: now, vx: 0, vy: 0, type: e.pointerType };
    if (e.pointerType === 'mouse') {
      e.preventDefault();
      g = view.s > 1 && e.target === current ? { kind: 'pan', ...base } : { kind: 'mouse', ...base };
      return;
    }
    g = { kind: view.s > 1 ? 'pan' : 'pending', ...base };
  });
  listen(window, 'pointermove', (e) => {
    if (!pts.has(e.pointerId)) {
      if (e.pointerType !== 'touch') {
        chrome.pointer(current ? overMedia(e.clientX, e.clientY, current.getBoundingClientRect()) : false, nearControl(e.clientX, e.clientY));
      }
      return;
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!g) return;
    if (g.kind === 'pinch') {
      if (pts.size === 2) setView(pinchView(g.v0, g.rect0, g.m0, g.d0, mid(), spread()));
      return;
    }
    const now = performance.now();
    const dt = Math.max(1, now - g.lt);
    g.vx = 0.7 * ((e.clientX - g.lx) / dt) + 0.3 * g.vx;
    g.vy = 0.7 * ((e.clientY - g.ly) / dt) + 0.3 * g.vy;
    const stepX = e.clientX - g.lx, stepY = e.clientY - g.ly;
    g.lx = e.clientX; g.ly = e.clientY; g.lt = now;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (g.kind === 'pan') { setView({ s: view.s, tx: view.tx + stepX, ty: view.ty + stepY }); return; }
    if (g.kind === 'mouse') return;
    if (g.kind === 'pending') {
      const axis = dragAxis(dx, dy, { zoomed: view.s > 1 });
      if (!axis) return;
      g.kind = axis;
    }
    if (g.kind === 'x') {
      // Moving left reveals what lies to the right: next in LTR, previous in RTL.
      const toward = (dx < 0 ? 1 : -1) * (rtl ? -1 : 1);
      if (multi && g.warmed !== toward && nav.canStep(toward)) { g.warmed = toward; warm(toward); }
      setTrack(multi && nav.canStep(toward) ? dx : rubberBand(dx), false);
    } else if (g.kind === 'y' && !sheetOpen) {
      slideTo(dy > 0 ? dy : dy / 3, false);
    }
  });
  const endPointer = (e, cancelled) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    if (g.kind === 'pinch') { if (pts.size < 2) g = { kind: 'done' }; return; }
    if (pts.size) return;
    const s = g; g = null;
    if (s.kind === 'done') return;
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (cancelled) { setTrack(0, true); slideTo(0, true); return; }
    if (s.kind === 'x') {
      const dir = multi ? settleSwipe({ dx, vx: s.vx, width: stage.clientWidth, canPrev: nav.canStep(-1), canNext: nav.canStep(1), rtl }) : 0;
      if (dir) stepBy(dir); else setTrack(0, true);
      return;
    }
    if (s.kind === 'y') {
      const v = settleVertical({ dy, vy: s.vy, sheetOpen });
      if (v === 'close') { close(); return; }
      slideTo(0, true);
      if (v === 'sheet') setSheet(true);
      else if (v === 'close-sheet') setSheet(false);
      return;
    }
    if ((s.kind === 'mouse' || s.kind === 'pan') && s.type === 'mouse') {
      // A drag (a pan) that ends over the backdrop must not read as a click on it.
      suppressClick = Math.hypot(dx, dy) > 5;
      return;
    }
    // A touch that hardly moved is a tap, zoomed in or not (zoomed, a drag pans instead).
    if ((s.kind === 'pending' || (s.kind === 'pan' && Math.hypot(dx, dy) < 10)) && s.type !== 'mouse') {
      // A touch tap: show or hide the controls; a second tap close by zooms.
      const tap = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (isPic() && isDoubleTap(lastTap, tap)) { lastTap = null; chrome.tap(); toggleZoomAt(tap.x, tap.y); return; }
      lastTap = tap;
      chrome.tap();
    }
  };
  listen(window, 'pointerup', (e) => endPointer(e, false));
  listen(window, 'pointercancel', (e) => endPointer(e, true));
  stage.addEventListener('dblclick', (e) => {
    if (lastType === 'touch' || !isPic() || e.target !== current) return;
    e.preventDefault();
    toggleZoomAt(e.clientX, e.clientY);
  });
  // A mouse click on the backdrop closes, unless it is on (or right by) a control that was still
  // fading in: then it was a missed control click. A touch tap never closes (it shows the controls).
  stage.addEventListener('click', (e) => {
    if (lastType === 'touch' || lastType === 'pen') return;
    if (suppressClick) { suppressClick = false; return; }
    if (e.target.closest('button, a, .iv-media, .iv-ph, .iv-error')) return;
    if (nearControl(e.clientX, e.clientY)) return;
    close();
  });

  // The sheet's head (handle, title) is a drag handle on a phone: pull it down to put it away.
  let sg = null;
  sheetHead.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || e.pointerType === 'mouse') return;
    sg = { id: e.pointerId, y0: e.clientY, ly: e.clientY, lt: performance.now(), vy: 0 };
    try { sheetHead.setPointerCapture(e.pointerId); } catch { /* fine */ }
  });
  sheetHead.addEventListener('pointermove', (e) => {
    if (!sg || e.pointerId !== sg.id) return;
    const now = performance.now();
    sg.vy = (e.clientY - sg.ly) / Math.max(1, now - sg.lt); sg.ly = e.clientY; sg.lt = now;
    const dy = Math.max(0, e.clientY - sg.y0);
    if (narrow()) sheet.style.transform = dy ? `translateY(${dy}px)` : '';
  });
  const sheetUp = (e) => {
    if (!sg || e.pointerId !== sg.id) return;
    const dy = e.clientY - sg.y0; const vy = sg.vy; sg = null;
    sheet.style.transform = '';
    if (settleVertical({ dy, vy, sheetOpen: true }) === 'close-sheet') setSheet(false);
  };
  sheetHead.addEventListener('pointerup', sheetUp);
  sheetHead.addEventListener('pointercancel', () => { sg = null; sheet.style.transform = ''; });

  // A control tapped right after a pan or a pinch gets no click from Chrome (the tap is read as
  // the end of the gesture), so a viewer button answers its own tap: the browser's click is
  // cancelled and the button is clicked once, here.
  let ctlTouch = null;
  lb.addEventListener('touchstart', (e) => {
    const t0 = e.touches[0];
    const ctl = e.touches.length === 1 && e.target.closest ? e.target.closest('button, a') : null;
    ctlTouch = ctl ? { ctl, x: t0.clientX, y: t0.clientY } : null;
  }, { passive: true });
  lb.addEventListener('touchend', (e) => {
    const s = ctlTouch; ctlTouch = null;
    const t1 = e.changedTouches[0];
    if (!s || !t1 || e.touches.length || s.ctl.disabled || !lb.contains(s.ctl)) return;
    if (Math.abs(t1.clientX - s.x) > 10 || Math.abs(t1.clientY - s.y) > 10) return;
    const under = document.elementFromPoint(t1.clientX, t1.clientY);
    if (!under || under.closest('button, a') !== s.ctl) return;
    e.preventDefault();
    s.ctl.click();
  });

  // ---- the controls: over the picture, a touch tap, keyboard focus ---------------------------
  // "On a control" is worked out from where the controls ARE: a faded control takes no pointer
  // events, so a slow move from the picture to an arrow would otherwise reach it hidden.
  const nearControl = (x, y) => [...lb.querySelectorAll(`.${chromeCls}`)]
    .filter((n) => !n.hidden && n.offsetParent !== null).map((n) => n.getBoundingClientRect())
    .some((r) => r.width > 0 && x >= r.left - 12 && x <= r.right + 12 && y >= r.top - 12 && y <= r.bottom + 12);
  lb.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') chrome.leave(); });
  lb.addEventListener('focusin', (e) => {
    if (e.target.closest && e.target.closest(`.${chromeCls}`) && e.target.matches && e.target.matches(':focus-visible')) chrome.focusIn();
  });
  lb.addEventListener('focusout', (e) => { if (e.target.closest && e.target.closest(`.${chromeCls}`)) chrome.focusOut(); });
  listen(window, 'resize', () => { setTrack(0, false); setView(view); });

  // ---- go ---------------------------------------------------------------------------------
  const inertToken = deps.acquireInert ? deps.acquireInert() : null;
  document.body.append(lb);
  // In the shell, acquireInert covers the app and the phone tabs; the tool windows (Image Studio
  // in its window, the tray) are body children of their own and must not stay reachable behind
  // the viewer either. Outside the shell everything beside the viewer goes inert.
  const releaseLocalInert = deps.acquireInert ? inertOnly(['appwin-layer', 'appwin-tray']) : inertSiblings(lb);
  cleanups.push(() => { if (deps.releaseInert && inertToken) deps.releaseInert(inertToken); if (releaseLocalInert) releaseLocalInert(); });
  popViewer = push('image-viewer', () => { popViewer = null; close({ fromHistory: true }); });
  show();
  let wantSheet = false;
  try { wantSheet = !narrow() && localStorage.getItem(DETAILS_KEY) === '1'; } catch { /* a nicety */ }
  if (wantSheet) setSheet(true, { remember: false, focus: false });
  // The dialog itself takes the focus, not ✕: a focused control would pin the controls open.
  lb.focus();
  // The controls show on open. A touch screen has no hover to bring them back, so there they
  // stay until a tap on the picture hides them; with a mouse they fade after a moment.
  if (media('(hover: none)')) chrome.pin(); else chrome.open();
  return lb;
}
