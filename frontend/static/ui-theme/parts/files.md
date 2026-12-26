# files

Files dropped, pasted or chosen, and the row of what waits to be sent. Files: `ui-files.js`, `ui-files.css`. Needs: core.

```html
<form class="ui-composer" id="ask">
  <div id="tray"></div>
  <textarea class="ui-textarea"></textarea>
  <button class="ui-btn" type="button" data-ui-choose>Add files</button>
</form>
```

```js
const tray = UIComponents.attachments(document.querySelector('#tray'), { maxFiles: 10,
  send: async (file, { signal, progress }) => (await fetch('/api/files', { method: 'POST', body: file, signal })).json() });
UIComponents.dropZone(document.querySelector('#ask'), { accept: 'image/*,.pdf', maxSize: 20e6, page: true, paste: true, onFiles: tray.add });
```

| `dropZone` option | Meaning | Default |
|---|---|---|
| `accept` | as on `<input type="file">` | everything |
| `maxSize` `maxFiles` `multiple` | bytes, a number, more than one | none none true |
| `page` | a file dropped anywhere on the page counts | off |
| `paste` | true, or the element whose paste brings files | off |
| `button` | opens the file dialog | `[data-ui-choose]` inside |
| `onFiles(files)` `onRefused(list)` | what came in; without `onRefused` a toast says why | |

`dropZone()` returns `{ choose(), take(files), destroy() }`. `attachments(row, { send, maxFiles, onChange })` returns `{ add(files), remove(id), clear(), items, busy }`; an item has `id`, `file`, `state` (`waiting`, `sending`, `done`, `failed`) and `result`. Without `send` the files wait until your form goes out. `fileSize(bytes)` writes a size in the person's language.

**Event:** `ui-files` on the zone, `detail.files` and `detail.refused`.

**Built in, do not write again:** the overlay while dragging, small pictures, progress, retry, stopping a send that is removed, folders refused with words, memory given back, focus after a removal.

**Do not** trust `accept` or `maxSize`: the server checks type and size again, and never uses the file's name as a path.

**Files that are there already:** `tray.have([{ name, size, type, url, result }])` shows what the server has when a form is opened again; it is not sent, and its item has `there: true`. Pasting from a document puts its text in, not the picture of it that comes along.
