# maker: a character that builds itself

With an image service the [maker](maker.md) draws a character from a description, and then the pictures that let it talk with its own
mouth: the same head with the mouth open, wide and round, the eyes shut, moods, turned a little to each side.

```js
UIComponents.maker(host, {
  finder, painter: UIComponents.painter({ kind: 'endpoint', url: '/api/avatar', price: .04 }),        // docs/parts/painter.md
  onBuilt: ({ rig, description, pieces }) => giveItAName(description),                                  // the place for name, voice, persona
  onAccept: ({ rig }) => save(rig)
});
```

**What the person does:** writes "a tired detective, watercolour", reads how many pictures, how long and what it costs, and presses *Send it*.
Moods and turned heads can be asked for later, under *Its faces*. The first picture comes, its face is found, and the character breathes and blinks. With the first drawn mouth it
talks; each further picture is used as soon as it is there.

**A picture that was dropped in** breathes, blinks and looks around, with its mouth shut: how a character speaks is one table in [RIGS.md](../RIGS.md) ("How it speaks"). Under it stands one line with one button:
*Let it talk*, the one large button of the page until it is pressed, with the number of pictures, the time and the price, or *Connect a service* where there is none yet. `bends: true` bends the mouth instead, as before.

**Each picture is checked** by measuring: is it the same head, is the mouth open, are the eyes shut, has it turned to the right side. One that is not
stays out, with the reason and the choice: draw it again, use it anyway, leave it out, take a picture of one's own. One that shows more than was asked for, a shout
for an "ah", is used and says so. A first picture
without a clear face, or turned away, says so and offers another.

| What the service can do | What the character gets |
|---|---|
| `mask` | only the mouth or the eyes are drawn again, the rest stays as it is. Turned heads as in the next line |
| `edit` | the whole picture again with one change. It comes back a little moved and in other light: the maker lays it on the first one, evens out the light and cuts out the place that was to change |
| `create` and `seed` | the same words and the same seed with one phrase changed. Works for characters drawn here, not for a picture that was dropped in |
| `create` | the first picture alone: it breathes, blinks and looks around, with its mouth shut |
| nothing | pictures of one's own can be put in the places by hand |

| Option | |
|---|---|
| `painter` | a [painter](painter.md), or any object of that shape |
| `description` | what the picture you pass shows, in a few words: a service that is told what is there (`says: 'caption'`) needs it |
| `settings` | `true`: the person names the service, the address and the key on the page. Or the options of the painter's card: `{ kinds, value, onPainter }` |
| `connect` | your function that opens the app's settings; it may answer with a painter. Without it and without `settings` the line says that there is no service |
| `onBuilt({ rig, description, pieces })` | all pictures that were asked for are back |

| Call | |
|---|---|
| `invent(words, { keys, body, scene })` | a new character: `keys` as below, `body: true` down to the hips with both arms, `scene`: words for a place behind it |
| `build(keys)` | these for the picture that is there; the six main ones without `keys`. Resolves when all are back |
| `pieces.pieces` | `[{ name, state, why, picture, used }]` |
| `pieces.own(name, picture)`, `pieces.use(name, yes)`, `pieces.halt()` | a picture of yours for a place; in or out; stop |

**Names:** `round` `wide` `shut` `open` `teeth` `smile` are the main ones, the most seen in calm talk; then `happy` `sad` `surprised` `left` `right`, and `ajar` `soft` `half` `laugh`, which are on the way to `open`, `round`, `shut` and `happy`; by hand also `angry` `small` `frown`,
and `scene`. Where something draws the pictures between them ([maker.smooth.md](maker.smooth.md)) the main ones are other nine: `UIComponents.maker.sums.setOf('quick', true)`.

**The page is told in `name`** what a request is for (`base`, `open`, `shut`): for a log, or to answer from a folder. `pieces.pieces` has under `numbers` what was measured on each.

**Save** can be pressed at any time: before a mouth is drawn it hands over a character that keeps its mouth shut, before the pictures between are there one that talks from face to face.

**Requests** go out as many at once as the painter's `parallel` says, each once. One that failed stays in the panel with its reason, its price and its own *Draw it again*. After a
failure of the key, the money or the plan, or when it is asked too often, the rest waits too, for *Go on*.

**How long, how large:** with a service that takes 12 seconds a picture and three at once, about a minute for all. The finished
character is 0.5 to 1.5 MB. The format is in [RIGS.md](../RIGS.md).
