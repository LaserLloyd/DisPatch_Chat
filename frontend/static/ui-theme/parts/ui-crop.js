/* GENERATED part ui-crop.js: CoreForge 3.0.0, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/CoreForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 993084a958e018bd */
/* ui-crop.js: cut, turn, straighten and flip a picture, its light and colours, and a mask painted on it (optional part of
   CoreForge; needs ui-components.js, ui-layers.js and ui-crop.css). Directions: docs/parts/crop.md

     <input type="file" accept="image/*" name="face" data-ui-crop="circle" data-width="512">
     const result = await UIComponents.crop.open({ src: file, shapes: ['circle'], width: 512 });   // { blob, edit, mask } or null
     const editor = UIComponents.crop(host, { src: 'photo.jpg', tools: ['crop', 'light', 'mask', 'file'] });

   What is seen is a copy as large as the screen; the result is made from the original, in a worker, which is this same file. */
(function (global) {
  'use strict';
  /* ---- Sums. A picture W x H lies with its middle at 0, 0. A state `s` says what is done to it: first turned by quarters
     (`turn`), then flipped, then turned by `angle`. x, y is the middle of the piece that is kept and w, h its size, in pixels
     of the picture as it lies then. The page and the worker both count with these. ---- */
  const START = { turn: 0, flipX: false, flipY: false, angle: 0, light: 0, contrast: 0, colour: 0, warmth: 0 };
  const within = (v, low, high) => Math.min(high, Math.max(low, v));
  const turnOf = (deg) => { const r = (deg * Math.PI) / 180; return [Math.cos(r), Math.sin(r)]; };
  const lying = (s, W, H) => (s.turn % 180 ? [H, W] : [W, H]);

  /** The canvas matrix from the picture to a place where one pixel is `k` large and its middle is at ox, oy. */
  function place(s, k, ox, oy) {
    const [cq, sq] = turnOf(s.turn).map(Math.round), [ca, sa] = turnOf(s.angle), fx = s.flipX ? -k : k, fy = s.flipY ? -k : k;
    return [ca * fx * cq - sa * fy * sq, sa * fx * cq + ca * fy * sq, -ca * fx * sq - sa * fy * cq, -sa * fx * sq + ca * fy * cq, ox, oy];
  }
  /** From a point on the screen back into the picture. */
  function back([a, b, c, d, e, f], x, y) { const n = a * d - b * c, u = x - e, v = y - f; return [(d * u - c * v) / n, (a * v - b * u) / n]; }

  /** How far the piece reaches in the picture's own directions, and where its middle is there. */
  function reach(s) {
    const [c, n] = turnOf(s.angle), up = Math.abs(n);
    return { ex: (s.w * c + s.h * up) / 2, ey: (s.w * up + s.h * c) / 2, x: c * s.x + n * s.y, y: c * s.y - n * s.x };
  }
  function inside(s, W, H) { const [w, h] = lying(s, W, H), r = reach(s); return Math.abs(r.x) + r.ex <= w / 2 + 1e-6 && Math.abs(r.y) + r.ey <= h / 2 + 1e-6; }
  /** The same piece moved, and made smaller where it must be, until it lies in the picture. */
  function fit(s, W, H) {
    const [w, h] = lying(s, W, H), r = reach(s), k = Math.min(1, w / 2 / r.ex, h / 2 / r.ey), [c, n] = turnOf(s.angle);
    const x = within(r.x, r.ex * k - w / 2, w / 2 - r.ex * k), y = within(r.y, r.ey * k - h / 2, h / 2 - r.ey * k);
    return Object.assign({}, s, { w: s.w * k, h: s.h * k, x: c * x - n * y, y: n * x + c * y });
  }
  /** As far from `s` towards `to` as the picture reaches. */
  function pull(s, to, W, H) {
    if (inside(to, W, H)) return to;
    const at = (k) => Object.assign({}, to, ...['x', 'y', 'w', 'h'].map((p) => ({ [p]: s[p] + (to[p] - s[p]) * k })));
    let low = 0, high = 1;
    for (let n = 0; n < 24; n++) { const mid = (low + high) / 2; if (inside(at(mid), W, H)) low = mid; else high = mid; }
    return at(low);
  }
  /** Width through height of a shape by name, or 0 where it is free. */
  function ratioOf(shape, s, W, H) {
    if (shape === 'original') { const [w, h] = lying(s, W, H); return w / h; }
    if (shape === 'square' || shape === 'circle') return 1;
    const [a, b] = String(shape).split(':').map(Number);
    return a / b || 0;
  }
  /** One edge or corner (hx, hy: -1, 0, 1) moved by dx, dy; the one across from it stays. */
  function stretch(s, hx, hy, dx, dy, ratio, W, H) {
    const go = (from, mx, my) => {
      let w = Math.max(1, from.w + hx * mx), h = Math.max(1, from.h + hy * my);
      if (ratio) { if (!hy || (hx && w / from.w > h / from.h)) h = w / ratio; else w = h * ratio; }
      return pull(from, Object.assign({}, from, { w, h, x: from.x + (hx * (w - from.w)) / 2, y: from.y + (hy * (h - from.h)) / 2 }), W, H);
    };
    // Free: one direction after the other, so that the one still moves where the other has come to the end.
    return ratio ? go(s, dx, dy) : go(go(s, dx, 0), 0, dy);
  }

  /** The sliders as one colour matrix: three rows of red, green, blue and what is added (0 to 255). null: nothing changed. */
  function matrixOf(s) {
    if (!s.light && !s.contrast && !s.colour && !s.warmth) return null;
    const c = 1 + s.contrast / 100, k = (1 + s.light / 100) * c, add = 127.5 * (1 - c), v = 1 + s.colour / 100, grey = [.2126, .7152, .0722];
    return [0, 1, 2].flatMap((row) => { const warm = 1 + ((1 - row) * s.warmth) / 400; return [...grey.map((g, n) => (g * (1 - v) + (n === row ? v : 0)) * k * warm), add * warm]; }).map((n) => Math.round(n * 1e5) / 1e5);
  }

  /** Plain numbers for a server, and back. x, y count from the corner of the picture as it lies after `turn`, the flips and `angle`. */
  function toNumbers(s, W, H) {
    const [w, h] = lying(s, W, H), [c, n] = turnOf(s.angle), up = Math.abs(n), round = Math.round;
    return { turn: s.turn, flipX: s.flipX, flipY: s.flipY, angle: s.angle, x: round((w * c + h * up - s.w) / 2 + s.x), y: round((w * up + h * c - s.h) / 2 + s.y), width: round(s.w), height: round(s.h),
      shape: s.shape, light: s.light, contrast: s.contrast, colour: s.colour, warmth: s.warmth, matrix: matrixOf(s), original: { width: W, height: H } };
  }
  function fromNumbers(e, W, H) {
    const s = Object.assign({}, START, { shape: 'free' }), given = e || {};
    Object.keys(s).forEach((key) => { if (given[key] !== undefined) s[key] = given[key]; });
    const [w, h] = lying(s, W, H), [c, n] = turnOf(s.angle), up = Math.abs(n), full = [w * c + h * up, w * up + h * c];
    s.whole = given.width === undefined;
    s.w = s.whole ? w : given.width; s.h = s.whole ? h : given.height;
    s.x = s.whole ? 0 : given.x + (s.w - full[0]) / 2; s.y = s.whole ? 0 : given.y + (s.h - full[1]) / 2;
    return fit(s, W, H);
  }
  /* ---- What takes long, away from the page: opening, sharp pieces, the finished picture, the mask. The same file runs as the
     worker. Where a worker may not run (the bundle on another host, a strict policy), the page does it, in strips. ---- */
  const WHITE = 'white', BLACK = 'black';     /* theme-lint: allow */
  const context = (c) => { const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; return g; };

  /** One stroke of the mask. Soft edges are the shadow of a line that itself lies beside the canvas. */
  function stroke(g, s, m) {
    const { width, height } = g.canvas;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0; g.shadowOffsetX = 0; g.fillStyle = g.strokeStyle = WHITE;
    if (s.invert) { g.globalCompositeOperation = 'source-out'; g.fillRect(0, 0, width, height); return; }
    const k = Math.hypot(m[0], m[1]), aside = s.soft ? 2 * (width + height + s.size * k) : 0, p = s.points;
    g.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    if (s.soft) { g.shadowColor = WHITE; g.shadowBlur = .25 * s.size * s.soft * k; g.shadowOffsetX = aside; }
    g.setTransform(m[0], m[1], m[2], m[3], m[4] - aside, m[5]);
    g.lineCap = g.lineJoin = 'round'; g.lineWidth = s.size * (1 - s.soft / 2);
    g.beginPath(); g.moveTo(p[0], p[1]);
    for (let n = 2; n < p.length - 2; n += 2) g.quadraticCurveTo(p[n], p[n + 1], (p[n] + p[n + 2]) / 2, (p[n + 1] + p[n + 3]) / 2);
    g.lineTo(p[p.length - 2] + .01, p[p.length - 1]);
    if (s.fill) { g.closePath(); g.fill(); if (!s.soft) return; }
    g.stroke();
  }

  function jobs() {
    let original = null;
    const rest = () => (global.document ? new Promise((ok) => setTimeout(ok)) : null);
    return {
      async open({ source, side }) {
        original = source instanceof global.ImageBitmap ? source : await global.createImageBitmap(source);
        const { width, height } = original, k = Math.min(1, side / Math.max(width, height));
        const small = await global.createImageBitmap(original, { resizeWidth: Math.max(1, Math.round(width * k)), resizeHeight: Math.max(1, Math.round(height * k)), resizeQuality: 'high' });
        return { width, height, small };
      },
      async piece({ x, y, w, h, k }) {
        const bitmap = await global.createImageBitmap(original, x, y, w, h, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' });
        return { x, y, w, h, bitmap };
      },
      async render({ s, width, height, type, quality, round }) {
        const W = original.width, H = original.height, kx = width / s.w, ky = height / s.h, k = Math.max(kx, ky), c = new OffscreenCanvas(width, height), g = context(c);
        // Much smaller: first a good small copy, then turned and cut.
        const from = k < .6 ? await global.createImageBitmap(original, { resizeWidth: Math.max(1, Math.round(W * k)), resizeHeight: Math.max(1, Math.round(H * k)), resizeQuality: 'high' }) : original;
        const jpeg = type === 'image/jpeg', m = place(s, 1, -s.x, -s.y);
        if (jpeg) { g.fillStyle = WHITE; g.fillRect(0, 0, width, height); }
        g.setTransform(m[0] * kx, m[1] * ky, m[2] * kx, m[3] * ky, m[4] * kx + width / 2, m[5] * ky + height / 2);
        g.drawImage(from, -W / 2, -H / 2, W, H);
        g.setTransform(1, 0, 0, 1, 0, 0);
        const t = matrixOf(s);
        for (let top = 0; t && top < height; top += 256) {
          const strip = g.getImageData(0, top, width, Math.min(256, height - top)), d = strip.data;
          for (let n = 0; n < d.length; n += 4) {
            const r = d[n], e = d[n + 1], b = d[n + 2];
            d[n] = t[0] * r + t[1] * e + t[2] * b + t[3]; d[n + 1] = t[4] * r + t[5] * e + t[6] * b + t[7]; d[n + 2] = t[8] * r + t[9] * e + t[10] * b + t[11];
          }
          g.putImageData(strip, 0, top);
          await rest();
        }
        if (round && !jpeg) { g.globalCompositeOperation = 'destination-in'; g.beginPath(); g.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, 7); g.fill(); }
        return c.convertToBlob({ type, quality });
      },
      /** white: painted is white, the rest black. black: the other way. clear: painted is see-through, the rest black. */
      async mask({ s, strokes, width, height, type, quality, as }) {
        const c = new OffscreenCanvas(width, height), g = context(c), k = width / s.w, m = place(s, k, width / 2 - k * s.x, height / 2 - k * s.y);
        for (const one of strokes) { stroke(g, one, m); await rest(); }
        g.setTransform(1, 0, 0, 1, 0, 0); g.shadowBlur = 0; g.shadowOffsetX = 0;
        const fill = (how, colour) => { g.globalCompositeOperation = how; g.fillStyle = colour; g.fillRect(0, 0, width, height); };
        if (as === 'clear') fill('source-out', BLACK);
        else { if (as === 'black') fill('source-in', BLACK); fill('destination-over', as === 'black' ? WHITE : BLACK); }
        return c.convertToBlob({ type, quality });
      }
    };
  }

  const FILE = global.document && global.document.currentScript && global.document.currentScript.src;
  if (!global.document) {
    const here = jobs();
    global.onmessage = async ({ data: [id, name, what] }) => {
      try { const out = await here[name](what); global.postMessage([id, out], [out.small, out.bitmap].filter(Boolean)); } catch (e) { global.postMessage([id, null, String((e && e.message) || e)]); }
    };
    return;
  }

  /** ask(name, what) gives a promise of the job's result, from the worker or from here. */
  function helper() {
    const waiting = new Map(), here = jobs();
    let worker = null, count = 0;
    const alone = () => { worker = null; waiting.forEach((w, id) => { waiting.delete(id); here[w.name](w.what).then(w.ok, w.no); }); };
    if (FILE) try {
      worker = new global.Worker(FILE);
      worker.onmessage = ({ data: [id, out, wrong] }) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); if (wrong) w.no(new Error(wrong)); else w.ok(out); };
      worker.onerror = alone;
    } catch (e) { worker = null; }
    return {
      ask: (name, what) => new Promise((ok, no) => {
        if (!worker) { here[name](what).then(ok, no); return; }
        waiting.set(++count, { name, what, ok, no }); worker.postMessage([count, name, what]);
      }),
      end() { if (worker) worker.terminate(); waiting.clear(); }
    };
  }
  const UI = global.UIComponents;
  if (!UI || !UI.node || !UI.back) { global.console.error('ui-crop.js needs ui-components.js and ui-layers.js of the same release before it'); return; }
  if (UI.crop) return;
  const doc = global.document, { node, t } = UI;
  const all = new WeakMap();
  const TOOLS = { crop: ['cropCrop', 'crop'], light: ['cropLight', 'sun'], mask: ['cropMask', 'pencil'], file: ['cropFile', 'image'] };
  const TYPES = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP' };

  /* crop(host, { src, tools, tool, shapes, shape, edit, strokes, width, height, long, type, quality, maskAs, brush, soft, wheel, onChange }) */
  function crop(host, options = {}) {
    if (all.has(host)) return all.get(host);
    const o = Object.assign({ tools: ['crop', 'light'], quality: .92, maskAs: 'white', brush: 40, soft: .3 }, Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)));
    if (!o.shapes) o.shapes = o.shape ? [o.shape] : o.width && o.height ? [`${o.width}:${o.height}`] : ['free', 'original', 'square', '4:3', '16:9'];
    const help = helper(), root = node('div', { class: 'ui-crop', role: 'group', 'aria-label': t('cropLabel', host) });
    let W = 0, H = 0, picture = null, detail = null, S = null, mode = o.tool || o.tools[0] || 'crop', type = o.type, quality = o.quality, size = {};

    /* ---- What has been done, and back again ---- */
    let past = [], ahead = [], last = '', lastAt = 0;
    const same = (a, b) => Object.keys(a).every((k) => a[k] === b[k] || k === 'whole');
    /** Keep the state as a step. Steps with the same `name` close after each other are one: a slider, the arrows, the wheel. */
    function keep(name = '') {
      if (same(S, past[past.length - 1])) { S = past[past.length - 1]; return; }
      if (name && name === last && Date.now() - lastAt < 900) past[past.length - 1] = S; else past.push(S);
      last = name; lastAt = Date.now(); ahead = [];
      told();
    }
    function told() { tell(); if (o.onChange) o.onChange(me.edit); }
    function stepped() { S = past[past.length - 1]; last = ''; glide(); told(); }
    function undo() { if (past.length > 1) { ahead.push(past.pop()); stepped(); } }
    function redo() { if (ahead.length) { past.push(ahead.pop()); stepped(); } }

    /* ---- The steps themselves ---- */
    const ratio = () => ratioOf(S.shape, S, W, H);
    const put = (more) => { S = fit(Object.assign({}, S, more), W, H); };
    /** The largest piece of this shape, or one as large as before where a piece was chosen by hand. */
    function shape(name) {
      S = Object.assign({}, S, { shape: name });
      const r = ratio(), [w, h] = lying(S, W, H), area = S.whole ? w * h * 4 : S.w * S.h;
      if (r) put({ w: Math.sqrt(area * r), h: Math.sqrt(area / r) }); else if (S.whole) put({ w, h, x: 0, y: 0 });
    }
    function turn(way) {
      const flipped = { flipX: S.flipY, flipY: S.flipX, turn: (S.turn + way * 90 + 360) % 360, x: -way * S.y, y: way * S.x, w: S.h, h: S.w };
      S = Object.assign({}, S, flipped);
      if (ratio()) shape(S.shape); else put({});
    }
    const flip = (key) => put({ [key]: !S[key], angle: -S.angle, [key === 'flipX' ? 'x' : 'y']: -S[key === 'flipX' ? 'x' : 'y'] });
    // The piece shrinks as the picture leans over and grows again on the way back: always counted from where it was before.
    let upright = null, leaned = null;
    function straighten(angle) {
      if (leaned !== S) upright = S;
      const { x, y, w, h } = upright, [c, n] = turnOf(angle - upright.angle);
      put({ angle, x: c * x - n * y, y: n * x + c * y, w, h }); leaned = S;
    }
    const act = (name, ...what) => { ({ shape, turn, flip })[name](...what); keep(); glide(); };

    /* ---- The stage: the picture, the frame around the piece, and the look at them ---- */
    const sheet = (name) => node('canvas', { class: `ui-crop__sheet ui-crop__${name}`, 'aria-hidden': 'true' });
    const shot = sheet('shot'), was = sheet('was'), veil = sheet('veil'), wait = node('div', { class: 'ui-crop__wait' });
    const EDGES = { left: [-1, 0, 'cropEdgeLeft'], right: [1, 0, 'cropEdgeRight'], top: [0, -1, 'cropEdgeTop'], bottom: [0, 1, 'cropEdgeBottom'] };
    const edges = Object.entries(EDGES).map(([name, [x, y]]) => node('div', { class: 'ui-crop__edge', role: 'slider', tabindex: 0, 'data-edge': name, 'data-x': x, 'data-y': y, 'aria-orientation': x ? 'horizontal' : 'vertical' }));
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => node('div', { class: 'ui-crop__corner', 'data-x': x, 'data-y': y, 'aria-hidden': 'true' }));
    const frame = node('div', { class: 'ui-crop__frame' }, node('div', { class: 'ui-crop__shade' }), edges, corners);
    const line = node('div', { class: 'ui-crop__line', role: 'slider', tabindex: 0, 'aria-valuemin': 0, 'aria-valuemax': 100, hidden: true });
    const ring = node('div', { class: 'ui-crop__ring', hidden: true, 'aria-hidden': 'true' });
    const stage = node('div', { class: 'ui-crop__stage', dir: 'ltr', role: 'application', tabindex: 0 }, shot, was, veil, frame, line, ring, wait);
    root.append(stage);

    // The sliders, as a filter the browser applies while the picture is drawn: the same matrix as in the result.
    const NS = 'http://www.w3.org/2000/svg', id = `ui-crop-${Math.random().toString(36).slice(2)}`;
    const matrix = doc.createElementNS(NS, 'feColorMatrix'), filter = doc.createElementNS(NS, 'filter'), svg = doc.createElementNS(NS, 'svg');
    filter.id = id; filter.setAttribute('color-interpolation-filters', 'sRGB'); svg.setAttribute('class', 'ui-crop__filter'); svg.setAttribute('aria-hidden', 'true');
    filter.append(matrix); svg.append(filter); root.append(svg);

    let view = { k: 1, x: 0, y: 0 };      // how large a pixel is, and where the middle of the picture lies
    let look = { s: 1, x: 0, y: 0 };      // closer, away from cropping: there the piece itself stays as it is
    let held = false, drawing = 0, gliding = 0, sharper = 0, split = -1;

    function aim() {
      const w = stage.clientWidth, h = stage.clientHeight, pad = mode === 'crop' ? 24 : 0, k = Math.min((w - 2 * pad) / S.w, (h - 2 * pad) / S.h);
      if (mode === 'crop') return { k, x: w / 2 - k * S.x, y: h / 2 - k * S.y };
      const roomX = Math.max(0, (S.w * k * look.s - w) / 2), roomY = Math.max(0, (S.h * k * look.s - h) / 2);
      look = { s: look.s, x: within(look.x, -roomX, roomX), y: within(look.y, -roomY, roomY) };
      return { k: k * look.s, x: w / 2 + look.x - k * look.s * S.x, y: h / 2 + look.y - k * look.s * S.y };
    }
    /** At once to where the piece fills the stage. */
    function aimed() { if (!S) return; global.cancelAnimationFrame(gliding); view = aim(); draw(); }
    /** The same, in a moment one can follow. */
    function glide() {
      if (UI.still()) { aimed(); return; }
      const from = view, start = global.performance.now();
      global.cancelAnimationFrame(gliding);
      (function go(now) {
        const p = within((now - start) / 180, 0, 1), e = 1 - (1 - p) ** 3, to = aim(), k = from.k * (to.k / from.k) ** e;
        view = { k, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
        draw(); if (p < 1) gliding = global.requestAnimationFrame(go);
      })(start);
    }
    /** Closer to a place on the stage, from the state `s` seen as `v`; `px, py` came from `fx, fy`. */
    function closer(f, px, py, fx = px, fy = py, s = S, v = view, l = look) {
      const w = stage.clientWidth / 2, h = stage.clientHeight / 2;
      if (mode !== 'crop') { const n = within(l.s * f, 1, 40), k = n / l.s; look = { s: n, x: px - w - (fx - w - l.x) * k, y: py - h - (fy - h - l.y) * k }; aimed(); return; }
      const by = Math.min(f, s.w, s.h), sized = fit(Object.assign({}, s, { w: s.w / by, h: s.h / by }), W, H), k = (v.k * s.w) / sized.w;
      S = fit(Object.assign(sized, { x: (fx - v.x) / v.k - (px - w) / k, y: (fy - v.y) / v.k - (py - h) / k, whole: false }), W, H);
      aimed();
    }

    function draw() { if (!drawing && S) drawing = global.requestAnimationFrame(paint); }
    function clean(c) {
      const dpr = global.devicePixelRatio || 1, w = Math.round(stage.clientWidth * dpr), h = Math.round(stage.clientHeight * dpr), g = c.getContext('2d');
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      g.restore(); g.save();
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, w, h);
      // Away from cropping only the piece itself is there.
      if (mode !== 'crop') { g.beginPath(); g.rect((view.x + view.k * (S.x - S.w / 2)) * dpr, (view.y + view.k * (S.y - S.h / 2)) * dpr, view.k * S.w * dpr, view.k * S.h * dpr); g.clip(); }
      g.imageSmoothingQuality = 'high';
      g.setTransform(...place(S, view.k * dpr, view.x * dpr, view.y * dpr));
      return g;
    }
    function paint() {
      drawing = 0;
      if (!picture) return;
      for (const c of split < 0 ? [shot] : [shot, was]) {
        const g = clean(c);
        g.drawImage(picture, -W / 2, -H / 2, W, H);
        if (detail) g.drawImage(detail.bitmap, detail.x - W / 2, detail.y - H / 2, detail.w, detail.h);
      }
      const m = matrixOf(S);
      shot.style.filter = m ? `url(#${id})` : '';
      if (m) matrix.setAttribute('values', [0, 1, 2].map((r) => [m[r * 4], m[r * 4 + 1], m[r * 4 + 2], 0, m[r * 4 + 3] / 255].join(' ')).join(' ') + ' 0 0 0 1 0');
      drawVeil();
      Object.assign(frame.style, { left: `${view.x + view.k * (S.x - S.w / 2)}px`, top: `${view.y + view.k * (S.y - S.h / 2)}px`, width: `${view.k * S.w}px`, height: `${view.k * S.h}px` });
      stage.toggleAttribute('data-ui-round', S.shape === 'circle');
      global.clearTimeout(sharper);
      sharper = global.setTimeout(sharpen, 160);
    }
    /** Close up, the copy is coarse: fetch what is seen from the original. */
    async function sharpen() {
      const dpr = global.devicePixelRatio || 1, k = Math.min(1, view.k * dpr);
      if (held || k * W < picture.width * 1.15) return;
      const m = place(S, view.k, view.x, view.y), at = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => back(m, x * stage.clientWidth, y * stage.clientHeight));
      const x = Math.floor(within(Math.min(...at.map((p) => p[0])) + W / 2, 0, W - 1)), y = Math.floor(within(Math.min(...at.map((p) => p[1])) + H / 2, 0, H - 1));
      const w = Math.ceil(within(Math.max(...at.map((p) => p[0])) + W / 2, x + 1, W)) - x, h = Math.ceil(within(Math.max(...at.map((p) => p[1])) + H / 2, y + 1, H)) - y;
      const key = [x, y, w, h, k].join();
      if (detail && detail.key === key) return;
      const from = picture, got = await help.ask('piece', { x, y, w, h, k });
      if (from === picture) { detail = Object.assign(got, { key }); draw(); }
    }

    /** Before on the left of a line, after on its right. -1: no line. */
    function cut(at) {
      split = at < 0 ? -1 : within(at, 0, 100);
      line.hidden = was.hidden = split < 0;
      stage.style.setProperty('--ui-crop-at', `${split}%`);
      line.setAttribute('aria-valuenow', Math.round(split)); line.setAttribute('aria-valuetext', `${t('cropBefore', host)}: ${Math.round(split)}%`);
      draw(); tell();
    }
    const eye = new global.ResizeObserver(aimed);
    eye.observe(stage);
    const stops = [() => eye.disconnect(), () => { global.cancelAnimationFrame(gliding); global.cancelAnimationFrame(drawing); global.clearTimeout(sharper); }];
    /* ---- The mask. Strokes are kept as lines in the picture's own pixels, so they stay in their place when it is turned or
       cut afterwards, and come out sharp at any size. ---- */
    let brush = o.brush, soft = o.soft, erase = false, lasso = false, live = null, painted = null, under = null, spot = null;

    /** The strokes on a sheet as large as the copy on the screen; only new ones are drawn. */
    function sheetOf(strokes) {
      const k = picture.width / W, m = [k, 0, 0, k, picture.width / 2, picture.height / 2];
      const goesOn = painted && painted.of === picture && painted.strokes.length <= strokes.length && painted.strokes.every((s, n) => s === strokes[n]);
      if (!goesOn) { under = node('canvas', { width: picture.width, height: picture.height }); painted = { of: picture, strokes: [] }; }
      const g = under.getContext('2d');
      strokes.slice(painted.strokes.length).forEach((s) => stroke(g, s, m));
      painted.strokes = strokes;
      return { m, canvas: under };
    }
    let scratch = null;
    /** Slanted stripes, the accent and white: seen on a picture of any colour. */
    function stripes(g) {
      const side = Math.round(10 * (global.devicePixelRatio || 1)), tile = node('canvas', { width: side, height: side }), p = tile.getContext('2d'), look1 = global.getComputedStyle(veil);
      p.fillStyle = look1.color; p.fillRect(0, 0, side, side);
      p.fillStyle = look1.borderTopColor; p.beginPath(); [[0, 0], [side * .3, 0], [0, side * .3]].forEach(([x, y]) => p.lineTo(x, y)); p.fill();
      p.beginPath(); [[side, 0], [side, side * .3], [side * .3, side], [0, side]].forEach(([x, y]) => p.lineTo(x, y)); p.fill();
      return g.createPattern(tile, 'repeat');
    }
    function drawVeil() {
      veil.hidden = mode !== 'mask' || (!S.strokes.length && !live);
      if (veil.hidden) return;
      const base = sheetOf(S.strokes);
      let from = base.canvas;
      if (live) {
        if (!scratch || scratch.width !== from.width || scratch.height !== from.height) scratch = node('canvas', { width: from.width, height: from.height });
        const g = scratch.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0); g.shadowBlur = 0; g.shadowOffsetX = 0; g.globalCompositeOperation = 'copy'; g.drawImage(from, 0, 0);
        stroke(g, live, base.m); from = scratch;
      }
      const g = clean(veil);
      g.drawImage(from, -W / 2, -H / 2, W, H);
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-in';
      g.fillStyle = stripes(g); g.fillRect(0, 0, veil.width, veil.height);
    }
    const spotAt = (x, y) => back(place(S, view.k, view.x, view.y), x, y).map((n) => Math.round(n * 10) / 10);
    function begin(x, y) { live = { size: brush / view.k, soft, erase, fill: lasso, points: spotAt(x, y) }; draw(); }
    function goOn(x, y) { if (live) { live.points.push(...spotAt(x, y)); draw(); } }
    function finish(name) { if (!live) return; const s = live; live = null; S = Object.assign({}, S, { strokes: S.strokes.concat(s) }); keep(name); draw(); }
    function invert() { S = Object.assign({}, S, { strokes: S.strokes.concat({ invert: true }) }); keep(); draw(); }
    function clear() { S = Object.assign({}, S, { strokes: [] }); keep(); draw(); }
    /** The ring shows where the brush is and how large. */
    function hover(x, y) {
      spot = x === undefined ? null : { x, y };
      ring.hidden = !spot || mode !== 'mask' || lasso;
      if (spot) Object.assign(ring.style, { left: `${x}px`, top: `${y}px`, width: `${brush}px`, height: `${brush}px` });
    }
    /* ---- Mouse, fingers, wheel and keys. One moves the picture under the frame, an edge or a corner; two change the size;
       in the mask one paints and two come closer. ---- */
    const down = new Map();
    let hand = null, settling = 0;
    const at = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left - stage.clientLeft, y: e.clientY - r.top - stage.clientTop }; };
    const pair = () => { const [a, b] = [...down.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, wide: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    const holding = (on) => { held = on; stage.toggleAttribute('data-ui-held', on); };
    /** Move the piece, or in the other tools the look at it. */
    function shift(dx, dy) {
      if (mode === 'crop') put({ x: S.x - dx / view.k, y: S.y - dy / view.k, whole: false }); else look = { s: look.s, x: look.x + dx, y: look.y + dy };
      aimed();
    }

    stage.addEventListener('pointerdown', (e) => {
      if (!S || !picture || (e.pointerType === 'mouse' && e.button > 1)) return;
      const p = at(e), grip = e.target.closest('[data-x], .ui-crop__line');
      down.set(e.pointerId, p);
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* a made-up event */ }
      e.preventDefault();
      (grip && grip.tabIndex === 0 ? grip : stage).focus({ preventScroll: true });
      global.cancelAnimationFrame(gliding); global.clearTimeout(settling);
      if (down.size === 2) { live = null; hover(); hand = { kind: 'pinch', from: pair(), s: S, v: view, l: look }; holding(true); return; }
      hand = grip === line ? { kind: 'line' } : grip ? { kind: 'edge', s: S, x: p.x, y: p.y, hx: Number(grip.dataset.x), hy: Number(grip.dataset.y) }
        : mode === 'mask' && e.button !== 1 ? { kind: 'paint' } : { kind: 'move' };
      holding(true);
      if (hand.kind === 'paint') { hover(p.x, p.y); begin(p.x, p.y); }
    });
    stage.addEventListener('pointermove', (e) => {
      const p = at(e), was0 = down.get(e.pointerId);
      if (mode === 'mask' && down.size < 2 && (e.pointerType !== 'touch' || was0)) hover(p.x, p.y);
      if (!was0 || !hand) return;
      down.set(e.pointerId, p);
      if (hand.kind === 'pinch') { if (down.size === 2) { const n = pair(); closer(n.wide / hand.from.wide, n.x, n.y, hand.from.x, hand.from.y, hand.s, hand.v, hand.l); } }
      else if (hand.kind === 'line') cut((100 * p.x) / stage.clientWidth);
      else if (hand.kind === 'move') shift(p.x - was0.x, p.y - was0.y);
      else if (hand.kind === 'edge') { S = Object.assign(stretch(hand.s, hand.hx, hand.hy, (p.x - hand.x) / view.k, (p.y - hand.y) / view.k, ratio(), W, H), { whole: false }); draw(); tell(); }
      else if (hand.kind === 'paint') { const list = e.getCoalescedEvents ? e.getCoalescedEvents() : []; (list.length ? list : [e]).forEach((c) => { const q = at(c); goOn(q.x, q.y); }); }
    });
    const up = (e) => {
      if (!down.delete(e.pointerId) || !hand) return;
      if (e.pointerType === 'touch') hover();
      if (hand.kind === 'pinch' && down.size) return;
      const { kind } = hand;
      hand = null; down.clear(); holding(false);
      if (kind === 'paint') finish(); else if (kind !== 'line') { keep(); glide(); }
    };
    ['pointerup', 'pointercancel'].forEach((name) => stage.addEventListener(name, up));
    stage.addEventListener('pointerleave', () => { if (!down.size) hover(); });
    stage.addEventListener('dblclick', (e) => { if (mode !== 'mask' && mode !== 'crop') { const p = at(e); if (look.s > 1) { look = { s: 1, x: 0, y: 0 }; glide(); } else closer(2.5, p.x, p.y); } });
    // On a page the wheel scrolls until Ctrl is held; in the dialog it comes closer.
    stage.addEventListener('wheel', (e) => {
      if (!S || !(o.wheel || e.ctrlKey)) return;
      e.preventDefault();
      const p = at(e);
      closer(within(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? .01 : .002)), .7, 1.4), p.x, p.y);
      keep('wheel');
    }, { passive: false });

    root.addEventListener('keydown', (e) => {
      if (!S || e.altKey) return;
      const letter = e.key.toLowerCase(), text = e.target.matches('input:not([type="range"]), select, textarea');
      if (e.ctrlKey || e.metaKey) {
        if (text || (letter !== 'z' && letter !== 'y')) return;
        if (letter === 'y' || e.shiftKey) redo(); else undo();
        e.preventDefault(); e.stopPropagation(); return;
      }
      if (text || !stage.contains(e.target)) return;
      const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], far = e.shiftKey ? 10 : 1, grip = e.target.dataset, w = stage.clientWidth, h = stage.clientHeight;
      let used = true;
      if (way && e.target === line) cut(split + (way[0] - way[1]) * far);
      else if (way && grip.edge) {
        // The look stays until the edge has come to rest.
        S = Object.assign(stretch(S, Number(grip.x), Number(grip.y), (way[0] * far * S.w) / 100, (way[1] * far * S.h) / 100, ratio(), W, H), { whole: false });
        keep('edge'); draw(); global.clearTimeout(settling); settling = global.setTimeout(glide, 700);
      } else if (way && mode === 'mask') {
        const from = spot || { x: w / 2, y: h / 2 }, x = within(from.x + way[0] * 4 * far, 0, w), y = within(from.y + way[1] * 4 * far, 0, h);
        hover(x, y); goOn(x, y);
      } else if (way) { shift(-way[0] * 4 * far, -way[1] * 4 * far); keep('arrows'); }
      else if (e.key === '+' || e.key === '=') { closer(1.1, w / 2, h / 2); keep('wheel'); }
      else if (e.key === '-') { closer(1 / 1.1, w / 2, h / 2); keep('wheel'); }
      else if (e.key === ' ' && mode === 'mask') { if (!live) { const p = spot || { x: w / 2, y: h / 2 }; hover(p.x, p.y); begin(p.x, p.y); } }
      else if ((e.key === '[' || e.key === ']') && mode === 'mask') { brush = within(brush * (e.key === ']' ? 1.15 : 1 / 1.15), 2, 300); if (spot) hover(spot.x, spot.y); tell(); }
      else if (letter === 'e' && mode === 'mask') { erase = !erase; tell(); }
      else used = false;
      if (used) { e.preventDefault(); e.stopPropagation(); }
    });
    // Space held paints as long as it is held.
    root.addEventListener('keyup', (e) => { if (e.key === ' ' && live && !down.size) { e.preventDefault(); finish(); } });
    stage.addEventListener('blur', () => { if (live && !down.size) finish(); });
    /* ---- The tools under the stage ---- */
    const panel = node('div', { class: 'ui-crop__panel' }), bar = node('div', { class: 'ui-crop__bar', role: 'toolbar' });
    root.append(panel, bar);
    let shows = [];                       // what has to be right again after each change
    const button = (word, icon, run, more) => node('button', Object.assign({ class: 'ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon', type: 'button', 'aria-label': t(word, host), title: t(word, host), on: { click: run } }, more), UI.icon(icon));
    const choice = (label, list, now, run) => {
      const buttons = list.map(([value, word, icon]) => node('button', { type: 'button', 'data-value': value, on: { click: () => run(value) } }, icon && UI.icon(icon, { size: 'sm' }), node('span', { text: word })));
      shows.push(() => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === String(now())))));
      return node('div', { class: 'ui-segmented', role: 'group', 'aria-label': label }, buttons);
    };
    /** A slider with its name and value. Pressed twice it goes back to `rest`. */
    const slider = (word, { min, max, step = 1, rest, unit = '' }, now, run, end = () => {}) => {
      const value = node('output', { class: 'ui-crop__value', dir: 'ltr' });
      const input = node('input', { class: 'ui-range', type: 'range', dir: 'ltr', min, max, step, 'aria-label': t(word, host), on: { input: () => { run(Number(input.value)); end(); }, dblclick: () => { if (rest !== undefined) { run(rest); end(); } } } });
      shows.push(() => { const v = now(); if (Number(input.value) !== v) input.value = String(v); value.textContent = `${Math.round(v * 10) / 10}${unit}`; input.setAttribute('aria-valuetext', value.textContent); });
      return node('label', { class: 'ui-crop__slider' }, node('span', { text: t(word, host) }), input, value);
    };
    const quarter = (word, way) => { const b = button(word, 'refresh-cw', () => act('turn', way), { class: `ui-btn ui-btn--ghost ui-btn--sm${way < 0 ? ' ui-crop__mirrored' : ''}` }); b.append(node('span', { dir: 'ltr', text: way < 0 ? '−90°' : '+90°' })); return b; };
    const nameOf = (shapeName) => ({ free: t('cropFree', host), original: t('cropOriginal', host), square: t('cropSquare', host), circle: t('cropCircle', host) })[shapeName] || shapeName;

    const PANELS = {
      crop() {
        const turned = (name) => name.split(':').reverse().join(':');
        // A shape such as 4:3 is turned by pressing it again.
        const shapes = choice(t('cropShape', host), o.shapes.map((s) => [s, nameOf(s)]), () => (o.shapes.includes(S.shape) ? S.shape : turned(S.shape)), (name) => act('shape', name === S.shape && name.includes(':') ? turned(name) : name));
        shapes.querySelectorAll('button').forEach((b) => { if (b.dataset.value.includes(':')) { b.title = t('cropTurnShape', host); shows.push(() => { b.lastChild.textContent = S.shape === turned(b.dataset.value) ? S.shape : b.dataset.value; }); } });
        return [o.shapes.length > 1 && shapes,
          node('span', { class: 'ui-crop__group' },
            quarter('cropLeft', -1), quarter('cropRight', 1),
            button('cropFlipX', 'arrow-up-down', () => act('flip', 'flipX'), { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-btn--icon ui-crop__lying' }), button('cropFlipY', 'arrow-up-down', () => act('flip', 'flipY'))),
          slider('cropStraighten', { min: -45, max: 45, step: .1, rest: 0, unit: '°' }, () => S.angle, (v) => { straighten(v); aimed(); lean(); }, () => keep('angle'))];
      },
      light: () => [['cropBright', 'light'], ['cropContrast', 'contrast'], ['cropColour', 'colour'], ['cropWarmth', 'warmth']]
        .map(([word, key]) => slider(word, { min: -100, max: 100, rest: 0 }, () => S[key], (v) => { S = Object.assign({}, S, { [key]: v }); draw(); }, () => keep(key)))
        .concat(both()),
      mask: () => [choice(t('cropMask', host), [['brush', t('cropBrush', host), 'pencil'], ['lasso', t('cropLasso', host), 'lasso']], () => (lasso ? 'lasso' : 'brush'), (v) => { lasso = v === 'lasso'; tell(); }),
        node('span', { class: 'ui-crop__group' }, pressed(button('cropErase', 'eraser', () => { erase = !erase; tell(); }), () => erase),
          node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', text: t('cropInvert', host), on: { click: invert } }), node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', text: t('clear', host), on: { click: clear } })),
        slider('viewerSize', { min: 2, max: 300, rest: o.brush }, () => brush, (v) => { brush = v; hover(stage.clientWidth / 2, stage.clientHeight / 2); tell(); }),
        slider('cropSoft', { min: 0, max: 100, rest: o.soft * 100, unit: '%' }, () => Math.round(soft * 100), (v) => { soft = v / 100; tell(); })],
      file() {
        const field = (word, key) => {
          const input = node('input', { class: 'ui-input ui-crop__number', type: 'number', inputmode: 'numeric', min: 1, dir: 'ltr', on: { input: () => { size = Number(input.value) > 0 ? { [key]: Number(input.value), [key === 'width' ? 'height' : 'width']: undefined, long: undefined } : {}; tell(); } } });
          shows.push(() => { if (doc.activeElement !== input) input.value = String(outSize()[key]); });
          return node('label', { class: 'ui-crop__field' }, node('span', { text: t(word, host) }), input);
        };
        const heavy = node('output', { class: 'ui-crop__heavy' }), grade = slider('cropQuality', { min: 10, max: 100, unit: '%' }, () => Math.round(quality * 100), (v) => { quality = v / 100; tell(); });
        let asked = 0;
        // Made once to say how large the file is.
        shows.push(() => { grade.hidden = type === 'image/png'; global.clearTimeout(asked); asked = global.setTimeout(async () => { if (!heavy.isConnected) return; const n = asked, blob = await me.blob(); if (n === asked) heavy.textContent = UI.fileSize(blob.size); }, 400); });
        return [node('span', { class: 'ui-crop__group ui-crop__sizes' }, field('cropWidth', 'width'), field('cropHeight', 'height')), choice(t('cropType', host), Object.entries(TYPES), () => type, (v) => { type = v; tell(); }), grade, heavy];
      }
    };
    const pressed = (b, now) => { shows.push(() => b.setAttribute('aria-pressed', String(now()))); return b; };
    const both = () => pressed(node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', on: { click: () => cut(split < 0 ? 50 : -1) } }, UI.icon('columns'), t('cropBefore', host)), () => split >= 0);
    let leaning = 0;
    function lean() { stage.setAttribute('data-ui-lean', ''); global.clearTimeout(leaning); leaning = global.setTimeout(() => stage.removeAttribute('data-ui-lean'), 900); }

    function turnTo(name) {
      const other = name !== mode;
      mode = name; shows = [];
      root.setAttribute('data-mode', name);
      stage.setAttribute('aria-label', t(name === 'mask' ? 'cropPaint' : 'cropMove', host));
      line.setAttribute('aria-label', t('cropBefore', host));
      edges.forEach((e) => { e.setAttribute('aria-label', t(EDGES[e.dataset.edge][2], host)); e.tabIndex = name === 'crop' ? 0 : -1; });
      panel.replaceChildren(...PANELS[name]().filter(Boolean));
      bar.setAttribute('aria-label', t('viewerToolbar', host));
      const back1 = button('undo', 'undo-2', undo), again = button('redo', 'redo-2', redo), anew = button('cropReset', 'history', () => me.reset(), { class: 'ui-btn ui-btn--ghost ui-btn--sm ui-crop__anew' });
      anew.append(node('span', { text: t('cropReset', host) }));
      shows.push(() => { back1.disabled = !me.canUndo; again.disabled = !me.canRedo; anew.disabled = !me.canUndo; });
      const tabs = o.tools.length > 1 && choice(t('cropLabel', host), o.tools.map((x) => [x, t(TOOLS[x][0], host), TOOLS[x][1]]), () => mode, (x) => { turnTo(x); const b = bar.querySelector(`[data-value="${x}"]`); if (b) b.focus(); });
      bar.replaceChildren(...[tabs, node('span', { class: 'ui-crop__room' }), node('span', { class: 'ui-crop__group' }, back1, again, anew)].filter(Boolean));
      hover();
      if (other) { look = { s: 1, x: 0, y: 0 }; if (name !== 'light') cut(-1); glide(); }
      tell(); draw();
    }
    function tell() {
      if (!S) return;
      shows.forEach((f) => f());
      edges.forEach((e) => { const wide = e.dataset.x !== '0', n = Math.round(wide ? S.w : S.h); e.setAttribute('aria-valuemin', 1); e.setAttribute('aria-valuemax', wide ? lying(S, W, H)[0] : lying(S, W, H)[1]); e.setAttribute('aria-valuenow', n); e.setAttribute('aria-valuetext', `${n} px`); });
      frame.dataset.size = `${outSize().width} × ${outSize().height}`;
    }
    const spoke = () => { root.setAttribute('aria-label', t('cropLabel', host)); if (S) turnTo(mode); };
    doc.addEventListener('ui-strings', spoke);
    stops.push(() => doc.removeEventListener('ui-strings', spoke), () => global.clearTimeout(leaning), () => global.clearTimeout(settling));

    /* ---- The picture in, the result out ---- */
    let ready = null;
    function load(src) {
      ready = (async () => {
        stage.setAttribute('data-ui-state', 'busy'); wait.replaceChildren(node('span', { class: 'ui-spinner', role: 'status', 'aria-label': t('viewerLoading', host) }));
        const source = await sourceOf(src), side = Math.max(global.innerWidth, global.innerHeight, 800) * (global.devicePixelRatio || 1);
        // What a worker cannot read (an SVG, a format only the page knows) goes through a picture of the page.
        const got = await help.ask('open', { source, side }).catch(async () => help.ask('open', { source: await throughPage(URL.createObjectURL(source)), side }));
        W = got.width; H = got.height; picture = got.small; detail = null;
        type = o.type || (TYPES[source.type] ? source.type : 'image/png');
        S = fromNumbers(o.edit, W, H); S.strokes = o.strokes || [];
        if (!o.edit) shape(o.shape || o.shapes[0] || 'free');
        past = [S]; ahead = []; look = { s: 1, x: 0, y: 0 };
        stage.removeAttribute('data-ui-state'); wait.replaceChildren();
        turnTo(mode); aimed();
      })();
      ready.catch(() => { stage.setAttribute('data-ui-state', 'broken'); wait.replaceChildren(UI.icon('image-off', { size: 'lg' }), node('p', { role: 'alert', text: t('viewerLoadError', host) })); });
      return ready;
    }
    /** How large the result is: as asked for, or as many pixels as the piece has. */
    function outSize(ask = {}) {
      const want = Object.assign({ width: o.width, height: o.height, long: o.long }, size, ask), k = want.long ? Math.min(1, want.long / Math.max(S.w, S.h)) : 1;
      const width = want.width || (want.height ? (want.height * S.w) / S.h : S.w * k), height = want.height || (want.width ? (want.width * S.h) / S.w : S.h * k);
      return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
    }
    const me = {
      node: root,
      get ready() { return ready; },
      get edit() { return S && Object.assign(toNumbers(S, W, H), { size: outSize() }); },
      set edit(e) { const strokes = S.strokes; S = Object.assign(fromNumbers(e, W, H), { strokes }); keep(); glide(); },
      get strokes() { return S ? S.strokes : []; },
      set strokes(list) { S = Object.assign({}, S, { strokes: list }); keep(); draw(); },
      get tool() { return mode; },
      set tool(name) { turnTo(name); },
      get shape() { return S && S.shape; },
      set shape(name) { act('shape', name); },
      get canUndo() { return past.length > 1; },
      get canRedo() { return ahead.length > 0; },
      turn: (way = 1) => act('turn', way), flip: (up) => act('flip', up ? 'flipY' : 'flipX'),
      undo, redo,
      reset() { S = Object.assign(fromNumbers(null, W, H), { strokes: [] }); shape(o.shape || o.shapes[0] || 'free'); keep(); glide(); },
      load,
      async blob(ask = {}) { await ready; return help.ask('render', Object.assign({ s: S, round: S.shape === 'circle', type, quality }, ask, outSize(ask))); },
      /** The mask as a picture, null where nothing is painted. `whole`: for the picture as it came, not for the piece. */
      async mask(ask = {}) {
        await ready;
        if (!S.strokes.length) return null;
        const s = ask.whole ? Object.assign({}, START, { x: 0, y: 0, w: W, h: H }) : S;
        return help.ask('mask', Object.assign({ s, strokes: S.strokes, as: o.maskAs, type: 'image/png' }, ask.whole ? { width: W, height: H } : outSize(ask), ask.as && { as: ask.as }, ask.type && { type: ask.type }));
      },
      /** All of it at once. */
      async result() { const [blob, mask] = await Promise.all([me.blob(), me.mask()]); return { blob, mask, edit: me.edit, strokes: S.strokes }; },
      destroy() { stops.forEach((f) => f()); help.end(); root.remove(); all.delete(host); }
    };
    host.append(root);
    all.set(host, me);
    load(o.src);
    return me;
  }

  async function sourceOf(src) {
    if (src.tagName === 'CANVAS') return global.createImageBitmap(src);
    if (typeof src !== 'string' && src.tagName !== 'IMG') return src;
    const url = typeof src === 'string' ? src : src.currentSrc || src.src;
    // A page may show an address and still not fetch it (data: and blob: under a strict policy): then it comes from a picture.
    if (/^(data|blob):/i.test(url)) return throughPage(url);
    return global.fetch(url).then((answer) => answer.blob()).catch(() => throughPage(url));
  }
  async function throughPage(url) { const img = Object.assign(new global.Image(), { src: url }); await img.decode(); return global.createImageBitmap(img); }

  /* ---- Over the whole screen. open({ src, ... }) gives a promise: { blob, edit, mask, strokes }, or null when it was left.
     `onDone(result)` may send it away first; the dialog waits for it and stays, with the reason, when it fails. ---- */
  function open(options) {
    return new Promise((answer) => {
      const from = doc.activeElement, box = node('div', { class: 'ui-crop-dialog__box' }), wrong = node('p', { class: 'ui-crop-dialog__wrong', role: 'alert', hidden: true });
      const done = node('button', { class: 'ui-btn ui-btn--primary ui-btn--sm', type: 'button', text: options.done || t('selectDone', from) });
      const leave = node('button', { class: 'ui-btn ui-btn--ghost ui-btn--sm', type: 'button', text: t('cancel', from) });
      const title = options.title || t('cropLabel', from);
      const dialog = node('dialog', { class: 'ui-crop-dialog', 'aria-label': title }, node('div', { class: 'ui-crop-dialog__head' }, leave, node('h2', { class: 'ui-crop-dialog__title', text: title }), done), wrong, box);
      doc.body.append(dialog);
      dialog.showModal();
      const editor = crop(box, Object.assign({ wheel: true }, options));
      let release = null, pop = null;
      const close = (result) => {
        if (!dialog.isConnected) return;
        if (release) release(); if (pop) pop();
        editor.destroy(); if (dialog.open) dialog.close(); dialog.remove();
        if (from && from.isConnected) from.focus({ preventScroll: true });
        answer(result);
      };
      const finish = async () => {
        done.setAttribute('aria-busy', 'true'); done.disabled = true; wrong.hidden = true;
        try { const result = await editor.result(); if (options.onDone) await options.onDone(result); close(result); }
        catch (e) { wrong.textContent = (e && e.message) || t('waitFailed', from); wrong.hidden = false; done.removeAttribute('aria-busy'); done.disabled = false; }
      };
      done.disabled = true;
      editor.ready.then(() => { done.disabled = false; editor.node.querySelector('.ui-crop__stage').focus({ preventScroll: true }); }, () => {});
      done.addEventListener('click', finish);
      leave.addEventListener('click', () => close(null));
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
      dialog.addEventListener('close', () => close(null));
      release = UI.layers.push({ node: dialog, close: () => close(null) });
      pop = UI.back(() => { pop = null; close(null); });
    });
  }

  /* ---- <input type="file" data-ui-crop="circle" data-width="512">: each picture that is chosen goes through the editor, and the
     field holds the result, for a plain form as well as for a script that hears `change`. ---- */
  const passed = new WeakSet();
  doc.addEventListener('change', async (e) => {
    const input = e.target, files = input.files;
    if (passed.delete(input) || !files || !files.length || !input.matches('input[type="file"][data-ui-crop]')) return;
    e.stopImmediatePropagation();
    const d = input.dataset, list = new global.DataTransfer(), number = (v) => Number(v) || undefined;
    for (const file of files) {
      if (!file.type.startsWith('image/')) { list.items.add(file); continue; }
      const got = await open({ src: file, shapes: d.uiCrop ? d.uiCrop.split(' ') : undefined, tools: d.tools ? d.tools.split(' ') : undefined, width: number(d.width), height: number(d.height), long: number(d.long), type: d.type, quality: number(d.quality) });
      if (got) list.items.add(new global.File([got.blob], file.name.replace(/\.[^.]*$/, '') + ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' })[got.blob.type], { type: got.blob.type }));
    }
    input.files = list.files;
    passed.add(input);
    input.dispatchEvent(new global.Event('change', { bubbles: true }));
  }, true);
  UI.crop = crop;
  UI.crop.open = open;
  UI.crop.of = (host) => all.get(host);
  UI.crop.sums = { place, back, inside, fit, stretch, ratioOf, matrixOf, toNumbers, fromNumbers };
  UI.part('crop', /*@version*/'3.0.0', true);
})(typeof window === 'undefined' ? self : window);
