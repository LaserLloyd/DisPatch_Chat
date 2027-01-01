# maker: photos and drawings

A drawn mouth may be simple and still be right. A photographed one may not, and today's in-between pictures are not good enough for it. So the
[maker](maker.md) offers to **draw the person in a photo first**: one picture, in a look the person picks, and the character is built from the drawing.
Beside the looks stand *It is a drawing already* and *Keep the photo*. The photo stays on the page; it is not in the saved character.
This needs a service that can `edit`; without one a photo breathes and blinks with its mouth shut, as before.

| Option | |
|---|---|
| `styles` | which looks are offered: `film` `flat` `comic` `cartoon` `anime` `gouache` `clay` are the default. `false`: none, straight to *Let it talk* |
| `style` | the picture you pass is a drawing in this look: every request then says how a drawn mouth and lid are made, the same each time |
| `keep` | what belongs to this head and must not get lost, in words: `'a small mole left of the mouth, blue eyeshadow'`, or `{ always, open, lids }`: `open` is said with every open mouth (braces, fangs), `lids` with every lowered lid. The person sees it in one line, *Anything special about the face to keep?*, and has the last word; without it a connected `look` fills the line in. What is said of teeth, lips or a beard goes into every mouth and every mood: a service draws ordinary teeth where nobody mentions braces |

What is painted under a chest (`edit` with `name: 'under'`) gets the look as `style`, when there is one: a name from above, or `drawn` for an older file. Without it the maker does not know: it may be a photo or a drawing.

`tool.redraw('film')` draws it, `tool.style` is the look it has. The words are in `UIComponents.maker.sums.STYLES` and `drawnIn(style)`.

**How a drawing is laid on:** as it is. It is moved and sized onto the resting picture, and what became another is cut out with a little around it; its colours
and lines are not touched. Only when its lines lie beside the old ones everywhere, a piece of it at a time is pulled into place. A small spot alone
on plain skin is taken from the resting picture in every frame (`keeps` in the face), so a mole does not wander.

**Which looks move well:** even, closed outlines or none, two or three flat tones, one shape for a beard, plain teeth. Fine lines, single hairs,
hatching and paper grain differ from picture to picture, and flicker.
