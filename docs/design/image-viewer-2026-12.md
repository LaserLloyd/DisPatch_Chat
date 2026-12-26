# The picture viewer (2026-12)

> The viewer is now ThemeForge's (`UIComponents.viewer`, `static/ui-theme/parts/viewer.md`). The app keeps
> `js/gallery.js`: the check of an app page's request, what is said about a picture, and the words outside the
> shell. The file names below are those of the viewer as first built; the behaviour and its reasons stand.

One viewer for the whole app: `frontend/static/js/image-viewer.js` with its stylesheet
`frontend/static/image-viewer.css`, and the arithmetic in `js/lightbox-nav.js` (no DOM, unit-tested).
The chat, the File Server, avatars and Image Studio all open it. Studio reaches it two ways:

- **Inside DisPatch** (the tool window, docked or full): the page posts `dispatch:lightbox` with its pictures and
  its actions (`app-sdk.js` `lightbox(items, index, {actions})`); the shell validates the request
  (`normalizeGalleryRequest`: same-origin paths, 200 items, 8 actions, ids that are plain tokens) and opens the
  viewer over everything.
- **In its own window or tab** (the tool's "Open in a new window", or a tool set to open in a window): there is no
  shell, so the page imports `image-viewer.js` itself, loads the viewer's strings from the shell's locale file
  (`loadViewerStrings`) and links the stylesheet (`ensureViewerStyles`). Same module, same behaviour.

## Gestures and why

| Input | At fit size | Zoomed in |
|---|---|---|
| Finger sideways | the picture follows; let go past a quarter of the width (or flick) and the next one settles in, else it springs back | pans |
| Finger up | the options sheet comes up | pans |
| Finger down | closes the sheet if open, else closes the viewer (the picture follows, the backdrop lightens) | pans |
| Two fingers | zoom about the fingers, and the picture moves with them | same |
| Tap | shows or hides the controls | same |
| Double tap / double click | zoom to 250 % about that point | back to fit |
| Wheel up / down | zoom in about the pointer; down at fit size, scrolled on, brings the options | zoom in / out |
| Ctrl + wheel (trackpad pinch) | zoom, smoothly | same |
| Trackpad sideways | one step per gesture | pans |
| ← / → | previous / next (mirrored in a right-to-left language) | same |
| + − 0, I | zoom in, out, fit; options | same |
| Esc, Back | the sheet first, then the viewer | same |

**Swipe down closes; the options come up with a finger moving up.** The request was for the options "when
scrolling down". On a phone, scrolling down is a finger moving up (the content moves up to show what is below),
so a finger moving up brings the options up from below the picture, and the wheel does the same at fit size:
"scroll on down past the picture to its options". That leaves a finger moving down free for the convention every
phone photo viewer uses (Photos, Google Photos): pull the picture down to close. One meaning per direction, and
the other way to each is a visible control: **Options** on the toolbar, **✕** in the corner. With the sheet open,
a finger moving down puts the sheet away first (on the picture or on the sheet's handle), so a pull never closes
the viewer out from under an open sheet.

The wheel opens the options only for a gesture that **started** at fit size and went on for about one mouse notch
(90 px): zooming out with the wheel stops at fit and never runs on into the sheet; a pause starts a new gesture.

**The arrows hide at the ends; there is no wrap-around.** Wrapping turns the last picture into the first without
saying so (in a chat that is the newest becoming the oldest); a greyed arrow is a target that does nothing. The
counter says where you are. When a focused arrow hides, the focus moves to the other arrow (or the dialog).

**Taps never close on a touch screen.** A tap anywhere shows or hides the controls; closing is ✕, Back or a pull
down. With a mouse a click on the backdrop still closes, as before. On a touch screen the controls stay up after
opening until a tap hides them (there is no hover to bring them back); with a mouse they show while the pointer
is over the picture.

**Zoom.** A picture that still fits the window stays centred (the pan is limited to the part that sticks out), so
the point under the pointer is held only once the picture is larger than the window. Moving to another picture
resets the zoom. While zoomed, one finger pans and never steps.

**Right to left.** The list runs in reading direction: in Arabic the next picture lies to the left. So ← is next,
a finger moving right brings the next picture, previous sits on the right with its arrow mirrored, and the
slides are laid out mirrored. Numbers in the counter stay left to right inside a `bdi`.

**Reduced motion.** Nothing slides: a step, a spring back and the sheet appear at once; the controls do not fade.

## Data: only the picture on screen is downloaded

Opening one picture in a thread of phone photos must not download the photos beside it. Only the
picture on screen loads at full size. A neighbour (one either side, never more) shows the copy the
opener's list has already loaded (`thumb`: a chat picture or a Studio tile that has finished
loading, so it comes from the browser's cache), else a plain placeholder. Its original is
fetched when the person moves to it, or as soon as a sideways swipe starts toward it, so the step
usually lands on a picture already on its way. With data saver on
(`navigator.connection.saveData`) a neighbour shows a placeholder and nothing is fetched until
the step. Rule: `neighbourSource` / `warmNeighbour` in `lightbox-nav.js`; tests in
`frontend/tests/image-viewer.test.js`.

A picture that does not load says so ("This picture could not be loaded.") with Retry; the
arrows still move on, and zoom and Copy image are hidden for it.

## Accessibility

A `role="dialog"` with `aria-modal`, named "Picture viewer"; the page behind is inert (the shell's ref-counted
`acquireInert` plus the tool windows' layer and tray, or every other child of `<body>` in Studio's own window) and Tab wraps inside. The picture's text
alternative is its prompt (else its caption, else its file name). The position ("Picture 3 of 12") goes to a
polite live region; the visual "3 / 12" is hidden from it. Every control is a named button, at least 44 px on a
touch screen. Focus returns to the opener (in the shell, to Studio's frame, whose tile keeps its own focus).

## Actions and the access model

An app's actions are buttons, not privileges. The viewer shows the label, closes, and hands back
`{type: 'dispatch:lightbox-action', action, id}` to the frame that asked (our origin only). Studio runs the same
function the tile's button runs, only for a picture it lists and an action it offers at that moment (the same
`can_send` / `can_clear` / reference conditions), and the server checks it exactly as before. No HTML is written
(every node is built with `el()`); transforms are CSSOM, which the style policy allows.

## Back

The viewer takes one history entry and the sheet a second (the shell's `historyPush`, or a small local copy of
the same contract in Studio's own window). Back pops the sheet, then the viewer; closing by ✕ or Esc gives the
entries back, and an entry left behind is stepped over, so Back never lands on a dead entry and never leaves the
page.

## What needs a real phone

The touch drive uses synthesised touch points (Chrome DevTools protocol) in headless Chromium: swipe, pull,
double tap and pinch are exercised there. Not checked: iOS Safari's edge-swipe-back competing with a swipe that
starts at the screen edge, the feel of the flick thresholds, and the browser's own pinch-zoom staying off
(`touch-action: none`) on iOS.
