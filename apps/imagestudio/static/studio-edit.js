// Image Studio — one part of a picture drawn anew.
//
// "Change a part" on a picture (in the grid, in the viewer, uploaded or from a chat) opens one
// dialog: ThemeForge's picture editor with only its brush, the words, and who draws it. The
// server (apps/imagestudio/edits.py) keeps each edit as a job of its own that outlives this page
// and a restart, so the page only shows how it stands: a tile that waits, draws, can be stopped,
// and after a failure begun again. It is offered while GET /edits names somebody who can do it.

import { api, t, el, toast } from '/static/js/app-sdk.js?v=19';
import { drawsInStyle, editChoices, editLine, isGenerateShortcut, startedEdit } from './studio-logic.js?v=21';

const API = '/api/apps/imagestudio';
/** How often the page asks how its edits stand. */
const LOOK_MS = 1500;

/** `page`: dialog(title, body, actions, onClose), closeDialog(), render(), finished(ids), status(text, error),
 *  spoken(text), dataUrl(file), hidden() (No-Image Mode), preferred() (the provider of the form), grid(). */
export function createEdits(page) {
  const E = { sources: [], jobs: [], timer: null };

  const possible = () => E.sources.length > 0 && !page.hidden();
  const open = () => E.jobs.filter((j) => j.state === 'queued' || j.state === 'running');

  /** What works now, and how the edits stand. The ones that are gone since last time are done. */
  async function load() {
    const was = open().map((j) => j.id);
    const r = await api(`${API}/edits`);
    const could = possible();
    E.sources = r.sources; E.jobs = r.jobs;
    const done = was.filter((id) => !r.jobs.some((j) => j.id === id));
    const failed = r.jobs.find((j) => j.state === 'failed' && was.includes(j.id));
    if (done.length) {
      await page.finished(done);
      page.status(t('edit.done')); toast(t('edit.done'));
    } else if (failed) {
      page.status(''); page.spoken(t('pending.failed', { error: failed.error }));
    }
    page.render(could !== possible());
    showLines();
    watch();
  }

  function watch() {
    clearTimeout(E.timer); E.timer = null;
    if (!open().length || document.hidden) return;
    E.timer = setTimeout(() => load().catch(watch), LOOK_MS);
  }

  /** How far each one is, written into its tile: a new tile each time would take the Stop button
   *  away from under the pointer. */
  function showLines() {
    for (const j of open()) {
      const tile = page.grid().tileOf(`edit-${j.id}`);
      const line = tile && tile.querySelector('.ui-gallery__words');
      if (line) line.textContent = t(...editLine(j));
    }
  }

  function item(j) {
    const over = j.state === 'failed' || j.state === 'cancelled';
    return {
      id: `edit-${j.id}`, edit: j.id, state: over ? 'failed' : 'busy', caption: j.prompt, meta: j.instead_of ? t('edit.instead', { refused: j.instead_of, way: j.way_name }) : j.way_name || j.way,
      note: j.state === 'failed' ? t('pending.failed', { error: j.error }) : j.state === 'cancelled' ? t('edit.stopped')
        : t(j.state === 'running' ? 'edit.drawing' : 'edit.waiting'),
    };
  }

  function tools(it) {
    if (it.state === 'busy') return [{ label: t('edit.stop'), run: () => ask(it.edit, 'cancel') }];
    return [{ label: t('pending.retry'), run: () => ask(it.edit, 'retry') }, { label: t('pending.dismiss'), run: () => ask(it.edit) }];
  }

  async function ask(id, what) {
    try { await api(`${API}/edits/${id}${what ? `/${what}` : ''}`, { method: what ? 'POST' : 'DELETE' }); } catch (e) { page.status(e.message, true); }
    await load().catch(watch);
  }

  /** The dialog for one picture: `ref` as /generate takes it, `src` what is shown. */
  async function begin(ref, src) {
    let who;
    try {
      [who] = await Promise.all([
        api(`${API}/edits/who`, { method: 'POST', body: { reference: { ...ref, data: undefined } } }), load()]);
    } catch (e) { page.status(e.message, true); return; }
    if (!possible()) { page.status(t('edit.none'), true); return; }
    const place = el('div', { class: 'st-edit-crop' });
    const words = el('textarea', { id: 'st-edit-words', rows: '2', placeholder: t('edit.words_hint') });
    const choices = editChoices(E.sources, page.preferred());
    const by = el('select', { id: 'st-edit-by' }, choices.map((c) => el('option', { value: c.value, text: c.parts.map((p) => (p.key ? t(p.key) : p.text)).join(' · ') })));
    const drawn = el('p', { class: 'st-edit-drawn', role: 'status' });
    const cost = el('p', { class: 'st-muted' });
    const why = el('p', { class: 'st-error', role: 'alert' });
    const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
    const go = el('button', { type: 'button', class: 'st-btn st-primary', text: t('edit.go') });
    const priced = () => {
      const s = E.sources.find((x) => x.id === startedEdit(by.value).provider);
      cost.textContent = s && s.price_note ? t('cost.note', { provider: s.label, note: s.price_note }) : '';
      cost.hidden = !cost.textContent;
      drawn.textContent = drawsInStyle(E.sources, by.value, who) ? t('edit.drawn_style') : '';
    };
    const send = async () => {
      if (go.disabled) return;
      why.textContent = '';
      go.disabled = true;
      try {
        const mask = await editor.mask({ whole: true });
        if (!mask) { why.textContent = t('edit.no_paint'); return; }
        if (!words.value.trim()) { why.textContent = t('edit.no_words'); words.focus(); return; }
        await api(`${API}/generate`, { method: 'POST', body: { prompt: words.value.trim(), reference: ref, mask: await page.dataUrl(mask), ...startedEdit(by.value) } });
        page.closeDialog();
        page.status('');
        await load().catch(watch);
      } catch (e) {
        why.textContent = e.message;
      } finally { go.disabled = false; }
    };
    cancel.addEventListener('click', page.closeDialog);
    go.addEventListener('click', send);
    by.addEventListener('change', priced);
    words.addEventListener('keydown', (e) => { if (isGenerateShortcut(e)) { e.preventDefault(); send(); } });
    priced();
    page.dialog(t('edit.title'), [
      el('p', { class: 'st-muted', text: t('edit.hint') }),
      el('div', { class: 'st-edit' }, [place, el('div', { class: 'st-edit-side' }, [
        el('label', { for: 'st-edit-words', text: t('edit.words') }), words,
        ...(choices.length > 1 ? [el('label', { for: 'st-edit-by', text: t('edit.by') }), by] : []), drawn, cost,
      ])]),
    ], [why, cancel, go], () => editor.destroy());
    const editor = window.UIComponents.crop(place, { src, tools: ['mask'], wheel: true, brush: 48 });
    const stage = place.querySelector('.ui-crop__stage');
    if (stage) stage.focus({ preventScroll: true });
  }

  function compare(r) {
    window.UIComponents.compare.open({ items: [{ src: r.before, label: t('edit.before') }, { src: r.url, label: t('edit.after') }] });
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden) load().catch(watch); else watch(); });
  return { load, possible, running: () => open().length, items: () => E.jobs.map(item), tools, begin, compare };
}
