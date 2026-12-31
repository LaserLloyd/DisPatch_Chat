/* GENERATED part ui-diff.js: ThemeForge 2.6.2, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 4032702589451b84 */
/* ui-diff.js: what changed between two texts, or in a patch (optional part of ThemeForge; needs ui-components.js, ui-menus.js
   and ui-diff.css; vendor/highlight colours the code when it is there). Directions: docs/parts/diff.md

     UIComponents.diff(host, { title: 'roof.py', before, after });
     UIComponents.diff(host, { patch, view: 'side' });
     <pre data-ui-diff>--- a/roof.py …</pre>

   The lines are compared once. What is drawn are blocks of lines near the window; the others only keep their height. */
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.menu) { global.console.error('ui-diff.js needs ui-components.js and ui-menus.js of the same release before it'); return; }
  if (UI.diff) return;
  const doc = global.document;
  const { node, t } = UI;
  const views = new WeakMap();
  const BLOCK = 60;                  // lines drawn at a time

  /* ---- Which lines are the same ----
     Lines that stand once in each text hold the two together (patience); between them the shortest way from one to the
     other is looked for (Myers). Where that would be longer than MOST steps the stretch counts as written anew. */
  const MOST = 1200;

  // The shortest way through a[a0..a1) and b[b0..b1): calls hit(i, j) for what stays. false: it is longer than `most`.
  function walk(a, a0, a1, b, b0, b1, most, hit) {
    const n = a1 - a0, m = b1 - b0, max = Math.min(n + m, most), off = max + 1, v = new Int32Array(2 * max + 3), trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
        while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
        v[off + k] = x;
        if (x < n || y < m) continue;
        for (let e = d; e >= 0; e--) {
          const was = trace[e], g = (q) => was[q + e + 1], kk = x - y, from = kk === -e || (kk !== e && g(kk - 1) < g(kk + 1)) ? kk + 1 : kk - 1, px = e ? g(from) : 0, py = e ? px - from : 0;
          while (x > px && y > py) { x--; y--; hit(a0 + x, b0 + y); }
          x = px; y = py;
        }
        return true;
      }
    }
    return false;
  }

  // For each line of a: the line of b it is, or -1.
  function lines(aText, bText) {
    const ids = new Map(), num = (list) => Int32Array.from(list, (s) => { let i = ids.get(s); if (i === undefined) { i = ids.size; ids.set(s, i); } return i; });
    const a = num(aText), b = num(bText), to = new Int32Array(a.length).fill(-1), work = [[0, a.length, 0, b.length]];
    const inA = new Int32Array(ids.size), inB = new Int32Array(ids.size), whereB = new Int32Array(ids.size);
    while (work.length) {
      let [a0, a1, b0, b1] = work.pop();
      while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) to[a0++] = b0++;
      while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) to[--a1] = --b1;
      if (a0 === a1 || b0 === b1) continue;
      for (let i = a0; i < a1; i++) { inA[a[i]] = 0; inB[a[i]] = 0; }
      for (let j = b0; j < b1; j++) { inA[b[j]] = 0; inB[b[j]] = 0; }
      for (let i = a0; i < a1; i++) inA[a[i]]++;
      for (let j = b0; j < b1; j++) { inB[b[j]]++; whereB[b[j]] = j; }
      // The longest run of such lines that keeps its order in both.
      const ends = [], back = new Map();
      for (let i = a0; i < a1; i++) {
        if (inA[a[i]] !== 1 || inB[a[i]] !== 1) continue;
        const j = whereB[a[i]]; let lo = 0, hi = ends.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid][1] < j) lo = mid + 1; else hi = mid; }
        const p = [i, j]; back.set(p, lo ? ends[lo - 1] : null); ends[lo] = p;
      }
      if (!ends.length) { walk(a, a0, a1, b, b0, b1, MOST, (i, j) => { to[i] = j; }); continue; }
      let ea = a1, eb = b1;
      for (let p = ends[ends.length - 1]; p; p = back.get(p)) { to[p[0]] = p[1]; work.push([p[0] + 1, ea, p[1] + 1, eb]); ea = p[0]; eb = p[1]; }
      work.push([a0, ea, b0, eb]);
    }
    return to;
  }

  /* ---- Which words ----
     Words, blanks and signs; of scripts written without blanks, each letter. */
  const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|\p{N}+(?:[.,]\p{N}+)*(?![\p{L}_])|[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
  const cut = (s) => s.match(WORDS) || [];
  // [[from, to], ...] in each of the two lines; null when they have too little in common for marks to help.
  function wordsOf(one, two) {
    if (one.length + two.length > 6000) return null;
    const a = cut(one), b = cut(two), ka = new Uint8Array(a.length), kb = new Uint8Array(b.length); let same = 0;
    if (!walk(a, 0, a.length, b, 0, b.length, 400, (i, j) => { ka[i] = 1; kb[j] = 1; if (a[i].trim()) same += a[i].length; })) return null;
    if (same < .3 * Math.max(one.replace(/\s/g, '').length, two.replace(/\s/g, '').length)) return null;
    const spans = (list, kept) => {
      const out = []; let p = 0;
      list.forEach((w, i) => {
        const end = p + w.length, last = out[out.length - 1];
        // A blank between two changed words is changed with them.
        if (!kept[i] || (!w.trim() && i > 0 && !kept[i - 1] && i + 1 < list.length && !kept[i + 1])) { if (last && last[1] === p) last[1] = end; else out.push([p, end]); }
        p = end;
      });
      return out;
    };
    return [spans(a, ka), spans(b, kb)];
  }

  // In a changed stretch: which old line became which new one. [[i or -1, j or -1], ...] in the order to show them side by side.
  function pairs(a, b) {
    const n = a.length, m = b.length, out = [];
    if (n * m > 1600 || (n === 1 && m === 1)) { for (let i = 0; i < Math.max(n, m); i++) out.push([i < n ? i : -1, i < m ? i : -1]); return out; }
    const bag = (s) => cut(s).filter((w) => w.trim()), A = a.map(bag), B = b.map(bag);
    const like = (x, y) => { if (!x.length || !y.length) return x.length === y.length ? .5 : 0; const left = new Map(); x.forEach((w) => left.set(w, (left.get(w) || 0) + 1)); let k = 0; y.forEach((w) => { const c = left.get(w); if (c) { k++; left.set(w, c - 1); } }); return 2 * k / (x.length + y.length); };
    const w = m + 1, best = new Float64Array((n + 1) * w), sim = new Float64Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) { const s = like(A[i], B[j]); sim[i * w + j] = s; best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s > .35 ? s + best[(i + 1) * w + j + 1] : 0); }
    for (let i = 0, j = 0; i < n || j < m;) {
      if (i < n && j < m && sim[i * w + j] > .35 && best[i * w + j] === sim[i * w + j] + best[(i + 1) * w + j + 1]) { out.push([i++, j++]); continue; }
      if (i < n && (j >= m || best[(i + 1) * w + j] >= best[i * w + j + 1])) out.push([i++, -1]); else out.push([-1, j++]);
    }
    return out;
  }

  const split = (s) => { const l = String(s === undefined || s === null ? '' : s).split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
  /* One file: the lines A and B, and blocks { same, a, b, n } or { a, na, b, nb }, one after the other. `end`: a last line without its line break. */
  function compare(before, after, o = {}) {
    const A = split(before), B = split(after), to = lines(A, B), blocks = []; let i = 0, j = 0, added = 0, removed = 0;
    while (i < A.length || j < B.length) {
      const a = i, b = j;
      if (i < A.length && to[i] === j) { while (i < A.length && to[i] === j) { i++; j++; } blocks.push({ same: true, a, b, n: i - a }); continue; }
      while (i < A.length && to[i] < 0) i++;
      const stop = i < A.length ? to[i] : B.length; j = stop;
      blocks.push({ a, na: i - a, b, nb: j - b }); added += j - b; removed += i - a;
    }
    const open = (s) => !!s && !String(s).endsWith('\n');
    return { from: o.from || o.title || '', to: o.to || o.title || '', A, B, numA: null, numB: null, blocks, added, removed, whole: true, end: [open(before), open(after)] };
  }
  /* ---- A patch ----
     As git, diff -u or a model writes them: several files, with or without line numbers behind the @@. */
  function parse(text) {
    const src = String(text).split('\n'), files = []; let f = null, hunk = null, i = 0;
    if (src[src.length - 1] === '') src.pop();
    const file = (more) => { f = Object.assign({ from: '', to: '', A: [], B: [], numA: [], numB: [], blocks: [], added: 0, removed: 0, whole: false, end: [false, false], notes: [] }, more); files.push(f); hunk = null; };
    const name = (s) => { const n = s.replace(/\t.*$/, '').trim().replace(/^"(.*)"$/, '$1'); return n === '/dev/null' ? '' : n.replace(/^[ab]\//, ''); };
    const same = () => { const b = f.blocks[f.blocks.length - 1]; if (b && b.same) return b; const n = { same: true, a: f.A.length, b: f.B.length, n: 0 }; f.blocks.push(n); return n; };
    const change = () => { const b = f.blocks[f.blocks.length - 1]; if (b && !b.same && b.head === undefined) return b; const n = { a: f.A.length, na: 0, b: f.B.length, nb: 0 }; f.blocks.push(n); return n; };
    const headed = (n) => /^--- /.test(src[n] || '') && /^\+\+\+ /.test(src[n + 1] || '');
    for (; i < src.length; i++) {
      const l = src[i], m = /^@@+(?: -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@+)?(.*)$/.exec(l);
      const inside = hunk && (hunk.counted ? hunk.a > 0 || hunk.b > 0 : true);
      // Inside a stretch that says how long it is, a line like "--- x" is a line that was taken out.
      if (!inside || !hunk.counted) {
        const g = /^diff --git (?:"?a\/)?(.*?)"? "?(?:b\/)?(.*?)"?$/.exec(l);
        if (g) { file({ from: g[1], to: g[2] }); continue; }
        if (headed(i)) { const from = name(l.slice(4)), to = name(src[++i].slice(4)); if (!f || f.blocks.length || f.named) file(); Object.assign(f, { from, to, named: true }); if (!from) f.notes.push('new'); if (!to) f.notes.push('gone'); f.notes = [...new Set(f.notes)]; continue; }
        if (m) {
          if (!f) file();
          const counted = m[1] !== undefined;
          hunk = { counted, a: counted ? Number(m[2] === undefined ? 1 : m[2]) : 0, b: counted ? Number(m[4] === undefined ? 1 : m[4]) : 0, na: counted ? Number(m[1]) : NaN, nb: counted ? Number(m[3]) : NaN };
          f.blocks.push({ head: m[5].replace(/@@+$/, '').trim(), na: hunk.na, nb: hunk.nb }); continue;
        }
        if (f && !hunk) {
          const r = /^(?:rename|copy) (from|to) (.*)$/.exec(l); if (r) f[r[1]] = r[2]; else if (/^new file/.test(l)) f.notes.push('new'); else if (/^deleted file/.test(l)) f.notes.push('gone'); else if (/^(?:Binary files|GIT binary patch)/.test(l)) f.notes.push('binary');
          continue;
        }
        if (!hunk && /^[-+ ]/.test(l) && !f) { file(); hunk = { counted: false, na: NaN, nb: NaN }; }          // only the changed lines, nothing around them
        if (!hunk) continue;
      }
      const c = l[0], rest = l.slice(1);
      if (c === '\\') { const b = f.blocks[f.blocks.length - 1]; if (b && b.same) f.end = [true, true]; else if (b) f.end[b.nb ? 1 : 0] = true; continue; }
      if (c === '-') { const b = change(); b.na++; f.A.push(rest); f.numA.push(hunk.na++); hunk.a--; f.removed++; } else if (c === '+') { const b = change(); b.nb++; f.B.push(rest); f.numB.push(hunk.nb++); hunk.b--; f.added++; } else { const b = same(); b.n++; const s = c === ' ' ? rest : l; f.A.push(s); f.B.push(s); f.numA.push(hunk.na++); f.numB.push(hunk.nb++); hunk.a--; hunk.b--; }
    }
    return files;
  }

  /* The other way: a patch from what is shown, three lines around each change. */
  function patchOf(files, o = {}) {
    if (o.patch !== undefined) return String(o.patch);
    return files.filter((f) => f.added || f.removed).map((f) => {
      const out = ['--- a/' + (f.from || 'text'), '+++ b/' + (f.to || 'text')], CTX = 3; let group = null;
      const put = (g) => { const na = g.l.filter((x) => x[0] !== '+').length, nb = g.l.filter((x) => x[0] !== '-').length; out.push(`@@ -${na ? g.a + 1 : g.a},${na} +${nb ? g.b + 1 : g.b},${nb} @@`, ...g.l.flatMap((x) => (x.end ? [x.s, '\\ No newline at end of file'] : [x.s || x]))); };
      const line = (sign, s, last) => (last ? { 0: sign, s: sign + s, end: true } : sign + s), la = (i) => f.end[0] && i === f.A.length - 1, lb = (j) => f.end[1] && j === f.B.length - 1;
      f.blocks.forEach((b, k) => {
        if (b.same) {
          const more = k < f.blocks.length - 1, take = (from, to) => { for (let q = from; q < to; q++) { const s = f.A[b.a + q], x = la(b.a + q), y = lb(b.b + q); if (x === y) group.l.push(line(' ', s, x)); else group.l.push(line('-', s, x), line('+', s, y)); } };
          if (group && more && b.n <= 2 * CTX) { take(0, b.n); return; }
          if (group) { take(0, Math.min(CTX, b.n)); put(group); group = null; }
          if (more) { const s = Math.max(0, b.n - CTX); group = { a: b.a + s, b: b.b + s, l: [] }; take(s, b.n); }
          return;
        }
        if (!group) group = { a: b.a, b: b.b, l: [] };
        for (let q = 0; q < b.na; q++) group.l.push(line('-', f.A[b.a + q], la(b.a + q)));
        for (let q = 0; q < b.nb; q++) group.l.push(line('+', f.B[b.b + q], lb(b.b + q)));
      });
      if (group) put(group);
      return out.join('\n') + '\n';
    }).join('');
  }
  /* ---- One line as an element: coloured as code, its changed words marked ---- */
  const KNOWN = { py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript', sh: 'bash', yml: 'yaml', md: 'markdown', htm: 'xml', html: 'xml', svg: 'xml', rs: 'rust', rb: 'ruby', kt: 'kotlin', cs: 'csharp', h: 'c', hpp: 'cpp', cc: 'cpp', toml: 'ini', ps1: 'powershell' };
  function languageOf(o, f) {
    const lib = global.hljs; if (!lib || o.highlight === false) return '';
    const end = (/\.([\w+#]+)$/.exec(f.to || f.from || '') || [])[1], lang = o.language || (end && (KNOWN[end.toLowerCase()] || end.toLowerCase())) || '';
    return lang && lib.getLanguage(lang) ? lang : '';
  }
  // Only the text and the classes of the colours are taken over from what the library gives.
  function coloured(text, lang) {
    const out = doc.createDocumentFragment();
    if (!lang || text.length > 2000) { out.append(text); return out; }
    let html; try { html = global.hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch (e) { out.append(text); return out; }
    const from = new global.DOMParser().parseFromString('<pre>\n' + html + '</pre>', 'text/html').querySelector('pre');
    (function take(a, b) { a.childNodes.forEach((n) => { if (n.nodeType === 3) b.append(n.data); else if (n.nodeType === 1) { const s = node('span', { class: [...n.classList].filter((c) => /^(?:hljs-[\w-]+|\w+_)$/.test(c)).join(' ') }); b.append(s); take(n, s); } }); })(from, out);
    return out.textContent === text ? out : (() => { const f = doc.createDocumentFragment(); f.append(text); return f; })();
  }
  // Puts <del> or <ins> around [from, to] of the text in `el`, across the colours.
  function mark(el, spans, tag) {
    const texts = [], walk = doc.createTreeWalker(el, 4); while (walk.nextNode()) texts.push(walk.currentNode);
    let p = 0;
    texts.forEach((n) => {
      const start = p, end = p + n.length; p = end;
      spans.filter(([a, b]) => a < end && b > start).reverse().forEach(([a, b]) => {
        const s = Math.max(a, start) - start, e = Math.min(b, end) - start; let m = n; if (e < m.length) m.splitText(e); if (s > 0) m = m.splitText(s);
        const w = node(tag, { class: 'ui-diff__word' }); m.replaceWith(w); w.append(m);
      });
    });
  }

  /* diff(host, { before, after | patch, title, language, view, context, wrap, words, highlight, height, tools, name, label }) */
  function diff(host, options = {}) {
    if (views.has(host)) { const had = views.get(host); had.set(options); return had; }
    let o = Object.assign({ context: 3, words: true, tools: true }, options);
    const store = o.name ? UI.keep('ui-diff:' + o.name) : null, saved = (store && store.get()) || {};
    let view = saved.view || o.view || 'one', wrap = saved.wrap === undefined ? o.wrap !== false : saved.wrap, narrow = false, files = [], at = -1;
    const root = node('div', { class: 'ui-diff', role: 'group' }), bar = node('div', { class: 'ui-diff__bar' }), body = node('div', { class: 'ui-diff__body' });
    root.append(bar, body);
    const side = () => view === 'side' && !narrow;

    /* ---- From blocks to rows ----
       A row: { k: 'same' | 'del' | 'add' | 'both' | 'gap' | 'head' | 'end', a, b, p }. a and b are places in the lines of the file; p the partner whose words it is compared with. */
    function rowsOf(f) {
      const out = [], last = f.blocks.length - 1, ctx = o.context;
      f.changes = [];
      f.blocks.forEach((b, i) => {
        if (b.head !== undefined) { out.push({ k: 'head', block: b }); return; }
        if (b.same) {
          const put = (from, to) => { for (let q = from; q < to; q++) out.push({ k: 'same', a: b.a + q, b: b.b + q }); };
          if (!f.whole) { put(0, b.n); return; }
          // Folded in the middle: `first` and `rest` lines show at its two ends.
          if (b.first === undefined) { b.first = i === 0 ? 0 : ctx; b.rest = i === last ? 0 : ctx; }
          if (b.first + b.rest + 2 >= b.n) { put(0, b.n); return; }
          put(0, b.first); if (b.first + b.rest < b.n) out.push({ k: 'gap', block: b, n: b.n - b.first - b.rest }); put(b.n - b.rest, b.n);
          return;
        }
        f.changes.push(out.length);
        if (!b.pairs) b.pairs = pairs(f.A.slice(b.a, b.a + b.na), f.B.slice(b.b, b.b + b.nb));
        if (side()) b.pairs.forEach(([x, y]) => out.push({ k: 'both', a: x < 0 ? -1 : b.a + x, b: y < 0 ? -1 : b.b + y, paired: x >= 0 && y >= 0 }));
        else {
          b.pairs.forEach(([x, y]) => { if (x >= 0) out.push({ k: 'del', a: b.a + x, p: y < 0 ? -1 : b.b + y }); });
          b.pairs.forEach(([x, y]) => { if (y >= 0) out.push({ k: 'add', b: b.b + y, p: x < 0 ? -1 : b.a + x }); });
        }
      });
      if (f.end[0] !== f.end[1] && (f.added || f.removed)) out.push({ k: 'end', side: f.end[0] ? 0 : 1 });
      return out;
    }

    const wordCache = new Map();
    function marksOf(f, a, b) {
      if (!o.words || a < 0 || b < 0) return null;
      const key = f.A[a] + '\n' + f.B[b]; if (!wordCache.has(key)) { if (wordCache.size > 2000) wordCache.clear(); wordCache.set(key, wordsOf(f.A[a], f.B[b])); }
      return wordCache.get(key);
    }
    /* ---- On the page ----
       One table for each file, its rows in blocks. A block far from the window is one empty row of its height. */
    const stops = [], blocks = new WeakMap(); let eye = null, line = 0;
    const cell = (kind, sign, text, f, spans) => {
      const c = node('td', { class: 'ui-diff__text', 'data-kind': kind, 'data-sign': sign }), cr = kind !== 'same' && text.endsWith('\r');
      c.append(coloured(text.replace(/\r$/, ''), f.lang)); if (spans) mark(c, spans, kind === 'del' ? 'del' : 'ins');
      if (cr) c.append(node('span', { class: 'ui-diff__sign', 'data-sign': '\u240d', title: 'CR' }));
      return c;
    };
    const number = (list, i, kind) => { const n = i < 0 ? '' : list ? list[i] : i + 1; return node('td', { class: 'ui-diff__n', 'data-kind': kind, 'data-n': n === '' || Number.isNaN(n) ? null : n }); };
    const none = () => [number(null, -1, 'none'), node('td', { class: 'ui-diff__text', 'data-kind': 'none' })];

    // A patch without line numbers has no columns for them.
    const plain = (f) => { if (f.plain === undefined) f.plain = !!f.numA && ![f.numA, f.numB].some((l) => l.some((n) => n >= 0)); return f.plain; }, columns = (f) => (side() ? 2 : 1) + (plain(f) ? 0 : 2);

    function row(f, r) {
      const wide = side();
      if (r.k === 'gap' || r.k === 'head') {
        const b = r.block, all = r.k === 'gap' ? t('diffHidden', host, { count: UI.formatNumber(r.n) }) : b.head || '';
        const open = (n, where) => { if (where === 'all') b.first = b.n; else if (where === 'first') b.first += n; else b.rest += n; layout(f); const c = body.querySelector(`[data-file="${files.indexOf(f)}"] [data-gap="${b.a}"] button`); if (c) c.focus({ preventScroll: true }); else { const s = f.el.querySelector('.ui-diff__scroll'); s.focus({ preventScroll: true }); } };
        const button = (icon, word, act) => node('button', { class: 'ui-btn ui-btn--ghost ui-btn--icon ui-btn--sm', type: 'button', 'aria-label': word, title: word, on: { click: act } }, UI.icon(icon));
        const inner = r.k === 'head' ? node('span', { class: 'ui-diff__at', text: (Number.isNaN(b.na) ? '' : t('diffFrom', host, { n: b.nb || b.na })) + (all ? '  ' + all : '') }) : node('div', { class: 'ui-diff__gap' },
          r.n > 20 && b.first > 0 && button('chevron-down', t('diffDown', host), () => open(20, 'first')), r.n > 20 && b.rest > 0 && button('chevron-up', t('diffUp', host), () => open(20, 'rest')),
          node('button', { class: 'ui-diff__all', type: 'button', on: { click: () => open(0, 'all') } }, UI.icon('arrow-up-down'), all));
        return node('tr', { class: 'ui-diff__fold', 'data-gap': b.a }, node('td', { colspan: columns(f) }, inner));
      }
      if (r.k === 'end') return node('tr', { class: 'ui-diff__fold' }, node('td', { colspan: columns(f) }, node('span', { class: 'ui-diff__at', text: t(r.side ? 'diffNoEndNew' : 'diffNoEndOld', host) })));
      if (r.k === 'same') return node('tr', null, number(f.numA, r.a, 'same'), wide && cell('same', ' ', f.A[r.a], f), number(f.numB, r.b, 'same'), cell('same', ' ', f.B[r.b], f));
      if (r.k === 'both') {
        const m = r.paired ? marksOf(f, r.a, r.b) : null;
        return node('tr', null, r.a < 0 ? none() : [number(f.numA, r.a, 'del'), cell('del', '\u2212', f.A[r.a], f, m && m[0])], r.b < 0 ? none() : [number(f.numB, r.b, 'add'), cell('add', '+', f.B[r.b], f, m && m[1])]);
      }
      if (r.k === 'del') { const m = marksOf(f, r.a, r.p); return node('tr', null, number(f.numA, r.a, 'del'), number(null, -1, 'del'), cell('del', '\u2212', f.A[r.a], f, m && m[0])); }
      const m = marksOf(f, r.p, r.b); return node('tr', null, number(null, -1, 'add'), number(f.numB, r.b, 'add'), cell('add', '+', f.B[r.b], f, m && m[1]));
    }

    function fill(el) {
      const x = blocks.get(el); if (!x || x.full) return;
      x.full = true; el.replaceChildren(...x.f.rows.slice(x.from, x.to).map((r) => row(x.f, r)));
    }
    function drain(el) {
      const x = blocks.get(el), sel = global.getSelection();
      if (!x || !x.full || el.contains(doc.activeElement) || (sel && !sel.isCollapsed && sel.containsNode(el, true))) return;
      x.high = el.getBoundingClientRect().height || x.high; x.full = false; rest(el, x);
    }
    const rest = (el, x) => el.replaceChildren(node('tr', { 'aria-hidden': 'true' }, node('td', { colspan: columns(x.f), style: { height: x.high + 'px', padding: '0' } })));

    // As wide as its longest line, in letters; those of East Asia take two.
    const letters = (s) => { let n = s.length; if (/[^\u0000-\u10ff]/.test(s)) for (const c of s) if (c > '\u10ff') n++; const tabs = s.split('\t').length - 1; return n + tabs * 3; };
    const longest = (f) => { let n = 0; [f.A, f.B].forEach((l) => l.forEach((s) => { if (s.length * 2 > n) n = Math.max(n, letters(s)); })); return Math.min(n, 5000); };

    function table(f) {
      const wide = side(), digits = String(Math.max(f.A.length, f.B.length, ...(f.numA || []).slice(-1), ...(f.numB || []).slice(-1)) || 1).length;
      f.rows = rowsOf(f); f.lang = languageOf(o, f); if (!wrap && f.long === undefined) f.long = longest(f);
      const num = () => node('col', { class: 'ui-diff__cn' }), words = ['diffOldLine', 'diffNewLine', 'diffText'].map((k) => t(k, host)), th = (text) => node('th', { scope: 'col' }, node('span', { class: 'ui-visually-hidden', text }));
      const tab = node('table', { class: 'ui-diff__table', 'data-view': wide ? 'side' : 'one', 'data-wrap': wrap ? '' : null, 'data-plain': plain(f), 'aria-label': nameOf(f) || o.label || t('diffLabel', host) },
        node('colgroup', null, wide ? [num(), node('col'), num(), node('col')] : [num(), num(), node('col')]), node('thead', { class: 'ui-diff__head' }, node('tr', null, wide ? [th(words[0]), th(words[2]), th(words[1]), th(words[2])] : words.map(th))));
      tab.style.setProperty('--ui-diff-digits', digits); if (!wrap) tab.style.minWidth = `calc(${(f.long + 3) * (wide ? 2 : 1)} * 1ch + ${2 * (digits + 2)}ch + 32px)`;
      if (!line) line = 21;
      for (let from = 0; from < f.rows.length; from += BLOCK) {
        const to = Math.min(f.rows.length, from + BLOCK), el = node('tbody'), x = { f, from, to, high: (to - from) * line, full: false };
        blocks.set(el, x); tab.append(el);
        if (from === 0) fill(el); else rest(el, x);
        if (eye) eye.observe(el); else fill(el);
      }
      return tab;
    }
    const nameOf = (f) => (f.from && f.to && f.from !== f.to ? `${f.from} \u2192 ${f.to}` : f.to || f.from || '');
    const counts = (f) => node('span', { class: 'ui-diff__counts', role: 'img', 'aria-label': t('diffCounts', host, { added: f.added, removed: f.removed }) }, node('span', { 'data-kind': 'add', text: '+' + UI.formatNumber(f.added) }), node('span', { 'data-kind': 'del', text: '\u2212' + UI.formatNumber(f.removed) }));

    // All files anew, or the one whose fold was opened: that keeps its place in the window.
    function layout(only) {
      const list = only ? [only] : files, inside = !!o.height;
      root.setAttribute('aria-label', o.label || o.title || t('diffLabel', host)); root.toggleAttribute('data-ui-narrow', narrow);
      body.style.maxBlockSize = inside ? (typeof o.height === 'number' ? o.height + 'px' : o.height) : ''; body.toggleAttribute('data-ui-inside', inside);
      if (!only) { if (eye) eye.disconnect(); eye = global.IntersectionObserver ? new global.IntersectionObserver((seen) => seen.forEach((e) => { if (e.isIntersecting) fill(e.target); else drain(e.target); }), { root: inside ? body : null, rootMargin: '800px 0px' }) : null; }
      list.forEach((f) => {
        const old = f.el && f.el.querySelector('.ui-diff__scroll'), empty = !f.added && !f.removed;
        const note = (f.notes || []).map((n) => t({ new: 'diffNew', gone: 'diffGone', binary: 'diffBinary' }[n], host)).join(', ');
        const scroll = node('div', { class: 'ui-diff__scroll', tabindex: '0', role: 'group', 'aria-label': nameOf(f) || t('diffLabel', host), dir: 'ltr' }, f.blocks.length > 0 && !(empty && f.whole) ? table(f) : null, empty && !note && node('p', { class: 'ui-diff__none', dir: 'auto', text: t('diffSame', host) }));
        if (only && old) { const left = old.scrollLeft; old.replaceWith(scroll); scroll.scrollLeft = left; return; }
        const head = files.length > 1 || note ? node('button', { class: 'ui-diff__file', type: 'button', 'aria-expanded': String(f.open), on: { click: () => { f.open = !f.open; head.setAttribute('aria-expanded', String(f.open)); scroll.hidden = !f.open; } } }, UI.icon('chevron-down'), node('span', { class: 'ui-diff__name', dir: 'ltr', text: nameOf(f) }), note && node('span', { class: 'ui-badge', text: note }), (f.added || f.removed) ? counts(f) : null) : null;
        f.el = node('section', { class: 'ui-diff__one', 'data-file': files.indexOf(f) }, head, scroll); scroll.hidden = !f.open;
      });
      if (!only) body.replaceChildren(...(files.length ? files.map((f) => f.el) : [node('p', { class: 'ui-diff__none', text: t('diffSame', host) })]));
      const first = body.querySelector('.ui-diff__table[data-wrap] tbody tr:not(.ui-diff__fold), .ui-diff__table:not([data-wrap]) tbody tr:not(.ui-diff__fold)'); if (first && !wrap) line = first.getBoundingClientRect().height || line;
    }
    /* ---- The line over it, and going from change to change ---- */
    const sum = (k) => files.reduce((n, f) => n + f[k], 0);
    function drawBar() {
      bar.hidden = !o.tools; if (!o.tools) return;
      const held = doc.activeElement && bar.contains(doc.activeElement) ? doc.activeElement.dataset.act : '';
      const button = (act, icon, word, run, more) => node('button', Object.assign({ class: 'ui-btn ui-btn--ghost ui-btn--icon ui-btn--sm', type: 'button', 'data-act': act, 'aria-label': word, title: word, on: { click: run } }, more), UI.icon(icon));
      const total = files.reduce((n, f) => n + f.changes.length, 0), one = files.length === 1, name = o.title || (one ? nameOf(files[0]) : t('diffFiles', host, { count: files.length }));
      const views2 = node('div', { class: 'ui-segmented', role: 'group', 'aria-label': t('diffView', host) }, [['one', 'diffOne'], ['side', 'diffSide']].map(([v, k]) => node('button', { type: 'button', 'data-act': v, 'aria-pressed': String(view === v), text: t(k, host), on: { click: () => { me.view = v; } } })));
      bar.replaceChildren(...[node('span', { class: 'ui-diff__name', dir: 'auto', text: name, title: name }), counts({ added: sum('added'), removed: sum('removed') }), node('span', { class: 'ui-diff__space' }),
        total > 1 && button('previous', 'chevron-up', t('diffPrevious', host), () => go(-1)), total > 1 && button('next', 'chevron-down', t('diffNext', host), () => go(1)),
        !narrow && views2, button('wrap', 'reply', t('diffWrap', host), () => { me.wrap = !wrap; }, { 'aria-pressed': String(wrap) }), button('copy', 'copy', t('copy', host), copy, { 'aria-haspopup': 'menu' })].filter(Boolean));
      if (held) { const b = bar.querySelector(`[data-act="${held}"]`); if (b) b.focus({ preventScroll: true }); }
    }
    function copy(e) {
      const at2 = e.currentTarget, say = (text) => UI.copy(text).then((ok) => { UI.announce(t(ok ? 'copied' : 'copyFailed', host), root); at2.replaceChildren(UI.icon(ok ? 'check' : 'x')); global.setTimeout(() => at2.replaceChildren(UI.icon('copy')), 1500); });
      const f = files[0], whole = files.length === 1 && f.whole;
      if (!whole) { say(me.patch()); return; }
      UI.menu([{ label: t('diffCopyNew', host), icon: 'file-text', run: () => say(String(o.after === undefined ? '' : o.after)) }, { label: t('diffCopyOld', host), icon: 'history', run: () => say(String(o.before === undefined ? '' : o.before)) }, { label: t('diffCopyPatch', host), icon: 'code', run: () => say(me.patch()) }], { at: at2 });
    }
    function go(by) {
      const all = files.flatMap((f) => (f.changes || []).map((n) => ({ f, n })));
      if (!all.length) return;
      at = at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length;
      const { f, n } = all[at]; if (!f.open) f.el.querySelector('.ui-diff__file').click();
      const el = f.el.querySelectorAll('tbody')[Math.floor(n / BLOCK)]; fill(el);
      const tr = el.children[n % BLOCK]; tr.scrollIntoView({ block: 'center' }); root.querySelectorAll('[data-ui-at]').forEach((x) => x.removeAttribute('data-ui-at')); tr.setAttribute('data-ui-at', '');
      UI.announce(t('diffAt', host, { n: at + 1, total: all.length }), root);
    }

    // Copied is the text alone, of the side where the selection began: no numbers, no signs.
    body.addEventListener('pointerdown', (e) => { const c = e.target.closest('td'), tr = c && c.closest('.ui-diff__table[data-view="side"] tr'); if (tr && tr.children.length === 4) body.dataset.uiSide = c.cellIndex < 2 ? 'old' : 'new'; else delete body.dataset.uiSide; });
    body.addEventListener('copy', (e) => {
      const sel = global.getSelection(); if (!sel || sel.isCollapsed || !e.clipboardData) return;
      const from = sel.getRangeAt(0).cloneContents(), rows = [...from.querySelectorAll('tr')]; if (rows.length < 2) return;
      const which = body.dataset.uiSide, out = []; rows.forEach((tr) => { let c = [...tr.querySelectorAll('.ui-diff__text')]; if (which && tr.children.length > 2) c = c.length > 1 ? [c[which === 'old' ? 0 : 1]] : c; if (c.length && c[c.length - 1].dataset.kind !== 'none') out.push(c[c.length - 1].textContent); });
      e.preventDefault(); e.clipboardData.setData('text/plain', out.join('\n'));
    });
    const sizes = global.ResizeObserver && new global.ResizeObserver(() => { if (!root.clientWidth) return; const now = root.clientWidth < 640; if (now !== narrow) { narrow = now; layout(); drawBar(); } });
    if (sizes) sizes.observe(root);
    const again = () => { layout(); drawBar(); }, all = () => body.querySelectorAll('tbody').forEach(fill);
    doc.addEventListener('ui-strings', again); global.addEventListener('beforeprint', all);
    stops.push(() => { if (sizes) sizes.disconnect(); if (eye) eye.disconnect(); doc.removeEventListener('ui-strings', again); global.removeEventListener('beforeprint', all); });

    function load() {
      files = (o.patch !== undefined ? parse(o.patch) : [compare(o.before, o.after, o)]).map((f) => Object.assign(f, { open: true, changes: [] }));
      at = -1; layout(); drawBar();
    }
    const me = {
      node: root,
      get added() { return sum('added'); }, get removed() { return sum('removed'); }, get files() { return files.map((f) => ({ from: f.from, to: f.to, added: f.added, removed: f.removed })); },
      get view() { return view; }, set view(v) { view = v; keep(); layout(); drawBar(); },
      get wrap() { return wrap; }, set wrap(v) { wrap = !!v; keep(); layout(); drawBar(); },
      set(next) { if ('patch' in next || 'before' in next || 'after' in next) { delete o.patch; delete o.before; delete o.after; } o = Object.assign(o, next); load(); },
      next: () => go(1), previous: () => go(-1), openAll() { files.forEach((f) => { f.open = true; f.blocks.forEach((b) => { if (b.same) b.first = b.n; }); }); layout(); },
      patch: () => patchOf(files, o),
      destroy() { stops.forEach((f) => f()); root.remove(); views.delete(host); }
    };
    function keep() { if (store) store.set({ view, wrap }); }
    host.append(root); views.set(host, me);
    narrow = root.clientWidth > 0 && root.clientWidth < 640;
    load();
    return me;
  }

  UI.diff = diff;
  UI.diff.of = (host) => views.get(host) || null;
  UI.diff.sums = { lines, wordsOf, parse, compare, patchOf };
  // A patch that is in the page: without this script it is plain text.
  UI.wire('pre[data-ui-diff]', (pre) => {
    if (pre.hidden) return;
    const host = node('div'); pre.after(host); pre.hidden = true;
    diff(host, { patch: pre.textContent, view: pre.dataset.uiDiff || 'one', language: pre.dataset.language, title: pre.dataset.title, name: pre.dataset.name });
  });
  UI.part('diff', /*@version*/'2.6.2', true);
})(window);
