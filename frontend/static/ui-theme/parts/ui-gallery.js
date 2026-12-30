/* GENERATED part ui-gallery.js: ThemeForge 2.6.1, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 05cfef031e51466c */
/* ui-gallery.js: a grid of pictures, videos and other files that opens in the viewer (optional part of ThemeForge;
   needs ui-components.js, ui-layers.js, ui-viewer.js and ui-gallery.css). Directions: docs/parts/gallery.md, gallery.choose.md

     <div data-ui-gallery="rows"><a href="full.jpg"><img src="small.jpg" alt="Harbour" width="400" height="300"></a> …</div>
     UIComponents.gallery(host, { items: [{ src: 'full.jpg', thumb: 'small.jpg', width: 1920, height: 1080 }], layout: 'columns' });

   Every tile has a place worked out from the shapes of all of them; only those near the window are in the page. */
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node || !UI.back || !UI.viewer) { global.console.error('ui-gallery.js needs ui-components.js, ui-layers.js and ui-viewer.js of the same release before it'); return; }
  if (UI.gallery) return;
  const doc = global.document;
  const { node, t } = UI, { typeOf, clock, fileNameFromUrl } = UI.viewer.sums;
  const galleries = new WeakMap();
  const PAGE = 60;                   // items asked of a source at once
  const LAYOUTS = ['square', 'rows', 'columns', 'strip'];

  /* ---- Where every tile goes (sums only) ------------------------------------
     places(ratios, { layout, width, size, gap, foot, shape }): ratios are width / height. Gives a box { x, y, w, h } for each,
     `foot` px of its height for the words under the picture, and the size of it all.
       square   even tiles in as many columns as fit, `shape` wide for 1 high
       rows     every picture whole, each row filled to the edge
       columns  every picture whole, each under the shortest column
       strip    one row that goes on sideways */
  function places(ratios, { layout, width, size, gap, foot = 0, shape = 1 }) {
    const boxes = [];
    // A very long or very high picture is cut a little: whole, it would be a line.
    const r = ratios.map((x) => Math.min(4, Math.max(.4, x || 1)));
    if (layout === 'strip') {
      let x = 0;
      r.forEach((k) => { const w = Math.round(size * k); boxes.push({ x, y: 0, w, h: size + foot }); x += w + gap; });
      return { boxes, width: Math.max(0, x - gap), height: r.length ? size + foot : 0 };
    }
    if (layout === 'rows') {
      let row = [], sum = 0, y = 0;
      const high = (n, of) => (width - gap * (n - 1)) / of;
      const flush = (h) => {
        let x = 0;
        row.forEach((i) => { const left = Math.round(x), right = Math.min(width, Math.round(x + r[i] * h)); boxes[i] = { x: left, y, w: right - left, h: Math.round(h) + foot }; x += r[i] * h + gap; });
        y += Math.round(h) + foot + gap; row = []; sum = 0;
      };
      for (let i = 0; i < r.length; i++) {
        row.push(i); sum += r[i];
        const h = high(row.length, sum);
        if (h > size) continue;
        // Full with this one, or without it: whichever comes nearer to the height asked for.
        const without = row.length > 1 ? high(row.length - 1, sum - r[i]) : Infinity;
        if (without - size < size - h) { row.pop(); i--; flush(without); } else flush(h);
      }
      if (row.length) flush(Math.min(size, high(row.length, sum)));
      return { boxes, width, height: Math.max(0, y - gap) };
    }
    const cols = Math.max(1, Math.round((width + gap) / (size + gap))), w = (width - gap * (cols - 1)) / cols;
    const left = (c) => Math.round(c * (w + gap)), wide = (c) => Math.round(c * (w + gap) + w) - left(c);
    if (layout === 'columns') {
      const ends = new Array(cols).fill(0);
      r.forEach((k) => { const c = ends.indexOf(Math.min(...ends)), h = Math.round(w / k) + foot; boxes.push({ x: left(c), y: ends[c], w: wide(c), h }); ends[c] += h + gap; });
      return { boxes, width, height: Math.max(0, Math.max(...ends) - gap) };
    }
    const h = Math.round(w / shape) + foot;
    r.forEach((k, i) => { const c = i % cols; boxes.push({ x: left(c), y: Math.floor(i / cols) * (h + gap), w: wide(c), h }); });
    return { boxes, width, height: r.length ? Math.ceil(r.length / cols) * (h + gap) - gap : 0 };
  }

  /* The tile an arrow leads to from tile `i`: 'next' and 'previous' in the order, 'up' and 'down' by what lies nearest that way. */
  function step(boxes, i, way) {
    if (way === 'next' || way === 'previous') { const n = i + (way === 'next' ? 1 : -1); return n >= 0 && n < boxes.length ? n : i; }
    const from = boxes[i], mid = from.x + from.w / 2;
    let best = i, least = Infinity;
    boxes.forEach((b, n) => {
      const gap = way === 'down' ? b.y - from.y - from.h : from.y - b.y - b.h;
      if (gap < 0) return;
      const off = Math.max(0, b.x - mid, mid - b.x - b.w), d = gap + 2 * off + Math.abs(b.x + b.w / 2 - mid) / 1000;
      if (d < least) { least = d; best = n; }
    });
    return best;
  }
  /* ---- Groups by day or month ---- */
  function dayOf(date, by = 'day') {
    const d = new Date(date);
    if (date === undefined || date === null || date === '' || Number.isNaN(d.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}` + (by === 'month' ? '' : `-${two(d.getDate())}`);
  }
  /** "Today", "Yesterday", "Sunday, 27 December", with the year when it is another one. */
  function dayName(key, by) {
    if (!key) return '';
    const [y, m, d = 1] = key.split('-').map(Number), date = new Date(y, m - 1, d), now = new Date();
    const year = y === now.getFullYear() && by !== 'month' ? undefined : 'numeric';
    if (by === 'month') return UI.formatDate(date, { month: 'long', year });
    const ago = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - date) / 864e5);
    if (ago === 0 || ago === 1) {
      const word = new Intl.RelativeTimeFormat(UI.locale(), { numeric: 'auto' }).format(-ago, 'day');
      return word.charAt(0).toLocaleUpperCase(UI.locale()) + word.slice(1);
    }
    return UI.formatDate(date, { weekday: 'long', day: 'numeric', month: 'long', year });
  }

  /* gallery(host, options): `items` (a list, a promise, or a function that gives either), or `source` for page after page. */
  function gallery(host, options = {}) {
    if (galleries.has(host)) return galleries.get(host);
    const o = Object.assign({ gap: 8, shape: 1 }, options);
    const store = o.name ? UI.keep('ui-gallery:' + o.name) : null, saved = (store && store.get()) || {};
    const rtl = () => global.getComputedStyle(host).direction === 'rtl';
    let layout = saved.layout || o.layout || 'square', size = saved.size || o.size || (layout === 'strip' ? 120 : 180);
    let recs = [], groups = [], active = null, mode = o.source ? 'loading' : 'ready';
    const root = node('div', { class: 'ui-gallery', 'data-fit': o.fit, 'data-sort': !!o.sort });
    const canvas = node('div', { class: 'ui-gallery__canvas' }), view = node('div', { class: 'ui-gallery__view' }, canvas), tail = node('div', { class: 'ui-gallery__tail' });
    root.append(view, tail);

    /* ---- One tile ---- */
    const drawn = new Map();           // id -> { el, face, rec }
    const seen = new Set();            // small pictures that have been there: drawn again, they do not fade in
    const PICTURES = { audio: 'music', pdf: 'file-text', page: 'globe', view: 'file-text', file: 'file-text', video: 'play', image: 'image' };
    const nameOf = (it) => it.name || fileNameFromUrl(it.src) || '';
    const labelOf = (r) => {
      const words = r.item.alt || nameOf(r.item) || r.item.note || t('viewerPicture', host);
      const more = (r.item.badges || []).map((b) => b.label || b.text || (typeof b === 'string' ? b : '')).filter(Boolean);
      return [r.type === 'video' ? `${t('viewerPlay', host)}: ${words}` : words].concat(more).join(', ');
    };
    const endOf = (it) => ((/\.([a-z0-9]{1,6})$/i.exec(nameOf(it)) || [])[1] || '').toUpperCase();
    const smallOf = (r) => (r.item.thumb && UI.safeUrl(r.item.thumb) ? r.item.thumb : r.type === 'image' && r.item.src && UI.safeUrl(r.item.src) ? r.item.src : '');

    /** What it is, said on the picture: a video and its length, a moving picture, the kind of file. */
    function badges(r) {
      const it = r.item, mine = [];
      if (r.type === 'video') mine.push(node('span', { class: 'ui-gallery__badge' }, UI.icon('play', { size: 'sm' }), node('span', { 'data-seconds': true, dir: 'ltr', text: it.seconds ? clock(it.seconds) : '' })));
      else if (r.type === 'audio' && it.seconds) mine.push(node('span', { class: 'ui-gallery__badge', dir: 'ltr', text: clock(it.seconds) }));
      else if (r.type === 'image' && /^(GIF|APNG)$/.test(endOf(it))) mine.push(node('span', { class: 'ui-gallery__badge', text: endOf(it) }));
      const own = (it.badges || []).map((b) => (b.nodeType ? b : node('span', { class: 'ui-gallery__badge' + (b.kind ? ' ui-gallery__badge--' + b.kind : ''), title: b.label, 'aria-label': b.label, role: b.label ? 'img' : null }, b.icon && UI.icon(b.icon, { size: 'sm' }), typeof b === 'string' ? b : b.text)));
      return own.length + mine.length ? node('div', { class: 'ui-gallery__badges' }, own, mine) : null;
    }

    /** The picture, or what stands for it: a video's first moment, the sign of a file, a job that is still running. */
    function picture(r, el, face) {
      const it = r.item, url = smallOf(r), at = (s) => el.setAttribute('data-ui-state', s);
      const sign = (icon, ...words) => node('span', { class: 'ui-gallery__sign' }, icon && UI.icon(icon, { size: 'lg' }), words);
      const words = (text) => text && node('span', { class: 'ui-gallery__words', text, dir: 'auto' }), named = !!(o.captions || o.caption);
      if (it.state) {
        at(it.state);
        return [sign(it.state === 'failed' ? 'triangle-alert' : '', it.state === 'failed' ? null : node('span', { class: 'ui-spinner', 'aria-hidden': 'true' }), words(it.note))];
      }
      if (it.face) { at('ready'); return [it.face(it)]; }
      if (!url && r.type !== 'video') { at('ready'); return [sign(PICTURES[r.type], words(named ? '' : nameOf(it)), words([endOf(it), Number.isFinite(it.size) ? UI.fileSize(it.size) : ''].filter(Boolean).join(' · ')))]; }
      const known = seen.has(url || it.src);
      at(known ? 'ready' : 'loading');
      if (it.color) face.style.setProperty('--ui-gallery-color', it.color);
      const ready = (w, h) => {
        seen.add(url || it.src); at('ready');
        if (!r.known && w && h) { r.known = true; if (Math.abs(r.ratio - w / h) > .01) { r.ratio = w / h; soon(); } }
      };
      const broken = () => { at('broken'); pic.remove(); face.prepend(sign('image-off', words(named ? '' : nameOf(it) || it.alt))); };
      const pic = url
        ? node('img', { class: 'ui-gallery__pic', src: url, srcset: it.srcset, alt: '', decoding: 'async', draggable: 'false', on: { load: () => ready(pic.naturalWidth, pic.naturalHeight), error: broken } })
        : node('video', { class: 'ui-gallery__pic', src: it.src + '#t=0.1', preload: 'metadata', muted: true, playsinline: true, tabindex: -1, on: { loadeddata: () => ready(pic.videoWidth, pic.videoHeight), error: broken } });
      if (!url) pic.addEventListener('loadedmetadata', () => { const s = el.querySelector('[data-seconds]'); if (s && !it.seconds && Number.isFinite(pic.duration)) s.textContent = clock(pic.duration); });
      if (known && it.fresh !== false) pic.style.transition = 'none';
      if (o.play === 'hover' && r.type === 'video') hoverPlays(face, it);
      return [it.blur && UI.safeUrl(it.blur) && node('img', { class: 'ui-gallery__blur', src: it.blur, alt: '', draggable: 'false' }), pic];
    }

    /** The mouse resting on a video plays it without sound. */
    function hoverPlays(face, it) {
      let wait = 0, film = null;
      face.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse' || UI.still()) return;
        wait = global.setTimeout(() => {
          film = node('video', { class: 'ui-gallery__pic ui-gallery__film', src: it.src, loop: true, playsinline: true, tabindex: -1 });
          film.muted = true; face.append(film); film.play().catch(() => {});
        }, 250);
      });
      face.addEventListener('pointerleave', () => { global.clearTimeout(wait); if (film) { film.pause(); film.removeAttribute('src'); film.remove(); film = null; } });
    }

    /** The words under or over it: `caption(item)` of the options gives them, else the item's own caption or name, with `meta` as a second line. */
    function captionOf(r) {
      const it = r.item, got = o.caption ? o.caption(it) : [it.caption === undefined ? nameOf(it) : it.caption, it.meta];
      if (got && got.nodeType) return [got];
      return [].concat(got).map((text, i) => text && node('div', { class: i ? 'ui-gallery__meta' : 'ui-gallery__name', text, title: text, dir: 'auto' })).filter(Boolean);
    }
    const over = () => o.captions === 'over';
    const buttons = (r) => (o.tools ? [].concat(o.tools(r.item) || []) : []).filter(Boolean).map((a) => {
      const link = !!a.href, b = node(link ? 'a' : 'button', { class: 'ui-gallery__tool' + (a.danger ? ' ui-gallery__tool--danger' : ''), type: link ? null : 'button', href: a.href, download: link ? a.download : null, title: a.label, 'aria-label': a.label, disabled: a.disabled, tabindex: -1 }, a.icon ? UI.icon(a.icon, { size: 'sm' }) : a.label);
      if (a.run) b.addEventListener('click', () => a.run(r.item, me));
      return b;
    });

    function build(r) {
      const it = r.item, still = !!it.state;
      const face = node('div', { class: 'ui-gallery__face', tabindex: -1 }), el = node('div', { class: 'ui-gallery__tile', role: 'listitem', 'data-id': r.id, 'data-ui-type': r.type });
      face.append(...picture(r, el, face).concat(badges(r)).filter(Boolean));
      const words = o.caption || o.captions || it.state ? captionOf(r) : [], acts = buttons(r);
      const cap = words.length && !(still && !it.caption) ? node('div', { class: 'ui-gallery__caption' + (over() ? ' ui-gallery__caption--over' : '') }, words) : null;
      if (cap && over()) face.append(cap);
      const foot = (cap && !over()) || acts.length ? node('div', { class: 'ui-gallery__foot' }, !!acts.length && node('div', { class: 'ui-gallery__tools' }, acts), !over() && cap) : null;
      el.append(...[face, o.select && !still && node('button', { class: 'ui-gallery__tick', type: 'button', role: 'checkbox', tabindex: -1, 'aria-label': t('tablePick', host, { name: labelOf(r) }) }, UI.icon('check', { size: 'sm' })), foot].filter(Boolean));
      const d = { el, face, foot, rec: r };
      marks(d);
      return d;
    }
    /** What changes without the tile being made again: chosen or not, and what a press on it means. */
    function marks(d) {
      const { el, face, rec } = d, on = chosen.has(rec.id);
      el.toggleAttribute('data-ui-chosen', on);
      face.setAttribute('role', rec.item.state ? 'group' : choosing ? 'checkbox' : 'link');
      face.setAttribute('aria-label', labelOf(rec));
      if (choosing && !rec.item.state) face.setAttribute('aria-checked', String(on)); else face.removeAttribute('aria-checked');
      const tick = el.querySelector('.ui-gallery__tick');
      if (tick) tick.setAttribute('aria-checked', String(on));
    }
    /* ---- Arranging: a place for every item, then the tiles near the window ---- */
    let foot = 0, wide = 0, frame = 0, due = 0;
    let index = new Map(), refocus = null;
    const byId = (id) => index.get(String(id));
    const recAt = (n) => { const el = n && n.closest && n.closest('.ui-gallery__tile'); return el && canvas.contains(el) ? byId(el.dataset.id) : null; };
    const rem = () => parseFloat(global.getComputedStyle(doc.documentElement).fontSize) || 16;

    function keyOf(it) { return typeof o.group === 'function' ? String(o.group(it)) : o.group ? dayOf(it.date, o.group) : ''; }
    function split() {
      const was = new Map(groups.map((g) => [g.key + g.nth, g])), count = {};
      groups = []; index = new Map(recs.map((r) => [r.id, r]));
      recs.forEach((r, n) => {
        r.n = n;
        const key = layout === 'strip' ? '' : keyOf(r.item);
        let g = groups[groups.length - 1];
        if (!g || g.key !== key) {
          count[key] = (count[key] || 0) + 1;
          g = Object.assign(was.get(key + count[key]) || {}, { key, nth: count[key], recs: [] });
          groups.push(g);
        }
        g.recs.push(r); r.group = g;
      });
      was.forEach((g) => { if (!groups.includes(g) && g.el) g.el.remove(); });
    }

    /** The places of all; what is at the top of the window stays there. */
    function arrange() {
      global.cancelAnimationFrame(due); due = 0;
      split();
      const W = view.clientWidth;
      if (!W) return;
      const anchor = onTop();
      wide = W;
      let y = 0, across = W;
      const head = 2.75 * rem(), flip = rtl();
      groups.forEach((g) => {
        const p = places(g.recs.map((r) => r.ratio), { layout, width: W, size, gap: o.gap, foot, shape: o.shape });
        g.head = g.key ? head : 0; g.y = y; g.h = g.head + p.height;
        if (layout === 'strip') across = p.width;
        const line = Math.max(across, p.width);
        g.recs.forEach((r, i) => { const b = p.boxes[i]; r.box = { x: flip ? line - b.x - b.w : b.x, y: y + g.head + b.y, w: b.w, h: b.h }; });
        y += g.h + (g.key ? 1.5 * o.gap : o.gap);
      });
      canvas.style.height = Math.max(0, y - o.gap) + 'px';
      canvas.style.width = layout === 'strip' ? across + 'px' : '';
      drawn.forEach((d) => { if (d.rec.box) put(d); });
      if (anchor) { const now = canvas.getBoundingClientRect().top + anchor.rec.box.y; if (Math.abs(now - anchor.top) > 1) scroller().scrollBy(0, now - anchor.top); }
      paint();
    }
    const soon = () => { if (!due) due = global.requestAnimationFrame(arrange); };
    function put({ el, face, rec }) {
      const g = rec.group, b = rec.box;
      Object.assign(el.style, { left: b.x + 'px', top: b.y - g.y - g.head + 'px', width: b.w + 'px', height: b.h + 'px' });
      face.style.height = b.h - foot + 'px';
    }

    /* ---- What can be seen ---- */
    let boxes = null;                  // everything around it that cuts or scrolls
    function around() {
      if (boxes) return boxes;
      boxes = [];
      for (let n = view.parentElement; n && n !== doc.body && n !== doc.documentElement; n = n.parentElement) if (/auto|scroll|hidden|clip/.test(global.getComputedStyle(n).overflowY)) boxes.push(n);
      return boxes;
    }
    const scroller = () => around().find((n) => /auto|scroll/.test(global.getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) || global;
    function eye() {
      const r = { left: 0, top: 0, right: global.innerWidth, bottom: global.innerHeight };
      around().concat(view).forEach((n) => { const b = n.getBoundingClientRect(); r.left = Math.max(r.left, b.left); r.right = Math.min(r.right, b.right); if (n !== view) { r.top = Math.max(r.top, b.top); r.bottom = Math.min(r.bottom, b.bottom); } });
      return r;
    }
    /** The first tile that is still partly in sight, once the top of the gallery has gone out of it. */
    function onTop() {
      if (layout === 'strip' || !recs.length || !recs[0].box) return null;
      const c = canvas.getBoundingClientRect(), from = eye().top - c.top;
      const rec = from > 0 && recs.find((r) => r.box && r.box.y + r.box.h > from);
      return rec ? { rec, top: c.top + rec.box.y } : null;
    }

    function group(g) {
      if (g.el) return g;
      g.list = node('div', { class: 'ui-gallery__list', role: 'list', 'aria-label': t('galleryLabel', host) });
      if (g.key) {
        const label = typeof o.group === 'function' ? (o.groupLabel ? o.groupLabel(g.key) : g.key) : dayName(g.key, o.group);
        g.title = node('h3', { class: 'ui-gallery__title', text: label });
        g.all = o.select && node('button', { class: 'ui-gallery__day', type: 'button', role: 'checkbox', 'aria-label': t('tablePick', host, { name: label }), on: { click: () => { const ids = g.recs.filter(can).map((r) => r.id); setChosen(ids, !ids.every((id) => chosen.has(id))); } } }, UI.icon('check', { size: 'sm' }));
        g.headEl = node('div', { class: 'ui-gallery__head' }, g.all, g.title);
        g.list.setAttribute('aria-label', label);
      }
      g.el = node('section', { class: 'ui-gallery__group' }, g.headEl, g.list);
      if (o.sort) sorting(g.list);
      return g;
    }

    /** Draw the tiles near what can be seen, and take away those that are far. */
    function paint() {
      frame = 0;
      if (!wide || mode !== 'ready') return;
      const c = canvas.getBoundingClientRect(), e = eye(), high = Math.max(200, e.bottom - e.top), side = layout === 'strip' ? wide : 0;
      const top = e.top - c.top - high * .75, bottom = e.bottom - c.top + high * .75, left = e.left - c.left - side, right = e.right - c.left + side;
      const near = (b) => b.y < bottom && b.y + b.h > top && b.x < right && b.x + b.w > left;
      const held = doc.activeElement && recAt(doc.activeElement);
      const want = recs.filter((r) => r.box && (near(r.box) || r === held || r === asked || (drawn.has(r.id) && drawn.get(r.id).el.hasAttribute('data-ui-held'))));
      const ids = new Set(want.map((r) => r.id));
      drawn.forEach((d, id) => { if (!ids.has(id)) drop(id); });
      let tall = foot;
      groups.forEach((g) => {
        const mine = g.recs.filter((r) => ids.has(r.id));
        if (!mine.length) { if (g.el) g.el.remove(); return; }
        group(g);
        Object.assign(g.el.style, { top: g.y + 'px', height: g.h + 'px' });
        g.list.style.top = g.head + 'px';
        if (g.el.parentNode !== canvas) { const after = groups.slice(groups.indexOf(g) + 1).find((x) => x.el && x.el.parentNode === canvas); canvas.insertBefore(g.el, after ? after.el : null); }
        let last = null;
        mine.forEach((r) => {
          let d = drawn.get(r.id);
          if (!d) { d = build(r); drawn.set(r.id, d); put(d); }
          const next = last ? last.nextSibling : g.list.firstChild;
          if (d.el !== next) { const focus = d.el.contains(doc.activeElement) && doc.activeElement; g.list.insertBefore(d.el, next); if (focus) focus.focus({ preventScroll: true }); }
          d.el.setAttribute('aria-posinset', r.n + 1); d.el.setAttribute('aria-setsize', far.total === undefined ? recs.length : far.total);
          if (d.foot) tall = Math.max(tall, d.foot.offsetHeight);
          last = d.el;
        });
      });
      if (refocus) { const r = byId(refocus.id) || recs[Math.min(refocus.n, recs.length - 1)], d = r && drawn.get(r.id); refocus = null; if (d && doc.activeElement === doc.body) d.face.focus({ preventScroll: true }); }
      stop();
      ends();
      // The words under the pictures have one height for all: that of the tallest so far.
      if (tall > foot) { foot = tall; arrange(); return; }
      if (o.source && !far.done && !far.busy && !far.failed && (layout === 'strip' ? right > c.width : bottom > c.height)) more();
    }
    const later = () => { if (!frame) frame = global.requestAnimationFrame(paint); };
    function drop(id) {
      const d = drawn.get(id);
      if (!d) return;
      const pic = d.el.querySelector('.ui-gallery__pic');
      if (pic && d.el.getAttribute('data-ui-state') === 'loading') pic.removeAttribute('src');      // scrolled past: not loaded for nothing
      if (d.el.contains(doc.activeElement)) refocus = { id, n: d.rec.n };
      d.el.remove(); drawn.delete(id);
    }
    /** Tab has one stop here: the tile used last, or the first in sight. The buttons of that tile come after it. */
    function stop() {
      const at = (active && drawn.get(active)) || [...drawn.values()].filter((d) => !d.rec.item.state).sort((a, b) => a.rec.n - b.rec.n)[0];
      drawn.forEach((d) => { const on = d === at; d.face.tabIndex = on ? 0 : -1; d.el.querySelectorAll('.ui-gallery__tool').forEach((b) => { b.tabIndex = on || d.rec.item.state ? 0 : -1; }); });
    }
    /** Bring one into sight, drawn even when it was far away. */
    let asked = null;
    function bring(r, focus) {
      if (!r.box) return null;
      asked = r; paint();
      const d = drawn.get(r.id);
      if (d) { d.el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (focus) { active = r.id; d.face.focus({ preventScroll: true }); } }
      asked = null; paint();
      return drawn.get(r.id) || null;
    }

    /* ---- Buttons at the ends of a strip, for a mouse ---- */
    const nudge = (way) => node('button', { class: 'ui-gallery__nudge ui-gallery__nudge--' + way, type: 'button', tabindex: -1, hidden: true, 'aria-label': t(way === 'end' ? 'viewerNext' : 'viewerPrevious', host), on: { click: () => view.scrollBy({ left: (way === 'end' ? 1 : -1) * (rtl() ? -1 : 1) * wide * .8, behavior: UI.still() ? 'auto' : 'smooth' }) } }, UI.icon(way === 'end' ? 'chevron-right' : 'chevron-left'));
    const back = nudge('start'), on = nudge('end');
    root.append(back, on);
    function ends() {
      const room = view.scrollWidth - view.clientWidth, at = Math.abs(view.scrollLeft), strip = layout === 'strip';
      back.hidden = !strip || at < 2; on.hidden = !strip || at > room - 2;
    }

    /** Another layout or size: everything is measured anew. */
    function look() { root.setAttribute('data-layout', layout); foot = 0; boxes = null; [...drawn.keys()].forEach(drop); arrange(); }

    const onScroll = (e) => { if (e.target === doc || e.target === view || (e.target.contains && e.target.contains(root))) later(); };
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const eyes = new global.ResizeObserver(() => { boxes = null; if (view.clientWidth !== wide) arrange(); else later(); });
    // The page around it grows or shrinks, and the gallery is somewhere else without anybody having scrolled.
    [view, doc.body].forEach((n) => eyes.observe(n));
    const sight = new global.IntersectionObserver(() => later());
    sight.observe(root);
    const onSize = () => { boxes = null; later(); };
    global.addEventListener('resize', onSize);
    const spoke = () => { groups.forEach((g) => { if (g.el) g.el.remove(); g.el = null; g.headEl = null; }); look(); state(); drawBar(); };
    doc.addEventListener('ui-strings', spoke);
    const stops = [() => doc.removeEventListener('scroll', onScroll, { capture: true }), () => eyes.disconnect(), () => sight.disconnect(), () => global.removeEventListener('resize', onSize), () => doc.removeEventListener('ui-strings', spoke), () => { global.cancelAnimationFrame(frame); global.cancelAnimationFrame(due); }];
    /* ---- The items: a list, or a source asked page after page ---- */
    let trouble = {}, turn = 0;
    const far = { done: !o.source, busy: false, failed: false, total: undefined, cursor: undefined, call: null };
    const same = (a, b) => { const keys = new Set([...Object.keys(a), ...Object.keys(b)]); return [...keys].every((k) => a[k] === b[k] || (a[k] && typeof a[k] === 'object' && !a[k].nodeType && k !== 'data' && JSON.stringify(a[k]) === JSON.stringify(b[k]))); };
    function record(item) {
      const it = typeof item === 'string' ? { src: item } : item;
      const known = it.width > 0 && it.height > 0;
      return { id: String(it.id === undefined ? it.src : it.id), item: it, type: typeOf(it), ratio: known ? it.width / it.height : 1, known };
    }
    /** What is new about an item; its tile is made again only when something is. */
    function renew(r, item) {
      const now = record(item);
      if (!same(r.item, now.item)) drop(r.id);
      Object.assign(r, now.known || r.item.src !== now.item.src ? now : { item: now.item, type: now.type });
      return r;
    }
    function set(list) {
      const was = new Map(recs.map((r) => [r.id, r]));
      const next = list.filter(Boolean).map((item) => { const r = record(item), old = was.get(r.id); was.delete(r.id); return old ? renew(old, r.item) : r; });
      const moved = recs.length && next.length && UI.still && !UI.still();
      was.forEach((r) => { drop(r.id); chosen.delete(r.id); });
      recs = next;
      if (moved) glide();
      mode = 'ready';
      state(); arrange(); drawBar();
    }
    /** Tiles that change their place glide there. */
    function glide() { canvas.setAttribute('data-ui-moving', ''); global.clearTimeout(glide.timer); glide.timer = global.setTimeout(() => canvas.removeAttribute('data-ui-moving'), 400); }
    function load(items) {
      const mine = ++turn, got = typeof items === 'function' ? new Promise((ok) => ok(items())) : items;
      if (!got || !got.then) { set(got || []); return; }
      if (!recs.length) { mode = 'loading'; state(); }
      got.then((list) => { if (mine === turn) set(list); }, (e) => {
        if (mine !== turn) return;
        global.console.error('UIComponents.gallery: items failed', e);
        mode = 'failed'; trouble = { details: e, retry: typeof items === 'function' ? () => load(items) : null }; state();
      });
    }

    /** source({ offset, limit, cursor, signal }) gives a list, or { items, total, next }. The end: nothing more, `next: null`, or the total reached. */
    async function more() {
      if (far.busy || far.done) return [];
      const call = far.call = new global.AbortController();
      far.busy = true; far.failed = false;
      if (!recs.length) mode = 'loading';
      state();
      let list = [];
      try {
        const got = await o.source({ offset: recs.length, limit: o.page || PAGE, cursor: far.cursor, signal: call.signal });
        if (call.signal.aborted) return [];
        list = Array.isArray(got) ? got : got.items;
        if (got.total !== undefined) far.total = got.total;
        far.cursor = got.next;
        far.done = !list.length || got.next === null || (far.total !== undefined ? recs.length + list.length >= far.total : got.next === undefined && list.length < (o.page || PAGE));
        far.busy = false;
        const ids = new Set(recs.map((r) => r.id));
        recs = recs.concat(list.map(record).filter((r) => !ids.has(r.id)));
        if (whole) recs.filter((r) => ids.has(r.id) === false && can(r)).forEach((r) => chosen.add(r.id));
        mode = 'ready'; state(); arrange(); if (whole) drawBar();
      } catch (e) {
        if (call.signal.aborted) return [];
        global.console.error('UIComponents.gallery: source failed', e);
        far.busy = false; far.failed = true;
        if (!recs.length) { mode = 'failed'; trouble = { details: e, retry: more }; }
        state();
      }
      return list;
    }
    function restart() {
      if (far.call) far.call.abort();
      Object.assign(far, { done: false, busy: false, failed: false, total: undefined, cursor: undefined });
      recs = []; mode = 'loading'; [...drawn.keys()].forEach(drop); arrange(); more();
    }

    /* ---- Nothing yet, nothing at all, and what went wrong ---- */
    const board = node('div', { class: 'ui-gallery__state' });
    root.prepend(board);
    function state() {
      const none = mode === 'ready' && !recs.length;
      view.hidden = mode !== 'ready' || none;
      board.hidden = !view.hidden;
      root.setAttribute('aria-busy', String(mode === 'loading'));
      if (mode === 'loading') board.replaceChildren(node('div', { class: 'ui-gallery__wait', role: 'status', style: { '--ui-gallery-size': size + 'px' } }, node('span', { class: 'ui-visually-hidden', text: t('viewerLoading', host) }), Array.from({ length: layout === 'strip' ? 6 : 12 }, () => node('span', { class: 'ui-skeleton' }))));
      else if (mode === 'failed') board.replaceChildren(UI.fault(trouble));
      else if (none) board.replaceChildren(typeof o.empty === 'string' ? UI.empty({ icon: 'image', title: o.empty }) : o.empty && o.empty.nodeType ? o.empty : UI.empty(o.empty || { icon: 'image', title: t('tableEmpty', host) }));
      else board.replaceChildren();
      tail.replaceChildren();
      if (mode === 'ready' && far.busy) tail.append(node('span', { class: 'ui-spinner', role: 'status', 'aria-label': t('viewerLoading', host) }));
      if (mode === 'ready' && far.failed) tail.append(node('span', { role: 'alert', text: t('galleryMoreFailed', host) }), node('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: t('faultRetry', host), on: { click: more } }));
    }
    /* ---- Choosing: a tick, Ctrl, Shift, a long press, or a drag over several ---- */
    const chosen = new Set();
    let choosing = false, anchor = null, release = null;
    let whole = false;                 // all of a source, also what has not been loaded yet
    const can = (r) => !!o.select && !r.item.state;
    /** What is chosen, in words an app can send to its server. */
    const which = () => (whole ? { all: true, except: recs.filter((r) => can(r) && !chosen.has(r.id)).map((r) => r.id) } : { all: false, ids: [...chosen] });
    const picked = () => recs.filter((r) => chosen.has(r.id)).map((r) => r.item);
    const bar = node('div', { class: 'ui-gallery__bar', role: 'toolbar', hidden: true });
    root.append(bar);

    /** From here on a press chooses instead of opening. Escape, or Back on a phone, ends it. */
    function choose(on) {
      if (!o.select || on === choosing) return;
      choosing = on; root.toggleAttribute('data-ui-choosing', on);
      if (on && !press) hold();
      if (!on) { if (release) release(); release = null; anchor = null; whole = false; if (chosen.size) { chosen.clear(); heard(); } }
      drawn.forEach(marks); drawBar();
    }
    // On a phone Back ends it. Asked for once the finger is up: a browser skips what a page adds before that.
    function hold() { if (!release && (finger || global.matchMedia('(pointer: coarse)').matches)) release = UI.back(() => { release = null; choose(false); }); }
    function setChosen(ids, yes) {
      ids.forEach((id) => { const r = byId(id); if (r && can(r)) { if (yes) chosen.add(id); else chosen.delete(id); } });
      if (chosen.size && !choosing) choose(true);
      drawn.forEach(marks); drawBar(); heard();
    }
    const heard = () => { if (o.onSelect) o.onSelect(picked(), which()); root.dispatchEvent(new CustomEvent('ui-gallery-select', { bubbles: true, detail: Object.assign({ ids: [...chosen] }, which()) })); };
    function chooseAll() { whole = !!o.source && !far.done; setChosen(recs.map((r) => r.id), true); }
    const chooseNone = () => { whole = false; setChosen(recs.map((r) => r.id), false); };
    const toggle = (r) => { anchor = r.id; setChosen([r.id], !chosen.has(r.id)); if (!chosen.size) choose(false); };
    const between = (a, b) => recs.slice(Math.min(a.n, b.n), Math.max(a.n, b.n) + 1).filter(can).map((r) => r.id);
    const reach = (r) => { const from = byId(anchor) || r; if (!anchor) anchor = r.id; setChosen(between(from, r), true); };

    /** The app's actions, and Compare where the part is there and two of a kind are chosen. */
    function actions(items) {
      const mine = (typeof o.actions === 'function' ? o.actions(items) : o.actions || []).filter(Boolean);
      const two = UI.compare && o.compare !== false && items.length === 2 && UI.compare.fits(items[0], items[1]);
      return (two ? [{ id: 'compare', label: t('compareLabel', host), icon: 'columns', keep: true, run: () => { UI.compare.open({ items }); } }] : []).concat(mine);
    }
    function drawBar() {
      const n = chosen.size, items = picked();
      const acts = actions(items);
      bar.hidden = !choosing;
      if (!choosing) return;
      const all = recs.filter(can), full = n === all.length, left = whole ? which().except.length : 0;
      const count = !whole ? UI.formatNumber(n) : far.total === undefined ? `${UI.formatNumber(n)}+` : UI.formatNumber(far.total - left);
      const words = t('boardPicked', host, { count });
      const had = bar.contains(doc.activeElement) && doc.activeElement.dataset.act;
      bar.setAttribute('aria-label', words);
      bar.replaceChildren(
        node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon', type: 'button', 'data-act': 'end', 'aria-label': t('galleryEnd', host), title: t('galleryEnd', host), on: { click: () => choose(false) } }, UI.icon('x')),
        node('strong', { text: words }),
        node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', 'data-act': 'all', text: t(full ? 'selectNone' : 'selectAll', host), on: { click: () => (full ? chooseNone() : chooseAll()) } }),
        node('span', { class: 'ui-gallery__room' }),
        ...acts.map((a) => node('button', { class: 'ui-btn ui-btn--sm' + (a.danger ? ' ui-btn--danger' : ''), type: 'button', 'data-act': 'act-' + (a.id || a.label), disabled: a.disabled || !n, on: { click: (e) => act(a, e.currentTarget) } }, a.icon && UI.icon(a.icon), a.label)));
      if (had) { const b = [...bar.children].find((x) => x.dataset.act === had); if (b) b.focus(); }
    }
    /** run(items, gallery, which) of an action; a promise keeps its button busy, and choosing ends afterwards unless the action says `keep`. */
    function act(a, button) {
      if (button && button.getAttribute('aria-busy') === 'true') return;
      if (button) button.setAttribute('aria-busy', 'true');
      const free = () => { if (button) button.removeAttribute('aria-busy'); };
      new Promise((ok) => ok(a.run(picked(), me, which()))).then((got) => { free(); if (!a.keep && got !== false) choose(false); }, (e) => { free(); global.console.error('UIComponents.gallery: action failed', e); });
    }

    /* ---- The pointer ---- */
    let press = null, eaten = false, finger = false;
    /** The tile under the pointer, or the nearest one. */
    function nearest(x, y) {
      const c = canvas.getBoundingClientRect(), px = x - c.left, py = y - c.top;
      let best = null, least = Infinity;
      recs.forEach((r) => { if (!r.box) return; const b = r.box, d = Math.max(0, b.x - px, px - b.x - b.w) + 3 * Math.max(0, b.y - py, py - b.y - b.h); if (d < least) { least = d; best = r; } });
      return best;
    }
    function sweep() {
      const p = press, to = nearest(p.x, p.y);
      if (to && to !== p.to) {
        p.to = to;
        const ids = new Set(between(p.from, to));
        whole = p.whole && p.yes; chosen.clear(); p.before.forEach((id) => chosen.add(id));
        ids.forEach((id) => { if (p.yes) chosen.add(id); else chosen.delete(id); });
        setChosen([], true); if (!choosing) choose(true);
      }
      // At the edge of what can be seen it goes on by itself.
      const e = eye(), by = p.y < e.top + 48 ? -14 : p.y > e.bottom - 48 ? 14 : 0;
      if (by) scroller().scrollBy(0, by);
      if (layout === 'strip') { const side = p.x < e.left + 48 ? -14 : p.x > e.right - 48 ? 14 : 0; if (side) view.scrollLeft += side; }
      p.frame = global.requestAnimationFrame(sweep);
    }
    function begin(from) {
      const p = press;
      Object.assign(p, { on: true, from, to: null, yes: !chosen.has(from.id), before: [...chosen], whole });
      anchor = from.id;
      try { canvas.setPointerCapture(p.id); } catch (e) { /* a made-up event */ }
      sweep();
    }
    function end() {
      if (!press) return;
      global.clearTimeout(press.rest); global.cancelAnimationFrame(press.frame);
      if (press.on) { eaten = true; global.setTimeout(() => { eaten = false; }, 0); if (!chosen.size) choose(false); else hold(); }
      press = null;
    }
    canvas.addEventListener('pointerdown', (e) => {
      end();
      if (!o.select || (e.pointerType === 'mouse' && e.button) || e.target.closest('.ui-gallery__foot, .ui-gallery__head')) return;
      const r = recAt(e.target), touch = finger = e.pointerType === 'touch';
      // Where tiles are dragged to another place, a drag chooses only from a tick or from between them.
      if (o.sort && r && !e.target.closest('.ui-gallery__tick')) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, touch, start: r };
      if (touch) press.rest = global.setTimeout(() => { if (press && r && can(r)) { begin(r); if (global.navigator.vibrate) global.navigator.vibrate(12); } }, 400);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!press || e.pointerId !== press.id) return;
      press.x = e.clientX; press.y = e.clientY;
      if (press.on || Math.hypot(press.x - press.x0, press.y - press.y0) < 8) return;
      if (press.touch) { end(); return; }                         // it scrolls
      const from = press.start && can(press.start) ? press.start : nearest(press.x0, press.y0);
      if (from) begin(from);
    });
    ['pointerup', 'pointercancel'].forEach((type) => canvas.addEventListener(type, end));
    canvas.addEventListener('touchmove', (e) => { if (press && press.on) e.preventDefault(); }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => { if (press && press.touch && o.select) e.preventDefault(); });
    canvas.addEventListener('click', (e) => {
      if (eaten) { eaten = false; e.preventDefault(); return; }
      const r = recAt(e.target), tick = e.target.closest('.ui-gallery__tick');
      if (!r || e.target.closest('.ui-gallery__foot') || r.item.state) return;
      active = r.id; stop();
      if (can(r) && e.shiftKey) reach(r);
      else if (can(r) && (tick || choosing || e.ctrlKey || e.metaKey)) toggle(r);
      else open(r, e);
    });
    /* ---- The keyboard ---- */
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && choosing && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); choose(false); return; }
      const face = e.target.classList.contains('ui-gallery__face') ? e.target : null, r = face && recAt(face);
      if (!r || e.altKey) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && o.select) { e.preventDefault(); chooseAll(); return; }
      const a = choosing && chosen.size && actions(picked()).find((x) => x.key === e.key);
      if (a) { e.preventDefault(); act(a); return; }
      if (e.ctrlKey || e.metaKey) return;
      if (e.key === 'Enter' || (e.key === ' ' && !can(r))) { e.preventDefault(); if (!r.item.state) open(r, e); return; }
      if (e.key === ' ') { e.preventDefault(); if (e.shiftKey) reach(r); else toggle(r); return; }
      const all = recs.map((x) => x.box), flip = rtl(), screen = Math.max(200, eye().bottom - eye().top);
      const way = { ArrowRight: flip ? 'previous' : 'next', ArrowLeft: flip ? 'next' : 'previous', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
      let to = -1;
      if (way) to = step(all, r.n, way);
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = recs.length - 1;
      else if (e.key === 'PageDown' || e.key === 'PageUp') { const down = e.key === 'PageDown', from = r.box.y; to = r.n; while (Math.abs(all[to].y - from) < screen * .8) { const n = step(all, to, down ? 'down' : 'up'); if (n === to) break; to = n; } }
      if (to < 0) return;
      e.preventDefault();
      if (e.shiftKey && o.select) { if (!anchor) anchor = r.id; const from = byId(anchor) || r; whole = false; chosen.clear(); setChosen(between(from, recs[to]), true); }
      bring(recs[to], true);
    });
    canvas.addEventListener('focusin', (e) => { const r = recAt(e.target); if (r && active !== r.id) { active = r.id; stop(); } });

    /* ---- Opening: the viewer with the same order, out of the tile and back into it ---- */
    function open(r, event) {
      if (o.onOpen && o.onOpen(r.item, event) === false) return null;
      const list = recs.filter((x) => !x.item.state && (x.item.src || x.item.render));
      const give = (x) => Object.assign({}, x.item, { type: x.type, data: x.item.data === undefined ? x.item : x.item.data, thumb: seen.has(smallOf(x)) ? smallOf(x) : x.item.thumb });
      let last = r;
      const dialog = UI.viewer(Object.assign({}, o.viewer, {
        items: list.map(give), index: list.indexOf(r),
        origin: (item, i) => { const d = bring(list[i]); return d ? d.face : null; },
        onShow(i, item) {
          last = list[i];
          if (o.viewer && o.viewer.onShow) o.viewer.onShow(i, item);
          // Near the end of what is here, the next page is asked for.
          if (i > list.length - 6 && !far.done) more().then((got) => { const now = recs.slice(-got.length).filter((x) => got.length && (x.item.src || x.item.render) && !list.includes(x)); if (now.length && dialog && dialog.add) { list.push(...now); dialog.add(now.map(give)); } });
        },
        onClose(i, item) { if (recs.includes(last)) bring(last, true); if (o.viewer && o.viewer.onClose) o.viewer.onClose(i, item); }
      }));
      return dialog;
    }

    /* ---- Dragging tiles to another place (part lists) ---- */
    function sorting(list) {
      if (!UI.sortable) { global.console.error('UIComponents.gallery: sort needs the part lists'); return; }
      UI.sortable(list, {
        items: '.ui-gallery__tile', id: (el) => el.dataset.id, name: (el) => { const r = byId(el.dataset.id); return r ? labelOf(r) : ''; },
        selected: () => [...drawn.values()].filter((d) => chosen.has(d.rec.id)).map((d) => d.el),
        onChange({ item, ids }) {
          // Only the tiles near the window are in the page, so the new place is read from the neighbour.
          const moving = recs.filter((r) => (ids.length > 1 ? chosen.has(r.id) : r.id === ids[0])), rest = recs.filter((r) => !moving.includes(r));
          let n = item.nextElementSibling; while (n && moving.some((r) => r.id === n.dataset.id)) n = n.nextElementSibling;
          let p = item.previousElementSibling; while (p && moving.some((r) => r.id === p.dataset.id)) p = p.previousElementSibling;
          const at = n ? rest.findIndex((r) => r.id === n.dataset.id) : p ? rest.findIndex((r) => r.id === p.dataset.id) + 1 : rest.length;
          const was = recs.map((r) => r.id).join('\n');
          recs = rest.slice(0, at).concat(moving, rest.slice(at));
          if (!UI.still()) glide();
          arrange();
          if (o.onOrder && was !== recs.map((r) => r.id).join('\n')) o.onOrder({ ids: moving.map((r) => r.id), index: at, order: recs.map((r) => r.id) });
        }
      });
    }
    /* ---- Two fingers change the size of the tiles ---- */
    if (o.pinch !== false) {
      let from = null;
      const apart = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY) || 1;
      canvas.addEventListener('touchstart', (e) => { if (e.touches.length === 2 && layout !== 'strip') { end(); from = { wide: apart(e), size }; } }, { passive: true });
      canvas.addEventListener('touchmove', (e) => {
        if (!from || e.touches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const next = Math.round(Math.min(wide, Math.max(56, from.size * apart(e) / from.wide)));
        if (next === size) return;
        size = next;
        if (layout !== 'rows' && !UI.still()) glide();
        soon();
      }, { passive: false });
      const done = () => { if (from) { from = null; eaten = true; global.setTimeout(() => { eaten = false; }, 50); keep(); root.dispatchEvent(new CustomEvent('ui-gallery-size', { bubbles: true, detail: { size } })); } };
      ['touchend', 'touchcancel'].forEach((type) => canvas.addEventListener(type, done));
    }
    const me = {
      node: root,
      get items() { return recs.map((r) => r.item); },
      // Other items: what is chosen and scrolled to stays, by id.
      set items(next) { load(next); },
      get total() { return far.total === undefined ? recs.length : far.total; },
      get layout() { return layout; },
      set layout(name) { layout = name; keep(); look(); },
      get size() { return size; },
      set size(px) { size = px; keep(); look(); },
      get selected() { return picked(); },
      set selected(ids) { whole = false; chosen.clear(); setChosen([].concat(ids || []).map(String), true); if (!chosen.size) choose(false); },
      get chosen() { return which(); },
      get selecting() { return choosing; },
      set selecting(on) { choose(on); },
      add(more, where = 'end') { const list = [].concat(more); load(where === 'start' ? list.concat(me.items) : me.items.concat(list)); },
      // One item by its id, with what is new about it; without an id all are drawn again.
      update(id, more) {
        const list = id === undefined ? recs : recs.filter((r) => r.id === String(id));
        list.forEach((r) => { if (more) renew(r, Object.assign({}, r.item, more)); else drop(r.id); });
        arrange();
      },
      remove(ids) { const gone = [].concat(ids).map(String); load(recs.filter((r) => !gone.includes(r.id)).map((r) => r.item)); },
      open(id) { const r = byId(id); if (r) open(r); },
      show(id, focus) { const r = byId(id); if (r) bring(r, focus); },
      itemAt(n) { const r = recAt(n); return r ? r.item : null; },
      tileOf(id) { const d = drawn.get(String(id)); return d ? d.el : null; },
      reload() { if (o.source) restart(); else if (typeof o.items === 'function') load(o.items); },
      loading() { mode = 'loading'; state(); },
      fail(why = {}) { mode = 'failed'; trouble = why instanceof Error ? { details: why } : why; state(); },
      destroy() { stops.forEach((f) => f()); if (far.call) far.call.abort(); choose(false); host.classList.remove('ui-gallery-host'); root.remove(); galleries.delete(host); if (given) host.append(...given); }
    };
    function keep() { if (store) store.set({ layout, size }); }

    // Links that are in the page already are the items, and a plain list of links without this script.
    const given = !o.items && !o.source ? [...host.childNodes] : null;
    if (given) { o.items = [...host.querySelectorAll('a[href]')].map(fromLink); host.replaceChildren(); }
    host.classList.add('ui-gallery-host');
    host.append(root);
    galleries.set(host, me);
    look();
    if (o.source) restart(); else load(o.items || []);
    return me;
  }

  /** <a href="full" type="video/mp4" data-date="…" data-caption="…"><img src="small" alt width height></a> */
  function fromLink(a) {
    const img = a.querySelector('img'), d = a.dataset;
    return { id: a.id || undefined, src: a.href, mime: a.type, thumb: img ? img.currentSrc || img.src : '', alt: img ? img.alt : a.textContent.trim(), name: a.getAttribute('download') || '',
      width: Number(d.width || (img && img.getAttribute('width'))) || 0, height: Number(d.height || (img && img.getAttribute('height'))) || 0,
      caption: d.caption, date: d.date, seconds: Number(d.seconds) || undefined };
  }

  UI.gallery = gallery;
  UI.gallery.of = (host) => galleries.get(host);
  UI.gallery.sums = { places, step, dayOf };
  UI.wire('[data-ui-gallery]', (el) => { if (!galleries.has(el)) gallery(el, { layout: LAYOUTS.includes(el.dataset.uiGallery) ? el.dataset.uiGallery : undefined, size: Number(el.dataset.size) || undefined, group: el.dataset.group || false, captions: el.dataset.captions || false }); });
  UI.part('gallery', /*@version*/'2.6.1', true);
})(window);
