/* GENERATED part ui-picker.js: ThemeForge 2.3.0, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: b9a88cffcef59688 */
/* ui-picker.js: the bar to pick a character, a voice, a model or an account with
   (optional part of ThemeForge; needs ui-components.js, ui-layers.js, ui-menus.js and
   ui-lists.js). Directions: docs/parts/picker.md

     const bar = UIComponents.picker(host, { items: [{ id: 'ada', name: 'Ada', image: '/ada.webp', status: 'live' }], value: 'ada', onPick: open });
*/
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.pick || !UI.sortable) { global.console.error('ui-picker.js needs ui-components.js, ui-layers.js, ui-menus.js and ui-lists.js of the same release before it'); return; }
  if (UI.picker) return;
  const doc = global.document;
  const { node, t } = UI;
  const pickers = new WeakMap();
  const TONES = 6;

  // The same name always gets the same tone.
  const tone = (text) => [...String(text)].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7) % TONES;
  function letters(name) {
    const words = String(name).trim().split(/\s+/).filter(Boolean);
    const first = (w) => { try { return [...new Intl.Segmenter().segment(w)][0].segment; } catch (e) { return [...w][0]; } };
    return words.length ? (first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : '')).toLocaleUpperCase() : '?';
  }

  // The face of one item: picture, emoji, or the letters of its name on a tone of its own.
  function face(item, className) {
    const tile = () => node('span', { class: className + ' ui-face', 'data-ui-tone': String(tone(item.id || item.name)), 'aria-hidden': 'true', text: item.emoji || letters(item.name) });
    if (!item.image || !UI.safeUrl(item.image)) return tile();
    const img = node('img', { class: className, src: item.image, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
    img.addEventListener('error', () => img.replaceWith(tile()), { once: true });
    return img;
  }

  /* picker(host, { items, value, label, size, order, search, add, menu, recent, name, onPick, onOrder })
     item: { id, name, image, emoji, status, statusText, badge, group, note, disabled } */
  function picker(host, options = {}) {
    if (pickers.has(host)) return pickers.get(host);
    const o = Object.assign({ items: [], search: 'auto', recent: 6 }, options);
    let items = o.items.slice(), value = o.value === undefined ? null : o.value, sorter = null;
    const store = o.name ? UI.keep('ui-picker:' + o.name) : null;
    const memory = Object.assign({ recent: [], order: [] }, store && store.get());
    if (o.order === 'keep') { const place = (i) => { const n = memory.order.indexOf(String(i.id)); return n < 0 ? 1e6 : n; }; items = items.map((i, n) => [i, n]).sort((a, b) => place(a[0]) - place(b[0]) || a[1] - b[1]).map((x) => x[0]); }
    const row = node('div', { class: 'ui-picker__row', role: 'group', 'data-ui-roving': true });
    const more = node('button', { class: 'ui-btn ui-btn--ghost ui-btn--icon ui-picker__more', type: 'button', 'aria-haspopup': 'dialog', on: { click: () => search() } }, UI.icon('search'));
    const plus = o.add ? node('button', { class: 'ui-btn ui-btn--ghost ui-btn--icon ui-picker__add', type: 'button', on: { click: (e) => o.add(e) } }, UI.icon('plus')) : null;
    host.classList.add('ui-picker');
    if (o.size) host.setAttribute('data-ui-size', o.size);
    host.replaceChildren(row, more, ...(plus ? [plus] : []));
    const words = () => {
      row.setAttribute('aria-label', o.label || t('pickerLabel', host));
      more.setAttribute('aria-label', t('pickerSearch', host)); more.title = t('pickerSearch', host);
      if (plus) { plus.setAttribute('aria-label', o.addLabel || t('pickerAdd', host)); plus.title = plus.getAttribute('aria-label'); }
    };
    const nodes = new Map();
    function draw() {
      const focus = row.contains(doc.activeElement) ? doc.activeElement.dataset.id : null;
      const live = new Set(items.map((i) => String(i.id)));
      nodes.forEach((n, id) => { if (!live.has(id)) { n.el.remove(); nodes.delete(id); } });
      items.forEach((item, i) => {
        const id = String(item.id), look = JSON.stringify([item.name, item.image, item.emoji, item.status, item.statusText, item.badge, item.disabled]);
        let n = nodes.get(id);
        if (!n || n.look !== look) {
          const el = node('button', { class: 'ui-picker__item', type: 'button', 'data-id': id, 'data-name': item.name, 'aria-disabled': item.disabled ? 'true' : null, title: item.note || item.name },
            node('span', { class: 'ui-picker__pic' }, face(item, 'ui-picker__face'), item.status && node('i', { class: 'ui-dot ui-dot--' + item.status + ' ui-picker__dot', 'aria-hidden': 'true' }), item.badge && node('span', { class: 'ui-picker__badge', text: String(item.badge) })),
            node('span', { class: 'ui-picker__name', text: item.name }),
            item.statusText && node('span', { class: 'ui-visually-hidden', text: item.statusText }));
          el.addEventListener('click', () => { const now = items.find((x) => String(x.id) === id); if (now && !now.disabled) choose(now.id, true); });
          if (n) n.el.replaceWith(el);
          n = { el, look }; nodes.set(id, n);
        }
        n.el.setAttribute('aria-pressed', String(String(value) === id));
        if (row.children[i] !== n.el) row.insertBefore(n.el, row.children[i] || null);
      });
      more.hidden = o.search === false || (o.search === 'auto' && items.length < 8);
      if (focus && nodes.has(focus)) nodes.get(focus).el.focus({ preventScroll: true });
      // One stop for Tab, on what is picked; core moves it with the arrows.
      const tab = nodes.get(String(value)) || nodes.get(String(items[0] && items[0].id));
      if (!row.contains(doc.activeElement)) nodes.forEach((n) => { n.el.tabIndex = n === tab ? 0 : -1; });
    }
    function reveal(smooth) {
      const n = nodes.get(String(value));
      if (!n || !row.clientWidth) return;
      const r = n.el.getBoundingClientRect(), box = row.getBoundingClientRect();
      if (r.left < box.left + 24 || r.right > box.right - 24) row.scrollBy({ left: (r.left + r.right) / 2 - (box.left + box.right) / 2, behavior: smooth && !UI.reducedMotion() ? 'smooth' : 'auto' });
    }
    function choose(id, byHand) {
      const item = items.find((i) => String(i.id) === String(id));
      if (!item) return;
      const before = value;
      value = item.id;
      memory.recent = [String(id)].concat(memory.recent.filter((x) => x !== String(id))).slice(0, 20);
      if (store) store.set(memory);
      draw(); reveal(true);
      if (byHand && o.onPick) o.onPick(item, before);
      if (byHand) host.dispatchEvent(new CustomEvent('ui-pick', { bubbles: true, detail: { id: item.id, item } }));
    }
    // Everything there is, to search: what was used last first, then the groups.
    async function search() {
      const recent = memory.recent.map((id) => items.find((i) => String(i.id) === id)).filter((i) => i && String(i.id) !== String(value)).slice(0, o.recent);
      const line = (i, group) => ({ id: i.id, value: i.id, label: i.name, hint: i.note || i.statusText || '', group, picture: () => face(i, 'ui-picker__small'), disabled: i.disabled });
      const list = (recent.length && items.length > 8 ? recent.map((i) => line(i, t('recent', host))) : []).concat(items.map((i) => line(i, i.group || '')));
      const got = await UI.pick({ label: o.label || t('pickerLabel', host), placeholder: t('pickerSearch', host), items: list, value });
      if (got) choose(got.value, true);
    }
    if (o.order) {
      sorter = UI.sortable(row, { items: '.ui-picker__item', id: (el) => el.dataset.id, name: (el) => el.dataset.name, onChange: (e) => {
        items = e.order.map((id) => items.find((i) => String(i.id) === id)).filter(Boolean);
        memory.order = e.order;
        if (store) store.set(memory);
        if (o.onOrder) o.onOrder(items.map((i) => i.id));
      } });
    }
    let stopMenu = null;
    if (o.menu) stopMenu = UI.contextMenu(row, (e, target) => { const el = target.closest('.ui-picker__item'), item = el && items.find((i) => String(i.id) === el.dataset.id); return item ? o.menu(item) : null; });
    // A wheel that only goes up and down still moves the row.
    const wheel = (e) => { if (e.deltaX || e.ctrlKey || row.scrollWidth <= row.clientWidth) return; const was = row.scrollLeft; row.scrollLeft += (e.deltaMode ? e.deltaY * 24 : e.deltaY) * (global.getComputedStyle(row).direction === 'rtl' ? -1 : 1); if (row.scrollLeft !== was) e.preventDefault(); };
    row.addEventListener('wheel', wheel, { passive: false });
    doc.addEventListener('ui-strings', words);
    words(); draw();
    global.requestAnimationFrame(() => reveal(false));
    const me = {
      get value() { return value; }, set value(id) { choose(id, false); },
      get items() { return items.slice(); }, set items(list) { items = list.slice(); draw(); },
      update(id, change) { items = items.map((i) => (String(i.id) === String(id) ? Object.assign({}, i, change) : i)); draw(); },
      next(by = 1) { const usable = items.filter((i) => !i.disabled); if (!usable.length) return; const n = usable.findIndex((i) => String(i.id) === String(value)); choose(usable[(n + by + usable.length) % usable.length].id, true); },
      search,
      destroy() { if (sorter) sorter.destroy(); if (stopMenu) stopMenu(); row.removeEventListener('wheel', wheel); doc.removeEventListener('ui-strings', words); host.replaceChildren(); host.classList.remove('ui-picker'); pickers.delete(host); }
    };
    pickers.set(host, me);
    return me;
  }

  UI.picker = picker;
  UI.picker.face = face;
  UI.picker.sums = { letters, tone };
  UI.part('picker', /*@version*/'2.3.0', true);
})(window);
