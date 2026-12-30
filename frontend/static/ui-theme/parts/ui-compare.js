/* GENERATED part ui-compare.js: ThemeForge 2.6.1, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 673e64c17db8aabd */
/* ui-compare.js: two pictures, or two videos kept in step, held against each other (optional part of ThemeForge; needs
   ui-components.js, ui-layers.js, ui-viewer.js and ui-compare.css). Directions: docs/parts/compare.md

     <div data-ui-compare><img src="before.jpg" alt="Before"><img src="after.jpg" alt="After"></div>
     UIComponents.compare(host, { items: ['before.jpg', 'after.jpg'], mode: 'side' });
     UIComponents.compare.open({ items: [first, second] });        // over the whole screen

   Both share one view: what zooms or moves one does the same to the other. */
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node || !UI.back || !UI.viewer) { global.console.error('ui-compare.js needs ui-components.js, ui-layers.js and ui-viewer.js of the same release before it'); return; }
  if (UI.compare) return;
  const doc = global.document;
  const { node, t } = UI, { typeOf, clock, zoomAt, clampPan, pinchView, zoomLabel, isDoubleTap, fileNameFromUrl } = UI.viewer.sums;
  const all = new WeakMap();
  const MODES = { slide: 'compareSlide', side: 'compareSide', over: 'compareOver', flicker: 'compareFlicker', difference: 'compareDifference' };
  const isRtl = (el) => global.getComputedStyle(el).direction === 'rtl';
  const within = (v, low, high) => Math.min(high, Math.max(low, v));

  /* compare(host, { items: [a, b], mode, modes, at, along, pace, labels, wheel, autoplay, loop, tools, onMode }) */
  function compare(host, options = {}) {
    if (all.has(host)) return all.get(host);
    const o = Object.assign({ modes: Object.keys(MODES), at: 50, along: 'x', pace: 700, loop: true, tools: true }, options);
    const given = o.items ? null : [...host.childNodes];
    let items = clean(o.items || [...host.querySelectorAll('img, video')].map(fromNode));
    let mode = o.modes.includes(o.mode) ? o.mode : o.modes[0], at = o.at, pace = o.pace, first = true;
    const upDown = o.along === 'y';           // the divider lies flat: the first above it, the second below
    const root = node('div', { class: 'ui-compare', role: 'group', 'aria-label': t('compareLabel', host) });

    /* ---- The two on their stage ---- */
    const panes = [0, 1].map((n) => node('div', { class: 'ui-compare__pane', 'data-n': n }));
    const line = node('div', { class: 'ui-compare__line', role: 'slider', tabindex: 0, 'aria-valuemin': 0, 'aria-valuemax': 100 }, node('span', { class: 'ui-compare__grip', 'aria-hidden': 'true' }, ['chevron-left', 'chevron-right'].map((i) => UI.icon(i, { className: 'ui-icon--no-mirror' }))));
    const stage = node('div', { class: 'ui-compare__stage', tabindex: -1, 'data-along': upDown && 'y' }, panes, line);
    if (upDown) line.setAttribute('aria-orientation', 'vertical');
    root.append(stage);
    let media = [], beat = 0;
    const nameOf = (n) => items[n].label || (o.labels && o.labels[n]) || t(n ? 'compareAfter' : 'compareBefore', host);
    const shapeOf = (n) => { const m = media[n], it = items[n]; return (m && (m.naturalWidth || m.videoWidth) ? (m.naturalWidth || m.videoWidth) / (m.naturalHeight || m.videoHeight) : it && it.width / it.height) || 0; };

    function fill() {
      pause();
      media = items.map((it, n) => {
        const film = it.type === 'video';
        const m = film ? node('video', { class: 'ui-compare__media', src: it.src, poster: it.poster, preload: 'auto', playsinline: true, 'aria-label': it.alt || nameOf(n) })
          : node('img', { class: 'ui-compare__media', src: it.src, alt: it.alt || nameOf(n), draggable: 'false', decoding: 'async' });
        panes[n].removeAttribute('data-ui-state');
        m.addEventListener(film ? 'loadedmetadata' : 'load', () => { layout(); setView(view); });
        m.addEventListener('error', () => { if (media[n] === m) { panes[n].setAttribute('data-ui-state', 'broken'); m.replaceWith(node('p', { class: 'ui-compare__broken', role: 'alert' }, UI.icon('image-off', { size: 'lg' }), t(film ? 'viewerPlayError' : 'viewerLoadError', host))); } });
        panes[n].replaceChildren(m, node('span', { class: 'ui-compare__name' }, node('bdi', { text: nameOf(n) })));
        return m;
      });
      films();
      turn(mode, true);
      view = { s: 1, tx: 0, ty: 0 }; layout(); setView(view);
    }

    /** Side by side they stand beside or under each other, whichever shows them larger. The stage takes the shape of what is in it. */
    function layout() {
      const shape = shapeOf(0) || shapeOf(1) || 1.5, w = stage.clientWidth, h = stage.clientHeight;
      if (mode === 'side') {
        const beside = root.hasAttribute('data-ui-fill') ? Math.min(w / 2, h * shape) >= Math.min(w, (h / 2) * shape) : shape < 1 || w >= 560;
        stage.setAttribute('data-ui-stand', beside ? 'beside' : 'under');
        stage.style.setProperty('--ui-compare-shape', beside ? shape * 2 : shape / 2);
      } else { stage.removeAttribute('data-ui-stand'); stage.style.setProperty('--ui-compare-shape', shape); }
    }

    /** Where the line stands, or how much of the second shows through: 0 to 100, from the start of a line of text. */
    function move(n) {
      at = within(n, 0, 100);
      const flip = !upDown && isRtl(stage);
      stage.style.setProperty('--ui-compare-at', `${flip ? 100 - at : at}%`);
      stage.style.setProperty('--ui-compare-see', String(at / 100));
      stage.toggleAttribute('data-ui-flip', flip);
      line.setAttribute('aria-valuenow', Math.round(at));
      line.setAttribute('aria-valuetext', `${nameOf(0)}: ${Math.round(at)}%`);
      if (see && mode === 'over') see.value = String(at);
    }

    function turn(name, quiet) {
      const other = name !== mode;
      mode = name;
      root.setAttribute('data-mode', name);
      line.hidden = name !== 'slide';
      line.setAttribute('aria-label', t('compareSlide', host));
      show(true); ticking();
      layout(); move(at); setView(view); draw();
      if (other && !quiet && o.onMode) o.onMode(name);
    }

    /* Taking turns: by itself where movement is welcome, and with each press. */
    function show(which) { first = which; panes.forEach((p, n) => p.toggleAttribute('data-ui-off', mode === 'flicker' && (n === 0) !== first)); }
    function ticking() { global.clearInterval(beat); beat = 0; if (mode === 'flicker' && !UI.still()) beat = global.setInterval(() => show(!first), pace); }
    /* ---- Zoom, pan and the line: mouse, fingers, wheel, keys ---- */
    let view = { s: 1, tx: 0, ty: 0 };
    const paneAt = (x, y) => (mode === 'side' && panes.find((p) => { const r = p.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; })) || panes[0];
    /** The place of a picture before the zoom moved it, as the viewer's sums want it: its pane, moved by the view. */
    const rectOf = (pane) => { const r = pane.getBoundingClientRect(); return { left: r.left + view.tx, top: r.top + view.ty, width: r.width, height: r.height }; };
    function setView(next) {
      const p = { w: panes[0].clientWidth, h: panes[0].clientHeight }, shape = Math.max(shapeOf(0), shapeOf(1)) || 1, low = Math.min(shapeOf(0) || shape, shapeOf(1) || shape);
      view = clampPan(next, { w: Math.min(p.w, p.h * shape), h: Math.min(p.h, p.w / low) }, p);
      media.forEach((m) => { m.style.transform = view.s === 1 ? '' : `translate(${view.tx}px, ${view.ty}px) scale(${view.s})`; });
      root.toggleAttribute('data-ui-zoomed', view.s > 1);
      root.toggleAttribute('data-ui-near', view.s >= 4);
      if (label) { label.textContent = zoomLabel(view.s); out.disabled = view.s <= 1; into.disabled = view.s >= 8; }
    }
    function zoom(s, x, y) {
      const pane = x === undefined ? panes[0] : paneAt(x, y), r = pane.getBoundingClientRect();
      setView(zoomAt(view, s, x === undefined ? r.left + r.width / 2 : x, y === undefined ? r.top + r.height / 2 : y, rectOf(pane)));
    }
    const toggle = (x, y) => (view.s > 1 ? setView({ s: 1, tx: 0, ty: 0 }) : zoom(2.5, x, y));
    const toLine = (x, y) => { const r = stage.getBoundingClientRect(), k = (100 * (x - r.left)) / r.width; move(upDown ? (100 * (y - r.top)) / r.height : isRtl(stage) ? 100 - k : k); };

    const down = new Map();
    let hand = null, tapped = null;
    const pair = () => { const [a, b] = [...down.values()]; return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, wide: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    stage.addEventListener('pointerdown', (e) => {
      if ((e.pointerType === 'mouse' && e.button) || e.target.closest('button')) return;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* a made-up event */ }
      if (down.size === 2) { const p = pair(), pane = paneAt(p.mid.x, p.mid.y); hand = { kind: 'pinch', view, rect: rectOf(pane), from: p }; return; }
      const held = !!e.target.closest('.ui-compare__line');
      hand = { kind: held || (view.s === 1 && (mode === 'slide' || mode === 'over')) ? 'line' : view.s > 1 ? 'pan' : 'none', x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, held, moved: false };
      if (held) line.focus({ preventScroll: true }); else if (e.pointerType === 'mouse') { e.preventDefault(); stage.focus({ preventScroll: true }); }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!down.has(e.pointerId) || !hand) return;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (hand.kind === 'pinch') { if (down.size === 2) { const p = pair(); setView(pinchView(hand.view, hand.rect, hand.from.mid, hand.from.wide, p.mid, p.wide)); } return; }
      if (!hand.moved && Math.hypot(e.clientX - hand.x0, e.clientY - hand.y0) < 5) return;
      hand.moved = true;
      if (hand.kind === 'line') toLine(e.clientX, e.clientY);
      else if (hand.kind === 'pan') setView({ s: view.s, tx: view.tx + e.clientX - hand.x, ty: view.ty + e.clientY - hand.y });
      hand.x = e.clientX; hand.y = e.clientY;
    });
    const up = (e) => {
      if (!down.delete(e.pointerId) || !hand) return;
      if (hand.kind === 'pinch') { if (!down.size) hand = null; return; }
      const h = hand; hand = null;
      if (h.moved || e.type !== 'pointerup') return;
      // Twice in one place zooms; once moves the line there, takes turns, or starts a video.
      const tap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
      if (isDoubleTap(tapped, tap)) { tapped = null; toggle(tap.x, tap.y); return; }
      tapped = tap;
      if (h.held) return;                // the first press may have brought the line under the second
      if (mode === 'flicker') show(!first);
      else if (h.kind === 'line' && mode === 'slide') toLine(e.clientX, e.clientY);
      else if (lead) (playing ? pause : play)();
    };
    ['pointerup', 'pointercancel'].forEach((type) => stage.addEventListener(type, up));
    stage.addEventListener('dragstart', (e) => e.preventDefault());
    // On a page the wheel scrolls until Ctrl is held or it is zoomed already; over the whole screen it zooms.
    stage.addEventListener('wheel', (e) => {
      if (!(o.wheel || e.ctrlKey || view.s > 1)) return;
      e.preventDefault();
      zoom(view.s * within(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? .01 : .002)), .7, 1.4), e.clientX, e.clientY);
    }, { passive: false });

    root.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches('input')) return;
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], button = e.target.closest('button');
      const flip = isRtl(stage) ? -1 : 1, far = e.shiftKey ? 10 : 1;
      let used = true;
      if (e.key === '+' || e.key === '=') zoom(view.s * 1.25);
      else if (e.key === '-') zoom(view.s / 1.25);
      else if (e.key === '0') setView({ s: 1, tx: 0, ty: 0 });
      else if (button) used = false;
      else if (arrow && e.target === line) move(at + (upDown ? arrow[0] + arrow[1] : arrow[0] * flip || -arrow[1]) * far);
      else if (e.key === 'Home' && e.target === line) move(0);
      else if (e.key === 'End' && e.target === line) move(100);
      else if (arrow && view.s > 1) setView({ s: view.s, tx: view.tx - arrow[0] * 40 * far, ty: view.ty - arrow[1] * 40 * far });
      else if (e.key === ' ' && mode === 'flicker') show(!first);
      else if (e.key === ' ' && lead) (playing ? pause : play)();
      else if ((e.key === ',' || e.key === '.') && lead) { pause(); seek(lead.currentTime + (e.key === '.' ? 1 : -1) / 30); }
      else used = false;
      if (used) { e.preventDefault(); e.stopPropagation(); }
    });
    const eye = new global.ResizeObserver(() => { layout(); setView(view); });
    eye.observe(stage);
    const spoke = () => { root.setAttribute('aria-label', t('compareLabel', host)); panes.forEach((p, n) => { const l = p.querySelector('.ui-compare__name bdi'); if (l) l.textContent = nameOf(n); }); drawn = false; draw(); move(at); };
    doc.addEventListener('ui-strings', spoke);
    const stops = [() => eye.disconnect(), () => doc.removeEventListener('ui-strings', spoke)];
    /* ---- Two videos kept in step: the longer one leads, the other follows its clock ---- */
    let lead = null, playing = false, wants = false, loud = -1, frame = 0;
    const deck = node('div', { class: 'ui-compare__deck', hidden: true });
    const both = () => media.filter((m) => m.tagName === 'VIDEO' && m.isConnected);
    const longest = () => Math.max(0, ...both().map((m) => m.duration || 0));

    function films() {
      lead = both()[0] || null; loud = -1; wants = false;
      deck.hidden = !lead;
      both().forEach((m) => {
        m.muted = true;
        m.addEventListener('loadedmetadata', () => { lead = both().sort((a, b) => (b.duration || 0) - (a.duration || 0))[0]; tell(); if (o.autoplay && !wants) play(); });
        // One has run out of data: both wait, so neither gets ahead.
        m.addEventListener('waiting', () => { if (playing && !m.ended) hold(); });
        m.addEventListener('canplay', () => { if (wants && !playing && both().every((x) => x.readyState > 2 || x.ended)) start(); });
        m.addEventListener('ended', () => { if (m !== lead) return; if (o.loop) { seek(0); start(); } else { pause(); } });
        ['timeupdate', 'seeked'].forEach((type) => m.addEventListener(type, () => { if (m === lead) tell(); }));
      });
      drawDeck();
    }
    function start() {
      playing = true;
      both().forEach((m) => { if (!m.ended && m.currentTime < (m.duration || Infinity) - .02) m.play().catch(() => {}); });
      global.cancelAnimationFrame(frame); step(); tell();
    }
    function hold() { playing = false; global.cancelAnimationFrame(frame); both().forEach((m) => m.pause()); }
    function play() { if (!lead) return; wants = true; if (lead.ended) seek(0); start(); }
    function pause() { wants = false; if (lead) { hold(); tell(); } }
    function seek(to) { both().forEach((m) => { m.currentTime = within(to, 0, Math.max(0, (m.duration || 0) - .01)); }); tell(); }
    /** A small lag is made good by running a little faster or slower, a large one with a jump. */
    function step() {
      if (!playing) return;
      both().forEach((m) => {
        if (m === lead) return;
        const off = m.currentTime - Math.min(lead.currentTime, m.duration || Infinity);
        if (Math.abs(off) > .3) m.currentTime = lead.currentTime; else m.playbackRate = Math.abs(off) > .02 ? within(1 - off * 2, .75, 1.25) : 1;
      });
      frame = global.requestAnimationFrame(step);
    }

    const start0 = node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon', type: 'button', on: { click: () => (wants ? pause() : play()) } });
    const place = node('input', { class: 'ui-range', type: 'range', min: 0, max: 0, step: 'any', dir: 'ltr', on: { input: () => seek(Number(place.value)) } });
    const time = node('span', { class: 'ui-compare__time', dir: 'ltr' });
    const sound = node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', on: { click: () => { loud = loud === 1 ? -1 : loud + 1; media.forEach((m, n) => { m.muted = n !== loud; }); drawDeck(); } } });
    deck.append(start0, place, time, sound);
    root.append(deck);
    function tell() {
      if (!lead) return;
      place.max = String(longest()); place.value = String(lead.currentTime);
      time.textContent = `${clock(lead.currentTime)} / ${clock(longest() || NaN)}`;
      place.setAttribute('aria-valuetext', time.textContent);
      if (start0.dataset.on !== String(wants)) { start0.dataset.on = String(wants); start0.replaceChildren(UI.icon(wants ? 'pause' : 'play')); start0.setAttribute('aria-label', t(wants ? 'viewerPause' : 'viewerStart', host)); }
    }
    function drawDeck() {
      if (!lead) return;
      place.setAttribute('aria-label', t('viewerPlace', host));
      sound.replaceChildren(UI.icon(loud < 0 ? 'volume-off' : 'volume'), node('span', { text: loud < 0 ? '' : nameOf(loud) }));
      sound.setAttribute('aria-label', loud < 0 ? t('viewerUnmute', host) : `${t('viewerVolume', host)}: ${nameOf(loud)}`);
      start0.dataset.on = ''; tell();
    }
    /* ---- The bar under the stage ---- */
    const bar = node('div', { class: 'ui-compare__bar', role: 'toolbar', hidden: !o.tools });
    root.append(bar);
    let label = null, out = null, into = null, see = null, speed = null, drawn = false;
    function draw() {
      if (!o.tools) return;
      if (!drawn) {
        drawn = true;
        const button = (word, icon, run) => node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon', type: 'button', 'aria-label': t(word, host), title: t(word, host), on: { click: run } }, UI.icon(icon));
        const range = (word, props, run) => node('input', Object.assign({ class: 'ui-range ui-compare__amount', type: 'range', 'aria-label': t(word, host), title: t(word, host), on: { input: (e) => run(Number(e.target.value)) } }, props));
        see = range('compareAmount', { min: 0, max: 100, value: at }, move);
        speed = range('comparePace', { min: 200, max: 2000, step: 50, value: pace, dir: 'ltr' }, (v) => { pace = v; ticking(); });
        out = button('viewerZoomOut', 'minus', () => zoom(view.s / 1.25)); into = button('viewerZoomIn', 'plus', () => zoom(view.s * 1.25));
        label = node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-compare__zoom', type: 'button', 'aria-label': t('viewerZoomFit', host), title: t('viewerZoomFit', host), dir: 'ltr', on: { click: () => setView({ s: 1, tx: 0, ty: 0 }) } });
        bar.setAttribute('aria-label', t('viewerToolbar', host));
        bar.replaceChildren(
          ...(o.modes.length > 1 ? [node('div', { class: 'ui-segmented', role: 'group', 'aria-label': t('compareLabel', host) }, o.modes.map((m) => node('button', { type: 'button', 'data-mode': m, text: t(MODES[m], host), on: { click: () => turn(m) } })))] : []),
          see, speed, node('span', { class: 'ui-compare__room' }), button('compareSwap', 'shuffle', () => me.swap()), node('span', { class: 'ui-compare__group' }, out, label, into));
        setView(view);
      }
      bar.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
      see.hidden = mode !== 'over'; speed.hidden = mode !== 'flicker' || UI.still();
    }
    const me = {
      node: root,
      get items() { return items; },
      set items(next) { items = clean(next); fill(); },
      get mode() { return mode; },
      set mode(name) { if (MODES[name]) turn(name); },
      get at() { return at; },
      set at(n) { move(n); },
      get zoom() { return view.s; },
      set zoom(s) { zoom(s); },
      swap() { items.reverse(); fill(); },
      play, pause, seek,
      destroy() { stops.forEach((f) => f()); pause(); global.clearInterval(beat); root.remove(); all.delete(host); if (given) host.append(...given); }
    };
    if (given) host.replaceChildren();
    host.append(root);
    all.set(host, me);
    fill();
    return me;
  }

  function fromNode(n) { return { src: n.currentSrc || n.src, type: n.tagName === 'VIDEO' ? 'video' : 'image', label: n.dataset.label || n.alt || n.getAttribute('aria-label') || '', poster: n.poster }; }
  function clean(list) { return list.slice(0, 2).map((x) => (typeof x === 'string' ? { src: x } : x)).map((x) => Object.assign({}, x, { type: typeOf(x) === 'video' ? 'video' : 'image' })); }

  /* ---- Over the whole screen: open({ items, ... }) gives the dialog, with the comparison as `dialog.compare` ---- */
  function open(options) {
    const from = doc.activeElement, box = node('div', { class: 'ui-compare-dialog__box' });
    const dialog = node('dialog', { class: 'ui-compare-dialog', 'aria-label': t('compareLabel', from) }, box,
      node('button', { class: 'ui-compare-dialog__close', type: 'button', 'aria-label': t('close', from), title: t('close', from), on: { click: () => close() } }, UI.icon('x')));
    let release = null, pop = null;
    const close = () => {
      if (!dialog.isConnected) return;
      if (release) release(); if (pop) pop();
      dialog.compare.destroy(); if (dialog.open) dialog.close(); dialog.remove();
      if (from && from.isConnected) from.focus({ preventScroll: true });
      if (options.onClose) options.onClose();
    };
    doc.body.append(dialog);
    dialog.showModal();
    const items = options.items.slice(0, 2).map((x) => (typeof x === 'string' ? { src: x } : x));
    dialog.compare = compare(box, Object.assign({ wheel: true, autoplay: true }, options, { items: items.map((x) => Object.assign({}, x, { label: x.label || (options.labels ? '' : x.name || x.alt || fileNameFromUrl(x.src)) })) }));
    dialog.compare.node.setAttribute('data-ui-fill', '');
    dialog.compare.mode = dialog.compare.mode;
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dialog.addEventListener('close', close);
    dialog.dismiss = close;
    release = UI.layers.push({ node: dialog, close });
    pop = UI.back(() => { pop = null; close(); });
    (dialog.querySelector('.ui-compare__line:not([hidden])') || dialog).focus({ preventScroll: true });
    return dialog;
  }
  UI.compare = compare;
  UI.compare.open = open;
  UI.compare.of = (host) => all.get(host);
  /** Can these two be held against each other: both pictures, or both videos. */
  UI.compare.fits = (a, b) => !!a && !!b && !!a.src && !!b.src && typeOf(a) === typeOf(b) && /^(image|video)$/.test(typeOf(a));
  UI.wire('[data-ui-compare]', (el) => { if (!all.has(el)) compare(el, { mode: el.dataset.uiCompare || undefined, at: Number(el.dataset.at) || 50, along: el.dataset.along }); });
  UI.part('compare', /*@version*/'2.6.1', true);
})(window);
