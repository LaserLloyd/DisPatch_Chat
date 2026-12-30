# maker

Any picture with a face becomes a character for the [stage](stage.md): a photo, a drawing, a pet, a toy. Files: `ui-maker.js`,
`ui-maker.css`. Needs: stage (`ui-stage.css` too). Better with: [finder](finder.md), `files` (drop and paste).

```js
UIComponents.maker(host, {
  finder: UIComponents.finder({ from: '/static/ui-theme/vendor/face-finder/', pets: '/static/ui-theme/vendor/pet-finder/' }),
  onAccept: ({ rig }) => save(rig)      // JSON with everything in it: UIComponents.stage(el, { avatar: rig, audio })
});
```

**What the person does:** drops in a picture, or pastes one anywhere on the page. The face is found, and the character says hello. Where no face is found, three taps show it:
an eye, the other eye, the mouth, each with a button for "there is none". A cat, a fox or a rabbit is known too, and its ears twitch by themselves (finder with `pets`).
**That is not right**, under the character, looks for an animal first and then asks for the taps. Dots on the picture can be dragged if something is off.
**Nothing leaves the browser** in any of this.

**What it makes:** the picture itself, bent: the jaw drops, the lips part, the lids come down, the eyes turn, the head tilts. Nothing
is cut out or drawn over, except the inside of the mouth and, on a flat drawing, the lids. So it looks like the picture.
It needs WebGL 2; a browser that has none (a computer without a graphics card) shows the still picture with the ring.

| What else moves | |
|---|---|
| a piece of the picture | an ear, a tail, hair, a hand: tap where it is attached, tap its tip, choose how it moves: sways, twitches, bounces with the voice, wags when glad, shows the mood, waves hello, stays still. Up to 12 |
| a picture on top | a hat, glasses, a prop: choose a file, drag it into place. A plain background is taken off it. It goes with the head, sways, bounces, or stays |
| the arms | found by the finder, where both elbow and hand can be seen beside the body |

| Option | |
|---|---|
| `picture`, `name` | a picture to start with (address or Blob); the character's name |
| `finder` | the part finder. Without it, it starts with the taps |
| `look({ picture, prompt, signal })` | a vision model of yours that does the taps: for pets and monsters. Its text or object is the answer |
| `edit({ pictures, prompt, aspect, area, signal })` | an image model that draws from a picture: "Draw it from the front", for a face from the side or behind something |
| `create({ prompt, aspect, area, signal })` | an image model that draws from words: "Or describe a character" |
| `price`, `plan`, `provider` | dollars for one picture, whether a subscription pays, who receives it. It is said before anything is sent |
| `size` | the longer side of the picture in the character, in dots (1024) |
| `words` | your translations: [maker.words.md](maker.words.md) |
| `onAccept({ rig, face })`, `onChange({ rig })` | "Use this one" was pressed; something changed |

`edit` and `create` answer with a `data:` address, a Blob or `{ b64_json }`. Each is asked once for each press: a failed drawing may
have been paid for. **Keys stay on your server;** `forgeui/avatar.py` has all three calls ready for MiniMax ([AVATARS.md](../AVATARS.md)).

**It gives back** `picture(next)`, `find()`, `mark({ eyes, mouth })` (the taps, by script), `ask()`, `draw(words?)`, `extras.list`, `face`, `made`, `stage`,
`busy`, `ready`, `destroy()`.

**A scene behind it** ([scenes](scenes.md)) shows once the background is taken away; the maker has a switch for that.

**What works best:** one face, both eyes and the mouth to be seen, from the front to half turned. From the side it works with one eye. An open mouth
stays as it is while the character is quiet. Behind the head there is only the picture, so a busy background bends a little with it.

**Do not** publish characters made from pictures of people who did not agree to it.

**From the command line:** `python -m forgeui avatar robin.png` opens the maker on your own computer.
