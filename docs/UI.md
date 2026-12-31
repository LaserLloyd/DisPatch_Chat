# How the DisPatch interface works

One page of plain modules, no build step: `frontend/static/index.html` and `frontend/static/js/`.
[development.md](development.md) has the rules for versions and the offline cache.

<!-- themeforge:start 2.6.3, generated: change ThemeForge, not this -->
## Shared parts in this repository

Copied from ThemeForge 2.6.3 into `frontend/static/ui-theme/`. **Never edit files there.**

| Part | Use it for | Directions |
|---|---|---|
| core | themes, buttons, fields, lists, dialogs, menus, toasts, settings | `frontend/static/ui-theme/parts/core.md` |
| menus | menus from a list, right-click menus, search and pick, a command palette, shortcuts | `frontend/static/ui-theme/parts/menus.md` |
| layers | the phone's Back button, dragging and swiping for your own panels | `frontend/static/ui-theme/parts/layers.md` |
| viewer | any file full screen: pictures and video with swipe and zoom, sound, PDF, your own views, a card for the rest | `frontend/static/ui-theme/parts/viewer.md` |
| files | files dropped, pasted or chosen, with small pictures, progress and retry | `frontend/static/ui-theme/parts/files.md` |
| composer | the box a message is written in: grows, files, quotes, drafts for each chat, menus on / and @, Send and Stop | `frontend/static/ui-theme/parts/composer.md` |
| waits | what to show while something takes time: thinking, drafting, loading, queued | `frontend/static/ui-theme/parts/waits.md` |
| lists | lists put in order by dragging, tables that sort and filter | `frontend/static/ui-theme/parts/lists.md` |
| picker | a bar of characters, voices, models or accounts to choose from | `frontend/static/ui-theme/parts/picker.md` |
| stage | a character in a circle that listens, thinks and talks, from a picture or a rig | `frontend/static/ui-theme/parts/stage.md` |
| rigs | two ready characters for the stage: a person and a pixel frog | `frontend/static/ui-theme/parts/rigs.md` |
| animals | eleven more characters for the stage: owl, penguin, tortoise, bee, bat, octopus, lobster, duck, cat, dog, robot | `frontend/static/ui-theme/parts/animals.md` |
| maker | make such a character from any picture: a photo, a drawing, an animal | `frontend/static/ui-theme/parts/maker.md` |
| thinking | a model's reasoning told apart from its answer, whatever marks it uses, and the box it is shown in | `frontend/static/ui-theme/parts/thinking.md` |
| markdown | the text of a message: Markdown, role play or your own rules, drawn steadily while it arrives | `frontend/static/ui-theme/parts/markdown.md` |
| finder | find the face in a picture, in the browser: eyes, brows, mouth, chin, and what is background | `frontend/static/ui-theme/parts/finder.md` |
| themes | choosing a theme from small live pictures, matching the system, trying one on | `frontend/static/ui-theme/parts/themes.md` |
| colour | a theme from one colour that people make for themselves, kept on the device; a card for it in the part themes | `frontend/static/ui-theme/parts/colour.md` |
| comfort | settings for text size, line spacing, font, density, contrast and motion, on every page before it is drawn | `frontend/static/ui-theme/parts/comfort.md` |
| gallery | a grid of pictures, videos and files: loads as you scroll, opens in the viewer, choosing several, days, a strip | `frontend/static/ui-theme/parts/gallery.md` |
| compare | two pictures or videos against each other: a divider, side by side, see-through, by turns, what differs | `frontend/static/ui-theme/parts/compare.md` |
| crop | cut, turn, straighten and flip a picture, light and colours, a painted mask; a file field that crops | `frontend/static/ui-theme/parts/crop.md` |
| diff | what changed between two texts or in a patch: one column or side by side, words marked, the rest folded | `frontend/static/ui-theme/parts/diff.md` |
| approvals | what an agent wants to do, for a person to allow once, always or not, with the command or the change it is about | `frontend/static/ui-theme/parts/approvals.md` |
| maths | formulas in TeX, in messages by itself and anywhere on a page; an add-on to markdown | `frontend/static/ui-theme/parts/maths.md` |

- Read the one page above that you need, never the scripts and stylesheets themselves.
- Something else needed? `frontend/static/ui-theme/parts/index.md` lists every part; add its name to `parts` in `forgeui.json`.
- Colours, sizes and order on the page: only the `var(--...)` names in `core.md`.
- Wrong in a shared part? Fix it in ThemeForge, then refresh. Needed only here? This app's own files.
- `python scripts/themeforge/check.py`: finds a copied file that was edited, is missing or is out of date.
- Update: `python -m forgeui refresh <this folder>` from a ThemeForge checkout or the installed package. Undo: revert that one commit. `forgeui.lock.json` says what is here.
<!-- themeforge:end -->
