# compare

Two pictures, or two videos kept in step, held against each other. Files: `ui-compare.js`, `ui-compare.css`. Needs: core, `ui-layers.js`, `ui-viewer.js`.
Try it: `specimen/media.html`.

```html
<div data-ui-compare>
  <img src="before.jpg" alt="The harbour, as it came" data-label="Before">
  <img src="after.jpg" alt="The harbour, sharpened" data-label="After">
</div>
```

```js
const both = UIComponents.compare(host, { items: ['before.jpg', 'after.jpg'], mode: 'side' });
UIComponents.compare.open({ items: [{ src: 'a.mp4', label: 'Draft' }, { src: 'b.mp4', label: 'Final' }] });   // over the whole screen
```

| `mode` | What one sees |
|---|---|
| `slide` | the first up to a divider, the second after it |
| `side` | beside each other, or under each other where that shows them larger |
| `over` | the second over the first, more or less see-through |
| `flicker` | one after the other in the same place: small changes jump out |
| `difference` | black where both are the same, light where they differ |

| Option | Meaning | Default |
|---|---|---|
| `items` | two addresses, or `{ src, type or mime, label, alt, poster, width, height }` | the two in the page |
| `labels` | words for both where an item has no `label` | Before, After |
| `mode` `modes` | which first, and which are offered | `slide`, all |
| `at` `pace` | where the divider stands or how much shows through, 0 to 100; ms between two turns | 50, 700 |
| `along: 'y'` | the divider lies flat: the first above it, the second below | side to side |
| `wheel` | the wheel zooms at once. Without it the page scrolls until Ctrl is held or it is zoomed | off; on in `open` |
| `autoplay` `loop` | videos start by themselves, without sound; start again at the end | off (on in `open`), on |
| `tools: false` | no bar; set `mode`, `at`, `zoom` yourself | |
| `onMode(mode)` | another one was chosen | |

Returns `mode`, `at`, `zoom` and `items`, all to read and to set, `swap()`, `play()`, `pause()`, `seek(seconds)`, `node`, `destroy()`. `open()` gives the dialog, with the same as `dialog.compare`, and `dialog.dismiss()`; `onClose` is called when it has closed. `UIComponents.compare.fits(a, b)` says whether two items can be compared.

Markup: `data-ui-compare="side"` names the mode, `data-at="30"` the place of the divider, `data-along="y"` lays it flat.

**From the gallery and the viewer.** With this part loaded, the bar of a [gallery](gallery.choose.md) offers Compare when two pictures or two videos are chosen (`compare: false` leaves it out), and the [viewer](viewer.md) has a button: press it at one, go to another, press it again.

**Built in, do not write again:** zoom and pan of both together (wheel, two fingers, double click, + - 0, arrows when zoomed), the divider by mouse, finger, arrows, Shift and arrows, Home and End; hard pixels from 400% on; videos that wait for each other when one has no data, one clock, sound of one at a time, a picture forwards and back with . and ,; pictures of different sizes; a broken one says so; less motion (then a press takes turns); right to left, where the first is on the right.

**Do not** compare pictures of different shapes with the divider and expect the same spots to meet: each is shown whole.
