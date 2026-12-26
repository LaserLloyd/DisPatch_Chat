# lists

Lists people put in order by hand, and tables that sort and filter. Files: `ui-lists.js`, `ui-lists.css`. Needs: core, `ui-layers.js`.

```html
<ul data-ui-sortable> <li data-id="a">First</li> <li data-id="b">Second</li> </ul>

<table class="ui-table" data-ui-table="models">
  <thead><tr><th data-sort>Name</th><th data-sort="number">Size</th><th>Notes</th></tr></thead>
  ...
</table>
```

```js
UIComponents.sortable(list, { handle: '.grip', onChange: (e) => save(e.order) });
UIComponents.table(table, { filter: searchField });
```

| `sortable` option | Meaning | Default |
|---|---|---|
| `items` | selector of what can be moved | the children |
| `handle` | selector of a grip; without one the whole item is dragged | none |
| `group` | lists with the same group exchange items | none |
| `id(el)` | what stands for an item in `order` | `data-id` |
| `name(el)` | how it is spoken | its text |
| `filter(el, list)` | false: not into that list | |
| `onChange({ item, id, from, to, oldIndex, index, order })` | after a drop | |

`sortable()` returns `{ order, move(id or element, index), destroy() }`. `table()` returns `{ sort(column, way), update(), show(column, on), columns() }`; call `update()` after you add rows.

Without script: `data-ui-sortable="handle"` drags by `.ui-sort__handle`, `data-group` joins lists, and `data-filter="#field"` on a table names its search field.

A `th` with `data-sort` can be sorted: empty for words, `number`, `date`; `data-first="desc"` starts with the highest, `data-key` is its name in what is remembered, `data-always` keeps the column from being hidden. A cell's `data-value` is used in place of its text ("1.2 GB" with `data-value="1200000000"`).

**Events**, both bubble: `ui-sort`, `ui-table`.

**Built in, do not write again:** mouse, a finger after a short rest or at once on the handle, Alt and the arrows (the arrows alone on a handle), scrolling at the edge, grids and rows, Escape, spoken places, empty cells last, sort and hidden columns remembered under the table's name, right-to-left.

**Do not** save on every move: `onChange` comes once, after the drop.
