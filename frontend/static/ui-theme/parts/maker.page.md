# maker: the smallest page

**A whole page**, scripts in this order. `ui-theme/` as it lies in a checkout of ThemeForge, the page beside it:

```html
<!doctype html><html lang="en" data-theme="purple"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="ui-theme/ui-theme-base.css"><link rel="stylesheet" href="ui-theme/ui-components.css"><link rel="stylesheet" href="ui-theme/ui-theme.css">
<link rel="stylesheet" href="ui-theme/parts/ui-stage.css"><link rel="stylesheet" href="ui-theme/parts/ui-maker.css">
<div id="maker"></div>
<script src="ui-theme/ui-theme.js"></script><script src="ui-theme/ui-components.js"></script><script src="ui-theme/parts/ui-stage.js"></script>
<script src="ui-theme/parts/ui-finder.js"></script><script src="ui-theme/parts/ui-painter.js"></script><script src="ui-theme/parts/ui-maker.js"></script>
<script>
  UIComponents.maker(document.getElementById('maker'), { finder: UIComponents.finder({ from: 'vendor/face-finder/', pets: 'vendor/pet-finder/' }) });
</script></html>
```

**Where the models are:** in a checkout `vendor/` lies beside `ui-theme/`, as above; `python -m forgeui refresh` puts it inside: `ui-theme/vendor/face-finder/`. Open the page through a server, not as a file.
`stage.supports().lips` says whether a character has a mouth that moves.

With an image service: `ui-painter.css` too, and `painter:` among the options ([painter.md](painter.md)); a small server for the key is in
[AVATARS.md](../AVATARS.md). `settings: true` lets the person name a service on the page.
