# The conversation on touch (2026-12 UI round)

Two rules here are judgment calls on devices this repo cannot test. This note says what was decided and why.

## Enter on a touch-only device

"Touch-only" is `(pointer: coarse) and not (any-pointer: fine)` (`touchOnly()` in `main.js`): a phone, or a tablet
with no mouse or trackpad. There:

- **Enter** is a new line. A screen keyboard has no Shift+Enter, so if Enter sent, a message could not have two
  lines.
- **Ctrl+Enter / Cmd+Enter** sends. A tablet with a keyboard and no trackpad (an iPad with a keyboard folio, an
  Android or ChromeOS tablet with a keyboard cover) reports touch-only too; without this, no key would send there.
- **Send** sends.
- An Enter that confirms an input-method word (`isComposing`, Japanese, Chinese and others) never sends, anywhere.

With a mouse or trackpad (`any-pointer: fine`), Enter sends, Ctrl/Cmd+Enter and Shift+Enter make a new line, as
before.

### Why Enter does not switch to "send" once a hardware keyboard shows itself

We looked for a signal that a physical keyboard is in use and found none that is reliable:

- **Key events.** iOS screen keyboards send ordinary `keydown` events with real `key` values; Android ones mostly
  send `Unidentified` / 229, but keyboards with arrow or Tab keys of their own exist. A modifier key or Tab is a
  hint, not proof. (Not measured on devices here.)
- **`navigator.keyboard`** (Chromium only) gives a layout map whether or not a keyboard is attached, and nothing at
  all on iOS.
- **Pointer media queries** describe pointers, not keyboards: attaching a keyboard folio changes neither
  `pointer` nor `any-pointer`.
- **The visual viewport** shrinking is a hint that a screen keyboard is up, not proof that a hardware one is
  absent: floating and split screen keyboards barely change it.
- **User-agent strings** are not used.

A wrong guess is not symmetric. If Enter is wrongly made a new line, the person types one modifier. If Enter is
wrongly made a send, a half-written message goes to the family. So the rule stays fixed per device class, and the
tablet-with-keyboard case gets Ctrl/Cmd+Enter, which no screen keyboard produces by accident.

## Message actions on touch

- **Press and hold belongs to the system.** It selects text (a phone number, one line of a recipe), shows the
  system's callout, and nothing in DisPatch cancels `contextmenu` or runs a timer. An earlier draft opened a sheet
  on a long press. That cost Android its text selection and drew a sheet over iOS's selection handles.
- **A tap on a message** shows its Copy and ⋯. A tap that ends a text selection, or lands on a link, picture,
  code block or a control inside the message, is left to that element.
- **⋯ on touch** opens every action (Copy, 👍 👎, Reply, Edit, Regenerate on the newest reply, Delete…) as a sheet
  at the bottom edge.
- **Quiet, not hidden.** Until a tap, ⋯ is faint on every row and Copy is transparent. Both stay operable, in the
  accessibility tree and focusable, so a screen reader reaches them without a tap. Focus inside the row
  (`:focus-within`) shows them.
- **Without `:has()`.** Older engines (Safari before 15.4, Firefox before 121) drop a whole selector list that
  contains `:has()`. The rules that need it (the newest reply, an open ⋯) are a rule of their own; the tap, focus
  and open-notice rules do not depend on it. The phone's tab bar hides in a conversation by `body.view-chat`, which
  `setView()` sets, never by `body:has(...)`.
