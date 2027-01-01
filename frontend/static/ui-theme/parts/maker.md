# maker

A picture with a face, or a few words, becomes a character for the [stage](stage.md). Files: `ui-maker.js`,
`ui-maker.css`. Needs: stage (`ui-stage.css` too). Better with: [finder](finder.md), `files` (drop and paste), [painter](painter.md) (characters from words: [maker.build.md](maker.build.md)).

```js
UIComponents.maker(host, {
  finder: UIComponents.finder({ from: '/static/ui-theme/vendor/face-finder/', pets: '/static/ui-theme/vendor/pet-finder/' }),
  onAccept: ({ rig }) => save(rig)      // JSON with everything in it: UIComponents.stage(el, { avatar: rig, audio })
});
```

**A whole page to begin with**, the order of the scripts and where the models lie: [maker.page.md](maker.page.md).

**What the person does:** drops in a picture, or pastes one anywhere on the page. The face is found, and the character says hello. With several faces the main one is taken; the others are small pictures to press. Where no face is found, or after three seconds of looking, three taps show it:
an eye, the other eye, the mouth, each with a button for "there is none". A cat, a fox or a rabbit is known too, and its ears twitch by themselves; so do pointed ears on a drawn head.
**Something is off? Put it right:** all else is in this fold: the picture with its dots to drag, the face looked for again, shown with taps or as an animal's, the switches. It opens by itself when the finder is not sure.
**Nothing leaves the browser** in any of this; only what a painter draws goes to its service, and that is said first.

**What it makes:** the picture itself, bent: the lids come down, the eyes turn, the head tilts, it breathes.
Its mouth stays shut until an image service has drawn it open ([maker.build.md](maker.build.md)); `bends: true` drops the jaw of the one picture instead.
It needs WebGL 2; a browser without it shows the still picture with the ring.

| What else moves | |
|---|---|
| a piece of the picture | an ear, a tail, hair, a hand: tap where it is attached, tap its tip, choose how it moves: sways, twitches, bounces with the voice, wags when glad, shows the mood, waves hello, stays still. Up to 12 |
| a picture on top | a hat, glasses, a prop: choose a file, drag it into place. A plain background is taken off. It goes with the head, sways, bounces or stays |
| the arms | found by the finder, where elbow and hand are clearly seen |

| Option | |
|---|---|
| `picture`, `name` | a picture to start with (address or Blob); the name to begin with |
| `voice` | your voice for *Hear it speak*: [maker.save.md](maker.save.md) |
| `finder` | the part finder. Without it, it starts with the taps |
| `look({ picture, prompt, signal })` | a vision model of yours that says where the face is: for dogs, birds and monsters. Its text or object is the answer |
| `point` | `'offer'`: when no face is found, a button beside the taps asks `look`, or without it lets the painter draw dots on the picture (one picture). `'auto'`: it is asked by itself first, also when the finder is not sure. Say so to people: their picture is sent. Either way `look` is asked by itself for a picture that a service drew, and on *Let it talk* when the finder was not sure |
| `between` | what draws the pictures between the faces: [maker.smooth.md](maker.smooth.md) |
| `painter`, `settings`, `connect`, `onBuilt` | an image service, and what it is for: [maker.build.md](maker.build.md) |
| `styles`, `style`, `keep` | a photo becomes a drawing first: [maker.drawn.md](maker.drawn.md) |
| `edit({ pictures, prompt, aspect, area, signal })`, `create({ prompt, … })` | short for a painter |
| `price`, `plan`, `provider` | dollars for one picture, whether a subscription pays, who receives it, when the painter does not say |
| `size` | the longer side of the picture in the character, in dots (1024) |
| `words` | your translations: [maker.words.md](maker.words.md) |
| `onAccept({ rig, face, shape })`, `app`, `onChange({ rig })` | Save was pressed ([maker.save.md](maker.save.md)); the name of your app, for "Save to …"; something changed |

**It gives back** `picture(next)`, `find()`, `mark({ eyes, mouth })` (the taps, by script), `ask()`, `draw(words?)`, `invent()`, `build()`, `pieces`, `extras.list`, `face`, `made`, `stage`,
`unsaved`, `save()`, `busy`, `ready`, `destroy()`. `from`: where its picture lies in the one that was brought, `[left, top, dots of that one for each dot]`.

**To measure it:** `python tools/measure_finder.py FOLDER` counts how many of your pictures work by themselves.

**A scene behind it** ([scenes](scenes.md)) shows once the background is taken away; the maker has a switch for that.

**What works best:** one face, both eyes and the mouth to be seen, from the front to half turned. From the side it works with one eye. An open mouth
stays as it is while the character is quiet. A busy background bends a little with the head unless a painter takes it apart ([maker.layers.md](maker.layers.md)).

**Do not** publish characters made from pictures of people who did not agree to it.

**From the command line:** `python -m forgeui avatar` opens the maker on your own computer.
