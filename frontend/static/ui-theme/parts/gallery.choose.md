# gallery: choosing, sorting, buttons

Part of [gallery](gallery.md).

```js
const gallery = UIComponents.gallery(host, {
  items, select: true,
  actions: [
    { label: 'Send', icon: 'send', run: (items) => send(items) },
    { label: 'Delete', icon: 'trash', danger: true, key: 'Delete', run: async (items) => { await remove(items); gallery.remove(items.map((x) => x.id)); } }
  ]
});
```

**How people choose:** the tick on a tile, Ctrl (Command) and a click, Shift and a click for all between, a drag over several with the mouse, on a phone a long press and then the finger over more of them. At the edge the page scrolls on. Then a press on a tile chooses instead of opening, until Escape, the ✕ of the bar, or Back on a phone. Keys: Space, Shift with the arrows, Ctrl+A. In groups a heading chooses its day.

| Option | Meaning |
|---|---|
| `select` | switches it on |
| `actions` | the buttons of the bar: `{ label, icon, danger, disabled, key, keep, run(items, gallery, chosen) }`, or a function of the chosen items that gives them. A promise from `run` keeps the button busy. Afterwards choosing ends, unless `keep` is set or `run` gives false |
| `onSelect(items, chosen)` | after each change; the event `ui-gallery-select` bubbles with `detail.ids` |
| `tools(item)` | small buttons under each picture: `{ label, icon, danger, disabled, run(item, gallery) }`, or `href` and `download` for a link |
| `sort` | tiles are dragged to another place (needs the part [lists](lists.md)): mouse, a finger after a short rest, Alt and the arrows. All chosen ones move together |
| `onOrder({ ids, index, order })` | after a drop; `order` is every id |

**"All" with a `source`** means everything the server has, also what was never loaded. `items` are the loaded ones; `chosen` says the rest: `{ all: true, except: ['7'] }`, or `{ all: false, ids: ['1', '2'] }`. Send that to the server. `gallery.chosen` gives it at any time.

**Two chosen, both pictures or both videos:** with the part [compare](compare.md) the bar has Compare; `compare: false` leaves it out.

`gallery.selecting = true` starts choosing from a button of yours, `gallery.selected` gives the items and takes ids.

With `sort`, a drag moves tiles, so choosing by dragging starts at a tick or between the tiles; on a phone the ticks are always there. With groups a tile is moved within its group.

**A picture that is still being made:** give it an item at once, `{ id, state: 'busy', note: 'Making the picture' }`, and `gallery.update(id, { state: undefined, src, thumb, width, height })` when it is there; `state: 'failed'` when it is not. Its `tools` can offer Try again.
