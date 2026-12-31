/* GENERATED part ui-maths.js: ThemeForge 2.6.3, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: e4ba83fa6aab6b0e */
/* ui-maths.js: formulas in TeX, drawn as MathML by the browser (optional part of ThemeForge; needs ui-components.js, ui-maths.css and
   the folder vendor/temml). Directions: docs/parts/maths.md

     UIComponents.maths(host, '\\frac{a}{b}', { block: true });
     <span data-ui-maths>a^2 + b^2</span>

   Loaded beside the part markdown it draws the formulas in messages; nothing else to do. Temml, its style sheet and the font are
   fetched when the first formula is there, not before. */
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node) { global.console.error('ui-maths.js needs ui-components.js of the same release before it'); return; }
  if (UI.maths) return;
  const doc = global.document, { node } = UI, me = doc.currentScript;
  // Beside parts/, where `forgeui refresh` puts it; data-temml on the script tag says another place.
  let from = me ? new URL(me.dataset.temml || '../vendor/temml/', me.dataset.temml ? doc.baseURI : me.src).href : '';
  let loading = null;
  const drawn = new Map(), waiting = new Set();

  function load() {
    if (loading) return loading;
    const css = node('link', { rel: 'stylesheet', href: from + 'Temml-STIX2.css' });
    // Before the theme's sheets, so that ui-maths.css has the last word.
    doc.head.prepend(css);
    loading = global.temml ? Promise.resolve() : new Promise((ok, no) => { const s = node('script', { src: from + 'temml.min.js' }); s.onload = ok; s.onerror = () => no(new Error('not there: ' + s.src)); doc.head.append(s); });
    loading = Promise.all([loading, new Promise((ok) => { css.onload = css.onerror = ok; })]).then(() => { roots(); waiting.forEach(draw); waiting.clear(); }, (e) => { waiting.clear(); global.console.error('UIComponents.maths: Temml could not be loaded; formulas stay as they were written', e); });
    return loading;
  }

  const source = (el) => el.dataset.raw || (el.hasAttribute('data-block') ? '$$' + el.dataset.tex + '$$' : '$' + el.dataset.tex + '$');

  function draw(el) {
    const tex = el.dataset.tex, block = el.hasAttribute('data-block'), key = (block ? 'b' : 'i') + tex;
    let made = drawn.get(key);
    if (made === undefined) {
      const box = node('span');
      try { global.temml.render(tex, box, { displayMode: block, throwOnError: true, trust: false, wrap: block ? 'none' : 'tex' }); made = box.firstElementChild; } catch (e) { made = null; }
      if (drawn.size > 400) drawn.delete(drawn.keys().next().value);
      drawn.set(key, made);
    }
    // One that cannot be read shows how it was written: that is what its reader can still use.
    el.dataset.uiState = made ? 'done' : 'broken';
    el.replaceChildren(made ? made.cloneNode(true) : node('code', { dir: 'ltr', text: el.dataset.raw || tex }));
    if (made) soon(el);
  }

  /* element(tex, block, { meanwhile, raw }): a formula as an element, for a text that is being put together. `meanwhile` is shown until
     Temml is there; `raw` is how it was written, with its dollars; `undrawn`: left for init(), for HTML that goes elsewhere first. */
  function element(tex, block, more = {}) {
    const el = node(block ? 'div' : 'span', { class: 'ui-maths', 'data-tex': tex, 'data-raw': more.raw, 'data-block': !!block, 'data-ui-state': more.undrawn ? 'kept' : 'waiting' }, more.meanwhile || node('code', { dir: 'ltr', text: more.raw || tex }));
    if (more.undrawn) return el;
    if (global.temml) { load(); draw(el); } else { waiting.add(el); load(); }
    return el;
  }

  /* Chromium leaves a gap behind a root in some fonts, STIX among them. It is measured once, and taken back where there is one. */
  function roots() {
    const ns = 'http://www.w3.org/1998/Math/MathML', el = (name, ...in2) => { const n = doc.createElementNS(ns, name); n.append(...in2); return n; };
    const a = el('mi', 'a'), root = el('msqrt', a), box = node('span', { class: 'ui-maths ui-maths-copy', 'aria-hidden': 'true' }, el('math', root)); doc.body.append(box);
    root.style.marginInlineEnd = '0'; const gap = (root.getBoundingClientRect().right - a.getBoundingClientRect().right) / parseFloat(global.getComputedStyle(root).fontSize); box.remove();
    if (gap > .1) doc.documentElement.style.setProperty('--ui-maths-root', (.03 - gap).toFixed(3) + 'em'); else doc.documentElement.style.removeProperty('--ui-maths-root');
  }

  /* ---- Too wide for its place ----
     One in a line breaks behind its signs; where that is not enough, and on a line of its own, it scrolls by itself, by keyboard too. */
  const late = new Set(); let frame = 0;
  const wide = (el) => {
    const m = el.firstElementChild; if (!el.isConnected || !m) return;
    el.removeAttribute('data-ui-wide');
    let place = el; while (place !== doc.body && global.getComputedStyle(place).display === 'inline') place = place.parentElement;
    const s = global.getComputedStyle(place), room = place.clientWidth - (place === el ? 0 : parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)), over = room > 0 && m.getBoundingClientRect().width > room + 1;
    if (sizes) sizes.observe(place === el ? el.parentElement : place); const breaks = over && !el.hasAttribute('data-block') && [...m.children].every((n) => n.getBoundingClientRect().width <= room);
    if (over) el.dataset.uiWide = breaks ? 'breaks' : 'scrolls'; if (over && !breaks) el.tabIndex = 0; else el.removeAttribute('tabindex');
  };
  const soon = (el) => { late.add(el); if (!frame) frame = global.requestAnimationFrame(() => { frame = 0; late.forEach(wide); late.clear(); }); };
  const again = (root) => root.querySelectorAll('.ui-maths[data-ui-state="done"]').forEach(soon);
  const sizes = global.ResizeObserver ? new global.ResizeObserver((seen) => seen.forEach((x) => again(x.target))) : null;
  if (doc.fonts && doc.fonts.addEventListener) doc.fonts.addEventListener('loadingdone', () => { if (global.temml && loading) { roots(); again(doc); } });

  /* ---- Copying gives the TeX: a formula alone as it is, one within a text with its dollars ---- */
  function written(range) {
    const r = range.cloneRange(), at = (n) => { const e = n.nodeType === 1 ? n : n.parentElement; return e && e.closest('.ui-maths'); }, a = at(r.startContainer), b = at(r.endContainer);
    if (a && a === b) return { alone: a };
    if (a) r.setStartBefore(a); if (b) r.setEndAfter(b);
    const part = r.cloneContents(); return part.querySelector('.ui-maths') ? { part } : null;
  }
  doc.addEventListener('copy', (e) => {
    const sel = global.getSelection(); if (e.defaultPrevented || !e.clipboardData || !sel || sel.isCollapsed || !sel.rangeCount) return;
    const got = written(sel.getRangeAt(0)); if (!got) return;
    if (got.alone) { e.preventDefault(); e.clipboardData.setData('text/plain', got.alone.dataset.tex); return; }
    const box = node('div', { class: 'ui-maths-copy', 'aria-hidden': 'true' }, got.part); e.clipboardData.setData('text/html', box.innerHTML);
    box.querySelectorAll('.ui-maths').forEach((n) => n.replaceChildren(source(n)));
    doc.body.append(box); e.clipboardData.setData('text/plain', box.innerText.trim()); box.remove(); e.preventDefault();
  });

  /* maths(host, tex, { block }): one formula in host. Returns { node, tex, state, ready, destroy() }; tex can be set. */
  function maths(host, tex, options = {}) {
    let el = element(String(tex), !!options.block); host.replaceChildren(el);
    return {
      get node() { return el; }, get state() { return el.dataset.uiState; }, ready: load(),
      get tex() { return el.dataset.tex; }, set tex(v) { const next = element(String(v), !!options.block); el.replaceWith(next); el = next; },
      destroy() { el.remove(); }
    };
  }

  maths.element = element;
  maths.source = source;
  /* from: the address of the folder vendor/temml, where the script tag cannot say it. */
  Object.defineProperty(maths, 'from', { get: () => from, set: (v) => { from = new URL(String(v).replace(/\/?$/, '/'), doc.baseURI).href; } });
  UI.maths = maths;
  UI.wire('[data-ui-maths]', (el) => { const block = el.dataset.uiMaths === 'block'; const made = element(el.textContent.trim(), block); el.removeAttribute('data-ui-maths'); el.replaceChildren(made); });
  // HTML that markdown.html() made before Temml was there.
  UI.wire('.ui-maths[data-ui-state="waiting"]', (el) => { if (!waiting.has(el)) { if (global.temml) draw(el); else { waiting.add(el); load(); } } });
  UI.part('maths', /*@version*/'2.6.3', true);
})(window);
