// The bar of bots (#bot-list): ThemeForge's picker (ui-theme/parts/picker.md) with DisPatch's own
// faces, dots and tile look. main.js decides which bots are in it and in what order; the kit draws
// them, keeps scroll and focus, marks the chosen one and moves them by drag, touch or Alt+arrows.

const MAKE = 'make-a-bot tile';   // no bot id has a space
const NONE = 'nothing chosen';

/** The whole roster after a drag: the bots that moved take each other's places, every other bot
 *  (hidden, parked in Tools, the household's) keeps its own. `ids`: the bar's new order. */
export function reorderRoster(bots, ids) {
  const byId = new Map(bots.map((b) => [String(b.id), b]));
  const moved = ids.map(String).filter((id) => byId.has(id));
  const places = new Set(moved);
  let n = 0;
  return bots.map((b) => (places.has(String(b.id)) ? byId.get(moved[n++]) : b));
}

/** createBotRail(host, { UI, face, dot, hue, makeIcon, onPick, onMake, onOrder, onIdle })
 *    face(bot) / makeIcon()  a new element each time
 *    dot(cls)                the state mark
 *    hue(bot)                the name's tint in the names-only look
 *    onOrder(ids)            the new order of the bots that may move
 *    onIdle()                a drag ended while the bar was asked to change: draw again */
export function createBotRail(host, d) {
  const win = host.ownerDocument.defaultView;
  let bar = null, row = null, seen = new Map(), stale = false, last = null;

  const held = () => !!(row && row.querySelector('[data-ui-held]'));
  // After the kit's own end of the drag, which may save an order first.
  const released = () => { if (stale) win.setTimeout(() => { if (stale && !held()) { stale = false; d.onIdle(); } }, 0); };

  function open(o) {
    bar = d.UI().picker(host, {
      label: o.label, items: [], tab: 'each', search: false, groups: true, order: true, orientation: o.orientation,
      face: (item) => (item.id === MAKE ? d.makeIcon() : d.face(item.bot)),
      dot: (item) => (item.id === MAKE ? null : d.dot(item.state)),
      onPick: (item) => {
        if (item.id !== MAKE) { d.onPick(item.id); return; }
        choose(last.value);        // the tile opens a page; it is never the chosen one
        dress();
        d.onMake();
      },
      onOrder: (ids) => d.onOrder(ids.filter((id) => seen.has(id) && !seen.get(id).fixed)),
    });
    row = host.querySelector('.ui-picker__row');
    win.addEventListener('pointerup', released);
    win.addEventListener('pointercancel', released);
  }

  /** Mark `id`, or nothing: a value that is not in the bar is ignored by the kit, so an item that
   *  is there for one moment takes the mark away. */
  function choose(id) {
    const want = id !== null && bar.items.some((i) => i.id === id) ? id : NONE;
    if (bar.value === want) return;
    if (want === NONE) {
      const items = bar.items;
      bar.items = [...items, { id: NONE, name: '', bot: {}, state: '' }];
      bar.value = NONE;
      bar.items = items;
    } else bar.value = want;
  }

  /** What an item cannot say for itself: its spoken name, the tint of its name, a real heading. */
  function dress() {
    for (const h of row.querySelectorAll('.ui-picker__group')) { h.setAttribute('role', 'heading'); h.setAttribute('aria-level', '3'); }
    for (const item of bar.items) {
      const el = [...row.children].find((n) => n.dataset.id === item.id);
      if (!el) continue;
      el.setAttribute('aria-label', item.label || item.name);
      if (item.id === MAKE) { el.removeAttribute('aria-pressed'); continue; }
      const name = el.querySelector('.ui-picker__name');
      name.classList.add('bot-name-label');
      name.style.setProperty('--name-hue', d.hue(item.bot));
    }
  }

  /** The same object for a bot that looks the same, so the kit leaves its button alone. A picture
   *  that did not load is tried again. */
  function itemFor(entry, look) {
    const { bot, group, state, movable } = entry;
    const key = JSON.stringify([bot.name, bot.avatar_url, bot.color, group, state, movable, look]);
    const was = seen.get(bot.id);
    if (was && was.key === key && !(bot.avatar_url && !look && row.querySelector(`[data-id="${win.CSS.escape(bot.id)}"] .letter-avatar`))) return was;
    return { key, id: bot.id, name: bot.name, group, className: 'bot-btn', fixed: !movable, bot, state };
  }

  /** draw({ label, orientation, value, entries: [{ bot, group, state, movable }], noImages,
   *         make: null | { group, name, label, at }, hint: '' }) */
  function draw(o) {
    last = o;
    if (!d.UI()?.picker) return;      // the part did not load: the rest of the app still starts
    if (!bar) open(o);
    if (held()) { stale = true; return; }
    const items = o.entries.map((e) => itemFor(e, !!o.noImages));
    seen = new Map(items.map((i) => [i.id, i]));
    if (o.make) items.splice(o.make.at, 0, { id: MAKE, name: o.make.name, label: o.make.label, group: o.make.group, className: 'bot-make-btn', fixed: true });
    bar.items = items;
    if (bar.orientation !== o.orientation) bar.orientation = o.orientation;
    choose(o.value);
    dress();
    row.querySelector('.rail-first-hint')?.remove();
    if (o.hint) {
      const p = host.ownerDocument.createElement('p');
      p.className = 'rail-first-hint';
      p.textContent = o.hint;
      row.append(p);
    }
  }

  /** A lock: the copy under the pointer lies over the page, so a drag in progress ends here. */
  function dropDrag() {
    if (!held()) return;
    stale = false;
    win.removeEventListener('pointerup', released);
    win.removeEventListener('pointercancel', released);
    bar.destroy();
    bar = null; row = null; seen = new Map();
    draw(last);
  }

  return { draw, dropDrag };
}
