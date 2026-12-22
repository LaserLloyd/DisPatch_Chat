// Lightbox navigation + auto-hiding chrome — the pure half of openLightbox
// (main.js). No DOM, no timers of its own: everything a test needs to pin
// (step order, the end stops, the over-the-picture rule, the touch toggle, the swipe
// verdict) is a plain function or a small state machine driven by the caller.
//
// ORDER. A gallery is listed oldest -> newest, the way a thread reads and the
// way Image Studio lists results (newest last). "Next" (-> key, right arrow
// button, swipe left) goes to the NEWER picture, "previous" (<- key, left
// button, swipe right) to the OLDER one, and both STOP at the ends: there is no
// wrap-around, so the last picture of a chat never silently becomes the first.

/** Keep an index inside a list; 0 for an empty one. */
export function clampIndex(i, length) {
  const n = Math.trunc(Number(i));
  if (!Number.isFinite(n) || length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, n));
}

/**
 * A cursor over a list of items. `step(+1)` is newer, `step(-1)` older; at an
 * end it returns false and does not move. `label()` is the "n / total" counter.
 */
export function createGallery(items, index = 0) {
  const list = Array.isArray(items) ? items.slice() : [];
  let at = clampIndex(index, list.length);
  return {
    get items() { return list; },
    get index() { return at; },
    get size() { return list.length; },
    current() { return list[at]; },
    canStep(dir) { return dir > 0 ? at < list.length - 1 : at > 0; },
    step(dir) {
      const next = at + (dir > 0 ? 1 : -1);
      if (next < 0 || next >= list.length) return false;
      at = next;
      return true;
    },
    go(i) { at = clampIndex(i, list.length); return at; },
    label() { return list.length > 1 ? `${at + 1} / ${list.length}` : ''; },
  };
}

/** The key -> direction map: ArrowRight = next (+1), ArrowLeft = previous (-1). In a
 *  right-to-left page the list runs right to left, so the arrows swap: ArrowLeft is next. */
export function keyDirection(key, { rtl = false } = {}) {
  const d = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
  return rtl ? -d : d;
}

/**
 * Is the pointer over the picture? The controls show only then (or while it is on one of
 * them), and hide a moment after it leaves. `rect` is the media element's bounding rect.
 */
export function overMedia(clientX, clientY, rect) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false;
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

/**
 * A finger drag -> a step direction, or 0. Only an unzoomed picture swipes (a
 * zoomed one pans), the move must be mostly horizontal and long enough to be
 * deliberate. Swiping LEFT (dx < 0) reveals the newer picture, as a page turn.
 */
export function swipeDirection(dx, dy, { zoomed = false, min = 50, rtl = false } = {}) {
  if (zoomed) return 0;
  if (Math.abs(dx) < min || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  const d = dx < 0 ? 1 : -1;
  return rtl ? -d : d;
}

/**
 * The visibility of the lightbox chrome (close, download, caption, counter,
 * arrows). One boolean out, `onChange(visible)`, and three ways in:
 *
 *   pointer(inZone, onControl)  a mouse/pen moved: stay up while it is over the
 *                               picture or on a control, else fade after
 *                               `delay` ms
 *   tap()                       a touch tap on the picture: toggle, and STAY
 *                               (no hover on a phone, so no timer either)
 *   focusIn()/focusOut()        keyboard focus on a control keeps it up
 *
 * `flash()` shows it briefly (a keyboard step), then lets it fade like a
 * pointer that left. `open()` shows it for OPEN_SHOW_MS when the lightbox opens, so
 * Close and the toolbar are visible before anyone moves the mouse or taps (4.3 Fable).
 * Timers are injectable for the tests.
 */
export const OPEN_SHOW_MS = 2000;

export function createChrome({ onChange, delay = 1500, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let visible = false;
  let sticky = false;
  let focused = false;
  let timer = null;

  const emit = (v) => { if (v !== visible) { visible = v; if (onChange) onChange(v); } };
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } };
  const fadeLater = () => {
    cancel();
    if (!visible || sticky || focused) return;
    timer = setTimer(() => { timer = null; if (!sticky && !focused) emit(false); }, delay);
  };

  return {
    get visible() { return visible; },
    get sticky() { return sticky; },
    flash() { sticky = false; emit(true); fadeLater(); },
    open(ms = OPEN_SHOW_MS) {
      sticky = false; cancel(); emit(true);
      timer = setTimer(() => { timer = null; if (!sticky && !focused) emit(false); }, ms);
    },
    pointer(inZone, onControl = false) {
      if (inZone || onControl) { sticky = false; cancel(); emit(true); } else fadeLater();
    },
    leave() { fadeLater(); },
    /** Show and stay until a tap hides it: a touch screen has no hover to bring it back. */
    pin() { cancel(); sticky = true; emit(true); },
    tap() {
      cancel();
      if (visible) { sticky = false; emit(false); } else { sticky = true; emit(true); }
    },
    focusIn() { focused = true; cancel(); emit(true); },
    focusOut() { focused = false; fadeLater(); },
    dispose() { cancel(); },
  };
}

/** Is `url` something the shell may be asked to show: a same-origin path. */
export function safeGalleryUrl(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')
    && !/[\u0000-\u001f\\]/.test(url) && url.length <= 2048;
}

/**
 * An app page's gallery request, validated (it crosses a postMessage): at most
 * 200 same-origin items, a clamped index, short text. Returns null when there is
 * nothing showable.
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
  return { items, index: clampIndex(index, items.length), actions: normalizeActions(msg && msg.actions) };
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

// ---- gestures (2026-12) -----------------------------------------------------
//
// One finger on an unzoomed picture moves along ONE axis, decided after a few pixels:
//   sideways   the picture follows the finger; let go past a quarter of the width (or flick)
//              and the next or previous one settles in, else it springs back;
//   up         ("scrolling down" on a phone) brings the options sheet up;
//   down       closes the sheet when it is open, else closes the viewer (it follows the finger).
// Zoomed in, one finger pans and nothing else. docs/design/image-viewer-2026-12.md says why.

/** 'x' | 'y' once the finger has moved `slop` px, null before. A zoomed picture always pans. */
export function dragAxis(dx, dy, { zoomed = false, slop = 10 } = {}) {
  if (zoomed) return 'pan';
  if (Math.hypot(dx, dy) < slop) return null;
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
}

/** Past an end there is nothing to reveal: the picture moves a third as far, and never more
 *  than `max` px, so the edge is felt rather than hidden. */
export function rubberBand(dx, max = 80) {
  const d = dx / 3;
  return Math.max(-max, Math.min(max, d));
}

/**
 * A sideways drag let go: +1 next, -1 previous, 0 spring back. `vx` is px/ms (signed),
 * `width` the stage width. A step past an end is never taken.
 */
export function settleSwipe({ dx, vx = 0, width = 400, canPrev = true, canNext = true, rtl = false }) {
  const far = Math.abs(dx) > Math.max(40, width * 0.25);
  const flick = Math.abs(vx) > 0.45 && Math.abs(dx) > 24 && Math.sign(vx) === Math.sign(dx);
  if (!far && !flick) return 0;
  let dir = dx < 0 ? 1 : -1;
  if (rtl) dir = -dir;
  if (dir > 0 && !canNext) return 0;
  if (dir < 0 && !canPrev) return 0;
  return dir;
}

/** A vertical drag let go: 'sheet' (finger went up), 'close-sheet', 'close' or ''. */
export function settleVertical({ dy, vy = 0, sheetOpen = false }) {
  const up = dy < -50 || (vy < -0.45 && dy < -20);
  const down = dy > 50 || (vy > 0.45 && dy > 20);
  if (sheetOpen) return down ? 'close-sheet' : '';
  if (up) return 'sheet';
  if (dy > 110 || (vy > 0.6 && dy > 40)) return 'close';
  return '';
}

/** Two taps this close in time and place make a double tap (touch has no dblclick we can trust). */
export function isDoubleTap(prev, cur, { ms = 320, px = 30 } = {}) {
  return !!prev && !!cur && cur.t - prev.t <= ms && Math.hypot(cur.x - prev.x, cur.y - prev.y) <= px;
}

/**
 * Two fingers: the scale follows the distance between them and the point that was under
 * their middle stays under their middle as they move (zoom and pan in one). `rect0` is the
 * media's bounding rect when the pinch began, `v0` the view then.
 */
export function pinchView(v0, rect0, m0, d0, m1, d1) {
  const s1 = clampZoom(v0.s * (d1 / (d0 || 1)));
  if (!rect0 || !(rect0.width > 0)) return { s: s1, tx: v0.tx, ty: v0.ty };
  const c0x = rect0.left + rect0.width / 2 - v0.tx;
  const c0y = rect0.top + rect0.height / 2 - v0.ty;
  const ux = (m0.x - c0x - v0.tx) / (v0.s || 1);
  const uy = (m0.y - c0y - v0.ty) / (v0.s || 1);
  if (s1 === ZOOM_MIN) return { s: ZOOM_MIN, tx: 0, ty: 0 };
  return { s: s1, tx: m1.x - c0x - ux * s1, ty: m1.y - c0y - uy * s1 };
}

/**
 * The mouse wheel and the trackpad, one gesture at a time (a pause of `idleMs` starts a new one):
 *   ctrl + wheel (a trackpad pinch)   zoom, smoothly
 *   wheel up                          zoom in about the pointer
 *   wheel down, zoomed                zoom out
 *   wheel down at fit size            "scroll on down": the options come up, once the gesture has
 *                                     gone `sheetAt` px, and only if it STARTED at fit size, so a
 *                                     zoom-out that reaches fit never runs on into the sheet
 *   sideways (trackpad)               zoomed: pan; at fit: one step per gesture
 * Returns {kind:'zoom', factor} | {kind:'pan', dx, dy} | {kind:'sheet'} | {kind:'step', dir} | {kind:'none'}.
 */
export function createWheelGesture({ now = () => Date.now(), idleMs = 220, sheetAt = 90, stepAt = 70 } = {}) {
  let last = -Infinity;
  let accX = 0, accY = 0, fired = false, startedAtFit = true;
  return {
    feed({ dx = 0, dy = 0, ctrl = false, zoomed = false, sheetOpen = false, rtl = false }) {
      const t = now();
      if (t - last > idleMs) { accX = 0; accY = 0; fired = false; startedAtFit = !zoomed; }
      last = t;
      if (ctrl) return { kind: 'zoom', factor: Math.min(1.6, Math.max(1 / 1.6, Math.exp(-dy * 0.01))) };
      if (Math.abs(dx) > Math.abs(dy)) {
        if (zoomed) return { kind: 'pan', dx: -dx, dy: -dy };
        accX += dx;
        if (fired || Math.abs(accX) < stepAt) return { kind: 'none' };
        fired = true;
        const dir = accX > 0 ? 1 : -1;
        return { kind: 'step', dir: rtl ? -dir : dir };
      }
      if (dy < 0) return { kind: 'zoom', factor: Math.min(1.25, Math.exp(-dy * 0.002)) };
      if (dy > 0 && zoomed) return { kind: 'zoom', factor: Math.max(1 / 1.25, Math.exp(-dy * 0.002)) };
      if (dy > 0 && startedAtFit && !sheetOpen) {
        accY += dy;
        if (!fired && accY >= sheetAt) { fired = true; return { kind: 'sheet' }; }
      }
      return { kind: 'none' };
    },
  };
}

/** The neighbours worth loading before they are asked for: the one before and the one after. */
export function neighbourIndexes(index, size) {
  return [index - 1, index + 1].filter((i) => i >= 0 && i < size);
}

/**
 * What a neighbour slide (the picture one step either side of the one on screen) shows,
 * so that opening one picture never downloads the originals beside it:
 *   'original'  its original is already in memory (it was on screen a moment ago)
 *   'preview'   the size the page's list already has (`item.thumb`, given only when the list
 *               has loaded it, so it comes from the browser's cache)
 *   'none'      a placeholder: a video, no preview, or the device asks to save data
 * A neighbour's ORIGINAL is fetched only when the person moves to it or starts a swipe
 * toward it (see warmNeighbour), and never ahead of time with data saver on.
 */
export function neighbourSource(item, { video = false, loaded = false, saveData = false } = {}) {
  if (!item || video) return 'none';
  if (loaded) return 'original';
  if (saveData) return 'none';
  return item.thumb ? 'preview' : 'none';
}

/** Whether a swipe that starts toward a neighbour may fetch its original ahead of the step. */
export function warmNeighbour(item, { video = false, saveData = false } = {}) {
  return !!item && !video && !saveData;
}

/** navigator.connection.saveData, false where the browser does not say. */
export function wantsSaveData(nav = globalThis.navigator) {
  try { return !!(nav && nav.connection && nav.connection.saveData); } catch { return false; }
}

/** The picture's text alternative: its prompt or caption, else its file name, else `fallback`. */
export function itemAlt(item, fallback = '') {
  const p = itemPrompt(item);
  if (p) return p.length > 300 ? `${p.slice(0, 299)}…` : p;
  return (item && item.downloadName) || fallback;
}

// ---- zoom (4.0) -------------------------------------------------------------
//
// The picture is drawn with `translate(tx, ty) scale(s)` around its own centre. These keep the
// arithmetic out of the DOM code: zooming about a point (the cursor, a double-click, the middle
// of a pinch) and clamping the pan so a zoomed picture can never be dragged off the screen.

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 8;
/** One press of + / - (or a wheel notch is a fraction of it). */
export const ZOOM_STEP = 1.25;

export function clampZoom(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
}

/**
 * Zoom `view` ({s, tx, ty}) to scale `next`, keeping the screen point (px, py) where it is.
 * `rect` is the media element's CURRENT bounding rect (it already includes the transform).
 */
export function zoomAt(view, next, px, py, rect) {
  const s1 = clampZoom(next);
  if (s1 === ZOOM_MIN) return { s: ZOOM_MIN, tx: 0, ty: 0 };
  const s0 = view.s || 1;
  if (!rect || !(rect.width > 0)) return { s: s1, tx: view.tx, ty: view.ty };
  // The untransformed centre: the rect's centre minus the current translation.
  const c0x = rect.left + rect.width / 2 - view.tx;
  const c0y = rect.top + rect.height / 2 - view.ty;
  const ux = (px - c0x - view.tx) / s0;
  const uy = (py - c0y - view.ty) / s0;
  return { s: s1, tx: px - c0x - ux * s1, ty: py - c0y - uy * s1 };
}

/**
 * Keep a zoomed picture on screen: `base` is its untransformed size {w, h}, `vp` the viewport
 * {w, h}. The pan is limited to the part that sticks out; a picture that fits is centred.
 */
export function clampPan(view, base, vp) {
  if (!base || !vp) return view;
  const lim = (len, room) => Math.max(0, (len * view.s - room) / 2);
  const lx = lim(base.w, vp.w), ly = lim(base.h, vp.h);
  const clamp = (v, l) => Math.max(-l, Math.min(l, v)) || 0;     // || 0: never a -0
  return { s: view.s, tx: clamp(view.tx, lx), ty: clamp(view.ty, ly) };
}

/** "250%". */
export function zoomLabel(s) { return `${Math.round(clampZoom(s) * 100)}%`; }

// ---- details (4.0) ----------------------------------------------------------

/** 1536 -> "1.5 KB"; null for an unknown size. */
export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return null;
  if (v < 1024) return `${v} B`;
  const units = ['KB', 'MB', 'GB'];
  let x = v / 1024, i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${x >= 10 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

/** The file name a URL ends in ("/media/ab12.png?x=1" -> "ab12.png"); "" when there is none. */
export function fileNameFromUrl(url) {
  if (typeof url !== 'string') return '';
  const path = url.split(/[?#]/)[0];
  const last = path.slice(path.lastIndexOf('/') + 1);
  try { return decodeURIComponent(last); } catch { return last; }
}

/** "image/png" -> "PNG". */
export function typeLabel(mime) {
  const m = /^image\/([a-z0-9.+-]+)/i.exec(String(mime || ''));
  if (!m) return '';
  const sub = m[1].toLowerCase().replace('svg+xml', 'svg');
  return sub === 'jpeg' ? 'JPEG' : sub.toUpperCase();
}

/**
 * The rows of the details panel for one item, in display order, empty ones dropped.
 * `info` is what the opener knew (prompt, model, workflow, seed, created, source, bot);
 * `probe` what the viewer measured (width, height, bytes, mime). Labels are i18n keys.
 */
export function detailRows(item, probe = {}) {
  const info = (item && item.info) || {};
  const rows = [];
  const add = (key, value) => { if (value != null && String(value).trim() !== '') rows.push({ key, value: String(value) }); };
  add('lightbox.d_file', (item && item.downloadName) || fileNameFromUrl(item && item.src));
  const dims = probe.width && probe.height ? `${probe.width} × ${probe.height}` : '';
  add('lightbox.d_size', [dims, formatBytes(probe.bytes), typeLabel(probe.mime)].filter(Boolean).join(' · '));
  add('lightbox.d_created', info.created);
  add('lightbox.d_source', info.source);
  add('lightbox.d_bot', info.bot);
  add('lightbox.d_model', info.model);
  add('lightbox.d_workflow', info.workflow);
  add('lightbox.d_seed', info.seed);
  add('lightbox.d_prompt_sent', info.prompt_sent);
  return rows;
}

/** The prompt to show and copy: the generation prompt, else the caption. */
export function itemPrompt(item) {
  const info = (item && item.info) || {};
  return String(info.prompt || (item && item.caption) || '').trim();
}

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
