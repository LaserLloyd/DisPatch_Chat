# Saving a character

As soon as there is a character, the kit's save bar stands at the top of the maker and stays at the top of what scrolls. It is hidden
while there is nothing to save.

```js
UIComponents.maker(host, { name: 'Robin', app: 'DisPatch', onAccept: async ({ rig, face, shape }) => { await store(rig); } });
```

- **The button** says "Save to DisPatch", without `app` "Save character". "Save as a file" stands beside it; without `onAccept` it is the only one.
- **`onAccept` may return a promise.** Until it is done the bar says so. When it fails (throw an `Error` whose message a person can read) the bar
  gives the reason, the character stays, and Save can be pressed again. `false`: not saved, and your app has said why. Do not show a message of your own.
- **`shape`** is for the option `shape` of the stage: `'full'` when all of the picture shows.
- **After saving** a line under the character says where it went. Any change, also one made while it was being saved, brings the bar back.
- **Start again** puts the character aside; "Bring it back" is there until another picture has been opened. A picture that cannot be opened takes nothing away.
- **From a script:** `maker.unsaved`, and `await maker.save()` (true when it is kept).

If the page has a bar of its own that stays at the top, set `--scroll-pad-top` to its height, as for every save bar. Texts: [maker.words.md](maker.words.md).
