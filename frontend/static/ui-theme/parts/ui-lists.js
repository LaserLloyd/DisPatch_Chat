/* GENERATED part ui-lists.js: ThemeForge 2.3.0, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 893751f3b9ef1e35 */
/* ui-lists.js: lists people put in order by hand, and tables that sort and filter
   (optional part of ThemeForge; needs ui-components.js and ui-layers.js).
   Directions: docs/parts/lists.md

     UIComponents.sortable(list, { onChange: (e) => save(e.order) });
     <table class="ui-table" data-ui-table> … <th data-sort="number">Size</th> … </table>
*/
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node || !UI.drag) { global.console.error('ui-lists.js needs ui-components.js and ui-layers.js of the same release before it'); return; }
  if (UI.sortable) return;
  const doc = global.document;
  const { node, t } = UI;

  /* ---- Lists in order ---------------------------------------------------------- */

  const lists = new WeakMap(), all = new Set();
  const isRtl = (el) => global.getComputedStyle(el).direction === 'rtl';

  // Where among `boxes` a pointer at (x, y) points: the place before box n. Works for a column, a
  // row and a grid that wraps.
  function slot(boxes, x, y, rtl) {
    let best = boxes.length, least = Infinity;
    const lined = boxes.length > 1 && boxes.every((b) => Math.abs(b.left - boxes[0].left) < 4);
    boxes.forEach((b, i) => {
      const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      // Another row of a grid counts for more than another column.
      const d = Math.hypot(Math.max(0, Math.abs(x - cx) - b.width / 2), 3 * Math.max(0, Math.abs(y - cy) - b.height / 2)) + Math.hypot(x - cx, y - cy) / 1000;
      if (d < least) { least = d; const after = lined ? y > cy : rtl ? x < cx : x > cx; best = i + (after ? 1 : 0); }
    });
    return best;
  }

  /* sortable(list, { items, handle, group, id, name, filter, onChange }): drag with a mouse at
     once, with a finger from the handle or after a short rest; Alt and the arrows move the item
     that has the focus, and a handle moves with the arrows alone. */
  function sortable(list, options = {}) {
    if (lists.has(list)) return lists.get(list);
    const o = Object.assign({ items: ':scope > *', handle: '', group: '' }, options);
    const items = () => [...list.querySelectorAll(o.items)].filter((n) => !n.hasAttribute('data-ui-marker') && !n.hidden);
    const id = (el) => (o.id ? o.id(el) : el.dataset.id || el.id || el.textContent.trim());
    const name = (el) => (o.name ? o.name(el) : el.dataset.name || el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 80);
    const itemOf = (n) => { const own = items(); while (n && n !== list) { if (own.includes(n)) return n; n = n.parentElement; } return null; };
    const marker = node('div', { class: 'ui-sort__marker', 'data-ui-marker': true, 'aria-hidden': 'true' });
    let held = null, ghost = null, over = null, at = 0, pageX = 0, pageY = 0, frame = 0, rest = 0, ripe = false, box = null;
    const others = () => [...all].filter((l) => l.group && l.group === o.group && l.list.isConnected);

    function tell(el, from, fromIndex, to) {
      const target = lists.get(to);
      const info = { item: el, id: id(el), from, to, oldIndex: fromIndex, index: target.items().indexOf(el), order: target.order() };
      if (from !== to && lists.get(from).options.onChange) lists.get(from).options.onChange(Object.assign({}, info, { order: lists.get(from).order() }));
      if (target.options.onChange) target.options.onChange(info);
      to.dispatchEvent(new CustomEvent('ui-sort', { bubbles: true, detail: info }));
    }
    function put(el, to, index) {
      const from = el.parentNode === to ? to : list, was = lists.get(from).items().indexOf(el);
      const rest2 = lists.get(to).items().filter((n) => n !== el);
      if (from === to && was === index) return false;
      if (rest2[index]) rest2[index].before(el); else if (rest2.length) rest2[rest2.length - 1].after(el); else to.append(el);
      tell(el, from, was, to);
      return true;
    }

    const show = () => {
      frame = 0;
      if (!held) return;
      ghost.style.translate = pageX + 'px ' + pageY + 'px';
      // Near an edge, whatever scrolls there goes on by itself.
      for (let n = over ? over.list : list; n && n !== doc.documentElement; n = n.parentElement) {
        const s = global.getComputedStyle(n), r = n.getBoundingClientRect();
        if (/auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) { const by = pageY < r.top + 48 ? -12 : pageY > r.bottom - 48 ? 12 : 0; if (by) { n.scrollTop += by; again(); } break; }
        if (/auto|scroll/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) { const by = pageX < r.left + 48 ? -12 : pageX > r.right - 48 ? 12 : 0; if (by) { n.scrollLeft += by; again(); } break; }
      }
      const h = global.innerHeight, by = pageY < 48 ? -12 : pageY > h - 48 ? 12 : 0;
      if (by) { global.scrollBy(0, by); again(); }
      over = [self].concat(others()).find((l) => { const r = l.list.getBoundingClientRect(); return pageX >= r.left - 24 && pageX <= r.right + 24 && pageY >= r.top - 24 && pageY <= r.bottom + 24; }) || null;
      if (!over || (o.filter && !o.filter(held, over.list))) { over = null; marker.remove(); return; }
      const rows = over.items().filter((n) => n !== held), boxes = rows.map((n) => n.getBoundingClientRect());
      at = slot(boxes, pageX, pageY, isRtl(over.list));
      const near = boxes[Math.min(at, boxes.length - 1)], area = over.list.getBoundingClientRect();
      const across = boxes.length > 1 && !boxes.every((b) => Math.abs(b.left - boxes[0].left) < 4);
      const last = at >= boxes.length, rtl = isRtl(over.list);
      const st = marker.style;
      if (marker.parentNode !== doc.body) (held.closest('dialog[open]') || doc.body).append(marker);
      if (!near) { st.left = area.left + 'px'; st.top = area.top + 4 + 'px'; st.width = area.width + 'px'; st.height = '3px'; }
      else if (across) { st.left = (last !== rtl ? near.right : near.left) - 1 + 'px'; st.top = near.top + 'px'; st.width = '3px'; st.height = near.height + 'px'; }
      else { st.left = near.left + 'px'; st.top = (last ? near.bottom : near.top) - 2 + 'px'; st.width = near.width + 'px'; st.height = '3px'; }
    };
    const again = () => { if (!frame) frame = global.requestAnimationFrame(show); };
    const drop = (go) => {
      global.cancelAnimationFrame(frame); frame = 0;
      const el = held, to = over;
      held = null; over = null;
      if (ghost) ghost.remove();
      ghost = null; marker.remove();
      if (el) el.removeAttribute('data-ui-held');
      if (go && el && to) put(el, to.list, at);
    };
    let from = null;
    const stop = UI.drag(list, {
      slop: 5,
      filter: (e) => {
        const el = itemOf(e.target);
        if (!el || e.target.closest('input, textarea, select, [contenteditable]')) return false;
        const grip = o.handle && e.target.closest(o.handle);
        if (o.handle && !grip) return false;
        from = el;
        if (e.pointerType === 'touch' && !grip) {
          // Without a handle a finger rests first, so that a swipe still scrolls the list.
          ripe = false; global.clearTimeout(rest);
          rest = global.setTimeout(() => { ripe = true; el.setAttribute('data-ui-held', ''); }, 250);
        } else ripe = true;
        return true;
      },
      start: (d) => {
        global.clearTimeout(rest);
        if (!ripe) { from.removeAttribute('data-ui-held'); return false; }
        held = from; box = held.getBoundingClientRect();
        ghost = held.cloneNode(true);
        ghost.removeAttribute('id'); ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        ghost.classList.add('ui-sort__ghost'); ghost.setAttribute('aria-hidden', 'true'); ghost.inert = true;
        ghost.style.width = box.width + 'px'; ghost.style.height = box.height + 'px';
        ghost.style.left = box.left - (d.x - d.dx) + 'px'; ghost.style.top = box.top - (d.y - d.dy) + 'px';
        (held.closest('dialog[open]') || doc.body).append(ghost);
        held.setAttribute('data-ui-held', '');
        return true;
      },
      move: (d) => { pageX = d.x; pageY = d.y; again(); },
      end: (d) => { if (held) { global.cancelAnimationFrame(frame); show(); } drop(!d.cancelled); }
    });
    const lift = () => { global.clearTimeout(rest); if (!held && from) from.removeAttribute('data-ui-held'); };
    const block = (e) => { if (held || ripe && from && from.hasAttribute('data-ui-held')) e.preventDefault(); };
    const esc = (e) => { if (held && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); drop(false); } };
    const key = (e) => {
      const grip = o.handle && e.target.closest(o.handle), el = itemOf(e.target);
      if (!el || !(e.altKey || grip) || e.ctrlKey || e.metaKey) return;
      const now = items(), i = now.indexOf(el), rtl = isRtl(list);
      const by = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[e.key];
      let to = e.key === 'Home' ? 0 : e.key === 'End' ? now.length - 1 : by ? i + by : -1, where = list;
      if (to < 0 && !by && e.key !== 'Home') return;
      e.preventDefault(); e.stopPropagation();
      if (o.group && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && others().length > 1) {
        // Between lists, side to side goes to the next one.
        const row = others().map((l) => l.list).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        where = row[row.indexOf(list) + (e.key === 'ArrowLeft' ? -1 : 1)];
        if (!where) return;
        to = Math.min(i, lists.get(where).items().length);
      } else if (to < 0 || to >= now.length) return;
      const focus = doc.activeElement;
      if (o.filter && !o.filter(el, where)) return;
      put(el, where, to);
      if (el.contains(focus)) focus.focus();
      const l = lists.get(where).items();
      UI.announce(t('sortMoved', list, { name: name(el), n: l.indexOf(el) + 1, total: l.length }), list);
    };
    list.addEventListener('keydown', key);
    list.addEventListener('pointerup', lift); list.addEventListener('pointercancel', lift);
    list.addEventListener('touchmove', block, { passive: false });
    doc.addEventListener('keydown', esc, true);
    list.setAttribute('data-ui-sortable', o.handle ? 'handle' : '');
    const self = {
      list, group: o.group, options: o, items, order: () => items().map(id),
      move: (el, index) => { const it = el && el.nodeType ? el : items().find((x) => id(x) === String(el)); if (it) put(it, list, index); },
      destroy() { drop(false); stop(); lists.delete(list); all.delete(self); list.removeAttribute('data-ui-sortable'); list.removeEventListener('keydown', key); list.removeEventListener('pointerup', lift); list.removeEventListener('pointercancel', lift); list.removeEventListener('touchmove', block); doc.removeEventListener('keydown', esc, true); }
    };
    lists.set(list, self); all.add(self);
    return self;
  }

  /* ---- Tables that sort and filter ------------------------------------------------ */

  const tables = new WeakMap();
  const collator = () => { try { return new Intl.Collator(doc.documentElement.lang || undefined, { numeric: true, sensitivity: 'base' }); } catch (e) { return new Intl.Collator(undefined, { numeric: true }); } };
  const cellValue = (row, i, kind) => {
    const c = row.cells[i];
    if (!c) return '';
    const v = c.dataset.value === undefined ? c.textContent.trim() : c.dataset.value;
    if (kind === 'number') { const n = parseFloat(String(v).replace(/[^\d.eE+-]/g, '')); return Number.isNaN(n) ? null : n; }
    if (kind === 'date') { const d = Date.parse(v); return Number.isNaN(d) ? null : d; }
    return v || null;
  };
  // Empty cells stay at the end, whichever way the column runs.
  function compare(a, b, way, words) {
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    return (typeof a === 'number' ? a - b : words.compare(a, b)) * way;
  }

  /* table(el, { name, filter, count }): <th data-sort> is a column that sorts ("text", "number" or
     "date"; data-value on a cell gives what to sort by). filter is a search field. */
  function table(el, options = {}) {
    if (tables.has(el)) return tables.get(el);
    const store = options.name || el.dataset.uiTable ? UI.keep('ui-table:' + (options.name || el.dataset.uiTable)) : null;
    const saved = (store && store.get()) || {};
    const heads = [...el.tHead.rows[el.tHead.rows.length - 1].cells];
    const field = options.filter || (el.dataset.filter && doc.querySelector(el.dataset.filter));
    const hidden = new Set(saved.hidden || []);
    let sorted = null;
    const key = (i) => heads[i].dataset.key || heads[i].textContent.trim();
    const save = () => { if (store) store.set({ sort: sorted && { key: key(sorted.i), way: sorted.way }, hidden: [...hidden] }); };
    const bodies = () => [...el.tBodies];
    function sort(i, way) {
      sorted = { i, way: way || (sorted && sorted.i === i ? -sorted.way : heads[i].dataset.first === 'desc' ? -1 : 1) };
      apply();
      save();
      UI.announce(t(sorted.way > 0 ? 'sortedUp' : 'sortedDown', el, { name: key(i) }), el);
    }
    function apply() {
      heads.forEach((h, n) => {
        if (h.dataset.sort === undefined) return;
        const on = sorted && sorted.i === n;
        h.setAttribute('aria-sort', on ? (sorted.way > 0 ? 'ascending' : 'descending') : 'none');
        const old = h.querySelector('.ui-table__sort-icon'), icon = UI.icon(on ? (sorted.way > 0 ? 'arrow-up' : 'arrow-down') : 'arrow-up-down', { className: 'ui-table__sort-icon' });
        if (old) old.replaceWith(icon); else h.querySelector('.ui-table__sort').append(icon);
      });
      if (sorted) {
        const words = collator(), kind = heads[sorted.i].dataset.sort || 'text';
        bodies().forEach((b) => {
          const rows = [...b.rows].map((r, n) => ({ r, n, v: cellValue(r, sorted.i, kind) })).sort((x, y) => compare(x.v, y.v, sorted.way, words) || x.n - y.n);
          if (rows.some((x, n) => x.n !== n)) b.append(...rows.map((x) => x.r));
        });
      }
      const want = field ? field.value.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
      let shown = 0;
      bodies().forEach((b) => [...b.rows].forEach((r) => { const text = r.textContent.toLowerCase(), ok = want.every((w) => text.includes(w)); r.hidden = !ok; if (ok) shown++; }));
      [...el.rows].forEach((r) => [...r.cells].forEach((c, n) => { if (heads[n] && c.colSpan === 1) c.hidden = hidden.has(key(n)); }));
      el.dispatchEvent(new CustomEvent('ui-table', { bubbles: true, detail: { shown } }));
      return shown;
    }
    heads.forEach((h, i) => {
      if (h.dataset.sort === undefined) return;
      let b = h.querySelector('.ui-table__sort');
      if (!b) { b = node('button', { class: 'ui-table__sort', type: 'button' }); b.append(...h.childNodes); h.append(b); }
      b.addEventListener('click', () => sort(i));
      if (saved.sort && saved.sort.key === key(i)) sorted = { i, way: saved.sort.way < 0 ? -1 : 1 };
    });
    const typed = () => { const n = apply(); global.clearTimeout(typed.t); typed.t = global.setTimeout(() => UI.announce(t('tableFound', el, { count: n }), el), 600); };
    if (field) field.addEventListener('input', typed);
    const me = {
      sort: (name, way) => { const i = typeof name === 'number' ? name : heads.findIndex((_h, n) => key(n) === name); if (i >= 0) sort(i, way === 'desc' ? -1 : 1); },
      // After rows were added or changed.
      update: apply,
      show(name, on) { if (on) hidden.delete(name); else hidden.add(name); apply(); save(); },
      // For UIComponents.menu: which columns show.
      columns: () => heads.map((h, i) => ({ label: key(i), checked: !hidden.has(key(i)), stay: true, disabled: h.dataset.always !== undefined, run: (on) => me.show(key(i), on) })),
      destroy() { if (field) field.removeEventListener('input', typed); global.clearTimeout(typed.t); tables.delete(el); }
    };
    tables.set(el, me);
    apply();
    return me;
  }

  UI.sortable = sortable;
  UI.sortable.sums = { slot, compare };
  UI.table = table;
  UI.wire('[data-ui-sortable]', (el) => { if (!lists.has(el)) sortable(el, { handle: el.dataset.uiSortable === 'handle' ? '.ui-sort__handle' : '', group: el.dataset.group || '' }); });
  UI.wire('table[data-ui-table]', (el) => table(el));
  UI.part('lists', /*@version*/'2.3.0', true);
})(window);
