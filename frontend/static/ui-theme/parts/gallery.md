# gallery

A grid of pictures, videos and other files: thousands of them, drawn as you scroll, opening in the viewer in the same order. Files: `ui-gallery.js`, `ui-gallery.css`. Needs: core, `ui-layers.js`, `ui-viewer.js`. With the part [pages](pages.md) a picture grows into the viewer and back into its place.
Try it: `specimen/media.html`. Choosing several, sorting, buttons on tiles: [gallery.choose.md](gallery.choose.md)

**From links.** Without the script they are plain links.

```html
<div data-ui-gallery="rows" data-captions="over">
  <a href="full/1.jpg"><img src="small/1.jpg" alt="Harbour at dusk" width="400" height="300"></a>
</div>
```

**From script:**

```js
const gallery = UIComponents.gallery(host, {
  items: [{ id: 7, src: 'full/1.jpg', thumb: 'small/1.jpg', width: 1920, height: 1080, alt: 'Harbour at dusk', name: 'harbour.jpg' }],
  layout: 'rows'
});
UIComponents.gallery(host, { source: async ({ offset, limit, signal }) => (await fetch(`/api/pictures?from=${offset}&n=${limit}`, { signal })).json() });
```

`source` is asked for the next page near the end and gives a list, or `{ items, total, next }`; `next` comes back as `cursor`, `next: null` is the end. `items` may also be a promise, or a function that Try again and `reload()` ask once more.

**An item** is an item of the [viewer](viewer.md) (`src`, `thumb`, `type` or `mime`, `name`, `alt`, `details`, `text` …) and may have:

| Field | Meaning |
|---|---|
| `id` | what it is known by; else its `src` |
| `width` `height` | of the picture itself. Give them: without them the tiles move once while pictures load |
| `color` `blur` | shown until the small picture is there: a colour, or the address of a tiny picture, drawn blurred |
| `caption` `meta` | the words, and a small second line; without `caption` the name |
| `date` | for groups |
| `seconds` | the length of a video or sound |
| `badges` | texts or `{ text, icon, label, kind }`, `kind`: `accent`, `success`, `warning`, `danger` |
| `state` `note` | `busy` or `failed`: a tile with a line in place of the picture, for one that is still being made |
| `face(item)` | your own drawing in place of the picture |

| Option | Meaning | Default |
|---|---|---|
| `layout` | `square` even tiles; `rows` whole pictures in rows filled to the edge; `columns` whole pictures in columns; `strip` one row that goes on sideways, for a message or a detail page | `square` |
| `size` `gap` | about how wide a tile is (for `rows` and `strip` how high), and the space between, in px | 180 (120) 8 |
| `shape` `fit` | of even tiles: width for a height of 1; `contain` shows the whole picture in it | 1 `cover` |
| `captions` `caption(item)` | `below` or `over` the picture; words of your own: a text, two lines, or a node | none |
| `group` | `day`, `month`, or a function that gives the heading; headings stay in sight | none |
| `play: 'hover'` | the mouse resting on a video plays it without sound | off |
| `name` | layout and size are remembered under it, for each person | none |
| `viewer` | options for the viewer, such as `actions` and `onAction` | |
| `onOpen(item, event)` | return false and nothing opens | |
| `empty` | a text, a node, or what `UIComponents.empty` takes | "Nothing here yet" |

Returns `items` (set it to show others; what is chosen and scrolled to stays), `add(items, 'start' or 'end')`, `update(id, { … })`, `remove(ids)`, `layout`, `size`, `total`, `open(id)`, `show(id, focus)`, `itemAt(node)`, `tileOf(id)`, `reload()`, `loading()`, `fail(why)`, `node`, `destroy()`. `UIComponents.gallery.of(host)` finds one.

A header that stays at the top of the page: `--ui-gallery-top: 56px` on the gallery or above it, and the headings stop under it. `--ui-gallery-ground` is the colour behind them, `--ui-gallery-lines` how many lines a caption has.

**Built in, do not write again:** only tiles near the window are in the page and only their pictures load; a picture scrolled past is not loaded; what you look at stays in place when pictures arrive above it; a video without a small picture shows its first moment; files have a sign, their name, kind and size; broken pictures say so; tiles glide to their new place; two fingers change the size of the tiles (`pinch: false` for not; the event `ui-gallery-size` tells); one stop for Tab, then arrows, Home, End, Page up and down, Enter; right to left; less motion.

**Do not** give the full picture as `thumb` when there are many: the device has to draw each one small.
