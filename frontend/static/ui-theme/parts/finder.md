# finder

Finds the face in a picture, in the browser, of people and of many animals: the corners and lids of both eyes, the brows, the lips, the chin. Also what is a person and
what is background, and where the arms are. File: `ui-finder.js`. Needs: core. For the part [maker](maker.md), or by itself.

```js
const finder = UIComponents.finder({ from: '/static/ui-theme/vendor/face-finder/', pets: '/static/ui-theme/vendor/pet-finder/' });
const face = await finder.face(image);      // an <img>, a canvas or an ImageBitmap; null when there is no face it knows
face.eyeL.iris;                             // [x, y] in dots of the picture; left is the left side of the picture
```

**The models** are Google's MediaPipe models (Apache-2.0), 5.9 MB together, in the folder `vendor/face-finder/` of the ThemeForge
repository. `python -m forgeui refresh` brings them to `<dest>/vendor/face-finder/` with the part; otherwise copy the folder whole into
your static files, with its `LICENSE`. Its address is `from`. Each file is loaded
when it is first needed: 2.8 MB for a face, 0.2 MB for the background, 2.8 MB for the arms. Nothing is loaded before that, nothing
from another site, and no picture leaves the browser.

| Call | Gives |
|---|---|
| `face(picture, hint?)` | `{ score, eyeL, eyeR, browL, browR, mouth, chin, top, nose, left, right }` or `null`. `hint`: `{ eyes: [[x, y], [x, y]], mouth: [x, y] }`, where a person says it is |
| `pet(picture)` | `{ eyes, mouth, ears, agree }` or `null`: a cat's face, or one built like it: foxes, rabbits, many monsters and toys. Needs `pets` |
| `person(picture)` | `{ size, data }`: a square of numbers over the whole picture, 0 to 1, how surely each point is a person |
| `body(picture, face)` | `[{ elbow, hand }]` for each arm that can be seen |

**What to expect.** Photos and paintings of people, from the front to about half turned away; many drawn and animated faces. Not: a face
from the side, dogs and birds, stick figures. There a person points, which the maker asks for.

**Animals:** the models of frederic by Marek Żyła (MIT), 5 MB, in `vendor/pet-finder/`. They always answer, so they are asked twice, once with the picture the
other way round, and count only when both answers agree. A dog is sometimes taken for a person (`face()` finds one, with `seen` under 0.8). We found no
free model for dogs that runs in a browser: the ones for dogs' faces forbid commercial use, or are far too large.

**Speed.** On a desktop computer about half a second for a face, about two for an animal. The page stays alive meanwhile.

**How it works.** The models are TensorFlow Lite files. The part reads and runs them itself, in some 200 lines of plain script, because
they use few kinds of steps; the usual runtime is 14 MB. The points are those of MediaPipe's own runtime to within one or two dots in a
photo of 1,000.
