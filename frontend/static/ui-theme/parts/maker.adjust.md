# Changing a character that is there

Part of [maker](maker.md). The maker takes a character back in with everything it has, so one thing can be changed and saved over it.

```js
const maker = UIComponents.maker(host, { finder, painter, app: 'My app', onAccept: ({ rig }) => store(id, rig) });
await maker.open(rig);      // the file as it was saved: an object, a File or Blob, or an address. false: it was not made from a picture, and the maker says so
```

Back are the picture, every mark, the drawn faces and the pictures between them, the chest, the other pieces, the name, the view and the angle of each eye. Nothing is asked of a service,
and nothing counts as unsaved. Saved again unchanged, every value in the file is the same. An app's "Make again" calls `open(rig)` too: `picture(url)` begins with the bare picture and knows nothing of the rest.

**Drawn faces stay** when a mark is moved: they lie on the picture, which did not move. One that was drawn for a mark that was wrong is drawn again on its own ("Draw it again" under *Its faces*), or all of them:
**Start over from the picture** takes the drawn faces off and keeps the marks, the name, the view and the chest; the line beside it says so, and the same button brings them back until another picture or character is opened.

**A character from an earlier version**, opened again:

- When this maker builds a drawing better from the same pictures (a wide mouth covered whole), Save is offered at once and the bar says what it gains. Nothing is drawn or sent.
- Two mouths when it talks are in the pictures drawn for it then, so saving again does not help: the maker says so, with **Start over from the picture** beside it.
- A file that does not say whether it is a drawing is asked about. The answer is kept in the file (`maker.style`, `maker.photo`), so it is asked once.

**A mouth** can change its kind at any time, and nothing else in the file changes with it:

| The character | In its face | Then |
|---|---|---|
| still | `"speaks": "still"` | *Let it talk* or *Bend its mouth* |
| bent | `"speaks": "bent"` | *Let it talk*, with its price, is offered all the same |
| drawn | no `speaks`; `takes`, pictures `take-…`, perhaps `strips` | starting over leads back to the one before |

**What the file has for this** is `rig.maker`. The stage does not read it, and a file without it, from an older version, is opened from what is there.

| | |
|---|---|
| `version`, `face`, `set`, `view`, `extras`, `style` | the marks, the switches, the view and the pieces, as they were set |
| `source` | the picture before the background or a chest was taken off it; only then |
| `whole`, `from` | **all of the picture that was brought**, up to 1536 dots, when only a part around the face is used, and where that part lies in it. So more of the figure can be shown later |

Both pictures are left out when the file would grow past 11 million letters. Before a character is given to others, `delete rig.maker` takes them off: it plays the same.
