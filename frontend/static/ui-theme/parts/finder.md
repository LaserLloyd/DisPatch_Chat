# finder

Finds the face in a picture, in the browser, of people and of many animals: the corners and lids of both eyes, the brows, the lips, the chin. Also what is a person and
what is background, and where the arms are. File: `ui-finder.js`. Needs: core. For the part [maker](maker.md), or by itself.

```js
const finder = UIComponents.finder({ from: '/static/ui-theme/vendor/face-finder/', pets: '/static/ui-theme/vendor/pet-finder/' });
const face = await finder.find(image);      // an <img>, a canvas or an ImageBitmap; null when there is no face it knows
face.eyeL.iris;                             // [x, y] in dots of the picture; left is the left side of the picture
face.all;                                   // every face there is: [{ at, size, score, main }]
```

**The models** are Google's MediaPipe models (Apache-2.0), 5.9 MB together, in the folder `vendor/face-finder/` of the ThemeForge
repository. `python -m forgeui refresh` brings them to `<dest>/vendor/face-finder/` with the part; otherwise copy the folder whole into
your static files, with its `LICENSE`. Its address is `from`. Each file is loaded
when it is first needed: 2.8 MB for a face, 0.2 MB for the background, 2.8 MB for the arms. Nothing is loaded before that, nothing
from another site, and no picture leaves the browser.

| Call | Gives |
|---|---|
| `find(picture, { at }?)` | the main face, or the one nearest to the point `at`: what `face()` gives, with `all`, `hidden`, `sure` and `angle` (below) |
| `face(picture, hint?)` | `{ score, eyeL, eyeR, browL, browR, mouth, chin, top, nose, left, right }` or `null`. `hint`: `{ eyes: [[x, y], [x, y]], mouth: [x, y] }`, where a person says it is |
| `pet(picture)` | `{ eyes, mouth, ears, agree }` or `null`: a cat's face, or one built like it: foxes, rabbits, many monsters and toys. Needs `pets` |
| `person(picture)` | `{ size, data }`: a square of numbers over the whole picture, 0 to 1, how surely each point is a person |
| `body(picture, face)` | `[{ elbow, hand }]` for each arm that is seen twice at the same place: in the picture, and in it the other way round |

**More that `find` says:** `hidden` is `'left'` or `'right'` when that eye cannot be seen, else `''`. `sure`: `{ eyes: [n, n], mouth: n }`, 0 to 1, how well two
models agree about that part. `angle`: `{ turn, nod, tilt }` in degrees: turned to the right of the picture, down, leaning clockwise. **Straight from the side** it gives only
`{ side, eyes: [one], mouth, nose }`, with `side` `'left'` or `'right'` and `nod` and `tilt` null.

**What to expect.** Of 123 mixed pictures the maker got 80 right with no tap, asked for taps at 28, and put something in the wrong place at 15: people 54 of 59, heads
from the side 6 of 13, anime 3 of 6, cats 3 of 6, dogs 4 of 19, birds 0 of 5. Some of its limits were set with these same pictures, so expect a little less on yours.

**Animals:** the models of frederic by Marek Żyła (MIT), 5 MB, in `vendor/pet-finder/`. They always answer, so they are asked twice, once with the
picture the other way round, and count only when both answers agree.

**Speed.** On a mini-PC with others at work one to three seconds for a person, about seven until the maker asks for taps. A phone was not measured. The page stays alive meanwhile.

**How it works.** The models are TensorFlow Lite files. The part reads and runs them itself, in some 200 lines of plain script, because
they use few kinds of steps; the usual runtime is 14 MB. The points are those of MediaPipe's own runtime to within one or two dots in a
photo of 1,000.
