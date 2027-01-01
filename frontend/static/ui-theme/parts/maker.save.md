# Saving a character

As soon as there is a character, the kit's save bar stands at the top of the maker and stays at the top of what scrolls. It is hidden
while there is nothing to save.

```js
UIComponents.maker(host, { name: 'Robin', app: 'DisPatch', onAccept: async ({ rig, face, shape }) => { await store(rig); } });
```

- **The button** says "Save to DisPatch", without `app` "Save character". "Save as a file" stands beside it; without `onAccept` it is the only one.
- **`onAccept` may return a promise.** Until it is done the bar says so. When it fails (throw an `Error` whose message a person can read) the bar
  gives the reason, the character stays, and Save can be pressed again. `false`: not saved, and your app has said why. Do not show a message of your own.
- **`shape`** is in the character too (`rig.shape`), so a stage needs no option for it: `'full'` when all of the picture shows, also when only that holds a chest ([maker.layers.md](maker.layers.md)).
- **After saving** a line under the character says where it went. Any change, also one made while it was being saved, brings the bar back.
- **Start again** puts the character aside; "Bring it back" is there until another picture has been opened. A picture that cannot be opened takes nothing away.
- **From a script:** `maker.unsaved`, and `await maker.save()` (true when it is kept).

**Its name** stands in a field above the bar and can be changed at any time, also after saving. The bar, the file's `name` and the suggested file name follow
it. `name` is what it begins with. Left empty, the character has no name: the bar says "Your character", and the file is called after the picture.

**Hear it speak** has the character say one line with many mouth shapes, so that the mouth can be judged before it is kept; the button stops it too. The voice is yours:

```js
UIComponents.maker(host, { voice: async ({ name, text, signal }) => audio });   // a Blob, an address, an AudioBuffer, or { audio, words }, as for talk
```

Without `voice` the device speaks. Where there is neither, there is no button; nor is there one while the mouth is not drawn and stays shut.

**"All its faces are drawn"** stands under the character once every mouth and expression is there, the last step is over and it is not saved yet.
While one is missing or did not pass its check the line is not there.

If the page has a bar of its own that stays at the top, set `--scroll-pad-top` to its height, as for every save bar. Texts: [maker.words.md](maker.words.md).
