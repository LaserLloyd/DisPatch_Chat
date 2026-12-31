// The kit's save bar (`.ui-savebar`) for a long form: it appears as soon as a field differs from
// what is stored, stays in view, and has Save and Discard. The kit writes its words and shows the
// error text of a rejected save. Put `data-ui-save="off"` on whatever saves by itself.

import { el } from './util.js?v=25';

/**
 * `watch` holds the fields; the bar is appended to it.
 *   onSave()     resolve when stored; throw an Error carrying the sentence to show; `false` keeps the changes
 *   onDiscard()  after the fields are back to what is stored
 *   mirror()     a string standing for what is no plain field (a chosen picture, a list of rows)
 *   unsaved      the form opens with something not stored yet, so the bar is there at once
 * Returns { node, update(), save(), discard(), dirty() }.
 */
export function saveBarFor(watch, { onSave, onDiscard, mirror, unsaved = false } = {}) {
  let pending = false;
  const mark = mirror || unsaved
    ? el('input', { type: 'text', class: 'ui-savebar-mirror', hidden: 'hidden', tabindex: '-1', 'aria-hidden': 'true' }) : null;
  const sync = () => { if (mark) mark.value = `${mirror ? mirror() : ''}${pending ? '*' : ''}`; };
  const save = el('button', { type: 'button', class: 'ui-btn ui-btn--primary', 'data-ui-save': '' });
  const node = el('div', { class: 'ui-savebar', hidden: 'hidden' }, [
    el('span', { class: 'ui-savebar__text' }),
    el('button', { type: 'button', class: 'ui-btn', 'data-ui-discard': '' }),
    save,
  ]);
  sync();
  if (mark) watch.append(mark);
  watch.append(node);
  const bar = window.UIComponents.saveBar(node, {
    watch,
    guard: false,
    async onSave() {
      if (await onSave() === false) return false;
      // The kit's own bookkeeping would count a field the save emptied (a key, a PIN) as changed,
      // and add its "Saved" toast to the screen's. What the form holds now is what is saved.
      sync();
      bar.reset();
      return false;
    },
    onDiscard() {
      if (onDiscard) onDiscard();
      sync();
    },
  });
  // A click or a script can change what no input event reports.
  const update = () => {
    if (save.getAttribute('aria-busy')) return;
    sync();
    bar.update();
  };
  for (const type of ['input', 'change', 'click']) watch.addEventListener(type, (e) => { if (!node.contains(e.target)) update(); });
  if (unsaved) { pending = true; update(); }
  return { node, update, save: bar.save, discard: bar.discard, dirty: bar.dirty };
}
