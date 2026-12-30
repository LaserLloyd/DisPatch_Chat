# diff

What changed between two texts, or in a patch. Files: `ui-diff.js`, `ui-diff.css`. Needs: core, `ui-menus.js`. With `vendor/highlight/` on the page the code is coloured.
Try it: `specimen/pieces.html`. For pictures and videos: the part [compare](compare.md).

```js
UIComponents.diff(host, { title: 'roof.py', before, after });
UIComponents.diff(host, { patch, view: 'side', height: 420 });
```

```html
<pre data-ui-diff="side">--- a/roof.py
+++ b/roof.py
@@ -1,2 +1,2 @@
-slope = 30
+slope = 32
 side = "north"</pre>
```

| Option | On the `<pre>` | Meaning | Default |
|---|---|---|---|
| `before` `after` | | two texts; a missing one is an empty text | |
| `patch` | its text | as git, `diff -u` or a model writes it: several files, new, deleted and renamed ones, also without line numbers after the `@@`, or only lines with `+` and `-` | |
| `title` | `data-title` | the name over it; its ending says which language it is | |
| `from` `to` | | with two texts: the two names, also in the patch | `title` |
| `view` | `data-ui-diff` | `'one'` column, or `'side'` by side. Under 640px it is one column | `'one'` |
| `context` | | unchanged lines around a change; the rest is folded, and opens 20 lines at a time or as a whole | 3 |
| `wrap` | | long lines are wrapped; `false`: they scroll sideways | `true` |
| `words` | | changed words are marked within their line | `true` |
| `language` | `data-language` | for the colours; `highlight: false` for none | by the name |
| `height` | | px or a CSS length: it scrolls inside. Without it the page does | |
| `tools` | | the line over it | `true` |
| `name` | `data-name` | view and wrapping are remembered under it | not kept |
| `label` | | what the whole is called for a screen reader | the title |

**Returns** `added`, `removed`, `files` (each `{ from, to, added, removed }`), `view` and `wrap` (also to set), `set({ before, after })` for another text in the same place, `next()`, `previous()`, `openAll()`, `patch()` as text, `node`, `destroy()`. `UIComponents.diff.of(host)` finds one.

**Only the sums:** `UIComponents.diff.sums.compare(before, after)` gives `{ added, removed, blocks }`, `parse(patch)` the files of a patch, `wordsOf(one, two)` the changed places of two lines.

**Built in, do not write again:** lines paired with the one they became, side by side too; words of Japanese, Chinese and Thai; line breaks of Windows and a missing one at the end are shown; going from change to change; copying the new text, the old one or a patch; selecting and copying gives the text of one side, without numbers and signs; plus and minus besides the colours; large texts: only lines near the window are drawn.

**Large texts:** fifty thousand lines are compared in a fraction of a second. A stretch where more than 1200 lines in a row changed is shown as taken out and written anew. The browser's own search finds only lines that are drawn.

**Do not** use it for prose that was written anew from the first word to the last: two texts beside each other read better.
