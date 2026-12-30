# crop

Cut, turn, straighten and flip a picture, change its light and colours, and paint a mask on it. Files: `ui-crop.js`, `ui-crop.css`. Needs: core, `ui-layers.js`.
Try it: `specimen/media.html`.

**A file field, without script.** Each picture that is chosen goes through the editor; the form sends the result.

```html
<input type="file" name="face" accept="image/*" data-ui-crop="circle" data-width="512" data-height="512">
```

`data-ui-crop` lists the shapes, `data-tools`, `data-long`, `data-type` and `data-quality` are the options below. Your own `change` listener hears the result.

**From script**, over the whole screen or in the page:

```js
const result = await UIComponents.crop.open({ src: file, tools: ['crop', 'light'], long: 2048, type: 'image/jpeg' });
if (result) upload(result.blob, result.edit);         // null: Cancel, Escape or Back

const editor = UIComponents.crop(host, { src: 'photo.jpg', tools: ['crop', 'light', 'mask', 'file'], onChange: (edit) => {} });
await editor.blob({ type: 'image/webp', quality: .8, width: 1200 });
```

| Option | Meaning | Default |
|---|---|---|
| `src` | an address, a file or blob, an `<img>`, a canvas | |
| `tools` `tool` | which of `crop`, `light`, `mask`, `file` (size, type and quality chosen by hand), and which first | `crop`, `light` |
| `shapes` `shape` | `free`, `original`, `square`, `circle`, or any such as `16:9`; and which first. A circle has see-through corners, except as JPEG | free, original, square, 4:3, 16:9 |
| `width` `height` `long` | size of the result in pixels. Both: that shape. One: the other follows. `long`: the longer side, never made larger | as cut |
| `type` `quality` | of the result; `blob.type` says what the browser made of it | as it came, .92 |
| `edit` `strokes` | go on where an earlier result ended, from the original | |
| `maskAs` | `white`: painted is white on black. `black`: the other way. `clear`: painted is see-through | `white` |
| `brush` `soft` | the brush in pixels of the screen, its soft edge 0 to 1 | 40, .3 |
| `wheel` | the wheel comes closer without Ctrl | off; on in `open` |
| `onChange(edit)` | after each step | |
| `title` `done` `onDone(result)` | only `open`: words, and work the dialog waits for, such as the upload. When it throws, the dialog stays and shows why | |

A result has `blob`, `edit`, `strokes` and `mask` (a PNG as large as `blob`, or null where nothing is painted).

The editor has `edit`, `strokes`, `tool` and `shape` to read and to set, `turn(1 or -1)`, `flip()`, `flip(true)` for up and down, `undo()`, `redo()`, `canUndo`, `canRedo`, `reset()`, `load(src)`, `ready`, `blob()`, `mask({ as, whole })` (`whole`: for the picture as it came), `result()`, `destroy()`. `UIComponents.crop.of(host)` finds it.

**On the server, from the original:** `edit` is plain numbers. In Python with Pillow:

```python
im = ImageOps.exif_transpose(Image.open(path)).convert('RGB').rotate(-e['turn'], expand=True)
if e['flipX']: im = ImageOps.mirror(im)
if e['flipY']: im = ImageOps.flip(im)
im = im.rotate(-e['angle'], Image.Resampling.BICUBIC, expand=True)
im = im.crop((e['x'], e['y'], e['x'] + e['width'], e['y'] + e['height']))
if e['matrix']: im = im.convert('RGB', e['matrix'])          # light, contrast, colour, warmth
im = im.resize((e['size']['width'], e['size']['height']))
```

**Built in, do not write again:** the picture moves under the frame, two fingers or the wheel come closer, edges and corners pull; arrows, + and -, each edge by Tab and arrows; Ctrl Z and Ctrl Shift Z over everything, the mask too; a shape pressed again turns; a slider pressed twice goes back; before and after with a divider; [ ] and E for the brush, Space paints from the keyboard; strokes stay in place when the picture is turned; the way a phone held the camera is followed.

**Large photos** are opened and finished in a worker, which is `ui-crop.js` itself; on the screen is a copy, sharpened where one looks closely. From another host, or where a policy forbids workers, the page does the work.

**Do not** upload `blob` and throw the original away when people may want to change the cut later: keep both, and `edit`.
