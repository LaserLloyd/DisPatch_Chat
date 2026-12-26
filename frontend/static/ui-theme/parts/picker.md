# picker

A bar of characters, voices, models or accounts to choose from: faces with a name and a state, one tap to change. Files: `ui-picker.js`, `ui-picker.css`. Needs: core, `ui-layers.js`, `ui-menus.js`, `ui-lists.js`.

```js
const bar = UIComponents.picker(document.querySelector('#cast'), {
  label: 'Characters', name: 'cast', value: 'mara',
  items: [{ id: 'mara', name: 'Mara', image: '/faces/mara.webp', status: 'live', badge: 2 }, { id: 'odo', name: 'Odo' }],
  order: true, add: addCharacter,
  menu: (item) => [{ label: 'Edit', icon: 'pencil', run: () => edit(item) }],
  onPick: (item) => open(item.id), onOrder: (ids) => save(ids)
});
bar.update('odo', { status: 'busy', badge: 1 });
```

| In an item | Meaning |
|---|---|
| `id` `name` | required |
| `image` or `emoji` | the face; without one, its letters on a tint that stays the same |
| `status` | `live` `idle` `success` `warning` `danger` `info`; `statusText` is what is spoken |
| `badge` | a number or a short word |
| `group` `note` | for the search box |
| `disabled` | shown, not to be chosen |

| Option | Meaning | Default |
|---|---|---|
| `items` `value` `label` | what to choose from, the one chosen, what the bar is called | |
| `size` | `sm` `md` `lg` | `md` |
| `order` | `true`: people drag to reorder; `'keep'`: remembered too, under `name` | off |
| `search` | a button that opens a search over all: `true`, `false`, or `'auto'` from 8 on | `'auto'` |
| `add` `addLabel` | a function for a + at the end | none |
| `menu(item)` | items for a right click or long press | none |
| `recent` | how many of the ones used last stand first in the search | 6 |

**Event:** `ui-pick` on the bar, `detail.id` and `detail.item`.

Returns `{ value, items, update(id, change), next(step), search(), destroy() }`; `value` and `items` can be set. `UIComponents.picker.face(item)` gives only the face, for a header or a message.

**Built in, do not write again:** arrow keys, Home and End, the chosen one kept in view, sideways scrolling, faces that do not load, letters and tints, reordering by keyboard.

**Do not** use it for two or three choices (a segmented control does that) or for pages (tabs or the nav rail).
