# Setting a character: close up, its view, its preview

Part of [maker](maker.md).

**Close up.** The picture with the dots opens on the face. *Zoom to the face*, *Whole picture*, − and + stand over it; two fingers, the wheel, a double tap and the keys `F` `0` `+` `-` do the same. Beside the dots
a drag moves the picture. Dots keep their size. It changes how the picture is looked at, never the character: nothing of it is saved.

**An eye is turned** by the round handle at its outer corner, each by itself; with the keys: the arrows on that handle, or Ctrl, Alt or Cmd and an arrow on the eye, 1 degree a press, 5 with Shift. All its points turn
together (`from` `to` `up` `down` `iris` `brow`), so the lids close along that line and the eye looks along it. The file has no new field for it.

**How much is seen** has names: *Face*, *Head and shoulders*, *To the waist*, *Whole picture*; the slider is for the steps between. Only those are there that show clearly more than the one before. When only the part around the face
is used, a wider view takes more of the picture that was brought; the part, its dots and its drawn faces stay as they are. Not with a painted place behind it, nor with pictures of a turned head: those fit the part they were made for.
From a script: `maker.look('waist')`.

**What a view shows can be set by hand**: in the preview, *Set what this shows*. All of the picture is there, alive, with a square on it and the round cut inside that. Dragged it moves; a corner, two fingers or the wheel
make it larger or smaller; the arrow keys, `+` and `-` do the same. What is soft moves while it is dragged, so a cut edge is seen at once. *Back to automatic* undoes it for that view. It is saved in the
character (`views`, numbers only): an app that keeps the name of a view shows it without a change. From a script: `maker.frame('waist', { x, y, w })`, and `maker.frame('waist')` for the way back.

**A saved character** can be shown another way without the maker: the option `view` and `view()` of the [stage](stage.speak.md).

**Preview** shows the character on a stage of its own, made from nothing but the file as it would be saved: at rest, talking, turning its head, and what is soft moving; then each can be asked for. `frame` makes it the frame of your app, with
the options you give your stage: `frame: { size: 168, shape: 'circle', ring: false }`. From a script: `maker.preview()`.

**A mouth that will stay shut** is said where it is saved and in the preview, with the ways on: have it drawn, bend the mouth of the picture (`bends: true` begins with that), or keep it shut. Save is open all the time.

**A chest**: the outline is what moves, the yellow mark is where it hangs from and stays: taken round the half (arrow keys turn it by 3 degrees) it turns the way that half swings, each by itself, for a chest seen from the side or a body that leans. The first guess follows the body; the line between is the neckline. It swings while a dot is dragged. *Start over* puts both halves back to the two taps.
