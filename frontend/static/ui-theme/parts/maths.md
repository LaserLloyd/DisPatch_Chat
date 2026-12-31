# maths

Formulas in TeX, drawn as MathML by the browser. Files: `ui-maths.js`, `ui-maths.css`, and the folder `vendor/temml/`. Needs: core. An add-on to [markdown](markdown.md), and of use without it. No pack has it.

**To add it:** put `"maths"` among the `parts` in `forgeui.json` and run `python -m forgeui refresh`; it brings the part and `vendor/temml/`. By hand: copy both, the folder with its two licences.

```html
<link rel="stylesheet" href="/static/ui-theme/parts/ui-maths.css">
<script src="/static/ui-theme/parts/ui-maths.js" defer></script>
```

That is all for messages: `markdown`, and `chat` with it, draws `$a^2$`, `$$ … $$`, `\( … \)`, `\[ … \]` and code blocks of the language `math`. `maths: false` in its options keeps to plain signs.

**Anywhere else:**

```html
The area is <span data-ui-maths>\pi r^2</span>.
<div data-ui-maths="block">\int_0^1 x^2\,dx = \frac{1}{3}</div>
```

```js
const formula = UIComponents.maths(host, 'E = mc^2', { block: true });
formula.tex = 'E^2 = (mc^2)^2 + (pc)^2';       // another one in its place
formula.state;                                  // 'waiting', 'done' or 'broken'
```

**In `markdown.html()`** a formula comes as signs or source, and `UIComponents.init(div)` draws it once it is in place: what lays it out would not survive as text under a strict content policy.

**Where the library is:** in `vendor/temml/` beside `parts/`, where a refresh puts it. Elsewhere: `<script src="…/ui-maths.js" data-temml="/lib/temml/">`, or `UIComponents.maths.from = '/lib/temml/'` before the first formula. Nothing is fetched until there is a formula: then 180 kB, and the font (550 kB) where the device does not have STIX Two Math.

**Built in, do not write again:** the colour and size of the text around it, in every theme (`--ui-maths-size` for another size, 1.12em); a wide formula scrolls by itself, by keyboard too; one that cannot be read shows its source; copying gives the TeX, with its dollars when words go with it; screen readers get MathML; while an answer arrives a formula shows as written until it is whole, then stays; until the library is there, or when it cannot be fetched, plain signs or the source stand in its place.

**What it understands:** nearly all of LaTeX's maths and AMS: fractions, matrices, `align`, `cases`, `\text`, `\color`. Not `\href` and `\includegraphics`, which a message could use to reach out. The list: temml.org.

**Do not** put a formula into a title, a tab or a button: write the signs there.
