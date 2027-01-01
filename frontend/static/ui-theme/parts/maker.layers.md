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

**How the halves meet** is guessed from where they lie and changed by a tap on the dot between them, or on the place where both are: a line between them (a drag moves it), the left one
in front, the right one in front. At a line what is worn is one piece over both: a poke on one tugs the other and the cloth between (`tied`). With one in front each has its own piece, `worn-1` and
`worn-2` instead of `top`, and the other one hardly moves (`front`). The cut follows the drawn outline where there is one near the dots.

**What is worn** *follows the shape*: it ends in the fold under each half, which opens when the half lifts, and the drawn shadow goes up with it. Or it *hangs straight*, as a thick sweater does: one sheet with
no fold to open. Or it *is firm* and hardly gives (`material` `stiff`). Guessed by whether a fold is drawn.

**What is underneath** costs nothing: what is drawn below the fold goes on upwards, a pattern in its own step, anything else mirrored, over the colours around it. Where something else begins right below
the fold, such as a belt, it goes only as far as the cloth does. A print or a hand in the way can still show. *Generate what is underneath*, there with a painter that edits, has one picture painted, coloured as the cloth beside (`edit` with `name: 'under'`, and a `mask` where the painter takes one).
*What it is, in words* names what is worn there: guessed from its colours, in English as the request is, until somebody types.
The request has it as `worn` (`''` for skin), `strength: 1`, a `prompt` that says how it lies flat, and `avoid`, what must not come back. `under`, an option of the maker, is a painter for this alone:
`{ name, price, plan, seconds, can: { edit: true, mask: true }, edit(q) }`. Without it the maker's `painter` does it. When nothing can be painted it says why. While it paints the seconds count up there, with *Stop* (`seconds` sets the pace of the bar). Its price stands beside it; nothing
is asked for until it is pressed. Only what is hidden is taken from it, in the light of what is around. *Back to the free fill* takes it off.

**Adjust, Try it** above the picture: the dots, or the character itself to press and drag, with the hand of the stage. The page does not scroll under it.

A chest saved before this stays as it was until one of its dots or choices is changed. All is set in `rig.maker.extras`: `meet` `wear` `middle`, `worn`, and `under.url`, a picture of a few dozen kB. An app that takes pictures out of a file takes that one too.

How much it moves is a choice beside it: calm, natural or lively (`lively` in the file, [stage.life.md](stage.life.md)). Poke it in the picture that talks: it gives way.

**The view follows it.** "How much of the picture shows" goes up by itself until both halves and the top are seen, with room to move, and anybody can
set it differently afterwards. Taking the chest away brings the view back, unless it was set since. A circle is kept where one holds the head and the chest; else, on most
pictures that end at the chest, the frame takes the shape of the picture. It is larger than the circle, so the head stays large. The character says so itself (`rig.shape`, and `shape` of `onAccept`), and a stage shows it that way.

Not told apart: an arm or long hair that lies across the chest, and cloth of the colour of the skin. `UIComponents.maker.sums.bustOf(picture, alpha, face, pair)` is the same without the tool.
