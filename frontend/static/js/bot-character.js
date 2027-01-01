// A bot's talking character: which one it has, the ThemeForge parts that show and make it, the
// row in Settings -> Characters -> Details and the page that makes one.
//
// Loaded on demand (characters-page.js, later the chat and the voice add-on), and the parts it
// loads are about 260 KB of script: nothing here is on the startup path. In code and routes it is
// a "rig" (here "character" already means "bot"); a person only ever reads "Talking character".
//
//   GET          <bot.rig.url>                       the stored character
//   PUT, DELETE  /api/bots/{id}/rig                  a household bot's
//   PUT, DELETE  /api/me/characters/{id}/rig         an own bot's
//   GET          /api/bots/{id}/rig/service          may a picture service help, and why not
//   POST         /api/bots/{id}/rig/look | /edit     ask it; edit is a job, polled and stoppable
//   PUT          /api/llm/image/plan-key             "the key in use belongs to a subscription"

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=25';
import { nimEnabled } from './nim.js?v=10';
import { forMaker, fromMaker, mouthOf, narrowOf, playThrough, shownAs, viewOf, withMouth, withView } from './character-kit.js?v=5';

export { mouthOf, narrowOf, shownAs, withMouth };

const enc = encodeURIComponent;
const APP = 'DisPatch';
const noImages = () => { try { return nimEnabled(); } catch { return false; } };

// ------------------------------------------------------------------ the parts

const PARTS = {
  stage: { file: 'ui-stage', css: true, ready: (ui) => !!(ui.stage && ui.stage.check) },
  rigs: { file: 'ui-rigs', ready: (ui) => !!(ui.stage && ui.stage.rigs && ui.stage.rigs.frog) },
  animals: { file: 'ui-animals', ready: (ui) => !!(ui.stage && ui.stage.rigs && ui.stage.rigs.owl) },
  finder: { file: 'ui-finder', ready: (ui) => !!ui.finder },
  maker: { file: 'ui-maker', css: true, ready: (ui) => !!ui.maker },
};
// The finder's models, ours: a picture never leaves the browser for them, and each is fetched when first needed.
const MODELS = '/static/ui-theme/vendor/';
const PART_DIR = '/static/ui-theme/parts/';
const loading = new Map();   // name -> promise; a failed one is forgotten, so it can be tried again
const failures = new Map();  // name -> count: a browser remembers a failed import() by its address

/** The part's sheet goes BEFORE ui-theme.css, like the parts index.html links. */
function addSheet(href, doc) {
  if (doc.querySelector(`link[href="${href}"]`)) return Promise.resolve();
  return new Promise((ok, no) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = () => ok();
    link.onerror = () => { link.remove(); no(new Error(`could not load ${href}`)); };
    const before = doc.querySelector('link[href*="ui-theme/ui-theme.css"]');
    if (before) before.before(link); else doc.head.append(link);
  });
}

/** Load a kit part when it is first needed (stage first: the others add to it). */
export function loadKit(name, deps = {}) {
  const part = PARTS[name];
  if (!part) return Promise.reject(new Error(`no such part: ${name}`));
  const win = deps.win || window;
  if (win.UIComponents && part.ready(win.UIComponents)) return Promise.resolve(win.UIComponents);
  if (loading.has(name)) return loading.get(name);
  const run = (async () => {
    if (name !== 'stage') await loadKit('stage', deps);
    const tries = failures.get(name) || 0;
    const sheet = part.css ? (deps.style || addSheet)(`${PART_DIR}${part.file}.css`, deps.doc || document) : null;
    await Promise.all([sheet, (deps.load || ((url) => import(url)))(`${PART_DIR}${part.file}.js${tries ? `?retry=${tries}` : ''}`)]);
    if (!win.UIComponents || !part.ready(win.UIComponents)) throw new Error(`${part.file} did not start`);
    return win.UIComponents;
  })();
  loading.set(name, run);
  run.then(() => loading.delete(name), () => { loading.delete(name); failures.set(name, (failures.get(name) || 0) + 1); });
  return run;
}

export { openTest } from './character-test.js?v=5';

// ------------------------------------------------------------------ which character

async function fetchRig(url) {
  const res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * The ONE answer to "what character does this bot have?": `{ rig, source, view, stored? }` ready for
 * UIComponents.stage (`stored`: the file as it is kept), or null. `bot` is anything with the server's `rig` field (a roster record or
 * a Characters row). The server has already decided which one wins. Under No-Image Mode: null,
 * without any request. Any failure: null, and the caller keeps showing the picture.
 */
export async function characterFor(bot, deps = {}) {
  const hidden = deps.noImages || noImages;
  const spec = bot && bot.rig;
  if (!spec || hidden()) return null;
  const kit = deps.loadKit || loadKit;
  try {
    let rig = null;
    let view = '';
    let stored = null;
    if (spec.kind === 'saved') {
      if (typeof spec.url !== 'string' || !spec.url.startsWith('/api/')) return null;
      const raw = await (deps.fetchRig || fetchRig)(spec.url);
      // Checked here as on the server: a picture is carried inside the file, never fetched.
      rig = (await kit('stage')).stage.check(raw, { dataOnly: true }).rig;
      view = viewOf(raw);
      stored = raw;
    } else if (spec.kind === 'animal' && typeof spec.name === 'string') {
      const rigs = (await kit(spec.name === 'frog' ? 'rigs' : 'animals')).stage.rigs;
      rig = Object.hasOwn(rigs, spec.name) ? rigs[spec.name] : null;
    }
    // Asked again: it may have been switched on while the file was on its way.
    return rig && !hidden() ? { rig, source: spec.source, view, ...(stored ? { stored } : {}) } : null;
  } catch (e) {
    console.warn(`[character] cannot be drawn: avatar ${e?.word || e?.message || e}`);
    return null;
  }
}

// ------------------------------------------------------------------ the row

/**
 * The "Talking character" row of a bot's Details: the character at the size it has beside a chat, with
 * Preview, Larger and Edit, how much of it shows and how it speaks. `call(method, url, opts)` is
 * profileReq, `confirm(o)` answers true / false. `onMake()` opens the maker, `onAdjust(row, stored)`
 * the maker with this character, `onTest(row, got)` the page that tries everything it can do, `onFile(row, file)` the page for a character from a file;
 * `onChanged()` follows a change or a removal. `sample(line, signal)`: its voice as a Blob, or null.
 * The page calls `update(row)` with each newer row and `destroy()` when the row goes.
 */
export function characterRow({ row, base, call, say, confirm, onMake, onAdjust, onTest, onFile, onChanged, sample = null, mayUseImages = false, deps = {} }) {
  let current = row;
  let shown;              // the `rig` the circle was last drawn for
  let bot = null;         // the live stage
  let drawn = null;       // what characterFor() gave for it
  let playing = null;     // the preview that runs: an AbortController
  let turn = 0;
  let gone = false;
  let pressed = '';       // the choice just made: the focus stays on it

  const id = `cpr-${String(row.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const button = (name, attrs = {}) => el('button', { type: 'button', class: `ui-btn cp-rig-${name}`, ...attrs });
  const holder = el('div', { class: 'cp-rig-stage', 'aria-hidden': 'true' });
  const line = el('p', { class: 'ui-setting__desc', role: 'status' });
  const doing = el('p', { class: 'cp-rig-doing', role: 'status' });
  const note = el('p', { class: 'ui-setting__desc cp-rig-stale', text: t('rig.stale'), hidden: 'hidden' });
  const play = button('preview', { onclick: () => preview() });
  const size = button('larger', { 'aria-pressed': 'false', text: t('rig.larger'), onclick: () => {
    const large = main.classList.toggle('is-large');
    size.setAttribute('aria-pressed', String(large));
  } });
  const edit = button('edit', { text: t('rig.edit'), onclick: () => onAdjust(current, drawn.stored) });
  const test = button('test', { text: t('rig.test'), onclick: () => { quiet(); onTest(current, drawn); } });
  test.hidden = !onTest;
  const main = el('div', { class: 'cp-rig-main', hidden: 'hidden' }, [holder, el('div', { class: 'cp-rig-side' }, [el('div', { class: 'set-actions' }, [play, size, test, edit]), doing])]);
  const choices = el('div', { class: 'cp-rig-choices', hidden: 'hidden' });
  const make = button('make', { onclick: () => onMake(current) });
  const remove = button('remove', { text: t('rig.remove') });
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: 'hidden', tabindex: '-1', 'aria-label': t('rig.choose_file') });
  const choose = button('choose', { text: t('rig.choose_file'), onclick: () => file.click() });
  const node = el('div', { class: 'ui-setting cp-block cp-rig', role: 'group', 'aria-labelledby': id }, [
    el('div', { class: 'ui-setting__label', id, text: t('rig.title') }),
    line, main, choices, note,
    el('div', { class: 'set-actions' }, [make, choose, remove, file])]);

  // ---- the preview

  const quiet = () => { if (playing) playing.abort(); playing = null; play.textContent = t('rig.preview'); doing.textContent = ''; };
  async function preview() {
    if (playing) { quiet(); return; }
    const mine = playing = new AbortController();
    play.textContent = t('rig.preview_stop');
    try {
      await playThrough({ ui: window.UIComponents, bot, rig: drawn.rig, line: t('rig.sample_line'), sample, signal: mine.signal,
        step: (name) => { doing.textContent = t(`rig.step_${name}`); } });
    } catch (e) {
      if (!mine.signal.aborted) console.warn(`[character] the preview stopped: ${e.message}`);
    }
    if (playing === mine) quiet();
  }

  // ---- the choices

  /** One choice: what it is about, its possible answers as buttons, and a line of its own. */
  const choice = (name, label, answers, now, next, says) => el('div', { class: 'cp-rig-choice', role: 'group', 'aria-label': label }, [
    el('span', { class: 'cp-rig-choice__label', text: label }),
    answers.length ? el('div', { class: 'ui-segmented' }, answers.map(([value, text]) => el('button', {
      type: 'button', 'aria-pressed': String(value === now), dataset: { [name]: value }, text,
      onclick: (e) => {
        if (value === now) return;
        pressed = `[data-${name}="${value}"]`;
        for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));      // seen at once; keeping it takes a moment
        change(next(value));
      } }))) : null,
    says ? el('p', { class: 'ui-setting__desc', text: says }) : null].filter(Boolean));

  function paintChoices(ui, { rig, source, stored }) {
    const mouth = mouthOf(rig);
    const own = source === 'own' && !!stored;
    const views = own && mouth ? ui.stage.views(stored) : [];
    const rows = [];
    if (views.length) rows.push(choice('view', t('rig.view_label'), views.map((v) => [v, t(`rig.view_${v}`)]), viewOf(stored), (v) => withView(stored, v)));
    if (mouth) {
      const mayChoose = own && (mouth.how === 'bent' || mouth.how === 'still');
      rows.push(choice('mouth', t('rig.mouth_label'), mayChoose ? [['bent', t('rig.mouth_moves')], ['still', t('rig.mouth_shut')]] : [], mouth.how,
        (how) => withMouth(stored, how), t(`rig.mouth_${mouth.how}`, { count: mouth.count })));
      if (mayChoose && mayUseImages) offerDrawn(rows.at(-1), turn);
    }
    choices.replaceChildren(...rows);
    choices.hidden = !rows.length;
    const at = pressed && choices.querySelector(pressed);
    if (at) at.focus({ preventScroll: true });
    pressed = '';
  }

  /** Drawn mouths are better than a bent one: the step to them, or why there is none. */
  async function offerDrawn(to, mine) {
    const svc = await call('GET', `/api/bots/${enc(current.id)}/rig/service`).catch(() => null);
    if (gone || mine !== turn || !svc) return;
    to.append(svc.available
      ? el('div', { class: 'cp-rig-offer' }, [button('draw', { text: t('rig.draw_mouth'), onclick: () => onAdjust(current, drawn.stored) }), el('p', { class: 'ui-setting__desc', text: t('rig.draw_hint') })])
      : el('p', { class: 'ui-setting__desc', text: svc.message }));
  }

  /** One thing of a stored character changed here: kept at once, like every choice in Settings. */
  async function change(next) {
    for (const b of choices.querySelectorAll('button')) b.disabled = true;
    try {
      await keep({ call, base, rig: next });
      if (onChanged) await onChanged({ quiet: true });
    } catch (e) {
      say(e.message, true);
      if (!gone) show();
    }
  }

  // ---- drawing it

  const clear = (which) => { if (which) { try { which.destroy(); } catch { /* already gone */ } } };
  const stop = () => {
    turn += 1;
    quiet();
    clear(bot);
    bot = drawn = null;
    holder.replaceChildren();
    main.hidden = choices.hidden = true;
  };

  async function show() {
    const mine = turn += 1;
    quiet();
    const spec = current.rig;
    const from = () => (spec.source === 'template' ? t('rig.from_template') : spec.source === 'pack' ? t('rig.from_pack') : '');
    line.textContent = spec ? from() : t('rig.none');
    line.hidden = !line.textContent;
    if (!spec) { stop(); return; }
    const got = await (deps.characterFor || characterFor)(current, deps);
    if (gone || mine !== turn) return;
    if (got) {
      let next = null;
      try {
        const ui = await (deps.loadKit || loadKit)('stage');
        if (gone || mine !== turn) return;
        // The one before stays until the new one has drawn.
        const place = el('div', { class: 'cp-rig-place' });
        place.style.setProperty('--dp-narrow', String(narrowOf(got.rig, got.view)));
        holder.append(place);
        next = ui.stage(place, { avatar: got.rig, name: current.name, personality: { sleep: false }, ...shownAs(got.view) });
        main.hidden = false;
        if (next.ready) await next.ready;
        if (gone || mine !== turn) { clear(next); place.remove(); return; }
        clear(bot);
        holder.replaceChildren(place);
        bot = next;
        drawn = got;
        edit.hidden = !(got.source === 'own' && got.stored && mouthOf(got.rig) && onAdjust);
        make.hidden = !edit.hidden;
        paintChoices(ui, got);
        return;
      } catch { clear(next); /* said below */ }
    }
    stop();
    make.hidden = false;
    line.textContent = t('rig.broken');
    line.hidden = false;
  }

  function paint() {
    const own = !!current.rig && current.rig.source === 'own';
    make.textContent = t(own ? 'rig.again' : 'rig.make');
    make.hidden = own;                                    // Edit opens it; where it cannot, show() brings this back
    remove.hidden = !own;
    note.hidden = !(current.rig && current.rig_stale);   // the server knows, also after a reload
    const key = JSON.stringify(current.rig || null);
    if (key !== shown) { shown = key; show(); }
  }

  file.addEventListener('change', () => {
    const [chosen] = file.files;
    file.value = '';                       // the same file can be chosen again
    if (chosen) onFile(current, chosen);
  });

  remove.addEventListener('click', async () => {
    if (!(await confirm({ title: t('rig.remove_title'), body: t('rig.remove_body', { name: current.name }), okText: t('rig.remove'), danger: true }))) return;
    remove.disabled = true;
    try {
      const out = await call('DELETE', base);
      // said only when it happened: a removal, or nothing of its own left to remove
      if (out && (out.removed === true || !(out.rig && out.rig.source === 'own'))) say(t('rig.removed'));
      if (onChanged) await onChanged();
    } catch (e) {
      say(words(e), true);
    } finally {
      remove.disabled = false;
    }
  });

  quiet();
  paint();
  return {
    node,
    update(next) { if (!gone && next) { current = next; paint(); } },
    focus() { try { (main.hidden ? make : play).focus(); } catch { /* ignore */ } },
    destroy() { gone = true; stop(); },
  };
}

const words = (e) => String((e && e.message) || e || '').replace(/^\d{3}:\s*/, '');

// ------------------------------------------------------------------ the two service calls

const pause = (ms, signal) => new Promise((ok, no) => {
  const off = () => { clearTimeout(timer); no(new DOMException('stopped', 'AbortError')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', off); ok(); }, ms);
  signal.addEventListener('abort', off, { once: true });
});

// how long the server keeps a finished drawing; asking again after a dropped line is free
const KEPT_MS = 20 * 60 * 1000;

/**
 * The maker's `edit` (from a picture) and `create` (from words, no picture): start a job, ask every 2 s, hand back the picture. The POST is sent ONCE and
 * never again (it may have been paid for); only the asking is repeated after a dropped connection
 * or a 5xx, for as long as the server keeps a result. A 4xx ends it.
 * Stop (the signal) deletes the job, also one whose number arrives after the press.
 */
export async function editPicture({ call, url, pictures = [], prompt, aspect, signal, start = ['edit', { pictures, prompt, aspect }], wait = pause, now = Date.now }) {
  const stopped = () => new DOMException('stopped', 'AbortError');
  if (signal.aborted) throw stopped();
  const { job } = await call('POST', `${url}/${start[0]}`, { json: start[1], timeoutMs: 120000 });
  const at = `${url}/edit/${enc(job)}`;
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    Promise.resolve(call('DELETE', at)).catch(() => {});
  };
  if (signal.aborted) { drop(); throw stopped(); }
  signal.addEventListener('abort', drop, { once: true });
  try {
    let since = null;                          // when the asking began to fail
    for (;;) {
      await wait(2000, signal);
      let out;
      try {
        out = await call('GET', at);
      } catch (e) {
        if (signal.aborted || (e && e.status >= 400 && e.status < 500)) throw e;
        since ??= now();
        if (now() - since > KEPT_MS) throw e;
        continue;
      }
      if (signal.aborted) throw stopped();
      since = null;
      if (out.state === 'running') continue;
      drop();                                  // answered: the server need not keep it
      if (out.state === 'done' && out.picture) return out.picture;
      throw new Error(out.message || t('rig.draw_failed'));
    }
  } finally {
    signal.removeEventListener('abort', drop);
  }
}

async function lookAtPicture({ call, url, picture, prompt, signal }) {
  const asked = call('POST', `${url}/look`, { json: { picture, prompt }, timeoutMs: 120000 });
  const stopped = new Promise((_, no) => signal.addEventListener('abort', () => no(new DOMException('stopped', 'AbortError')), { once: true }));
  return (await Promise.race([asked, stopped])).text;
}

// ------------------------------------------------------------------ the maker page

/** The kit's words, its names of faces and sheets among them, in the reader's language. */
function kitWords(maker) {
  return { words: Object.fromEntries(Object.keys(maker.words).map((k) => [k, t(`rig.maker.${k}`)])) };
}

/** What Save sends: a reason a person can read, as the kit's bar shows it. The name stays: the kit tells "no answer" by it. */
async function keep({ call, base, rig }) {
  try {
    return (await call('PUT', base, { json: rig, timeoutMs: 120000 })) || { ok: true };
  } catch (e) {
    throw Object.assign(new Error(words(e)), { name: (e && e.name) || 'Error' });
  }
}

/**
 * A character from a file: shown large, and kept by the same bar with the same words as in the
 * maker. `done` as for openMaker(). What is kept is the file's content as it is.
 */
export function openImport({ host, row, base, file, call, say, deps = {} }) {
  let bot = null;
  let raw = null;
  let dead = false;
  let resolve;
  const done = new Promise((ok) => { resolve = ok; });
  const kit = (key, more) => t(`rig.maker.${key}`, more);
  const word = (key, more) => kit(key, { name: kit('named', { name: row.name }), app: APP, ...more });
  const back = el('button', { type: 'button', class: 'ui-btn ui-btn--ghost cp-rig-back', text: t('common.back'), onclick: () => finish(null) });
  const heading = el('h4', { class: 'set-card-title cp-rig-heading', tabindex: '-1', text: t('rig.page_title', { name: row.name }) });
  const says = el('span', { class: 'ui-savebar__text', role: 'status' });
  const save = el('button', { type: 'button', class: 'ui-btn ui-btn--primary cp-rig-save', text: word('useIn') });
  const bar = el('div', { class: 'ui-savebar', hidden: 'hidden' }, [says, save]);
  const problem = el('p', { class: 'ui-error', role: 'alert', hidden: 'hidden' });
  const holder = el('div', { class: 'cp-rig-shown' });
  host.replaceChildren(el('div', { class: 'cp-rig-page' }, [
    el('div', {}, [back]), heading, bar, problem, holder, el('p', { class: 'muted cp-rig-file', text: file.name })]));
  try { heading.focus(); } catch { /* ignore */ }

  function finish(value) {
    if (dead) return;
    dead = true;
    if (bot) { try { bot.destroy(); } catch { /* already gone */ } }
    host.replaceChildren();
    resolve(value);
  }
  const set = (state, text) => {
    bar.hidden = false;
    bar.dataset.state = state;
    says.textContent = text;
    save.toggleAttribute('aria-busy', false);
    if (state === 'saving') save.setAttribute('aria-busy', 'true');
  };

  save.addEventListener('click', async () => {
    if (save.getAttribute('aria-busy')) return;
    set('saving', word('saving'));
    try {
      const out = await keep({ call, base, rig: raw });
      if (!dead) say(t('rig.saved'));
      finish(out);
    } catch (e) {
      const why = /^(TypeError|TimeoutError|AbortError)$/.test(e.name) || !e.message ? word('noAnswer') : e.message.replace(/[.\s]+$/, '');
      set('error', word('notSaved', { why }));
    }
  });

  (async () => {
    try {
      const ui = await (deps.loadKit || loadKit)('stage');
      raw = JSON.parse(await file.text());
      const { rig } = ui.stage.check(raw, { dataOnly: true });
      if (dead) return;
      bot = ui.stage(holder, { avatar: rig, name: row.name, personality: { sleep: false }, ...shownAs(viewOf(raw)) });
      set('ready', word('unsavedIn'));
      save.focus();
    } catch (e) {
      problem.textContent = t(e && e.word === 'large' ? 'rig.file_large' : 'rig.file_bad');
      problem.hidden = false;
    }
  })();
  return { done, destroy: () => finish(null) };
}

/**
 * The maker, filling `host`. `done` resolves with the server's answer after "Save to DisPatch" kept
 * it, or null after Back / `destroy()`. Nothing is stored before that press; the kit's bar says why a save failed. `destroy()` (a lock,
 * No-Image Mode, leaving Settings) also stops whatever the service is doing. `from`: a stored
 * character to go on with. `sample(line, signal)`: the bot's voice as a Blob, or null.
 */
export function openMaker({ host, row, base, call, say, from = null, sample = null, mayUseImages = false, deps = {} }) {
  const url = `/api/bots/${enc(row.id)}/rig`;
  let maker = null;
  let ui = null;
  let offered = null;                         // what the services said, for a maker built again
  let dead = false;
  let resolve;
  const done = new Promise((ok) => { resolve = ok; });

  const back = el('button', { type: 'button', class: 'ui-btn ui-btn--ghost cp-rig-back', text: t('common.back'), onclick: () => finish(null) });
  const heading = el('h4', { class: 'set-card-title cp-rig-heading', tabindex: '-1', text: t('rig.page_title', { name: row.name }) });
  const service = el('div', { class: 'cp-rig-service' });
  // The kit cannot see whether a picture is drawn, and draws a mouth differently for each: the person says it.
  const drawn = el('input', { type: 'checkbox', class: 'ui-checkbox', checked: 'checked' });
  const kind = el('label', { class: 'ui-check cp-rig-kind', hidden: 'hidden' }, [drawn, el('span', { text: t('rig.is_drawing') })]);
  drawn.addEventListener('change', () => {
    const made = maker?.made?.rig || from;
    from = made && { ...forMaker(fromMaker(made)), maker: { ...forMaker(fromMaker(made)).maker, style: drawn.checked ? 'drawn' : '' } };
    build(offered);
  });
  const box = el('div', { class: 'cp-rig-maker' }, [el('p', { class: 'muted', text: t('chars.loading') })]);
  const problem = el('p', { class: 'ui-error', role: 'alert', hidden: 'hidden' });
  host.replaceChildren(el('div', { class: 'cp-rig-page' }, [el('div', {}, [back]), heading, service, kind, box, problem]));
  try { heading.focus(); } catch { /* ignore */ }

  function finish(value) {
    if (dead) return;
    dead = true;
    if (maker) { maker.destroy(); maker = null; }
    host.replaceChildren();
    resolve(value);
  }
  const fail = (text) => { problem.textContent = text || ''; problem.hidden = !text; };

  /** Kept as the maker made it, its notes for the next time (`maker`) included. */
  async function accept({ rig }) {
    const out = await keep({ call, base, rig: fromMaker(rig) });
    if (dead) return;
    say(t('rig.saved'));
    finish(out);
  }

  /** "Save as a file" in the maker: a file may be passed on, so the picture it was made from stays here. */
  box.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[download]');
    if (!link || !maker?.made) return;
    e.preventDefault();
    const { maker: _notes, ...rig } = fromMaker(maker.made.rig);
    const url = URL.createObjectURL(new Blob([JSON.stringify(rig)], { type: 'application/json' }));
    el('a', { href: url, download: link.download }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }, true);

  function build(svc) {
    if (maker) maker.destroy();
    box.replaceChildren();
    offered = svc;
    const helped = !!(svc && svc.available);
    kind.hidden = !helped && !(svc && svc.fill);
    const draw = (q) => editPicture({ call, url, wait: deps.wait, ...q });
    const fill = ({ image, mask, prompt, avoid = '', strength, style = '', signal }) => draw({ signal, start: ['fill', { picture: image, mask, prompt, avoid, strength, style }] });
    maker = ui.maker(box, {
      // without a picture of its own there is nothing to fetch: the person chooses one
      picture: from ? '' : String(row.avatar || '').startsWith('/') ? `/api/bots/${enc(row.id)}/avatar/full` : '',
      name: (from && from.name) || row.name,
      voice: sample ? ({ text, signal }) => sample(text, signal) : null,
      app: APP,
      finder: ui.finder({ from: `${MODELS}face-finder/`, pets: `${MODELS}pet-finder/` }),
      ...kitWords(ui.maker),
      onAccept: accept,
      // It talks from the start, with the mouth of its picture bent; with a service the maker offers to draw one.
      bends: true,
      frame: { size: parseFloat(window.getComputedStyle(document.body).getPropertyValue('--dp-dock-size')) || 168, personality: { sleep: false } },
      style: drawn.checked ? 'drawn' : '',
      // The household's own image server, where there is one, draws under a mask: what lies under a chest, and mouth
      // and eyes alone. The service below draws the whole picture again. With both, the person picks (the kit's panel).
      ...(svc && svc.fill ? {
        under: { name: t('rig.image_server'), seconds: 20, can: { edit: true, mask: true }, edit: fill },
        faces: { name: t('rig.image_server'), seconds: 30, parallel: 1, says: 'caption', can: { edit: true, mask: true },
          edit: (q) => fill({ ...q, style: drawn.checked ? 'drawn' : 'film' }) },
      } : {}),
      ...(helped ? {
        price: typeof svc.price === 'number' ? svc.price : 0.043,
        plan: true,
        seconds: 35,
        provider: svc.provider || 'MiniMax',
        look: (q) => lookAtPicture({ call, url, ...q }),
        edit: draw,
        create: draw,
      } : {}),
    });
    if (from) maker.open(forMaker(from));
  }

  const askService = async () => {
    if (!mayUseImages) return null;
    try { return await call('GET', `${url}/service`); } catch { return null; }   // by hand, then
  };

  /** Why there is no help from a service: a question for who may answer it, else one quiet line. */
  function explain(svc) {
    service.replaceChildren();
    if (!svc || svc.available) return;
    if (svc.reason === 'confirm_plan' && svc.may_confirm) {
      const yes = el('button', { type: 'button', class: 'ui-btn cp-rig-plan', text: t('rig.plan_yes') });
      yes.addEventListener('click', async () => {
        yes.disabled = true;
        fail('');
        try {
          await call('PUT', '/api/llm/image/plan-key');
          const next = await askService();
          if (dead) return;
          explain(next);
          if (next && next.available) build(next);
          try { heading.focus(); } catch { /* ignore */ }
        } catch (e) {
          if (!dead) { fail(words(e)); yes.disabled = false; }
        }
      });
      service.append(el('p', { class: 'ui-setting__desc', text: t('rig.plan_question') }), yes);
    } else if (svc.message) {
      service.append(el('p', { class: 'ui-setting__desc', text: svc.message }));
    }
  }

  async function start() {
    fail('');
    try {
      const kit = deps.loadKit || loadKit;
      await kit('stage');
      await kit('finder');
      ui = await kit('maker');
      const svc = await askService();
      if (dead) return;
      explain(svc);
      build(svc);
    } catch {
      if (dead) return;
      const again = el('button', { type: 'button', class: 'ui-btn cp-rig-retry', text: t('common.retry'), onclick: () => start() });
      box.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: t('rig.load_failed') }), again);
    }
  }
  start();

  return { done, destroy: () => finish(null) };
}
