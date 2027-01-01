# maker: a picture in layers

Part of [maker](maker.md). For a picture that shows more than a plain background.

**A picture with a place in it** is taken apart along with *Let it talk*, by a painter that edits: the same place without the character is painted (one picture more, asked for as `scene`) and the
character cut out, by the painter's `cut` where it has one (it keeps single hairs), else here. The file then has the place as a part `scene` that stands still, the character on it, and what hung loose beside it, such as a
tail from the side, as a part `loose-0` on its carrier `by-0`, which sways. What it holds stays with it. A plain or clear background needs none of this and costs nothing; `build(['scene'])` takes it apart all the same, without a request for the place.
*Leave out* on *Place behind* and the switch for the background undo it. Pictures of a turned head for `python -m forgeui between --turn` must be cut out too.

**A chest** moves with its own weight once somebody asks for it: *A chest* under *What else moves*, then a tap on the middle of each half; the dots for each set
its middle, its width, where it hangs from and its lowest point ([maker.view.md](maker.view.md)). It is off until then, because a picture does not say whether it is wanted. The maker then tells skin from cloth by their colours and edges and makes the parts
`chest-1`, `chest-2` and `top` ([stage.cloth.md](stage.cloth.md)), with the neckline as `lines`. Bare skin gets no `top`. No service is asked: what was hidden
gets the plain colours of what is seen beside it, since only the strip a moving edge uncovers shows. It takes about a second, again after each change of the dots.

How much it moves is a choice beside it: calm, natural or lively (`lively` in the file, [stage.life.md](stage.life.md)). Poke it in the picture that talks: it gives way.

**The view follows it.** "How much of the picture shows" goes up by itself until both halves and the top are seen, with room to move, and anybody can
set it differently afterwards. Taking the chest away brings the view back, unless it was set since. A circle is kept where one holds the head and the chest; else, on most
pictures that end at the chest, the frame takes the shape of the picture. It is larger than the circle, so the head stays large. The character says so itself (`rig.shape`, and `shape` of `onAccept`), and a stage shows it that way.

Not told apart: an arm or long hair that lies across the chest, and cloth of the colour of the skin. `UIComponents.maker.sums.bustOf(picture, alpha, face, pair)` is the same without the tool.
