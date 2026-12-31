/* GENERATED part ui-finder.js: ThemeForge 2.6.3, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: b09a36d6eadc1d2a */
/* ui-finder.js: finds the face in a picture, in the browser: where the eyes, the brows, the mouth and the chin are, and what is
   background (optional part of ThemeForge; needs ui-components.js and the folder vendor/face-finder/ beside your own files).
   Directions: docs/parts/finder.md

     const finder = UIComponents.finder({ from: '/static/face-finder/', pets: '/static/pet-finder/' });
     const face = await finder.face(picture);          // null when there is none it knows
*/
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node) { global.console.error('ui-finder.js needs ui-components.js of the same release before it'); return; }
  if (UI.finder) return;
  const { abs, min, max, hypot, atan2, sin, cos, round, ceil, floor, exp } = Math;

  /* ---- A small reader and runner for TensorFlow Lite models ----
     The three models use some fifteen kinds of step between them. Running those few in plain script takes less than a second for
     a picture and saves every app a runtime of fourteen megabytes. */

  const KIND = { 0: 'add', 1: 'averagePool', 2: 'concat', 3: 'conv', 4: 'depthwise', 6: 'half', 14: 'logistic', 17: 'maxPool', 18: 'mul', 19: 'relu', 22: 'reshape', 23: 'resize', 32: 'upconv', 34: 'pad', 54: 'prelu', 117: 'hardSwish' };
  const FLOAT32 = 0, FLOAT16 = 1, INT32 = 2;

  /* The file is a FlatBuffer: tables that point at each other. field() is where a table keeps its field n, or 0. */
  function parse(buffer) {
    const view = new DataView(buffer), u32 = (p) => view.getUint32(p, true), i32 = (p) => view.getInt32(p, true);
    const field = (table, n) => { const v = table - i32(table), at = 4 + n * 2; return at < view.getUint16(v, true) && view.getUint16(v + at, true) ? table + view.getUint16(v + at, true) : 0; };
    const follow = (p) => p + u32(p);
    const list = (table, n) => { const p = field(table, n); if (!p) return []; const v = follow(p); return Array.from({ length: u32(v) }, (_, k) => v + 4 + k * 4); };
    const byte = (table, n) => { const p = table && field(table, n); return p ? view.getInt8(p) : 0; };
    const int = (table, n, or = 0) => { const p = table && field(table, n); return p ? i32(p) : or; };

    const model = follow(0), graph = follow(list(model, 2)[0]);
    const codes = list(model, 1).map(follow).map((t) => max(byte(t, 0), int(t, 3)));
    const buffers = list(model, 4).map(follow).map((t) => { const p = field(t, 0); if (!p) return null; const v = follow(p); return { at: v + 4, size: u32(v) }; });
    const tensors = list(graph, 0).map(follow).map((t) => {
      const kept = buffers[int(t, 2)], type = byte(t, 1), shape = list(t, 0).map(i32);
      if (!kept || !kept.size) return { shape, data: null };
      const bytes = buffer.slice(kept.at, kept.at + kept.size);
      return { shape, data: type === FLOAT16 ? widen(new Uint16Array(bytes)) : type === INT32 ? new Int32Array(bytes) : type === FLOAT32 ? new Float32Array(bytes) : null };
    });
    const steps = list(graph, 3).map(follow).map((op) => {
      const kind = KIND[codes[int(op, 0)]], o = field(op, 4) ? follow(field(op, 4)) : 0;
      if (!kind) throw new Error('a step this finder does not know: ' + codes[int(op, 0)]);
      const pool = /Pool$/.test(kind);
      return { kind, in: list(op, 1).map(i32), out: list(op, 2).map(i32), same: byte(o, 0) === 0, strideX: int(o, 1, 1), strideY: int(o, 2, 1), width: pool ? int(o, 3) : 0, height: pool ? int(o, 4) : 0,
        activation: byte(o, { conv: 3, depthwise: 4, averagePool: 5, maxPool: 5, add: 0, mul: 0, concat: 1 }[kind]), axis: int(o, 0), centres: byte(o, 3) === 1 };
    });
    return { tensors, steps, inputs: list(graph, 1).map(i32), outputs: list(graph, 2).map(i32) };
  }
  /* The other form, for models that did not come as TensorFlow Lite: "FNET", the length of a table, the table as JSON (the same tensors
     and steps as above), then the numbers. Weights are 8-bit, with one scale for each output. */
  function parseNet(buffer) {
    const size = new DataView(buffer).getUint32(4, true), model = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size))), from = 8 + size;
    model.tensors = model.tensors.map((t) => {
      const n = count(t.shape); if (t.values) return { shape: t.shape, data: t.values }; if (t.at === undefined) return { shape: t.shape, data: null };
      if (t.type === 'f4') return { shape: t.shape, data: new Float32Array(buffer, from + t.at, n) };
      const scale = new Float32Array(buffer, from + t.scale, t.shape[0]), small = new Int8Array(buffer, from + t.at, n), each = n / t.shape[0], data = new Float32Array(n); for (let i = 0; i < n; i++) data[i] = small[i] * scale[floor(i / each)];
      return { shape: t.shape, data };
    });
    /* The filters of a depthwise step are kept filter by filter and used point by point. */
    model.steps.forEach((s) => { if (s.kind !== 'depthwise') return; const w = model.tensors[s.in[1]], [C, h, k] = w.shape, d = new Float32Array(w.data.length); for (let c = 0; c < C; c++) for (let i = 0; i < h * k; i++) d[i * C + c] = w.data[c * h * k + i]; model.tensors[s.in[1]] = { shape: [1, h, k, C], data: d }; });
    return model;
  }
  const read = (buffer) => (new Uint32Array(buffer, 0, 1)[0] === 0x54454e46 ? parseNet : parse)(buffer);
  /* Weights are kept as 16-bit numbers. */
  function widen(half) {
    const out = new Float32Array(half.length);
    for (let i = 0; i < half.length; i++) { const h = half[i], e = (h >> 10) & 31, f = h & 1023, v = e ? (1 + f / 1024) * 2 ** (e - 15) : f * 2 ** -24; out[i] = h & 0x8000 ? -v : v; }
    return out;
  }

  /* Every tensor is one picture: rows, columns, channels. */
  const count = (shape) => shape.reduce((a, b) => a * b, 1);
  const tensor = (shape) => ({ shape, data: new Float32Array(count(shape)) });
  const activate = (d, kind) => { if (kind === 1) for (let i = 0; i < d.length; i++) { if (d[i] < 0) d[i] = 0; } else if (kind === 3) for (let i = 0; i < d.length; i++) d[i] = d[i] < 0 ? 0 : d[i] > 6 ? 6 : d[i]; };
  /* How far a window hangs over the edge at the top or the left, and how many times it fits. `edge` says it outright. */
  const windows = (size, window, stride, same, edge) => { if (edge !== undefined) return { n: floor((size + 2 * edge - window) / stride) + 1, before: edge }; const n = same ? ceil(size / stride) : floor((size - window) / stride) + 1; return { n, before: same ? floor(max(0, (n - 1) * stride + window - size) / 2) : 0 }; };

  const RUN = {
    half: (s, [a]) => a,
    reshape: (s, [a], shape) => ({ shape, data: a.data }),
    conv(s, [a, w, b]) {
      const [, H, W, C] = a.shape, [N, kh, kw] = w.shape, y = windows(H, kh, s.strideY, s.same, s.edge), x = windows(W, kw, s.strideX, s.same, s.edge), out = tensor([1, y.n, x.n, N]), A = a.data, K = w.data, O = out.data;
      let o = 0;
      /* Most of the work is mixing the channels of one point: four results at a time, because reading the numbers is what costs. */
      if (kh === 1 && kw === 1 && s.strideX === 1 && s.strideY === 1) {
        for (let p = 0; p < A.length; p += C) {
          let n = 0; for (; n + 3 < N; n += 4) {
            let a0 = 0, a1 = 0, a2 = 0, a3 = 0, k = n * C; for (let q = p, end = p + C; q < end; q++, k++) { const v = A[q]; a0 += v * K[k]; a1 += v * K[k + C]; a2 += v * K[k + 2 * C]; a3 += v * K[k + 3 * C]; }
            O[o] = a0; O[o + 1] = a1; O[o + 2] = a2; O[o + 3] = a3; o += 4;
          }
          for (; n < N; n++) { let sum = 0; for (let q = p, k = n * C, end = p + C; q < end; q++, k++) sum += A[q] * K[k]; O[o++] = sum; }
        }
        if (b) for (let i = 0; i < O.length; i++) O[i] += b.data[i % N];
        activate(O, s.activation); return out;
      }
      for (let j = 0; j < y.n; j++) for (let i = 0; i < x.n; i++) {
        const top = j * s.strideY - y.before, left = i * s.strideX - x.before, v0 = max(0, -top), v1 = min(kh, H - top), u0 = max(0, -left), u1 = min(kw, W - left), run = (u1 - u0) * C;
        for (let n = 0; n < N; n++) {
          let sum = b ? b.data[n] : 0;
          for (let v = v0; v < v1; v++) { let p = ((top + v) * W + left + u0) * C, k = ((n * kh + v) * kw + u0) * C; for (const end = p + run; p < end; p++, k++) sum += A[p] * K[k]; }
          O[o++] = sum;
        }
      }
      activate(O, s.activation); return out;
    },
    depthwise(s, [a, w, b]) {
      const [, H, W, C] = a.shape, [, kh, kw] = w.shape, y = windows(H, kh, s.strideY, s.same, s.edge), x = windows(W, kw, s.strideX, s.same, s.edge), out = tensor([1, y.n, x.n, C]), A = a.data, K = w.data, O = out.data;
      for (let j = 0; j < y.n; j++) for (let i = 0; i < x.n; i++) {
        const top = j * s.strideY - y.before, left = i * s.strideX - x.before, o = (j * x.n + i) * C;
        if (b) for (let c = 0; c < C; c++) O[o + c] = b.data[c];
        for (let v = max(0, -top); v < min(kh, H - top); v++) for (let u = max(0, -left); u < min(kw, W - left); u++) { const p = ((top + v) * W + left + u) * C, k = (v * kw + u) * C; for (let c = 0; c < C; c++) O[o + c] += A[p + c] * K[k + c]; }
      }
      activate(O, s.activation); return out;
    },
    pool(s, [a], most) {
      const [, H, W, C] = a.shape, y = windows(H, s.height, s.strideY, s.same, s.edge), x = windows(W, s.width, s.strideX, s.same, s.edge), out = tensor([1, y.n, x.n, C]), A = a.data, O = out.data;
      for (let j = 0; j < y.n; j++) for (let i = 0; i < x.n; i++) for (let c = 0; c < C; c++) {
        let got = most ? -Infinity : 0, n = 0; const top = j * s.strideY - y.before, left = i * s.strideX - x.before;
        for (let v = max(0, top); v < min(H, top + s.height); v++) for (let u = max(0, left); u < min(W, left + s.width); u++) { const q = A[(v * W + u) * C + c]; if (most) got = max(got, q); else got += q; n++; }
        O[(j * x.n + i) * C + c] = most ? got : got / n;
      }
      return out;
    },
    maxPool: (s, a) => RUN.pool(s, a, true),
    averagePool: (s, a) => RUN.pool(s, a, false),
    /* Two of the same size, or the smaller one repeated: one number for each channel, or one alone. */
    pair(s, [a, b], fn) {
      if (b.data.length > a.data.length) [a, b] = [b, a];
      const out = tensor(a.shape), n = b.data.length; for (let i = 0; i < a.data.length; i++) out.data[i] = fn(a.data[i], b.data[i % n]); activate(out.data, s.activation); return out;
    },
    add: (s, a) => RUN.pair(s, a, (x, y) => x + y),
    mul: (s, a) => RUN.pair(s, a, (x, y) => x * y),
    each([a], fn) { const out = tensor(a.shape); for (let i = 0; i < a.data.length; i++) out.data[i] = fn(a.data[i]); return out; },
    relu: (s, a) => RUN.each(a, (v) => (v > 0 ? v : 0)),
    logistic: (s, a) => RUN.each(a, (v) => 1 / (1 + exp(-v))),
    hardSwish: (s, a) => RUN.each(a, (v) => v * min(6, max(0, v + 3)) / 6),
    prelu(s, [a, w]) { const out = tensor(a.shape), n = w.data.length; for (let i = 0; i < a.data.length; i++) { const v = a.data[i]; out.data[i] = v < 0 ? v * w.data[i % n] : v; } return out; },
    pad(s, [a, by]) {
      const [, H, W, C] = a.shape, p = by.data, out = tensor([1, H + p[2] + p[3], W + p[4] + p[5], C + p[6] + p[7]]), [, , W2, C2] = out.shape;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < C; c++) out.data[((y + p[2]) * W2 + x + p[4]) * C2 + c + p[6]] = a.data[(y * W + x) * C + c];
      return out;
    },
    concat(s, list, shape) {
      const out = tensor(shape), axis = s.axis < 0 ? s.axis + shape.length : s.axis, before = count(shape.slice(0, axis)), row = count(shape.slice(axis)); let at = 0;
      list.forEach((a) => { const n = a.data.length / before; for (let k = 0; k < before; k++) out.data.set(a.data.subarray(k * n, (k + 1) * n), k * row + at); at += n; }); return out;
    },
    resize(s, [a], shape) {
      const [, H, W, C] = a.shape, [, h, w] = shape, out = tensor(shape), off = s.centres ? .5 : 0;
      for (let y = 0; y < h; y++) { const v = max(0, (y + off) * H / h - off), y0 = min(H - 1, floor(v)), y1 = min(H - 1, y0 + 1), fy = v - y0;
        for (let x = 0; x < w; x++) { const u = max(0, (x + off) * W / w - off), x0 = min(W - 1, floor(u)), x1 = min(W - 1, x0 + 1), fx = u - x0;
          for (let c = 0; c < C; c++) { const at = (j, i) => a.data[(j * W + i) * C + c]; out.data[(y * w + x) * C + c] = (at(y0, x0) * (1 - fx) + at(y0, x1) * fx) * (1 - fy) + (at(y1, x0) * (1 - fx) + at(y1, x1) * fx) * fy; } } }
      return out;
    },
    /* Twice as large, each point four times. */
    larger(s, [a], shape) { const [, , W, C] = a.shape, [, h, w] = shape, out = tensor(shape); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = ((y >> 1) * W + (x >> 1)) * C, o = (y * w + x) * C; for (let c = 0; c < C; c++) out.data[o + c] = a.data[p + c]; } return out; },
    /* The last step of the background model: each point becomes a small patch. */
    upconv(s, [a, w, b], shape) {
      const [, H, W, C] = a.shape, [N, kh, kw] = w.shape, [, h, wide] = shape, out = tensor(shape), sy = h / H, sx = wide / W, top = floor(max(0, (H - 1) * sy + kh - h) / 2), left = floor(max(0, (W - 1) * sx + kw - wide) / 2);
      for (let i = 0; i < out.data.length; i++) out.data[i] = b ? b.data[i % N] : 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let n = 0; n < N; n++) for (let v = 0; v < kh; v++) for (let u = 0; u < kw; u++) {
        const Y = y * sy + v - top, X = x * sx + u - left; if (Y < 0 || X < 0 || Y >= h || X >= wide) continue;
        let sum = 0; for (let c = 0; c < C; c++) sum += a.data[(y * W + x) * C + c] * w.data[((n * kh + v) * kw + u) * C + c]; out.data[(Y * wide + X) * N + n] += sum;
      }
      return out;
    }
  };
  /* The page stays alive meanwhile: it gets a turn whenever a few steps have taken as long as a drawing. */
  async function run(model, data) {
    const now = model.tensors.map((t) => (t.data ? t : null)), wait = () => new Promise((ok) => { setTimeout(ok); }); let began = global.performance.now();
    now[model.inputs[0]] = { shape: model.tensors[model.inputs[0]].shape, data };
    for (const s of model.steps) {
      now[s.out[0]] = RUN[s.kind](s, s.in.filter((i) => i >= 0).map((i) => now[i]), model.tensors[s.out[0]].shape);
      if (global.performance.now() - began > 14) { await wait(); began = global.performance.now(); }
    }
    return model.outputs.map((i) => now[i].data);
  }

  /* ---- The face ---- */

  const canvasOf = (w, h) => { const c = global.document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', { willReadFrequently: true }); };
  /* A turned square of the picture as numbers from `low` to 1. box: { x, y, size, turn } with x, y its middle. */
  function crop(picture, box, n, low) {
    const g = canvasOf(n, n), s = n / box.size; g.imageSmoothingQuality = 'high'; g.translate(n / 2, n / 2); g.scale(s, s); g.rotate(-box.turn); g.translate(-box.x, -box.y); g.drawImage(picture, 0, 0);
    const d = g.getImageData(0, 0, n, n).data, out = new Float32Array(n * n * 3); for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = low + d[i * 4 + c] / 255 * (1 - low); return out;
  }
  const back = (box, n, x, y) => { const u = (x / n - .5) * box.size, v = (y / n - .5) * box.size, c = cos(box.turn), s = sin(box.turn); return [box.x + u * c - v * s, box.y + u * s + v * c]; };

  const ANCHORS = []; [[16, 2], [8, 6]].forEach(([n, each]) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let k = 0; k < each; k++) ANCHORS.push([(x + .5) / n, (y + .5) / n]); });
  /* The faces in one view of the picture that are surer than `least`. */
  async function detect(model, picture, view, least) {
    const [boxes, scores] = await run(model, crop(picture, view, 128, -1)), list = [];
    for (let i = 0; i < 896; i++) { const score = 1 / (1 + exp(-scores[i])); if (score > least) { const a = ANCHORS[i], at = (k) => back(view, 128, boxes[i * 16 + k] + a[0] * 128, boxes[i * 16 + k + 1] + a[1] * 128); list.push(Object.assign(faceAt(score, [at(4), at(6), at(8), at(10)]), { box: { middle: at(0), size: boxes[i * 16 + 2] / 128 * view.size } })); } }
    return apart(list);
  }
  /* The numbers of the points that matter here, of the 478 the model gives. */
  const POINTS = {
    eyeL: { from: 33, to: 133, up: [160, 159, 158], down: [144, 145, 153], iris: 468 }, eyeR: { from: 362, to: 263, up: [385, 386, 387], down: [380, 374, 373], iris: 473 },
    browL: [70, 63, 105, 66, 107], browR: [336, 296, 334, 293, 300], mouth: { from: 61, to: 291, inFrom: 78, inTo: 308, top: 13, bottom: 14, above: 0, below: 17 }, chin: 152, top: 10, nose: 4, left: 234, right: 454
  };
  function describe(points) {
    const p = (i) => points[i], mean = (l) => [0, 1].map((k) => l.reduce((s, i) => s + points[i][k], 0) / l.length), eye = (e) => ({ from: p(e.from), to: p(e.to), up: mean(e.up), down: mean(e.down), iris: p(e.iris) }), m = POINTS.mouth;
    return { eyeL: eye(POINTS.eyeL), eyeR: eye(POINTS.eyeR), browL: POINTS.browL.map(p), browR: POINTS.browR.map(p), mouth: { from: p(m.from), to: p(m.to), top: p(m.top), bottom: p(m.bottom), above: p(m.above), below: p(m.below) }, chin: p(POINTS.chin), top: p(POINTS.top), nose: p(POINTS.nose), left: p(POINTS.left), right: p(POINTS.right) };
  }
  const roi = (points) => { const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), a = points[33], b = points[263]; return { x: (min(...xs) + max(...xs)) / 2, y: (min(...ys) + max(...ys)) / 2, size: max(max(...xs) - min(...xs), max(...ys) - min(...ys)) * 1.5, turn: atan2(b[1] - a[1], b[0] - a[0]) }; };

  /* How the head is held, from the depth the model gives with each point: across the face from cheek to cheek, down it from brow to chin. */
  function held(p) {
    const deg = 180 / Math.PI, a = p[POINTS.left], b = p[POINTS.right], c = p[POINTS.top], d = p[POINTS.chin];
    return { turn: atan2(b[2] - a[2], hypot(b[0] - a[0], b[1] - a[1])) * -deg, nod: atan2(d[2] - c[2], hypot(d[0] - c[0], d[1] - c[1])) * deg, tilt: atan2(p[263][1] - p[33][1], p[263][0] - p[33][0]) * deg };
  }

  const FILES = { detector: 'face_detector.tflite', landmarks: 'face_landmarks_detector.tflite', background: 'selfie_segmenter.tflite', body: 'pose_landmarks_detector.tflite', petBox: 'pet_box.bin', petPoints: 'pet_points.bin' };
  /* The first model only has to have an idea; whether it is a face the second one says. A person who points at it is half of that. */
  const MAYBE = .12, SURE = .5, SHOWN = .4;
  /* Two answers about an animal are the same when they are less than this apart, in eye distances. */
  const ALIKE = .1;
  /* The first model is this sure of nearly every person, and of few animals. */
  const CLEAR = .8;

  /* ---- Which face of a picture, and how it is held ----
     A face here is { score, middle, unit, points: [eye, eye, nose, mouth] }; `unit` is its size: from eye to eye, or from the eyes to
     the mouth, whichever is more. */

  const EYE1 = 0, EYE2 = 1, NOSE = 2, MOUTH = 3;
  const gap = (a, b) => hypot(a[0] - b[0], a[1] - b[1]), half = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const faceAt = (score, points) => { const eyes = half(points[EYE1], points[EYE2]); return { score, points, middle: half(eyes, points[MOUTH]), unit: max(gap(points[EYE1], points[EYE2]), gap(eyes, points[MOUTH]) * .9) }; };
  /* The same face twice is one: the surer answer stays. */
  function apart(list) { const kept = []; list.sort((a, b) => b.score - a.score).forEach((f) => { if (!kept.some((k) => gap(k.middle, f.middle) < max(k.unit, f.unit) * .8)) kept.push(f); }); return kept; }
  /* From the side only one eye can be seen: the nose then lies beyond the other one, and both are close together. Which one is gone, or -1. */
  function turned(p) {
    const ax = [p[EYE2][0] - p[EYE1][0], p[EYE2][1] - p[EYE1][1]], wide = hypot(...ax), high = gap(half(p[EYE1], p[EYE2]), p[MOUTH]); if (!wide || wide > high * .62) return -1;
    const t = ((p[NOSE][0] - p[EYE1][0]) * ax[0] + (p[NOSE][1] - p[EYE1][1]) * ax[1]) / wide / wide; return t < -.12 ? EYE1 : t > 1.12 ? EYE2 : -1;
  }
  /* A head seen straight from the side: -1 when it looks to the left, 1 to the right, else 0. Both eyes are in one place, the nose well beyond them. */
  function sideways(p) { const eyes = half(p[EYE1], p[EYE2]), high = gap(eyes, p[MOUTH]), wide = gap(p[EYE1], p[EYE2]), ahead = (p[NOSE][0] - eyes[0]) / (high || 1); return wide < high * .55 && abs(ahead) > .22 ? (ahead < 0 ? -1 : 1) : 0; }
  /* The places of a picture where a smaller face can be, as square views that lap over each other. */
  function parts(w, h, share) { const size = max(min(w, h) * .6, max(w, h) * share), row = (n) => { const k = n > size ? ceil((n - size * .3) / (size * .7)) : 1; return Array.from({ length: k }, (_, i) => (k > 1 ? size / 2 + i * (n - size) / (k - 1) : n / 2)); }; return row(h).flatMap((y) => row(w).map((x) => ({ x, y, size, turn: 0 }))); }
  /* The main one first: large, near the middle, and sure. */
  function ranked(list, w, h) { const far = hypot(w, h) / 2, worth = (f) => f.score * f.unit ** .8 * (1 - .4 * gap(f.middle, [w / 2, h / 2]) / far); return list.sort((x, y) => worth(y) - worth(x)); }

  function finder(options = {}) {
    if (!options.from) throw new Error('finder needs `from`: the address of your copy of vendor/face-finder/');
    const kept = {}, folder = (at) => new URL(at.replace(/\/?$/, '/'), global.document.baseURI), home = folder(options.from), pets = options.pets ? folder(options.pets) : null;
    /* Loaded when first asked for, and again if that failed. */
    const model = (name) => { if (!kept[name]) { kept[name] = global.fetch(new URL(FILES[name], name.startsWith('pet') ? pets : home)).then((r) => { if (!r.ok) throw new Error('the face finder could not be loaded (' + r.status + ')'); return r.arrayBuffer(); }).then(read); kept[name].catch(() => { delete kept[name]; }); } return kept[name]; };
    const sizeOf = (i) => [i.naturalWidth || i.width, i.naturalHeight || i.height];

    const flippedOf = (picture, w, h) => { const g = canvasOf(w, h); g.translate(w, 0); g.scale(-1, 1); g.drawImage(picture, 0, 0, w, h); return g.canvas; };

    /* The whole picture first, then with room around it for a face that fills it, then parts of it for a small one. */
    const views = (w, h) => { const big = max(w, h), small = min(w, h), all = [{ x: w / 2, y: h / 2, size: big, turn: 0 }, { x: w / 2, y: h / 2, size: big * 1.6, turn: 0 }]; [.3, .5, .7].forEach((v) => [.3, .5, .7].forEach((u) => all.push({ x: w * u, y: h * v, size: small * .6, turn: 0 }))); return all.concat([-.6, .6].map((turn) => ({ x: w / 2, y: h / 2, size: big * 1.2, turn }))); };
    const boxOf = ({ box: { middle, size }, points: [a, b] }) => ({ x: middle[0], y: middle[1], size: size * 1.5, turn: atan2(b[1] - a[1], b[0] - a[0]) });
    const pointsOf = (g) => [g.eyeL.iris, g.eyeR.iris, g.nose, half(g.mouth.from, g.mouth.to)];
    /* Two models say where a part is: the further apart they are, the less sure. */
    const surely = (score, off) => score * max(0, 1 - off * 2);
    /* Every face of a person in the picture. A closer look at its parts only when the whole shows no clear one, or several small ones. */
    async function everyone(picture, over) {
      const [w, h] = sizeOf(picture), detector = await model('detector'); let list = [];
      for (const view of [1, 1.3, 1.7, 2.4].map((k) => ({ x: w / 2, y: h / 2, size: max(w, h) * k, turn: 0 }))) { over(); list = list.concat(await detect(detector, picture, view, .3)); }
      const clear = () => apart(list).filter((f) => f.score > CLEAR && f.unit > max(w, h) * .09).length; if (!clear()) for (const view of parts(w, h, .62)) { over(); list = list.concat(await detect(detector, picture, view, .3)); }
      if (!clear()) for (const view of parts(w, h, .4)) { over(); list = list.concat(await detect(detector, picture, view, .4)); }
      if (!list.some((f) => f.score > .4)) for (const view of views(w, h).slice(-2)) { over(); list = list.concat(await detect(detector, picture, view, MAYBE)); }
      list = apart(list); const most = max(0, ...list.map((f) => f.score)); return ranked(list.filter((f) => f.score > min(.45, most * .7)), w, h);
    }
    /* The surest of some places that looked like a person's face: { score, angle, points of the features }. */
    async function landmarksAt(picture, boxes) {
      const landmarks = await model('landmarks'); let best = null;
      for (let box of boxes) {
        let score = 0, points = null;
        for (let pass = 0; pass < 3; pass++) {                                                       // each look is taken from where the one before found the face
          const [flat, sure] = await run(landmarks, crop(picture, box, 256, 0)), size = box.size; score = 1 / (1 + exp(-sure[0]));
          points = Array.from({ length: 478 }, (_, i) => back(box, 256, flat[i * 3], flat[i * 3 + 1]).concat(flat[i * 3 + 2] / 256 * size)); box = roi(points); if (pass && score > .99) break;
        }
        if (!best || score > best.score) best = { score, points }; if (score > .99) break;
      }
      return best && Object.assign({ score: best.score, angle: held(best.points) }, describe(best.points.map((p) => p.slice(0, 2))));
    }

    return {
      /* The main face of a person: what face() says, or, straight from the side, only { side, eyes: [one], mouth, nose }. With it: `hidden` ('left' or 'right': the eye that cannot be seen, or ''),
         `sure` { eyes, mouth }, and `all`: every face there is, as { at, size, score, main }. `at`, a point, asks for the face there
         instead of the main one. Null when there is none it knows. */
      async find(picture, { at, signal } = {}) {
        const over = () => { if (signal && signal.aborted) throw signal.reason; }, [w, h] = sizeOf(picture), list = await everyone(picture, over); if (at) list.sort((a, b) => gap(a.middle, at) - gap(b.middle, at));
        const most = list[0] && list[0].score;
        /* The others of a picture: what the first model only half believes in has to be a face for the second one too, else clothes and hands are offered as faces. */
        const real = async (l, f) => { const out = []; for (const x of l) { if (x !== f && x.score < CLEAR) { over(); const y = x.score > f.score * .7 && await landmarksAt(picture, [boxOf(x)]); if (!y || y.score < SURE || gap(pointsOf(y)[MOUTH], x.points[MOUTH]) > x.unit * .8) continue; } out.push({ at: x.middle, size: x.unit, score: x.score, main: x === f }); } return out; };
        for (const f of list.slice(0, at ? 1 : 8)) {
          over(); const got = await landmarksAt(picture, [boxOf(f)]), mine = got && pointsOf(got), all = () => real(list, f);
          const off = (k) => (mine ? gap(mine[k], f.points[k]) / f.unit : 9), far = max(off(EYE1), off(EYE2), off(MOUTH));
          if (got && got.score >= (f.score > CLEAR ? SHOWN : .95) && far < 2) {
            const own = turned(mine), gone = own >= 0 || got.score > .9 ? own : turned(f.points);
            return Object.assign(got, { seen: f.score, hidden: gone < 0 ? '' : gone === EYE1 ? 'left' : 'right', sure: { eyes: [EYE1, EYE2].map((k) => surely(got.score, off(k))), mouth: surely(got.score, off(MOUTH)) }, all: await all() });
          }
          /* From the side the second model often knows nothing; the first still says where the eye and the mouth are. */
          const way = f.score > CLEAR ? sideways(f.points) : 0;
          if (way) { const eye = f.points[way < 0 ? EYE2 : EYE1], mouth = f.points[MOUTH]; return { score: f.score * .7, seen: f.score, side: way < 0 ? 'left' : 'right', eyes: [eye], mouth, nose: f.points[NOSE], hidden: way < 0 ? 'left' : 'right', angle: { turn: way * 80, nod: null, tilt: null }, sure: { eyes: [f.score * .7], mouth: f.score * .6 }, all: await all() }; }
          if (f.score < most * .6) break;
        }
        return null;
      },
      /* { score, points of the features }, in dots of the picture, or null when there is no face it knows. `hint` says where to
         look when a person has shown it: { eyes: [[x, y], [x, y]], mouth: [x, y] }. */
      async face(picture, hint) {
        let boxes, seen = 1;                       // seen: how much it looked like a face at first sight
        if (hint) { const [a, b] = hint.eyes, m = hint.mouth, x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2; boxes = [{ x: x + (m[0] - x) * .45, y: y + (m[1] - y) * .45, size: max(hypot(m[0] - x, m[1] - y) * 3.3, hypot(b[0] - a[0], b[1] - a[1]) * 3), turn: atan2(b[1] - a[1], b[0] - a[0]) }]; }
        else {
          const [w, h] = sizeOf(picture), detector = await model('detector'), all = [];
          for (const view of views(w, h)) { const got = (await detect(detector, picture, view, MAYBE))[0]; if (got) all.push(got); if (got && got.score > .8) break; }
          seen = max(0, ...all.map((x) => x.score)); boxes = all.sort((x, y) => y.score - x.score).slice(0, 3).map(boxOf);
        }
        const best = await landmarksAt(picture, boxes); return best && best.score >= (hint ? SHOWN : SURE) ? Object.assign(best, { seen }) : null;
      },
      /* A cat's face, or one that is built like it (many foxes, rabbits, monsters): { eyes, mouth, ears, agree }, or null. The model
         always answers, so it is asked twice, the second time with the picture the other way round: where it knows what it sees, both
         answers are the same. `agree` is how far they are apart, in eye distances. */
      async pet(picture) {
        if (!pets) return null; const [w, h] = sizeOf(picture), boxes = await model('petBox'), points = await model('petPoints'), side = max(w, h);
        const ask = async (image) => {
          const [b] = await run(boxes, crop(image, { x: w / 2, y: h / 2, size: side, turn: 0 }, 224, -1)), k = side / 224, at = (x, y) => [(x - 112) * k + w / 2, (y - 112) * k + h / 2], [x1, y1] = at(b[0], b[1]), [x2, y2] = at(b[2], b[3]);
          const box = { x: (x1 + x2) / 2, y: (y1 + y2) / 2, size: max(x2 - x1, y2 - y1) * 1.2, turn: 0 }, [q] = await run(points, crop(image, box, 224, -1)); return [0, 1, 2, 3, 4].map((i) => back(box, 224, q[i * 2], q[i * 2 + 1]));
        };
        const one = await ask(picture), other = (await ask(flippedOf(picture, w, h))).map(([x, y]) => [w - x, y]), two = [other[1], other[0], other[2], other[4], other[3]], apart = (a, b) => hypot(a[0] - b[0], a[1] - b[1]);
        const agree = max(...[0, 1, 2].map((i) => apart(one[i], two[i]))) / apart(one[0], one[1]), mid = one.map((a, i) => [(a[0] + two[i][0]) / 2, (a[1] + two[i][1]) / 2]);
        if (agree >= ALIKE) return null;
        /* What it calls the mouth lies just under the nose; the lips are a little further down. */
        const wide = apart(mid[0], mid[1]), down = [-(mid[1][1] - mid[0][1]) / wide, (mid[1][0] - mid[0][0]) / wide]; return { eyes: [mid[0], mid[1]], mouth: mid[2].map((v, k) => v + down[k] * wide * .16), nose: mid[2], ears: [mid[3], mid[4]], agree };
      },
      /* The arms of someone whose face is known: [{ elbow, hand }] in dots of the picture, for each that can be seen. Two looks: the
         first where a body with that face should be, the second where the first one found it. Then the same with the picture the other way round: an arm that is
         hidden is guessed, and guessed elsewhere there. Only what both see, at the same place, is an arm. */
      async body(picture, face) {
        const [w, h] = sizeOf(picture), body = await model('body'), high = hypot(face.chin[0] - face.top[0], face.chin[1] - face.top[1]), dx = (face.chin[0] - face.top[0]) / high, dy = (face.chin[1] - face.top[1]) / high;
        const look = async (image, x, way) => {
          let points = null, sure = 0, box = { x: x + way * dx * high * 2.6, y: face.nose[1] + dy * high * 2.6, size: high * 9, turn: atan2(-way * dx, dy) };
          for (let pass = 0; pass < 2; pass++) {
            const [flat, there] = await run(body, crop(image, box, 256, 0)); sure = there[0]; points = Array.from({ length: 39 }, (_, i) => ({ at: back(box, 256, flat[i * 5], flat[i * 5 + 1]), seen: 1 / (1 + exp(-flat[i * 5 + 3])) }));
            const hip = points[33].at, far = points[34].at; box = { x: hip[0], y: hip[1], size: hypot(far[0] - hip[0], far[1] - hip[1]) * 2.5, turn: box.turn };
          }
          return sure < SURE ? null : points;
        };
        const one = await look(picture, face.nose[0], 1), two = one && await look(flippedOf(picture, w, h), w - face.nose[0], -1); if (!two) return [];
        /* left and right change places in the other picture */
        const both = (i) => { const a = one[i], b = two[i % 2 ? i + 1 : i - 1], x = w - b.at[0], at = [(a.at[0] + x) / 2, (a.at[1] + b.at[1]) / 2]; return min(a.seen, b.seen) > .75 && hypot(a.at[0] - x, a.at[1] - b.at[1]) < high * .25 && at[0] > 0 && at[1] > 0 && at[0] < w && at[1] < h ? at : null; };
        return [[14, 16, 20], [13, 15, 19]].map(([a, b, c]) => { const hand = both(b); return { elbow: both(a), hand: hand && (both(c) || hand) }; }).filter((x) => x.elbow && x.hand);
      },
      /* { size, data }: for each point of a square laid over the whole picture, how surely it is a person, 0 to 1. */
      async person(picture) {
        const [w, h] = sizeOf(picture), n = 256, model256 = await model('background'), look = async (x, y, wide, high) => { const g = canvasOf(n, n); g.imageSmoothingQuality = 'high'; g.drawImage(picture, x, y, wide, high, 0, 0, n, n); const d = g.getImageData(0, 0, n, n).data, data = new Float32Array(n * n * 3); for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) data[i * 3 + c] = d[i * 4 + c] / 255; return (await run(model256, data))[0]; };
        const all = await look(0, 0, w, h), side = min(w, h), long = max(w, h); if (long < side * 1.25) return { size: n, data: all };
        /* The model knows squares: a tall picture pressed into one loses hands and hair. So squares along it are looked at too, and each point has the surest answer. */
        const N = n * 2, out = new Float32Array(N * N), at = (a, u, v) => { const x = min(n - 1.001, max(0, u * n - .5)), y = min(n - 1.001, max(0, v * n - .5)), i = floor(x), j = floor(y), p = x - i, q = y - j, k = j * n + i; return (a[k] * (1 - p) + a[k + 1] * p) * (1 - q) + (a[k + n] * (1 - p) + a[k + n + 1] * p) * q; };
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) out[y * N + x] = at(all, (x + .5) / N, (y + .5) / N);
        const many = ceil((long - side * .4) / (side * .6)); for (let i = 0; i < many; i++) {
          const off = i * (long - side) / (many - 1), x0 = w > h ? off : 0, y0 = h > w ? off : 0, a = await look(x0, y0, side, side);
          for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const u = ((x + .5) / N * w - x0) / side, v = ((y + .5) / N * h - y0) / side; if (u < 0 || v < 0 || u > 1 || v > 1) continue; const s = at(a, u, v), k = y * N + x; if (s > out[k]) out[k] = s; }
        }
        return { size: N, data: out };
      }
    };
  }

  UI.finder = Object.assign(finder, { create: finder });
  UI.finder.sums = { parse, read, run, widen, RUN };
  UI.part('finder', /*@version*/'2.6.3', false);
})(typeof window !== 'undefined' ? window : globalThis);
