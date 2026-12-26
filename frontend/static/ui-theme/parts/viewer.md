# viewer

Full-screen pictures and videos: swipe or arrow keys between them, wheel, double tap and pinch to zoom, a panel with details and actions, pull down to close. Files: `ui-viewer.js`, `ui-viewer.css`. Needs: core, `ui-layers.js`.

**From links.** Links with the same `data-ui-view` value are one album. Without the script the link opens the file.

```html
<a href="full/1.jpg" data-ui-view="trip"><img src="small/1.jpg" alt="Harbour at dusk"></a>
<a href="full/2.jpg" data-ui-view="trip"><img src="small/2.jpg" alt="The old crane"></a>
```

**From script**, for details and your own actions:

```js
UIComponents.viewer({
  items: [{
    src: 'full/1.jpg', thumb: 'small/1.jpg', alt: 'Harbour at dusk',
    name: 'harbour.jpg',                              // shown, and the name when saved
    video: false,                                     // true for a video whose address does not say so
    details: [{ label: 'Size', value: '1920 x 1080' }],
    text: 'A longer text with a copy button', textLabel: 'Prompt', copyLabel: 'Copy prompt',
    data: 17                                          // yours, handed back to onAction
  }],
  index: 0,
  actions: [{ id: 'use', label: 'Use again', icon: 'refresh' }, { id: 'delete', label: 'Delete', icon: 'trash', danger: true }],
  onAction: (id, data, item) => {}                    // the viewer has closed by then
});                                                   // the dialog, or null: nothing to show
```

An item may also be just an address. Addresses other than http, https, blob and picture or video data are dropped.

**Built in, do not write again:** the ends stop, neighbours load ahead, a small picture shows until the large one is there, Retry when one fails, download, copy the picture, open in a new tab, controls that fade while you look, Escape goes back one step (zoom, options, viewer), phone Back closes, focus returns to where it was, right-to-left, reduced motion, 44 px targets.

**Style:** the ground is black in every theme, because pictures are judged on black; the options panel follows the theme.

**Do not** build a second full-screen picture, ask "are you sure" inside it (do that in `onAction`, after it closed), or put private text in `alt`.

`actions` can also be a function, `(data, item) => [...]`: then each picture has its own buttons. `loop: false` on an item plays a video once.
