// Image Studio — the page (/apps/imagestudio/).
//
// One form, one grid. The server (apps/imagestudio/backend.py) owns the
// provider call and the key; this page only sends the request the form
// describes and shows what comes back. Pictures open in the app's one picture
// viewer (ThemeForge's, through js/gallery.js: zoom, pan, swipe, arrows, the options sheet with
// this page's own actions, Esc, Back). In the shell the page asks the shell to
// open it (app-sdk lightbox()); in its own tab or window (the shell's "Open in a
// new tab") the page opens the same module itself.
//
// No-Image Mode: with the shell's flag set (localStorage 'dispatch-nim') the
// grid shows labelled placeholders and never creates an <img>, so nothing is
// fetched; the lightbox refuses too.

import {
  api, t, ready, theme, toast, lightbox, el, railIcon, RAIL_ICONS, win, lang, onMessage, ownWindow,
} from '/static/js/app-sdk.js?v=18';
import { openGallery, loadViewerStrings, normalizeGalleryRequest } from '/static/js/gallery.js?v=3';

/** A 403: this profile may not use Image Studio (4.0; 3.x sent a Safe-Mode DecoyError). */
const refused = (e) => !!e && e.status === 403;
import {
  PROMPT_MAX, PROMPT_HARD_MAX, isGenerateShortcut, shortcutLabel, promptStatus, canGenerate, longPromptNote, clampCount,
  buildRequest, cropRect, defaultCropPos, avatarSquare, galleryItems, isMetered,
  SORTS, normalizeSort, sortRows, canStartAnother, SHORTCUT_DEBOUNCE_MS,
  DELETE_SCOPES, normalizeScope, deleteConfirmKey, sendMetadata, DELETE_SCOPE_LABELS, estimateKey, modelLabel,
  CURRENCIES, normalizeCurrency, balanceLine, BROWSE_SORTS, normalizeBrowseSort, compactCount, browseLabel,
  cleanBrowseRows, rememberModelName, browseWords, browseMatches,
  ratioText,
  activeModel, isH3Model, keepBrowsePicks, modelCaps, modelPromptMax, modelPromptOver, modelsNote, refreshSummary,
  wheelShouldChain, canScroll, INNER_SCROLLPORTS,
  draftKey, serializeDraft, parseDraft, resolveDraft, inflightExtra, pollShouldContinue, INFLIGHT_POLL_MS,
  lastToDraft, lastDiffers, lastPreview, spendNotice, spendAmount,
  NEGATIVE_MAX, STEPS_MAX, CFG_MIN, CFG_MAX, jobSeed, ratioChoices, ratioWithSize, pickWorkflow, resultNotes,
  normalizeOptions, cleanPins, pinnedRows, groupRows, togglePin, needsParams, optionState, statusLine,
  defaultParamValues, invokeBody, optionsRefreshMs, optionsShouldRefresh,
} from './studio-logic.js?v=21';
import { createEdits } from './studio-edit.js?v=2';
import { installExpiredImages, isExpired, expiredNode } from '/static/js/media-expired.js?v=2';

export const API = '/api/apps/imagestudio';

const S = {
  info: null,            // GET /state
  images: [],            // GET /images, oldest -> newest
  gallery: null,         // the grid (UIComponents.gallery)
  expired: new Set(),    // ids of pictures the retention setting removed
  refreshing: false,     // POST /models/refresh in flight
  busy: false,           // any generation in flight (aria only: Generate is never blocked)
  pending: [],           // this page's jobs: {key, body, state: 'running'|'failed', error}
  jobSeq: 0,
  lastKey: 0,            // when the shortcut last started a job (debounce)
  reference: null,       // {ref: {kind, ...}, preview}, after Edit also {original, edit, strokes, mask}
  status: '',
  statusError: false,
  nim: false,
  estKey: '',            // the form state the shown estimate is for
  estText: '',           // the estimate line (empty = none yet)
  estSeq: 0,
  sort: 'newest',        // the grid's order (SORTS), remembered per device; newest first when none saved
  pay: '',               // Civitai: which Buzz pays ('' = Civitai decides), remembered per device
  buzz: { state: 'idle', text: '', scope: false, helpUrl: '' },   // the Buzz balance line
  buzzLoaded: false,     // the balance was fetched once for this page
  browse: { open: false, sort: 'week', query: '', rows: [], state: 'idle', error: '' },
  workflows: { rows: [], tried: false, loading: false, error: '', sig: '', options: false, newKind: false, supports: null },   // the image server's gallery
  opts: {                // the image server's options (GET /server-options)
    on: false,           // the image server is chosen and its list says it has options
    data: null,          // the normalised answer, or null (none, or not asked yet)
    down: false,         // the last ask failed: the server did not answer
    denied: false,       // this profile may not see them: no more asking
    invoking: '',        // the id of the option that is running
    open: false,         // the full list is open
    pins: [],            // this profile's pinned ids, in order
    values: {},          // id -> the values typed in its small form
    sig: '', seq: 0, timer: null, refs: new Map(), pinSeq: 0, note: '', noteError: false,
  },
  noteSeen: new Set(),   // generate notes already shown for this press
  picker: { open: false, query: '', mode: '' },   // the card under the Model field
  modelMode: 'text',        // the model control on the page: 'select' or 'text'
  profileKey: '',           // GET /state profile_key: the draft is read and written under it, only once /state answered
  draftReady: false,        // the draft was applied: from now on the form is saved
  draftDirty: false,        // the user changed the form here: only then is a draft written
  draftEdits: 0,            // counts the user's edits: a save only clears `draftDirty` if nothing changed meanwhile
  draftRev: 0,              // the number sent with every save: the server ignores one older than what it holds
  draftBusy: false,         // a draft request is in flight (one at a time; the newest form wins)
  draftWant: null,          // {body|null, leaving}: the newest form still to send (null body = drop the draft)
  baseline: '',             // the form's serialised defaults: a form equal to it stores no draft
  winBusy: 0,            // the last busy count told to the tool window
  poll: { timer: null, since: 0 },   // pictures the server is still making (not started by this page)
  last: null,               // GET /last: the settings this profile last pressed Generate with
};
const R = {};            // DOM refs
const SORT_LABELS = { oldest: 'sort.oldest', newest: 'sort.newest' };
// The grid's order on this device (privacy.js APP_KEYS wipes it in privacy mode).
const SORT_KEY = 'dispatch-imagestudio-sort';
// Which Buzz pays for a Civitai picture on this device (privacy.js APP_KEYS wipes it too).
const PAY_KEY = 'dispatch-imagestudio-pay';
// The form lives on the SERVER, per profile (GET/PUT/DELETE /draft). This prefix is only the
// OLD per-device copy: it is migrated to the server once and then deleted, and every other
// profile's copy is deleted on sight (privacy.js APP_KEY_PREFIXES wipes the family too).
// Form values only: never a picture, a data: URL or the reference image.
const DRAFT_PREFIX = 'dispatch-imagestudio-draft:';
const DRAFT_SAVE_MS = 900;      // typing is saved to the server this long after the last edit
const DRAFT_RETRY_MS = 6000;    // a failed save is tried again this long after, doubling each time
const DRAFT_RETRIES = 5;
// "Not now" on the Reload-last bar, per profile, on this device: the dismissed record's time.
// The bar comes back once a newer generation exists (its time differs). privacy.js
// APP_KEY_PREFIXES wipes the family.
const LAST_DISMISS_PREFIX = 'dispatch-imagestudio-last-dismissed:';
const PAY_LABELS = { '': 'pay.auto', blue: 'pay.blue', yellow: 'pay.yellow' };
const TYPE_LABELS = { blue: 'buzz.type_blue', yellow: 'buzz.type_yellow' };
const BROWSE_LABELS = { week: 'browse.sort_week', month: 'browse.sort_month', rated: 'browse.sort_rated', new: 'browse.sort_new' };
// More models than this and the names do not fit a dropdown: the compact
// chooser (the card under the Model field) takes over, so no provider may push
// a long list of names onto the page.
const PICKER_PILL_LIMIT = 8;

function nimOn() {
  try { return localStorage.getItem('dispatch-nim') === '1'; } catch { return false; }
}

function loadSort() {
  try { return normalizeSort(localStorage.getItem(SORT_KEY)); } catch { return 'newest'; }
}

function loadPay() {
  try { return normalizeCurrency(localStorage.getItem(PAY_KEY)); } catch { return ''; }
}

function savePay(value) {
  try { localStorage.setItem(PAY_KEY, value); } catch { /* private window: this tab only */ }
}

function saveSort(value) {
  try { localStorage.setItem(SORT_KEY, value); } catch { /* private window: this tab only */ }
}

/** The pictures in the order the grid shows them. */
function shown() { return sortRows(S.images, S.sort); }

function provider() {
  const id = R.provider ? R.provider.value : '';
  return (S.info && S.info.providers.find((p) => p.id === id)) || null;
}

function isCivitai() {
  const p = provider();
  return !!(p && p.shape === 'civitai');
}

function currentModel() {
  return activeModel(provider(), modelValue());
}

/** The model name the form is sending: the control that is on the page. */
function modelValue() {
  if (S.modelMode === 'select' && R.modelSelect) return R.modelSelect.value || '';
  return (R.model && R.model.value) || '';
}

/** Put a name in the model control that is on the page. */
function setModelValue(name) {
  const v = String(name == null ? '' : name);
  if (S.modelMode === 'select' && R.modelSelect) {
    if (R.modelSelect.value !== v) R.modelSelect.value = v;
  } else if (R.model && R.model.value !== v) {
    R.model.value = v;
  }
}

/** Put the focus on the model control that is on the page. */
function focusModel() {
  const c = S.modelMode === 'select' ? R.modelSelect : R.model;
  if (c && !c.hidden) c.focus();
}

function caps() {
  return modelCaps(provider(), currentModel());
}

function setStatus(text, isError = false) {
  S.status = text; S.statusError = isError;
  if (R.status) {
    R.status.textContent = text;
    R.status.classList.toggle('st-error', !!isError);
  }
}

function formState() {
  return {
    prompt: R.prompt.value, provider: R.provider.value, model: modelValue(), ratio: R.ratio.value,
    n: R.count.value, optimizer: R.optimizer.checked, seed: R.seed.value, reference: S.reference ? S.reference.ref : null,
    mask: S.reference ? S.reference.mask : null,
    negative: R.negative.value, steps: R.steps.value, cfg: R.cfg.value,
    currency: isCivitai() ? normalizeCurrency(R.pay.value) : '',
    allowLong: R.longOk.checked && promptStatus(R.prompt.value, promptLimit()).over,
  };
}

// ---------------------------------------------------------------- the saved draft

/** The values of the form that a draft keeps. */
function draftForm() {
  return {
    provider: R.provider.value, model: modelValue(), prompt: R.prompt.value, ratio: R.ratio.value,
    n: R.count.value, seed: R.seed.value, optimizer: R.optimizer.checked,
    negative: R.negative.value, steps: R.steps.value, cfg: R.cfg.value,
  };
}

let draftTimer = null;
let draftRetry = null;
function scheduleDraftSave() {
  if (!S.draftReady) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, DRAFT_SAVE_MS);
}

/** The user changed the form (or cleared it): the next save is due. */
function markDirty() {
  S.draftDirty = true;
  S.draftEdits += 1;
}

/** Send the form to the server (or ask it to drop the draft when the form is just the defaults).
 *  Never throws. `leaving`: the page is going away, so the request is sent with keepalive. */
function saveDraftNow(arg) {
  const leaving = !!(arg && arg.leaving);
  clearTimeout(draftTimer);
  // Nothing the user did yet: keep what is stored. A draft that could not be put
  // back in full (its provider is off for now) must not be cut down or wiped by a
  // page that merely opened.
  if (!S.draftReady || !S.draftDirty || !R.prompt) return;
  if (!draftKey(DRAFT_PREFIX, S.profileKey)) return;
  const text = serializeDraft(draftForm(), S.info ? S.info.prompt_max : PROMPT_MAX);
  S.draftRev = Math.max(Date.now(), S.draftRev + 1);
  S.draftWant = { body: !text || text === S.baseline ? null : JSON.parse(text), leaving, rev: S.draftRev, edits: S.draftEdits };
  if (!S.draftBusy || leaving) flushDraft();
}

const draftUrl = (rev, withRev) => `${API}/draft?pk=${encodeURIComponent(S.profileKey)}${withRev ? `&rev=${rev}` : ''}`;
// A form the server has not confirmed yet is also kept for this tab (cleared on a sign-out, lock or
// switch by the shell, and at once when the server takes it), so a reload while it is down loses nothing.
const PENDING_PREFIX = 'dispatch-imagestudio-pending:';
function keepPending(body, rev) {
  try {
    if (body) sessionStorage.setItem(PENDING_PREFIX + S.profileKey, JSON.stringify({ rev, d: body }));
    else sessionStorage.removeItem(PENDING_PREFIX + S.profileKey);
  } catch { /* storage off: the form is on screen and retried */ }
}
/** This tab's unconfirmed form {draft, rev}, or null; another profile's is deleted unread. */
function takePending() {
  let mine = null;
  try {
    const own = PENDING_PREFIX + S.profileKey;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (!k || !k.startsWith(PENDING_PREFIX)) continue;
      if (k === own) {
        let o = null;
        try { o = JSON.parse(sessionStorage.getItem(k)); } catch { /* junk */ }
        const d = o && parseDraft(JSON.stringify(o.d));
        if (d) mine = { draft: d, rev: Number(o.rev) || 0 };
      } else sessionStorage.removeItem(k);
    }
  } catch { /* nothing kept */ }
  return mine;
}

/** One request at a time, always carrying the newest form. A failed one keeps the form wanted
 *  and tries again; what is on screen is never touched. */
async function flushDraft() {
  const want = S.draftWant;
  if (!want) return;
  S.draftWant = null;
  S.draftBusy = true;
  clearTimeout(draftRetry);
  let failed = false;
  try {
    if (want.leaving) {
      keepPending(want.body, want.rev);
      fetch(draftUrl(want.rev, !want.body), {
        method: want.body ? 'PUT' : 'DELETE', credentials: 'same-origin', keepalive: true,
        headers: want.body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
        body: want.body ? JSON.stringify({ ...want.body, rev: want.rev }) : undefined,
      }).then((r) => {
        // The page may stay alive (a hidden tab): a refusal still stops it, a success settles it.
        if (r.status === 409) { S.draftReady = false; S.draftWant = null; keepPending(null, 0); }
        else if (r.ok && S.draftEdits === want.edits) { keepPending(null, 0); S.draftDirty = false; }
      }).catch(() => {});
    } else {
      await api(draftUrl(want.rev, !want.body), want.body
        ? { method: 'PUT', body: { ...want.body, rev: want.rev } } : { method: 'DELETE' });
      keepPending(null, 0);                               // the server holds it now
      if (S.draftEdits === want.edits) S.draftDirty = false;
    }
    S.draftFails = 0;
  } catch (e) {
    const st = e && e.status;
    if (st === 409) {
      // This page belongs to another profile now (the session changed under an open tab): stop
      // saving, so its form can never land in the new profile's draft.
      S.draftReady = false; S.draftWant = null; keepPending(null, 0);
    } else {
      // Worth another try: the network dropped, the server is busy or erred. A refusal or an old
      // server without the route is not.
      failed = !st || st === 429 || st >= 500;
      if (failed) keepPending(want.body, want.rev);
      if (failed && !S.draftWant) S.draftWant = want;       // keep the same form wanted
    }
    S.draftFails = failed ? (S.draftFails || 0) + 1 : 0;
  } finally {
    S.draftBusy = false;
  }
  if (S.draftWant) {
    if (!failed) flushDraft();
    else if (S.draftFails <= DRAFT_RETRIES) draftRetry = setTimeout(flushDraft, DRAFT_RETRY_MS * (2 ** (S.draftFails - 1)));
    // after the last try it waits for the next edit or leaving the page
  }
}

/** The saved form from the server: {ok, draft}. ok is false when the server could not be asked. */
async function loadDraft() {
  try {
    const r = await api(`${API}/draft`);
    return { ok: true, draft: parseDraft(JSON.stringify((r && r.draft) || null)), rev: Number(r && r.draft && r.draft.rev) || 0 };
  } catch { return { ok: false, draft: null, rev: 0 }; }
}

/** Store a draft on the server; true when it took. */
async function putDraft(draft) {
  try {
    S.draftRev = Math.max(Date.now(), S.draftRev + 1);
    await api(draftUrl(S.draftRev, false), { method: 'PUT', body: { ...draft, rev: S.draftRev } });
    return true;
  } catch { return false; }
}

/** Every localStorage key of this app's old per-device draft family. */
function localDraftKeys() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(DRAFT_PREFIX) || k.startsWith(LAST_DISMISS_PREFIX))) keys.push(k);
    }
  } catch { /* storage off: nothing is kept here */ }
  return keys;
}

/** Settle the browser's old copy: another profile's draft (or "Not now" mark) is deleted unread; this
 *  profile's own draft is returned (text, or '') and deleted once `drop` says the server has it. */
function takeLocalDraft(drop) {
  let mine = '';
  const own = DRAFT_PREFIX + S.profileKey;
  for (const k of localDraftKeys()) {
    try {
      if (k === own) {
        mine = localStorage.getItem(k) || '';
        if (drop(mine)) localStorage.removeItem(k);
      } else if (k !== LAST_DISMISS_PREFIX + S.profileKey) localStorage.removeItem(k);
    } catch { /* leave it */ }
  }
  return mine;
}

/** Put a saved draft back on the form. Pieces that no longer fit are dropped, the rest
 *  stays. Starts nothing: no generation, and the estimate follows the form as it always does. */
function applyDraft(draft) {
  const fit = resolveDraft(draft, {
    providers: S.info.providers, ratios: S.info.ratios,
    workflowNames: (S.workflows.rows || []).map((w) => w.name),
  });
  if (fit.provider) {
    R.provider.value = fit.provider;
    refreshForm();                       // the model control follows the provider
    if (fit.model) setModelValue(fit.model);
  }
  if (fit.prompt) R.prompt.value = fit.prompt;
  if (fit.ratio) R.ratio.value = fit.ratio;
  refreshForm();                         // caps (count, seed, optimizer) now match the model
  if (fit.seed && !R.seedRow.hidden) R.seed.value = fit.seed;
  if (fit.optimizer && !R.optimizerRow.hidden) R.optimizer.checked = true;
  if (fit.negative && !R.negativeRow.hidden) R.negative.value = fit.negative;
  if (fit.steps && !R.stepsRow.hidden) R.steps.value = fit.steps;
  if (fit.cfg && !R.cfgRow.hidden) R.cfg.value = fit.cfg;
  if (R.negative.value || R.steps.value || R.cfg.value) R.advanced.open = true;
  if (fit.n) R.count.value = String(clampCount(fit.n, caps().max_n));
  refreshForm();
}

/** Reset: the draft goes and the form returns to what a fresh page shows. */
function resetForm() {
  S.draftReady = false;
  S.draftDirty = false;
  clearTimeout(draftTimer);
  if (S.info && S.info.default) R.provider.value = S.info.default;
  setModelValue('');
  clearStaleModel(provider());
  R.prompt.value = ''; R.ratio.value = '1:1'; R.count.value = '1'; R.seed.value = ''; R.optimizer.checked = false;
  R.negative.value = ''; R.steps.value = ''; R.cfg.value = '';
  applyDefaultWorkflow();
  S.picker.query = ''; R.pickerSearch.value = '';
  setReference(null);
  S.estKey = '';
  S.draftReady = true;
  refreshForm();
  S.baseline = serializeDraft(draftForm(), S.info ? S.info.prompt_max : PROMPT_MAX);
  markDirty();                  // the cleared form is the edit: the server drops the draft now
  saveDraftNow();
  R.prompt.focus();
}

// ---------------------------------------------------------------- the last generation

function lastDismissed() {
  if (!S.last || !S.profileKey) return false;
  try { return localStorage.getItem(LAST_DISMISS_PREFIX + S.profileKey) === String(S.last.at); } catch { return false; }
}

/** The bar at the top of the form, and the Reload last button beside Reset. The bar is
 *  OFFERED only when Studio opens (`offer`); later form edits may only take it away (once
 *  the form is the last generation again), never bring it up under the user's typing. */
function renderLast({ offer = false } = {}) {
  if (!R.lastBar) return;
  const has = !!lastToDraft(S.last);
  R.reloadLast.disabled = !has;
  const differs = has && lastDiffers(S.last, draftForm());
  if (offer) {
    const show = differs && S.draftReady && !lastDismissed();
    R.lastBar.hidden = !show;
    R.lastPreview.textContent = show ? lastPreview(S.last) : '';
    if (show) R.lastPreview.title = S.last.prompt;
  } else if (!differs) {
    R.lastBar.hidden = true;
  }
}

async function loadLast() {
  try { S.last = (await api(`${API}/last`)).last || null; } catch { S.last = null; }
  renderLast({ offer: true });
}

/** Put every setting of the last generation back on the form (nothing starts). */
function reloadLast() {
  const draft = lastToDraft(S.last);
  if (!draft) return;
  applyDraft(draft);
  if (S.last.currency && R.pay && [...R.pay.options].some((o) => o.value === S.last.currency)) {
    R.pay.value = S.last.currency;
    R.pay.dispatchEvent(new Event('change', { bubbles: true }));
  }
  markDirty();
  saveDraftNow();
  R.lastBar.hidden = true;
  renderLast();
  R.prompt.focus();
}

function dismissLast() {
  if (S.last && S.profileKey) {
    try { localStorage.setItem(LAST_DISMISS_PREFIX + S.profileKey, String(S.last.at)); } catch { /* the bar just hides for now */ }
  }
  R.lastBar.hidden = true;
}

/** Generate was pressed: this form is now the last generation (the server records the same). */
function noteLast(body, count) {
  S.last = {
    v: 1, at: Date.now() / 1000, provider: body.provider, model: body.model, prompt: body.prompt,
    ratio: body.ratio, n: count, seed: body.seed == null ? null : body.seed,
    optimizer: !!body.optimizer, currency: body.currency || '',
    negative: body.negative || '', steps: body.steps == null ? '' : body.steps, cfg: body.cfg == null ? '' : body.cfg,
  };
  renderLast();
}

// ---------------------------------------------------------------- pictures still being made

/** Tell the tool window how many pictures are being made (this page's jobs plus the server's
 *  extra ones); when one finishes while the window is minimised, ask for the attention dot. */
function syncWindow() {
  const total = running() + (S.info ? inflightExtra(S.info, running()) : 0);
  if (total === S.winBusy) return;
  const prev = S.winBusy;
  S.winBusy = total;
  win.setBusy(total);
  win.setStatus(total ? t('window_status_making', { n: total }) : '');
  const st = win.state();
  if (total < prev && st && st.state === 'min') win.attention();
}

function renderInflight() {
  syncWindow();
  const n = S.info ? inflightExtra(S.info, running()) : 0;
  R.inflight.hidden = !n;
  R.inflight.textContent = n ? t(n === 1 ? 'inflight.one' : 'inflight.other', { n }) : '';
}

function stopPolling() { clearTimeout(S.poll.timer); S.poll.timer = null; }

/** The server keeps going after this page was unloaded: watch /state until it is done, and
 *  let the pictures appear. Stops at zero, when the page is hidden, and after about ten minutes. */
function startPolling() {
  stopPolling();
  renderInflight();
  if (!S.poll.since) S.poll.since = Date.now();
  const tick = async () => {
    S.poll.timer = null;
    const extra = S.info ? inflightExtra(S.info, running()) : 0;
    if (!pollShouldContinue({ extra, elapsedMs: Date.now() - S.poll.since, hidden: document.hidden })) {
      renderInflight();
      S.poll.since = 0;      // a later restart (the page shown again) gets a fresh window
      return;
    }
    try {
      await reloadState(false);
      S.images = (await api(`${API}/images`)).images;
      renderGrid();
    } catch { /* try again on the next tick */ }
    renderInflight();
    S.poll.timer = setTimeout(tick, INFLIGHT_POLL_MS);
  };
  S.poll.timer = setTimeout(tick, INFLIGHT_POLL_MS);
}

// ---------------------------------------------------------------- form

function refreshModelBits() {
  const p = provider();
  const c = caps();
  const st = promptStatus(R.prompt.value, modelPromptMax(p, currentModel(), S.info ? S.info.prompt_max : PROMPT_MAX));
  R.counter.textContent = t('prompt.counter', { n: st.n, max: st.max });
  R.counter.classList.toggle('st-over', st.over);
  R.count.max = String(c.max_n);
  if (Number(R.count.value) > c.max_n) R.count.value = String(c.max_n);
  // The count is only worth showing when the provider can make more than one.
  const many = Number(c.max_n) > 1;
  R.countField.hidden = !many;
  R.two.classList.toggle('st-one', !many);
  R.optimizerRow.hidden = !c.optimizer;
  R.h3Hint.hidden = !isH3Model(p, currentModel());
  R.seedRow.hidden = !c.seed;
  R.negativeRow.hidden = !c.negative;
  R.stepsRow.hidden = !c.steps;
  R.cfgRow.hidden = !c.cfg;
  R.stepsCfg.hidden = !(c.steps || c.cfg);
  R.advanced.hidden = !(c.negative || c.steps || c.cfg);
  const wf = chosenWorkflow();
  R.steps.placeholder = wf && Number.isFinite(Number(wf.steps)) && wf.steps != null ? String(wf.steps) : '';
  R.cfg.placeholder = wf && Number.isFinite(Number(wf.cfg)) && wf.cfg != null ? String(wf.cfg) : '';
  renderRatioControl();
  R.refBox.hidden = !c.reference;
  R.editBox.hidden = !edits.possible();
  renderLongPrompt();
  R.go.disabled = !mayGenerate(p);
}

/** The chosen provider's prompt limit, and the most Image Studio sends at all. */
function promptLimit() {
  return modelPromptMax(provider(), currentModel(), S.info ? S.info.prompt_max : PROMPT_MAX);
}
function hardLimit() {
  return (S.info && Number(S.info.prompt_max)) || PROMPT_HARD_MAX;
}

/** Generate's gate: a provider, a prompt, and a long one only with "Send anyway" ticked. */
function mayGenerate(p) {
  return canGenerate({
    prompt: R.prompt.value, busy: false, provider: p && p.configured ? p.id : '',
    max: promptLimit(), hardMax: hardLimit(), sendAnyway: R.longOk.checked,
  });
}

/** The note and the "Send anyway" box under a prompt over the provider's limit. The box
 *  starts unticked and unticks itself when the prompt fits again (and after each send). */
function renderLongPrompt() {
  const p = provider();
  const note = longPromptNote(R.prompt.value, promptLimit(), hardLimit(), modelPromptOver(p, currentModel()));
  if (!note || !note.box) R.longOk.checked = false;
  R.long.hidden = !note;
  R.longRow.hidden = !(note && note.box);
  const text = note ? t(note.key, { ...note.vars, provider: (p && p.label) || '' }) : '';
  // Only a change is written, so the live region speaks when the situation changes, not per key.
  if (R.longNote.textContent !== text) R.longNote.textContent = text;
}

function renderModelNote() {
  const n = modelsNote(provider());
  R.modelNote.hidden = !n;
  R.modelNote.textContent = n ? t(n.key, n.vars) : '';
  R.modelRefresh.hidden = !(S.info && S.info.can_refresh_models);
  R.modelRefresh.disabled = S.refreshing;
  R.modelRefresh.textContent = t(S.refreshing ? 'models.refreshing' : 'models.refresh');
}

async function refreshModels() {
  if (S.refreshing) return;
  S.refreshing = true; renderModelNote();
  const chosen = { provider: R.provider.value, model: modelValue() };
  try {
    const r = await api(`${API}/models/refresh`, { method: 'POST' });
    S.info = { ...S.info, providers: keepBrowsePicks(S.info.providers, r.providers), default: r.default };
    teachProviderNames();
    renderProviders();
    if (S.info.providers.some((p) => p.id === chosen.provider)) R.provider.value = chosen.provider;
    setModelValue(chosen.model);
    const sum = refreshSummary(r, r.providers);
    setStatus(t(sum.key, sum.vars), sum.error);
    toast(t(sum.key, sum.vars));
  } catch (e) {
    setStatus(t('models.refresh_error', { error: e.message }), true);
  } finally {
    S.refreshing = false;
    refreshForm();
  }
}

function refreshForm() {
  const p = provider();
  refreshModelBits();
  S.busy = running() > 0;
  // Running jobs never disable Generate: more may start (the cap is checked on press).
  R.go.disabled = !mayGenerate(p);
  R.go.textContent = t('generate');
  R.go.title = t('generate.tip', { keys: shortcutLabel(navigator.platform || '') });
  R.go.setAttribute('aria-busy', S.busy ? 'true' : 'false');
  R.cost.hidden = !isMetered(p);
  if (p && isMetered(p)) R.cost.textContent = t('cost.note', { provider: p.label, note: p.price_note });
  const names = (p && p.model_names) || {};
  renderModelControl(p, names);
  renderPickerMode(p);
  renderModelNote();
  refreshWorkflows();
  syncServerOptions();
  renderPickerList();
  R.est.hidden = !(p && p.estimate) || !S.estText;
  R.est.textContent = S.estText;
  renderSpend(p);
  const civ = isCivitai() && !!p.configured;
  R.payRow.hidden = !civ;
  R.browseBtn.hidden = !civ;
  R.buzzRow.hidden = !civ;
  if (!civ) closeBrowse();
  else if (!S.buzzLoaded) loadBalance();
  scheduleEstimate();
  scheduleDraftSave();
  renderLast();
}

/** The model control follows the list the provider has:
 *
 *  * a practical list (a name to eight, and not the image server) is a dropdown
 *    of the display names -- the value is the model id, and the id rides in the
 *    option's title when the name is shorter than the id;
 *  * a provider that names no model at all keeps a text box, so an id can be
 *    typed;
 *  * a long list (and the image server) is the card under the Model field: no
 *    giant dropdown, and no second copy of the list.
 *
 *  The name in use travels with the control, so switching provider never
 *  silently drops it (nor carries a name the new provider never heard of). */
function renderModelControl(p, names) {
  const models = (p && p.models) || [];
  const practical = !isServerProvider() && models.length > 0 && models.length <= PICKER_PILL_LIMIT;
  const keep = modelValue();               // the name in use before the control changes
  S.modelMode = practical ? 'select' : 'text';
  R.modelSelect.hidden = !practical;
  R.model.hidden = practical;
  R.model.placeholder = p && p.shape === 'civitai' ? t('model.civitai_placeholder') : (p ? p.model : '');
  if (practical) {
    R.modelSelect.replaceChildren(...models.map((m) => {
      const o = el('option', { value: m, text: names[m] || m });
      // The id is long and the name is short: the id rides in the title.
      if (names[m] && names[m] !== m) o.setAttribute('title', m);
      return o;
    }));
    // The name in use stays; a name this provider does not list falls back to
    // the provider's own default (the same rule the request body follows).
    R.modelSelect.value = models.includes(keep) ? keep
      : (models.includes(p.model) ? p.model : (models[0] || ''));
  } else if (R.model.value !== keep) {
    R.model.value = keep;
  }
}

// ---------------------------------------------------------------- the picker
//
// One card under the Model field. For the image server it IS the gallery: the
// workflows with the picture each one made last, a search box above them and a
// count line, so the 34 names are listed once and the chosen one is marked in
// its own tile. For a provider with a long model list it is the same card in
// "models" mode, opened by a button.
//
// The card is a section: a header row (the title, the count, the chosen
// workflow) and a body that is CLOSED when the page loads. A small arrow
// (the chevron) opens and closes it; the header keeps saying the count and the
// chosen workflow, so a closed card still tells you what it holds.

/** The card under the Model field: the gallery for the image server, a compact
 *  chooser for a provider whose model list is too long for a dropdown. */
function renderPickerMode(p) {
  const models = (p && p.models) || [];
  const mode = isServerProvider() ? 'workflows'
    : (models.length > PICKER_PILL_LIMIT ? 'models' : '');
  // A different card starts closed: the gallery is closed on every page load.
  if (S.picker.mode !== mode) { S.picker.mode = mode; S.picker.open = false; }
  R.pickerCard.hidden = !mode;
  R.pickerToggle.hidden = mode !== 'models';
  R.pickerChevron.hidden = mode !== 'workflows';
  R.pickerBody.hidden = !S.picker.open;
  R.pickerToggle.setAttribute('aria-expanded', S.picker.open ? 'true' : 'false');
  R.pickerChevron.setAttribute('aria-expanded', S.picker.open ? 'true' : 'false');
  R.pickerChevron.setAttribute('aria-label', t(S.picker.open ? 'picker.collapse' : 'picker.expand'));
  R.pickerTitle.textContent = t(mode === 'models' ? 'picker.models_title' : 'picker.workflows_title');
  const search = t(mode === 'models' ? 'picker.search_models' : 'picker.search_workflows');
  R.pickerSearch.setAttribute('aria-label', search);
  R.pickerSearch.placeholder = search;
  R.pickerChosen.hidden = mode !== 'workflows';
}

/** Open or close the card's body. The chevron and the chooser button share it,
 *  so aria-expanded never disagrees with what is on the page. */
function setPickerOpen(open) {
  S.picker.open = !!open;
  R.pickerBody.hidden = !S.picker.open;
  R.pickerToggle.setAttribute('aria-expanded', S.picker.open ? 'true' : 'false');
  R.pickerChevron.setAttribute('aria-expanded', S.picker.open ? 'true' : 'false');
  R.pickerChevron.setAttribute('aria-label', t(S.picker.open ? 'picker.collapse' : 'picker.expand'));
  if (S.picker.open) { R.pickerSearch.focus(); scrollSelectedIntoView(); }
}

/** The header says which workflow is chosen, so a closed card still says what
 *  it is for. */
function renderChosen() {
  const name = modelValue();
  const row = (S.workflows.rows || []).find((w) => w.name === name);
  const label = row ? (row.display_name || row.name) : name;
  R.pickerChosen.hidden = S.picker.mode !== 'workflows' || !label;
  R.pickerChosen.textContent = label ? t('picker.chosen', { name: label }) : '';
  R.pickerChosen.title = row && row.description ? row.description : '';
  // The workflow's own words, under the header, when there is room for them.
  R.pickerDesc.hidden = !(S.picker.mode === 'workflows' && row && row.description);
  R.pickerDesc.textContent = row && row.description ? row.description : '';
}

/** The rows the card lists: the image server's workflows, or a provider's models. */
function pickerRows() {
  if (S.picker.mode === 'workflows') return S.workflows.rows || [];
  const p = provider();
  const names = (p && p.model_names) || {};
  return ((p && p.models) || []).map((m) => ({ name: m, display_name: names[m] || m }));
}

/** The rows that match what was typed: the name and the display name. */
function filterRows(rows, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.name} ${r.display_name || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** What the card shows now: the rows that match, the count and the mark on the
 *  chosen one. The tiles themselves are kept (and their pictures with them);
 *  the ones that do not match are hidden. */
function renderPickerList() {
  const mode = S.picker.mode;
  const rows = pickerRows();
  const shown = filterRows(rows, S.picker.query);
  const keep = new Set(shown.map((r) => r.name));
  R.wfList.hidden = mode !== 'workflows';
  R.modelList.hidden = mode !== 'models';
  for (const li of R.wfList.children) li.hidden = !keep.has(li.dataset.name);
  if (mode === 'models') {
    R.modelList.replaceChildren(...shown.map((r) => {
      const b = el('button', { type: 'button', class: 'st-picker-row', title: r.name, text: r.display_name, 'aria-pressed': 'false' });
      b.dataset.name = r.name;
      b.addEventListener('click', () => pickModelName(r.name));
      return el('li', {}, [b]);
    }));
  }
  // While the list loads the header says so: a count of "0 of 0" would be a lie.
  R.pickerCount.hidden = !!S.workflows.loading;
  R.pickerCount.textContent = S.workflows.loading ? ''
    : t('picker.count', { shown: shown.length, total: rows.length });
  R.pickerEmpty.hidden = !(shown.length === 0 && S.picker.query);
  if (!R.pickerEmpty.hidden) R.pickerEmpty.textContent = t('picker.no_match', { query: S.picker.query });
  markSelected();
  renderChosen();
}

/** The chosen one is marked in the tile itself: the accent border, the badge
 *  and aria-pressed (aria-current as well). */
function markSelected() {
  const cur = modelValue();
  for (const li of R.wfList.children) {
    const b = li.querySelector('.st-wf-tile');
    if (!b) continue;
    const on = b.dataset.name === cur;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    const badge = b.querySelector('.st-wf-selected');
    if (badge) badge.hidden = !on;
  }
  for (const b of R.modelList.querySelectorAll('.st-picker-row')) {
    b.setAttribute('aria-pressed', b.dataset.name === cur ? 'true' : 'false');
  }
}

/** The chosen tile comes into view when the list appears. */
function scrollSelectedIntoView() {
  const b = R.wfList.querySelector('.st-wf-tile[aria-pressed="true"]');
  if (b) b.scrollIntoView?.({ block: 'nearest' });
}

/** Put a name in the Model box and keep the focus where it was. */
function pickModelName(name) {
  setModelValue(name);
  refreshForm();
  const again = [...R.modelList.querySelectorAll('.st-picker-row')].find((b) => b.dataset.name === name);
  if (again) again.focus();
}

/** The rows a person can walk to with the arrow keys. */
function pickerItems() {
  const list = S.picker.mode === 'models' ? R.modelList : R.wfList;
  return [...list.querySelectorAll('button')].filter((b) => !(b.closest('li') || {}).hidden);
}

/** The image server's provider: the gallery is shown for it and for nothing else. */
function isServerProvider() {
  const p = provider();
  return !!(p && p.id === 'workflows');
}

/** The names the provider on the form can actually draw with. */
function providerModels(p) {
  if (isServerProvider()) return (S.workflows.rows || []).map((w) => w.name);
  return (p && p.models) || [];
}

/** The Model box must not keep a name the new provider never heard of: the image
 *  server's workflow names mean nothing to another provider, and the other way
 *  round. A name typed for a provider that lists no names at all is left alone
 *  (that provider may still take it), but a workflow name never travels. */
function clearStaleModel(p) {
  const name = modelValue();
  if (!name) return;
  const server = !!(p && p.id === 'workflows');
  // The image server's own names belong to the image server: another provider
  // never heard of them, so they go even when that provider lists no models.
  if (!server && (S.workflows.rows || []).some((w) => w.name === name)) {
    setModelValue('');
    return;
  }
  const models = providerModels(p);
  if (!models.length) return;             // the provider lists no names: leave it be
  if (models.includes(name)) return;      // the new provider offers this name
  setModelValue('');
}

/** The thumbnail comes from this server, never from the image server's own address. */
const thumbUrl = (u) => `${API}/workflows/thumb?u=${encodeURIComponent(u)}`;

/** The image server's provider row learns the workflow names, so the Model box
 *  offers them too. Only the image server's own row: the names must never land
 *  on another provider (the list can arrive after the person switched). */
function teachProviderNames() {
  const p = ((S.info && S.info.providers) || []).find((x) => x && x.id === 'workflows');
  if (!p) return;
  p.models = S.workflows.rows.map((w) => w.name);
  p.model_names = Object.fromEntries(
    S.workflows.rows.map((w) => [w.name, w.display_name || w.name]));
  // A server that says what it supports: the capability logic reads it from this row, so the
  // seed, optimizer, negative, steps and CFG controls follow it. Re-applied after every /state.
  if (S.workflows.supports) p.supports = { ...(p.supports || {}), ...S.workflows.supports };
}

/** The server's default workflow goes on the form when it has none (or one that no longer exists). */
function applyDefaultWorkflow() {
  if (!isServerProvider() || S.workflows.loading) return;
  const name = pickWorkflow(S.workflows.rows, modelValue());
  if (name && name !== modelValue()) setModelValue(name);
}

/** The gallery: what the image server can render, with the picture it made last. */
function refreshWorkflows() {
  const on = isServerProvider();
  if (on && !S.workflows.tried) {
    S.workflows.tried = true;
    loadWorkflows();
    return;
  }
  renderWorkflows();
}

async function loadWorkflows() {
  S.workflows.loading = true;
  renderWorkflows();                    // the card says it is loading
  try {
    const r = await api(`${API}/workflows`);
    S.workflows.rows = r.workflows || [];
    S.workflows.error = '';
    // An older server answers the old shape: no `supports`, no `options`, and everything new stays hidden.
    S.workflows.newKind = !!(r.supports && typeof r.supports === 'object');
    S.workflows.supports = S.workflows.newKind ? r.supports : null;
    S.workflows.options = r.options === true;
    teachProviderNames();
    S.workflows.loading = false;
    // A name the image server never heard of is of no use to it; the server's default takes its place.
    if (isServerProvider()) { clearStaleModel(provider()); applyDefaultWorkflow(); }
  } catch (e) {
    S.workflows.rows = [];
    S.workflows.options = false;
    S.workflows.error = (e && e.message) || String(e);
  } finally {
    S.workflows.loading = false;
    renderWorkflows();
    refreshForm();
  }
}

function renderWorkflows() {
  const rows = S.workflows.rows || [];
  // Another provider shows no workflows: the list is emptied AND its signature
  // forgotten, so coming back rebuilds the tiles (the count still says 34).
  // The note goes too: the card now belongs to that provider, and the image
  // server's error must not sit in another provider's chooser.
  if (!isServerProvider()) {
    R.wfList.replaceChildren();
    S.workflows.sig = '';
    R.pickerNote.hidden = true;
    R.pickerNote.textContent = '';
    return;
  }
  const sig = rows.map((w) => `${w.name}:${w.is_default ? 1 : 0}:${w.description || ''}`).join('|');
  if (sig !== S.workflows.sig) {
    S.workflows.sig = sig;
    R.wfList.replaceChildren(...rows.map((w) => {
      const label = w.display_name || w.name;
      // No-Image Mode never asks for a picture: the name only.
      const media = S.nim
        ? el('div', { class: 'st-noimg', text: t('nim.hidden') })
        : (w.thumb
          ? el('img', { src: thumbUrl(w.thumb), alt: label, loading: 'lazy' })
          : el('div', { class: 'st-noimg', text: label }));
      const b = el('button', { type: 'button', class: 'st-wf-tile', title: w.description ? `${label}\n${w.description}` : label, 'aria-pressed': 'false' }, [
        media, el('span', { class: 'st-wf-name', text: label }),
        w.is_default ? el('span', { class: 'st-badge st-wf-default', text: t('picker.default') }) : null,
        el('span', { class: 'st-wf-selected', text: t('picker.selected'), hidden: '' }),
      ]);
      b.dataset.name = w.name;
      b.addEventListener('click', () => { setModelValue(w.name); refreshForm(); });
      return el('li', { class: 'st-wf', dataset: { name: w.name } }, [b]);
    }));
    renderPickerList();
    scrollSelectedIntoView();
  }
  // The note is in the header, so it is read whether the card is open or closed.
  R.pickerNote.hidden = !(S.workflows.loading || S.workflows.error);
  R.pickerNote.textContent = S.workflows.loading ? t('loading') : (S.workflows.error || '');
}

// ---------------------------------------------------------------- the image server's options
//
// Buttons that control the render server itself ("Run on card A", "Reset", ...). The
// server's list says what exists, what is in effect now and what a press would do; this
// page shows a status line, the profile's pinned options as buttons, and the full list in a
// panel where each option can be pinned. Every word from the server is set as text.

const rowById = (id) => ((S.opts.data && S.opts.data.rows) || []).find((r) => r.id === id) || null;

/** The id of the control that has the focus inside the strip or the panel, to put it back after a rebuild. */
function focusedKey() {
  const a = R.server.ownerDocument.activeElement;
  return a && a.dataset && a.dataset.fk && (R.server.contains(a) || R.serverPanel.contains(a)) ? a.dataset.fk : '';
}

function restoreFocus(fk) {
  if (!fk) return;
  const root = R.server.ownerDocument;
  const again = [...root.querySelectorAll('#st-server [data-fk], #st-server-panel [data-fk]')].find((n) => n.dataset.fk === fk);
  if (again && !again.disabled) again.focus();
}

function optionsNotice(text, isError = false) {
  S.opts.note = text; S.opts.noteError = !!isError;
  if (R.serverNote) {
    R.serverNote.textContent = text;
    R.serverNote.classList.toggle('st-error', !!isError);
    R.serverNote.hidden = !text;
  }
  if (text) toast(text, !!isError);
}

function spinner() {
  return el('span', { class: 'st-spin', 'aria-hidden': 'true', hidden: '' });
}

/** The strip: the server's state, the pinned options and the Options button. */
function renderServer() {
  const d = S.opts.data;
  const show = S.opts.on && !S.opts.denied && (!!d || S.opts.down);
  R.server.hidden = !show;
  if (!show) { R.serverPanel.hidden = true; R.optionsBtn.setAttribute('aria-expanded', 'false'); return; }
  const fk = focusedKey();
  const down = S.opts.down;
  const locked = !!S.opts.invoking || down;
  const sl = d ? statusLine(d.status) : null;
  R.serverDot.classList.toggle('st-ok', !down && !!sl && sl.ok);
  R.serverDot.classList.toggle('st-bad', down || (!!sl && !sl.ok));
  R.serverStatus.textContent = down ? t('server.down') : t(sl.key, sl.vars);
  R.optionsBtn.hidden = !d;
  R.optionsBtn.setAttribute('aria-expanded', S.opts.open && d ? 'true' : 'false');
  R.optionsBtn.disabled = false;
  const pins = d ? pinnedRows(d.rows, S.opts.pins) : [];
  R.serverPins.hidden = !pins.length;
  R.serverPins.replaceChildren(...pins.map((row) => {
    const st = optionState(row, { canInvoke: d.canInvoke, busy: locked });
    const spin = spinner();
    spin.hidden = S.opts.invoking !== row.id;
    const b = el('button', {
      type: 'button', class: 'st-btn st-small st-pin', title: st.title,
      'aria-pressed': st.selected ? 'true' : 'false', 'aria-busy': S.opts.invoking === row.id ? 'true' : 'false',
      dataset: { fk: `pin:${row.id}` },
    }, [el('span', { text: row.label }), spin]);
    b.disabled = st.disabled;
    b.addEventListener('click', () => pressOption(row, false));
    return el('li', { class: 'st-pin-item' }, [b, st.hint ? el('span', { class: 'st-muted st-pin-hint', text: st.hint }) : null]);
  }));
  // The reason the profile cannot press anything is said once: in the strip while the panel is shut.
  const note = d && !d.canInvoke && d.invokeNote && !S.opts.open ? d.invokeNote : '';
  R.serverInvokeNote.hidden = !note;
  R.serverInvokeNote.textContent = note;
  R.serverPanel.hidden = !(S.opts.open && d);
  if (d && S.opts.open) renderOptionsPanel();
  if (R.serverNote) R.serverNote.hidden = !S.opts.note;
  restoreFocus(fk);
}

/** One option of the panel: the button, the pin toggle, the words and the small form. */
function buildOptionRow(row) {
  if (!S.opts.values[row.id]) S.opts.values[row.id] = defaultParamValues(row.params, modelValue());
  const values = S.opts.values[row.id];
  const spin = spinner();
  const act = el('button', { type: 'button', class: 'st-btn st-opt-act', dataset: { fk: `act:${row.id}` } }, [el('span', { text: row.label }), spin]);
  const pin = el('button', { type: 'button', class: 'st-btn st-small st-opt-pin', dataset: { fk: `unpin:${row.id}` } });
  const reason = el('p', { class: 'st-muted st-opt-reason', hidden: '' });
  act.addEventListener('click', () => pressOption(row, true));
  pin.addEventListener('click', () => togglePinFor(row.id));
  const kids = [el('div', { class: 'st-opt-head' }, [act, pin])];
  if (row.description) kids.push(el('p', { class: 'st-muted st-opt-desc', text: row.description }));
  kids.push(reason);
  if (row.params.length) {
    kids.push(el('div', { class: 'st-opt-params' }, row.params.map((p) => {
      const onValue = (v) => { values[p.name] = v; syncPanelButtons(); };
      let control;
      if (p.type === 'boolean') {
        control = el('input', { type: 'checkbox' });
        control.checked = values[p.name] === true;
        control.addEventListener('change', () => onValue(control.checked));
      } else if (p.choices.length) {
        control = el('select', {}, [el('option', { value: '', text: t('options.choose') }),
          ...p.choices.map((c) => el('option', { value: c, text: c }))]);
        control.value = p.choices.includes(values[p.name]) ? values[p.name] : '';
        control.addEventListener('change', () => onValue(control.value));
      } else {
        control = el('input', {
          type: p.type === 'string' ? 'text' : 'number', autocomplete: 'off',
          ...(p.type === 'integer' ? { step: '1', inputmode: 'numeric' } : p.type === 'number' ? { step: 'any', inputmode: 'decimal' } : {}),
        });
        control.value = values[p.name] == null ? '' : String(values[p.name]);
        control.addEventListener('input', () => onValue(control.value));
      }
      control.dataset.fk = `param:${row.id}:${p.name}`;
      const label = el('label', { class: `st-opt-param${p.type === 'boolean' ? ' st-opt-check' : ''}` });
      const words = el('span', { text: p.label || p.name });
      if (p.type === 'boolean') label.append(control, words); else label.append(words, control);
      return label;
    })));
  }
  S.opts.refs.set(row.id, { act, spin, pin, reason });
  return el('li', { class: 'st-opt-row', dataset: { id: row.id } }, kids);
}

/** The full list: groups in the server's order, each with its description as the heading. */
function renderOptionsPanel() {
  const d = S.opts.data;
  if (!d) return;
  const sig = JSON.stringify([d.groups, d.rows, d.canInvoke, d.invokeNote]);
  if (sig !== S.opts.sig) {
    S.opts.sig = sig;
    S.opts.refs = new Map();
    const kids = [];
    if (!d.canInvoke && d.invokeNote) kids.push(el('p', { class: 'st-muted st-opt-invoke-note', text: d.invokeNote }));
    for (const g of groupRows(d.groups, d.rows)) {
      kids.push(el('section', { class: 'st-opt-group' }, [
        el('h4', { class: 'st-opt-grouptitle', text: g.description || g.id || t('options.other') }),
        el('ul', { class: 'st-opt-list' }, g.rows.map(buildOptionRow)),
      ]));
    }
    if (!d.rows.length) kids.push(el('p', { class: 'st-muted', text: t('options.none') }));
    R.serverPanelBody.replaceChildren(...kids);
  }
  syncPanelButtons();
}

/** The panel's buttons follow the state without a rebuild (busy, pins, the small forms). */
function syncPanelButtons() {
  const d = S.opts.data;
  if (!d) return;
  const locked = !!S.opts.invoking || S.opts.down;
  for (const [id, ref] of S.opts.refs) {
    const row = rowById(id);
    if (!row) continue;
    const st = optionState(row, { canInvoke: d.canInvoke, busy: locked });
    ref.act.disabled = st.disabled || !invokeBody(row, S.opts.values[id]);
    ref.act.title = st.title;
    ref.act.setAttribute('aria-pressed', st.selected ? 'true' : 'false');
    ref.act.setAttribute('aria-busy', S.opts.invoking === id ? 'true' : 'false');
    ref.spin.hidden = S.opts.invoking !== id;
    const pinned = S.opts.pins.includes(id);
    ref.pin.textContent = t(pinned ? 'options.unpin' : 'options.pin');
    ref.pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    ref.pin.setAttribute('aria-label', t(pinned ? 'options.unpin_label' : 'options.pin_label', { label: row.label }));
    ref.reason.hidden = !st.hint;
    ref.reason.textContent = st.hint;
  }
}

function openOptionsPanel(scrollTo = '') {
  S.opts.open = true;
  renderServer();
  if (!scrollTo) return;
  const ref = S.opts.refs.get(scrollTo);
  if (!ref) return;
  const row = ref.act.closest('li');
  row.scrollIntoView?.({ block: 'nearest' });
  const first = row.querySelector('.st-opt-params select, .st-opt-params input') || ref.act;
  first.focus();
}

function toggleOptionsPanel() {
  if (S.opts.open) { S.opts.open = false; renderServer(); R.optionsBtn.focus(); } else openOptionsPanel();
}

/** A press on an option. A pinned button whose option needs values opens the panel at that row. */
function pressOption(row, fromPanel) {
  if (S.opts.invoking) return;
  if (!fromPanel && needsParams(row)) { openOptionsPanel(row.id); return; }
  const body = invokeBody(row, S.opts.values[row.id] || defaultParamValues(row.params, modelValue()));
  if (!body) { openOptionsPanel(row.id); return; }
  invokeOption(row, body);
}

async function invokeOption(row, body) {
  if (S.opts.invoking) return;
  if (row.interrupts) {
    const body2 = [];
    if (row.description) body2.push(el('p', { class: 'st-clear-msg', text: row.description }));
    body2.push(el('p', { class: 'st-clear-msg', text: t('options.interrupts') }));
    if (!(await confirmDialog(row.label, body2, t('options.confirm'), true))) return;
    if (S.opts.invoking) return;
  }
  S.opts.invoking = row.id;
  S.opts.seq += 1;                       // an ask still on its way is older than this press
  clearTimeout(S.opts.timer);
  optionsNotice('');
  renderServer();
  try {
    const r = await api(`${API}/server-options/invoke`, { method: 'POST', body });
    S.opts.down = false;
    applyOptions(r);
    const label = (r && typeof r.label === 'string' && r.label) || row.label;
    optionsNotice(t(r && r.changed === false ? 'options.already' : 'options.done', { label }));
  } catch (e) {
    optionsNotice((e && e.message) || t('options.failed'), true);
    S.opts.invoking = '';
    await loadOptions();
  } finally {
    S.opts.invoking = '';
    renderServer();
    scheduleOptionsRefresh();
  }
}

function applyOptions(r) {
  const d = normalizeOptions(r);
  S.opts.data = d;
  if (d) S.opts.pins = d.pins;
  renderServer();
}

/** Pin or unpin an option at once; the server keeps the list per profile. */
async function togglePinFor(id) {
  const d = S.opts.data;
  if (!d) return;
  const res = togglePin(S.opts.pins, id, d.pinsMax);
  if (!res.ok) { optionsNotice(t('options.pin_max', { n: d.pinsMax }), true); return; }
  S.opts.pins = res.pins;
  const mine = ++S.opts.pinSeq;
  renderServer();
  try {
    const saved = await api(`${API}/server-options/pins`, { method: 'PUT', body: { ids: res.pins } });
    if (mine === S.opts.pinSeq && saved && Array.isArray(saved.pins)) { S.opts.pins = cleanPins(saved.pins); renderServer(); }
  } catch (e) {
    optionsNotice((e && e.message) || t('options.failed'), true);
    if (mine === S.opts.pinSeq) await loadOptions();
  }
}

async function loadOptions() {
  if (!S.opts.on) return;
  const seq = ++S.opts.seq;
  try {
    const r = await api(`${API}/server-options`);
    if (seq !== S.opts.seq) return;
    S.opts.denied = false; S.opts.down = false;
    // Pins being saved are newer than this answer.
    const d = normalizeOptions(r);
    S.opts.data = d;
    if (d) S.opts.pins = d.pins;
    renderServer();
  } catch (e) {
    if (seq !== S.opts.seq) return;
    const st = e && e.status;
    if (st === 403 || st === 404) { S.opts.denied = true; S.opts.data = null; } else S.opts.down = true;
    renderServer();
  } finally {
    if (seq === S.opts.seq) scheduleOptionsRefresh();
  }
}

/** Reload on a timer, only while the image server is chosen, the page is visible and nothing is running. */
function scheduleOptionsRefresh() {
  clearTimeout(S.opts.timer);
  S.opts.timer = null;
  if (!optionsShouldRefresh({ on: S.opts.on, hidden: document.hidden, invoking: S.opts.invoking, denied: S.opts.denied })) return;
  S.opts.timer = setTimeout(() => { S.opts.timer = null; if (!document.hidden) loadOptions(); }, optionsRefreshMs(S.opts.data && S.opts.data.refreshS));
  if (S.opts.timer && S.opts.timer.unref) S.opts.timer.unref();
}

/** The options are asked for when the image server becomes the chosen provider (and its list
 *  said it has options), and left alone when another provider is chosen. */
function syncServerOptions() {
  const on = isServerProvider() && !!S.workflows.options;
  if (on === S.opts.on) return;
  S.opts.on = on;
  if (on) loadOptions();
  else { clearTimeout(S.opts.timer); S.opts.timer = null; S.opts.seq += 1; renderServer(); }
}

// ---------------------------------------------------------------- Buzz balance

function renderBuzz() {
  const b = S.buzz;
  R.buzzText.textContent = b.state === 'loading' ? t('buzz.loading')
    : b.state === 'error' ? b.text
    : b.state === 'ok' ? b.text : '';
  R.buzzText.classList.toggle('st-error', b.state === 'error');
  R.buzzScope.hidden = !b.scope;
  R.buzzRefresh.disabled = b.state === 'loading';
  R.buzzLink.hidden = !(b.scope && b.helpUrl);
  if (b.scope && b.helpUrl) R.buzzLink.setAttribute('href', b.helpUrl);
  R.buzzSettings.hidden = !(b.scope && S.info && S.info.can_configure);
}

/** Ask the server for the Civitai Buzz balance. The Refresh button, the first time Civitai is
 *  picked and a successful Civitai picture are the only things that call this. */
async function loadBalance() {
  if (S.buzz.state === 'loading') return;
  S.buzzLoaded = true;
  S.buzz = { state: 'loading', text: '', scope: false, helpUrl: '' };
  renderBuzz();
  try {
    const r = await api(`${API}/civitai/balance`);
    if (r.scope_missing) {
      S.buzz = { state: 'scope', text: '', scope: true, helpUrl: String(r.help_url || '') };
    } else {
      const line = balanceLine(r.balances, (type) => (TYPE_LABELS[type] ? t(TYPE_LABELS[type]) : type), document.documentElement.lang);
      S.buzz = { state: 'ok', text: line ? t('buzz.line', { balances: line }) : t('buzz.empty'), scope: false, helpUrl: '' };
    }
  } catch (e) {
    const detail = e && e.body && typeof e.body.detail === 'string' ? e.body.detail : '';
    S.buzz = { state: 'error', text: detail || t('buzz.failed'), scope: false, helpUrl: '' };
  }
  renderBuzz();
}

// ---------------------------------------------------------------- model browser

function closeBrowse() {
  S.browse.open = false;
  if (R.browsePanel) R.browsePanel.hidden = true;
}

function renderBrowse() {
  const b = S.browse;
  R.browsePanel.hidden = !b.open;
  R.browseList.replaceChildren();
  if (!b.open) return;
  R.browseRefresh.disabled = b.state === 'loading';
  // The rows on hand are narrowed at once while typing; the server's filtered list follows.
  const words = browseWords(b.query);
  const rows = b.rows.filter((row) => browseMatches(row, words));
  R.browseMsg.classList.toggle('st-error', b.state === 'error');
  R.browseMsg.textContent = b.state === 'error' ? b.error
    : rows.length ? (b.state === 'loading' ? t('browse.loading') : '')
    : b.state === 'loading' ? t('browse.loading')
    : words.length ? t('browse.no_match', { query: words.join(' ') }) : t('browse.empty');
  R.browseMsg.hidden = !R.browseMsg.textContent;
  for (const row of rows) {
    const dl = row.downloads === 1 ? t('browse.downloads_one') : t('browse.downloads', { n: compactCount(row.downloads) });
    const btn = el('button', { type: 'button', class: 'st-browse-row', title: t('browse.pick', { name: row.name }) }, [
      el('span', { class: 'st-browse-name', text: browseLabel(row, dl) }),
      row.nsfw ? el('span', { class: 'st-badge', text: t('browse.adult') }) : null,
    ]);
    btn.addEventListener('click', () => pickModel(row));
    R.browseList.append(el('li', {}, [btn]));
  }
}

async function loadBrowse(fresh = false) {
  const b = S.browse;
  const sort = b.sort;
  const query = browseWords(b.query).join(' ');
  const current = () => sort === b.sort && query === browseWords(b.query).join(' ');
  b.state = 'loading'; b.error = '';
  renderBrowse();
  try {
    const q = query ? `&q=${encodeURIComponent(query)}` : '';
    const r = await api(`${API}/civitai/models?sort=${encodeURIComponent(sort)}${q}${fresh ? '&fresh=true' : ''}`);
    if (!current()) return;                      // the person picked another list or typed on meanwhile
    b.rows = cleanBrowseRows(r.models);
    b.state = 'ok';
  } catch (e) {
    if (!current()) return;
    const detail = e && e.body && typeof e.body.detail === 'string' ? e.body.detail : '';
    b.rows = []; b.state = 'error'; b.error = refused(e) ? t('locked') : (detail || t('browse.failed'));
  }
  renderBrowse();
}

function toggleBrowse() {
  const b = S.browse;
  b.open = !b.open;
  R.browseBtn.setAttribute('aria-expanded', b.open ? 'true' : 'false');
  if (b.open && b.state !== 'ok') loadBrowse(false);
  else renderBrowse();
}

/** Fill the Model box with a picked checkpoint and give it its name in the list and on the tiles. */
function pickModel(row) {
  const p = provider();
  if (p) {
    p.model_names = rememberModelName(p.model_names, row);
    p.models = [...new Set([...(p.models || []), row.air])];
  }
  refreshForm();                          // the chooser now offers the picked model
  setModelValue(row.air);                 // and it is the one in use
  refreshForm();
  closeBrowse();
  R.browseBtn.setAttribute('aria-expanded', 'false');
  focusModel();
}

// Civitai's own price for the form as it stands. Information only: it never blocks Generate.
let estTimer = null;
function scheduleEstimate() {
  const p = provider();
  if (!p || !p.estimate || !p.configured) { S.estKey = ''; S.estText = ''; clearTimeout(estTimer); return; }
  const form = formState();
  const key = estimateKey(form);
  if (key === S.estKey) return;
  S.estKey = key; S.estText = ''; R.est.hidden = true;
  clearTimeout(estTimer);
  if (!key) return;
  const seq = ++S.estSeq;
  estTimer = setTimeout(async () => {
    let text;
    try {
      const body = buildRequest(form, caps());
      const r = await api(`${API}/estimate`, { method: 'POST', body });
      text = t(r.n === 1 ? 'cost.estimate_one' : 'cost.estimate_other', { buzz: r.buzz, n: r.n });
    } catch (e) {
      // The server's own sentence when it gave one (a refused prompt, a model that is not a
      // checkpoint, Civitai's "not enough Buzz"): the same words Generate would answer with.
      const detail = e && e.body && typeof e.body.detail === 'string' ? e.body.detail : '';
      text = detail || t('cost.estimate_failed');
    }
    if (seq !== S.estSeq) return;
    S.estText = text; R.est.textContent = text; R.est.hidden = false;
  }, 600);
}

/** Ask the shell to open Settings on `target` ('section#anchor'). The shell checks
 *  the target and the session; a page outside the shell does nothing. */
function openShellSettings(target) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'dispatch:open-settings', target }, location.origin);
    }
  } catch { /* not framed */ }
}

function renderProviders() {
  const { providers, default: def } = S.info;
  R.provider.replaceChildren(...providers.map((p) => el('option', {
    value: p.id,
    text: p.configured ? p.label : t('provider.no_key', { name: p.label }),
    ...(p.configured ? {} : { disabled: '' }),
  })));
  if (def) R.provider.value = def;
  R.none.hidden = !!def;
  R.noneText.textContent = t(S.info.blocked ? 'provider.not_allowed' : 'provider.none');
  R.setup.hidden = !!S.info.blocked || !S.info.can_configure;
  R.ask.hidden = !!S.info.blocked || !!S.info.can_configure;
  R.form.hidden = !def;
}

function renderRatios() {
  // The name says the shape ("Square", "Portrait tall"); the ratio beside it tells
  // two ratios of one name apart.
  R.ratioSig = '';
  R.ratio.replaceChildren(...S.info.ratios.map((r) => el('option', { value: r, text: ratioText(r, t) })));
  R.ratio.value = '1:1';
}

/** The workflow row the form has chosen (image server only), or null. */
function chosenWorkflow() {
  if (!isServerProvider()) return null;
  const name = modelValue();
  return (S.workflows.rows || []).find((w) => w.name === name) || null;
}

/** The ratio control follows the chosen workflow on a server that says what each workflow
 *  supports: only those ratios (each with its pixel size), or one fixed size. Any other
 *  provider keeps the page's own list. The list is rebuilt only when it changes, so the
 *  choice is never reset by an unrelated edit. */
function renderRatioControl() {
  if (!S.info || !R.ratio) return;
  const server = isServerProvider() && S.workflows.newKind;
  const ch = ratioChoices({
    workflow: server ? chosenWorkflow() : null, newKind: server,
    all: S.info.ratios, current: R.ratio.value,
  });
  const sig = JSON.stringify(ch.options);
  if (sig !== R.ratioSig) {
    R.ratioSig = sig;
    R.ratio.replaceChildren(...ch.options.map((o) => el('option', {
      value: o.value, text: o.size ? `${ratioText(o.value, t)} · ${o.size}` : ratioText(o.value, t),
    })));
  }
  const values = ch.options.map((o) => o.value);
  const want = values.includes(ch.value) ? ch.value : (values.includes('1:1') ? '1:1' : (values[0] || ''));
  if (R.ratio.value !== want) R.ratio.value = want;
  R.ratio.disabled = ch.fixed;
  const wf = chosenWorkflow();
  const size = ch.fixed && wf && wf.default_size ? wf.default_size : '';
  R.ratioNote.hidden = !ch.fixed;
  R.ratioNote.textContent = ch.fixed ? (size ? t('ratio.fixed_size', { size }) : t('ratio.fixed')) : '';
}

function renderRecent() {
  const list = S.info.prompts || [];
  R.recent.replaceChildren();
  R.recentWrap.hidden = false;
  if (!list.length) {
    R.recent.append(el('li', { class: 'st-muted', text: t('prompt.recent_empty') }));
    return;
  }
  for (const p of list) {
    const b = el('button', { type: 'button', class: 'st-recent', title: p, text: p.length > 140 ? `${p.slice(0, 140)}…` : p });
    b.addEventListener('click', () => { R.prompt.value = p; refreshForm(); R.prompt.focus(); });
    R.recent.append(el('li', {}, [b]));
  }
}

function renderToday() {
  R.today.textContent = t('today.count', { n: S.info.today_count });
  R.today.title = (S.info.days || []).map((d) => `${d.day}: ${d.count}`).join('\n');
}

// ---------------------------------------------------------------- reference

function setReference(ref) {
  S.reference = ref;
  R.refPreview.replaceChildren();
  if (ref) {
    R.refPreview.append(S.nim ? el('span', { class: 'st-muted', text: t('nim.hidden') })
      : el('img', { src: ref.preview, alt: t('ref.label') }));
  }
  if (ref && ref.mask) R.refPreview.append(el('p', { class: 'st-muted', text: t('ref.masked') }));
  R.refClear.hidden = !ref;
  R.refEdit.hidden = !ref || S.nim;
}

/** Cut, turn and light of the reference, and a mask where the model takes one (`supports.mask`).
 *  Opened again it goes on from the picture as it came. */
async function editReference() {
  const was = S.reference;
  const from = was.original || was.preview;
  const got = await window.UIComponents.crop.open({
    src: from, title: t('ref.label'), tools: ['crop', 'light', ...(caps().mask ? ['mask'] : [])],
    edit: was.edit, strokes: was.strokes, type: 'image/jpeg', quality: 0.95,
  });
  if (!got || S.reference !== was) return;
  const data = await readFileAsDataUrl(got.blob);
  setReference({ ref: { kind: 'data_url', data }, preview: data, original: from, edit: got.edit, strokes: got.strokes,
    mask: got.mask ? await readFileAsDataUrl(got.mask) : null });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('read'));
    fr.readAsDataURL(file);
  });
}

/** Where the picture of the file field or of the chat list goes: the reference, or a part of it is changed. */
let takePicture = setReference;
const changePart = ({ ref, preview, original }) => edits.begin(ref, original || preview);

async function onUpload() {
  const f = R.file.files && R.file.files[0];
  R.file.value = '';
  if (!f) return;
  if (!/^image\//.test(f.type)) { setStatus(t('ref.not_image'), true); return; }
  if (f.size > 20 * 1024 * 1024) { setStatus(t('ref.too_big'), true); return; }
  try {
    const data = await readFileAsDataUrl(f);
    // The editor opens the file itself: this page may not fetch a data: address.
    takePicture({ ref: { kind: 'data_url', data }, preview: data, original: f });
  } catch { setStatus(t('ref.not_image'), true); }
}

async function openChatPicker(box) {
  box.append(R.picker);
  R.picker.hidden = false;
  R.pickerGrid.replaceChildren(el('p', { class: 'st-muted', text: t('loading') }));
  try {
    const r = await api(`${API}/chat-images`);
    R.pickerGrid.replaceChildren();
    if (!r.images.length) { R.pickerGrid.append(el('p', { class: 'st-muted', text: t('ref.none_in_chat') })); return; }
    for (const im of r.images) {
      const b = el('button', { type: 'button', class: 'st-pick', title: im.thread || '' });
      if (S.nim) b.append(el('span', { class: 'st-muted', text: t('nim.hidden') }));
      else b.append(el('img', { src: im.url, alt: im.thread || t('ref.label'), loading: 'lazy' }));
      b.addEventListener('click', () => {
        R.picker.hidden = true;
        takePicture({ ref: { kind: 'media', url: im.url, thread: im.thread_id }, preview: im.url });
      });
      R.pickerGrid.append(b);
    }
  } catch (e) { R.pickerGrid.replaceChildren(el('p', { class: 'st-error', text: e.message })); }
}

// ---------------------------------------------------------------- results

function tileMeta(r) {
  const bits = [modelLabel(r, (S.info && S.info.providers) || []), ratioWithSize(r)];
  if (r.currency && PAY_LABELS[r.currency]) bits.push(t(PAY_LABELS[r.currency]));
  if (r.seed != null) bits.push(t('tile.seed', { n: r.seed }));
  if (r.reference) bits.push(t('tile.ref_used'));
  if (r.instead_of) bits.push(t('edit.instead', { refused: r.instead_of, way: r.model_name }));
  return bits.filter(Boolean).join(' · ');
}

// What stands in a tile without a picture: No-Image Mode, and one the retention setting removed.
const hiddenFace = () => el('div', { class: 'st-noimg', text: t('nim.hidden') });
const expiredFace = (item) => {
  const n = expiredNode({ t: () => t('expired'), el, icon: () => railIcon(RAIL_ICONS.nim) });
  n.dataset.expiredSrc = item.src;
  return n;
};
const rowOf = (item) => S.images.find((r) => r.id === item.id);

/** A finished picture as the grid (ThemeForge's gallery) takes it. `can` holds what its buttons
 *  depend on: a tile is made again only when something in its item is new. */
function pictureItem(r) {
  return {
    id: r.id, src: r.url, type: 'image', alt: r.prompt, caption: r.prompt, meta: tileMeta(r), label: tileMeta(r),
    can: viewerActions().map((a) => a.id).concat(r.before && !S.nim ? 'compare' : []).join(' '),
    face: S.nim ? hiddenFace : S.expired.has(r.id) ? expiredFace : undefined,
  };
}

/** One tile per request: it waits while the picture is made; after a failure it says why, with Retry and Dismiss. */
function jobItem(job) {
  const failed = job.state === 'failed';
  return {
    id: `job-${job.key}`, job, state: failed ? 'failed' : 'busy', caption: job.body.prompt,
    note: failed ? t('pending.failed', { error: job.error }) : t('pending.running'),
  };
}

function tileTools(item) {
  if (item.edit) return edits.tools(item);
  if (item.state === 'busy') return [];
  if (item.state === 'failed') {
    return [{ label: t('pending.retry'), run: () => retryJob(item.job) }, { label: t('pending.dismiss'), run: () => dropJob(item.job) }];
  }
  const can = item.can.split(' ');
  const tool = (id, label, icon, run, danger = false) => ({ label: t(label), icon, danger, run: () => { const r = rowOf(item); if (r) run(r); } });
  return [
    { label: t('tile.download'), icon: 'download', href: item.src, download: '' },
    tool('copy', 'tile.copy', 'copy', copyPrompt),
    can.includes('edit') && tool('edit', 'edit.tile', 'pencil', (r) => edits.begin({ kind: 'result', id: r.id }, r.url)),
    can.includes('compare') && tool('compare', 'edit.compare', 'columns', edits.compare),
    can.includes('reference') && tool('reference', 'tile.reference', 'paperclip', useAsReference),
    can.includes('send') && tool('send', 'tile.send', 'send', openSend),
    can.includes('avatar') && tool('avatar', 'tile.avatar', 'user', openAvatar),
    can.includes('clear') && tool('clear', 'tile.clear', 'trash', openClear, true),
  ];
}

/** What can be done with several at once; Compare comes with the grid when two are chosen. */
function chosenActions() {
  const acts = [{ id: 'download', label: t('tile.download'), icon: 'download', run: (items) => items.forEach((it) => {
    const a = el('a', { href: it.src, download: '' });
    document.body.append(a); a.click(); a.remove();
  }) }];
  if (!(S.info && S.info.can_send === false)) {
    acts.unshift({ id: 'send', label: t('tile.send'), icon: 'send', run: (items) => openSend(items.map(rowOf).filter(Boolean)) });
  }
  return acts;
}

function buildGallery() {
  S.gallery = window.UIComponents.gallery(R.grid, {
    items: [], size: 190, gap: 12, fit: 'contain', captions: 'below', select: true, compare: !S.nim,
    tools: tileTools, actions: chosenActions,
    onOpen: (item) => { openFull(shown().findIndex((r) => r.id === item.id)); return false; },
  });
  // A picture the retention setting removed says so in its tile.
  R.grid.addEventListener('error', async (e) => {
    const tile = e.target.closest && e.target.closest('.ui-gallery__tile');
    if (!tile || !await isExpired(e.target.getAttribute('src'))) return;
    S.expired.add(tile.dataset.id);
    renderGrid();
  }, true);
}

function renderGrid() {
  const parts = edits.items();
  R.empty.hidden = S.images.length > 0 || S.pending.length > 0 || parts.length > 0;
  R.grid.hidden = !R.empty.hidden;
  if (R.deleteBtn) R.deleteBtn.hidden = !(S.info && S.info.can_clear) || S.images.length < 1;
  R.sortWrap.hidden = S.images.length < 2;
  R.selectBtn.hidden = S.images.length < 1;
  const jobs = S.pending.map(jobItem).concat(parts), pictures = shown().map(pictureItem);
  S.gallery.items = S.sort === 'newest' ? jobs.reverse().concat(pictures) : pictures.concat(jobs);
}

function running() { return S.pending.filter((j) => j.state === 'running').length + edits.running(); }

function retryJob(job) {
  const max = S.info && S.info.max_in_flight;
  if (!canStartAnother(running(), max)) { setStatus(t('pending.cap', { n: max }), true); return; }
  startJob(job);
}

function dropJob(job) { S.pending = S.pending.filter((j) => j !== job); renderGrid(); refreshForm(); }

/** Whether the shell is around: the page is framed by it. */
function isFramed() {
  try { return !!window.parent && window.parent !== window; } catch { return false; }
}

/** The per-picture actions the viewer's options sheet offers: the tile's own buttons, under
 *  the same conditions (download and copy prompt are the viewer's own). */
function viewerActions() {
  const acts = [];
  if (edits.possible()) acts.push({ id: 'edit', label: t('edit.tile'), icon: 'pencil' });
  if (caps().reference) acts.push({ id: 'reference', label: t('tile.reference'), icon: 'paperclip' });
  if (!(S.info && S.info.can_send === false)) acts.push({ id: 'send', label: t('tile.send'), icon: 'send' });
  acts.push({ id: 'avatar', label: t('tile.avatar'), icon: 'user' });
  if (S.info && S.info.can_clear) acts.push({ id: 'clear', label: t('tile.clear'), icon: 'trash', danger: true });
  return acts;
}

/** An action chosen in the viewer (it has closed by now): the same function the tile's button
 *  runs, for a picture this page lists, and only an action this page offers right now. */
function runViewerAction(action, id) {
  const r = S.images.find((x) => x.id === id);
  // A picture removed meanwhile (another tab, a clear) is said, not silently ignored.
  if (!r) { setStatus(t('viewer.gone'), true); toast(t('viewer.gone')); return; }
  if (!viewerActions().some((a) => a.id === action)) return;
  if (action === 'edit') edits.begin({ kind: 'result', id: r.id }, r.url);
  else if (action === 'reference') useAsReference(r);
  else if (action === 'send') openSend(r);
  else if (action === 'avatar') openAvatar(r);
  else if (action === 'clear') openClear(r);
}

function openFull(index) {
  if (S.nim) { setStatus(t('nim.hidden')); return; }
  const items = galleryItems(shown(), {
    source: t('title'), optimizerNote: t('details.optimizer'),
    sentNote: (sent, of) => t('details.prompt_sent', { sent, of }),
  });
  // A neighbour in the viewer shows the copy a tile has already loaded, never a fresh download.
  const loaded = new Set([...R.grid.querySelectorAll('.ui-gallery__pic')]
    .filter((im) => im.complete && im.naturalWidth > 0).map((im) => im.getAttribute('src')));
  for (const it of items) it.thumb = loaded.has(it.src) ? it.src : '';
  // Framed: the shell draws the viewer over everything (and knows about No-Image Mode).
  if (isFramed()) { lightbox(items, index, { actions: viewerActions() }); return; }
  // In its own tab or window: the same viewer, opened by this page.
  openOwnViewer(items, index);
}

async function openOwnViewer(items, index) {
  const g = normalizeGalleryRequest({ items, index, actions: viewerActions() });
  if (!g) return;
  const vt = await loadViewerStrings(lang());
  openGallery({
    items: g.items, index: g.index, actions: g.actions,
    onAction: (action, item) => runViewerAction(action, item.id),
  }, { t: vt });
}

async function copyPrompt(r) {
  try {
    await navigator.clipboard.writeText(r.prompt);
  } catch {
    const ta = el('textarea', { class: 'st-sr' });
    ta.value = r.prompt; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* best effort */ }
    ta.remove();
  }
  setStatus(t('tile.copied'));
  toast(t('tile.copied'));
}

function useAsReference(r) {
  if (!caps().reference) return;
  setReference({ ref: { kind: 'result', id: r.id }, preview: r.url });
  setStatus(t('tile.reference_set'));
  R.refBox.scrollIntoView?.({ block: 'nearest' });
}

// ---------------------------------------------------------------- a part drawn anew (studio-edit.js)

const edits = createEdits({
  dialog: (title, body, actions, onClose) => { dialog(title, body, actions); dialogClosed = onClose; },
  closeDialog: () => closeDialog(),
  // `offer`: whether a part can be changed at all is new, so the form's box and the tiles' buttons are too.
  render: (offer) => { renderGrid(); if (offer) refreshModelBits(); renderInflight(); },
  finished: async () => { await reloadState(false); S.images = (await api(`${API}/images`)).images; },
  status: setStatus,
  spoken: (text) => { R.spoken.textContent = text; },
  dataUrl: readFileAsDataUrl,
  hidden: () => S.nim,
  preferred: () => R.provider.value,
  grid: () => S.gallery,
});

// ---------------------------------------------------------------- dialogs

let dialogClosed = null;      // called once when the dialog goes away (a confirmation waits on it)

function closeDialog() {
  R.dlg.hidden = true;
  R.dlg.replaceChildren();
  const done = dialogClosed;
  dialogClosed = null;
  if (done) done();
}

/** A yes/no dialog: resolves true only when the confirm button was pressed (Cancel, Esc and a
 *  click outside all resolve false). */
function confirmDialog(title, body, goText, danger = false) {
  return new Promise((resolve) => {
    let yes = false;
    const go = el('button', { type: 'button', class: `st-btn ${danger ? 'st-danger' : 'st-primary'}`, text: goText });
    const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
    cancel.addEventListener('click', closeDialog);
    go.addEventListener('click', () => { yes = true; closeDialog(); });
    dialog(title, body, [cancel, go]);
    dialogClosed = () => resolve(yes);
    cancel.focus();
  });
}

function dialog(title, body, actions) {
  R.dlg.replaceChildren(el('div', { class: 'st-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
    el('h2', { text: title }), ...body, el('div', { class: 'st-dlg-actions' }, actions),
  ]));
  R.dlg.hidden = false;
  const first = R.dlg.querySelector('select, input, button');
  if (first) first.focus();
}

/** One picture or several into a chat; the caption goes with the first. */
async function openSend(rows) {
  const left = [].concat(rows);
  let targets;
  try { targets = await api(`${API}/targets`); } catch (e) { setStatus(e.message, true); return; }
  if (!targets.threads.length) { setStatus(t('send.no_threads'), true); return; }
  const thread = el('select', { id: 'st-send-thread' }, targets.threads.map((th) => el('option', {
    value: th.id, text: `${th.bot} — ${th.title || t('send.untitled')}`,
  })));
  const asBot = el('input', { type: 'radio', name: 'st-as', value: 'assistant', checked: '' });
  const asSys = el('input', { type: 'radio', name: 'st-as', value: 'system' });
  const cap = el('input', { type: 'text', maxlength: '500', id: 'st-send-caption' });
  const go = el('button', { type: 'button', class: 'st-btn st-primary', text: t('send.go') });
  const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
  cancel.addEventListener('click', closeDialog);
  go.addEventListener('click', async () => {
    go.disabled = true;
    const th = targets.threads.find((x) => x.id === thread.value);
    try {
      while (left.length) {
        await api('/api/inject', { method: 'POST', body: {
          thread_id: thread.value, role: asSys.checked ? 'system' : 'assistant',
          content: cap.value.trim(), media_url: left[0].url,
          // The picture's own record (the chat's Details panel reads it): what was typed.
          metadata: sendMetadata(left[0]),
        } });
        left.shift(); cap.value = '';       // sent: a second try goes on from here
      }
      closeDialog();
      setStatus(t('send.done', { title: (th && (th.title || th.bot)) || '' }));
      toast(t('send.done', { title: (th && (th.title || th.bot)) || '' }));
    } catch (e) { go.disabled = false; setStatus(t('send.failed', { error: e.message }), true); }
  });
  dialog(t('send.title'), [
    el('label', { for: 'st-send-thread', text: t('send.thread') }), thread,
    el('fieldset', { class: 'st-radios' }, [
      el('legend', { text: t('send.as') }),
      el('label', {}, [asBot, ` ${t('send.as_bot')}`]),
      el('label', {}, [asSys, ` ${t('send.as_system')}`]),
    ]),
    el('label', { for: 'st-send-caption', text: t('send.caption') }), cap,
  ], [cancel, go]);
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('image'));
    im.src = url;
  });
}

async function openAvatar(r) {
  let targets;
  try { targets = await api(`${API}/targets`); } catch (e) { setStatus(e.message, true); return; }
  if (S.nim) { setStatus(t('nim.hidden')); return; }
  if (!targets.bots.length) { setStatus(t('avatar.no_bots'), true); return; }
  let im;
  try { im = await loadImage(r.url); } catch { setStatus(t('avatar.failed', { error: 'image' }), true); return; }
  const at = cropRect(im.naturalWidth, im.naturalHeight, defaultCropPos(im.naturalWidth, im.naturalHeight));
  const bot = el('select', { id: 'st-av-bot' }, targets.bots.map((b) => el('option', { value: b.id, text: b.name || b.id })));
  const place = el('div', { class: 'st-av-crop' });
  const go = el('button', { type: 'button', class: 'st-btn st-primary', text: t('avatar.go') });
  const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
  cancel.addEventListener('click', closeDialog);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const full = await (await fetch(r.url, { credentials: 'same-origin' })).blob();
      const face = await editor.blob({ long: 512 });
      const square = avatarSquare(editor.edit);
      const fd = new FormData();
      const name0 = `studio-${r.id.slice(0, 8)}`;
      const ext = /\.jpe?g$/i.test(r.url) ? 'jpg' : 'png';
      const pick = targets.bots.find((b) => b.id === bot.value) || {};
      let url;
      if (pick.personal) {
        // The caller's own bot: its route takes the square as fractions and cuts it itself. It cannot
        // turn or change colours, so a picture changed in that way is sent as it was finished here.
        if (square) fd.append('file', full, `${name0}.${ext}`); else fd.append('file', await editor.blob(), `${name0}.jpg`);
        url = `/api/me/characters/${encodeURIComponent(bot.value)}/avatar?${new URLSearchParams(square || { crop_x: 0, crop_y: 0, crop_size: 1 })}`;
      } else {
        fd.append('file', full, `${name0}.${ext}`);
        fd.append('face', face, `${name0}-face.jpg`);
        url = `/api/bots/${encodeURIComponent(bot.value)}/avatar`;
      }
      const res = await fetch(url, { method: 'POST', body: fd, credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const name = (targets.bots.find((b) => b.id === bot.value) || {}).name || bot.value;
      closeDialog();
      setStatus(t('avatar.done', { name }));
      toast(t('avatar.done', { name }));
    } catch (e) { go.disabled = false; setStatus(t('avatar.failed', { error: e.message }), true); }
  });
  dialog(t('avatar.title'), [
    el('label', { for: 'st-av-bot', text: t('avatar.bot') }), bot,
    place, el('p', { class: 'st-muted', text: t('avatar.note') }),
  ], [cancel, go]);
  const editor = window.UIComponents.crop(place, {
    src: r.url, tools: ['crop', 'light'], shapes: ['circle'], wheel: true, type: 'image/jpeg', quality: 0.95,
    edit: { x: at.sx, y: at.sy, width: at.size, height: at.size, shape: 'circle' },
  });
  dialogClosed = () => editor.destroy();
}

// ---------------------------------------------------------------- clear from here down
//
// The File Server's "Delete this & older" for the studio: this picture and every
// picture after it in the grid's current order. The server counts first (dry run,
// so the number covers pictures beyond the grid's last 60 too), the person
// confirms in a danger dialog, then the same request runs for real.

async function openClear(r) {
  let plan;
  try {
    plan = await api(`${API}/clear`, { method: 'POST', body: { id: r.id, order: S.sort, dry_run: true } });
  } catch (e) { setStatus(t('clear.failed', { error: e.message }), true); return; }
  const go = el('button', { type: 'button', class: 'st-btn st-danger', text: t('clear.go') });
  const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
  cancel.addEventListener('click', closeDialog);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const res = await api(`${API}/clear`, { method: 'POST', body: { id: r.id, order: S.sort, expect: plan.count } });
      closeDialog();
      S.images = (await api(`${API}/images`)).images;
      await reloadState(false);
      renderGrid();
      setStatus(t('clear.done', { n: res.deleted }));
      toast(t('clear.done', { n: res.deleted }));
    } catch (e) {
      // A picture came or went since the count (another tab): nothing was
      // deleted; count again and ask again rather than delete what was not seen.
      // The route's other 409 (a generation is running) is not a recount: it
      // falls through to the server's own message below.
      const code = e && e.body && e.body.error && e.body.error.code;
      if (code === 'imagestudio_pictures_changed') {
        closeDialog();
        setStatus(t('clear.changed'));
        try {
          S.images = (await api(`${API}/images`)).images;
        } catch (e2) { setStatus(t('clear.failed', { error: e2.message }), true); return; }
        renderGrid();
        openClear(r);
        return;
      }
      go.disabled = false; setStatus(t('clear.failed', { error: e.message }), true);
    }
  });
  const body = [el('p', { class: 'st-clear-msg', text: t(S.sort === 'newest' ? 'clear.confirm_newest' : 'clear.confirm_oldest', { n: plan.count }) })];
  if (plan.in_chat) body.push(el('p', { class: 'st-muted', text: t('clear.in_chat', { n: plan.in_chat }) }));
  dialog(t('clear.title'), body, [cancel, go]);
  cancel.focus();
}

// ---------------------------------------------------------------- delete by age
//
// Delete (All / Past hour / Past day): the page names a scope, never a time. The server
// counts the signed-in profile's own pictures in that window on ITS clock (dry run),
// the dialog asks "Delete N pictures from the past hour?", and the confirmed count rides
// along so a picture that arrived meanwhile triggers a re-count instead of a surprise.
// Files a chat still shows stay (the same /clear path as "Clear from here down").

async function openDelete(scopeIn = 'hour') {
  let scope = normalizeScope(scopeIn);
  let plan = null;
  const sel = el('select', { id: 'st-del-scope', 'aria-label': t('delete.scope') },
    DELETE_SCOPES.map((v) => el('option', { value: v, text: t(DELETE_SCOPE_LABELS[v]) })));
  sel.value = scope;
  const msg = el('p', { class: 'st-clear-msg', role: 'status', text: '…' });
  const note = el('p', { class: 'st-muted', hidden: '' });
  const go = el('button', { type: 'button', class: 'st-btn st-danger', text: t('clear.go'), disabled: '' });
  const cancel = el('button', { type: 'button', class: 'st-btn', text: t('common.cancel') });
  cancel.addEventListener('click', closeDialog);
  async function count() {
    go.disabled = true; plan = null; msg.textContent = '…';
    const mine = scope;
    try {
      const r = await api(`${API}/clear`, { method: 'POST', body: { since: mine, dry_run: true } });
      if (mine !== scope) return;      // the person moved on to another scope
      plan = r;
      note.hidden = !r.in_chat;
      note.textContent = r.in_chat ? t('clear.in_chat', { n: r.in_chat }) : '';
      msg.textContent = r.count ? t(deleteConfirmKey(scope, r.count), { n: r.count }) : t('delete.none');
      go.disabled = !r.count;
    } catch (e) { msg.textContent = t('clear.failed', { error: e.message }); }
  }
  sel.addEventListener('change', () => { scope = normalizeScope(sel.value); count(); });
  go.addEventListener('click', async () => {
    if (!plan) return;
    go.disabled = true;
    try {
      const res = await api(`${API}/clear`, { method: 'POST', body: { since: scope, expect: plan.count } });
      closeDialog();
      S.images = (await api(`${API}/images`)).images;
      await reloadState(false);
      renderGrid();
      setStatus(t('clear.done', { n: res.deleted }));
      toast(t('clear.done', { n: res.deleted }));
    } catch (e) {
      const code = e && e.body && e.body.error && e.body.error.code;
      if (code === 'imagestudio_pictures_changed') {
        setStatus(t('clear.changed'));
        try { S.images = (await api(`${API}/images`)).images; renderGrid(); } catch { /* the count below reports it */ }
        await count();
        return;
      }
      go.disabled = false; setStatus(t('clear.failed', { error: e.message }), true);
    }
  });
  dialog(t('delete.title'), [el('label', { for: 'st-del-scope', text: t('delete.scope') }), sel, msg, note], [cancel, go]);
  cancel.focus();
  await count();
}

// ---------------------------------------------------------------- generate

function generate() {
  const p = provider();
  if (!p || !mayGenerate(p)) return;
  const c = caps();
  const max = S.info && S.info.max_in_flight;
  const asked = clampCount(R.count.value, c.max_n);
  if (!batches(c)) {
    // The provider makes one picture per request (the image server has no batch
    // size): one click is one job per picture, each with its own tile. The jobs
    // stop at the free in-flight slots, and the count that did not fit is said.
    const free = freeSlots(running(), max);
    const started = Math.min(asked, free);
    if (!started) {
      setStatus(t('pending.cap', { n: max }), true);
      return;
    }
    const body = buildRequest(formState(), c);
    sent();
    S.noteSeen = new Set();
    noteLast(body, asked);
    for (let i = 0; i < started; i++) {
      // With a seed set, each picture of the count takes the next seed, so they differ.
      const job = { ...body, n: 1, count: asked };
      if (body.seed != null) job.seed = jobSeed(body.seed, i);
      startJob({ key: ++S.jobSeq, body: job });
    }
    // What the count became: the jobs that started, and the ones that did not fit.
    if (started < asked) {
      setStatus(t('results.fanout_short', { started, asked, skipped: asked - started, max }));
    } else if (started > 1) {
      setStatus(t('results.fanout', { n: started }));
    }
    return;
  }
  if (!canStartAnother(running(), max)) {
    setStatus(t('pending.cap', { n: max }), true);
    return;
  }
  const body = buildRequest(formState(), c);
  sent();
  noteLast(body, body.n);
  startJob({ key: ++S.jobSeq, body });
}

/** After a send, "Send anyway" goes back to unticked: it is a choice for one prompt, once. */
function sent() {
  if (!R.longOk.checked) return;
  R.longOk.checked = false;
  refreshForm();
}

/** Whether the provider takes the whole count in one request. A provider that
 *  says nothing about it is taken at its word: one request, as it always was. */
function batches(c) {
  return !c || c.batch !== false;
}

/** How many more jobs may start: the in-flight slots still free. */
function freeSlots(running, max) {
  const cap = Number(max);
  if (!Number.isFinite(cap) || cap <= 0) return Infinity;
  return Math.max(0, cap - running);
}

/** Send one job (new or a retry). Several run at once; each lands in its own tile. */
async function startJob(job) {
  job.state = 'running'; job.error = ''; R.spoken.textContent = '';
  if (!S.pending.includes(job)) S.pending.push(job);
  renderGrid(); refreshForm(); syncWindow();
  setStatus(t('generating_note'));
  try {
    const r = await api(`${API}/generate`, { method: 'POST', body: job.body });
    S.pending = S.pending.filter((j) => j !== job);
    S.images = S.images.concat(r.images);
    if (isCivitai()) loadBalance();          // the picture cost Buzz: show what is left
    await reloadState(false);
    renderGrid();
    if (r.prompt_cut && Number(r.prompt_cut.sent) > 0) {
      toast(t('prompt.cut_done', { sent: Number(r.prompt_cut.sent), of: Number(r.prompt_cut.of) }));
    }
    for (const note of resultNotes(r)) {
      if (S.noteSeen.has(note)) continue;
      S.noteSeen.add(note);
      toast(note);
    }
    setStatus(r.images.length < r.asked
      ? t('results.partial', { got: r.images.length, asked: r.asked })
      : t('results.done', { n: r.images.length }));
  } catch (e) {
    job.state = 'failed';
    job.error = refused(e) ? t('locked') : e.message;
    renderGrid();
    // The reason is on the job's own tile; here it is only spoken, not shown twice.
    setStatus('');
    R.spoken.textContent = t('pending.failed', { error: job.error });
  } finally {
    refreshForm(); syncWindow();
  }
}

/** The "80% of today's limit" line, shown only for a paid provider whose counter is that high. */
function renderSpend(p) {
  const n = isMetered(p) ? spendNotice(S.info && S.info.spend, p && p.id) : null;
  R.spend.hidden = !n;
  if (!n) { R.spend.textContent = ''; return; }
  const what = t(n.unit === 'usd' ? 'spend.what_usd' : n.unit === 'buzz' ? 'spend.what_buzz' : 'spend.what_pictures');
  R.spend.textContent = t(n.who === 'profile' ? 'spend.near_profile' : 'spend.near_install',
    { pct: n.pct, what, used: spendAmount(n.unit, n.used, t), cap: spendAmount(n.unit, n.cap, t) });
}

async function reloadState(rebuildProviders = true) {
  S.info = await api(`${API}/state`);
  teachProviderNames();
  if (rebuildProviders) renderProviders();
  renderToday(); renderRecent(); refreshForm(); renderInflight();
}

// ---------------------------------------------------------------- build

function field(label, control, extra) {
  return el('div', { class: 'st-field' }, [el('label', { text: label }), control, extra].filter(Boolean));
}

function build(root) {
  R.prompt = el('textarea', { id: 'st-prompt', rows: '6', placeholder: t('prompt.placeholder'), 'aria-label': t('prompt.label') });
  R.counter = el('div', { class: 'st-counter', 'aria-live': 'polite' });
  // Over the provider's limit: what happens to a longer prompt, and the box that sends it anyway.
  R.longNote = el('p', { class: 'st-long-note', id: 'st-long-note' });
  R.longOk = el('input', { type: 'checkbox', id: 'st-long-ok', 'aria-describedby': 'st-long-note' });
  R.longRow = el('div', { class: 'st-check st-long-ok' }, [R.longOk, el('label', { for: 'st-long-ok', text: t('prompt.send_anyway') })]);
  R.long = el('div', { class: 'st-long', hidden: '' }, [el('div', { role: 'status', 'aria-live': 'polite' }, [R.longNote]), R.longRow]);
  R.recent = el('ul', { class: 'st-recents' });
  R.recentWrap = el('details', { class: 'st-recentwrap' }, [el('summary', { text: t('prompt.recent') }), R.recent]);
  R.provider = el('select', { id: 'st-provider' });
  // The model control: a dropdown of the provider's names, or a text box for an
  // id no list carries. Only one of the two is on the page at a time.
  R.modelSelect = el('select', { id: 'st-model-select', 'aria-label': t('model.label'), hidden: '' });
  R.model = el('input', { type: 'text', id: 'st-model', autocomplete: 'off', spellcheck: 'false' });
  R.modelBox = el('div', { class: 'st-modelbox' }, [R.modelSelect, R.model]);
  R.modelNote = el('p', { class: 'st-muted st-modelnote', hidden: '' });
  R.modelRefresh = el('button', { type: 'button', class: 'st-btn st-browse-btn', id: 'st-model-refresh', text: t('models.refresh'), hidden: '' });
  R.browseBtn = el('button', { type: 'button', class: 'st-btn st-browse-btn', id: 'st-browse', text: t('browse.button'), hidden: '', 'aria-expanded': 'false', 'aria-controls': 'st-browse-panel' });
  R.pay = el('select', { id: 'st-pay' }, ['', ...CURRENCIES].map((v) => el('option', { value: v, text: t(PAY_LABELS[v]) })));
  R.pay.value = S.pay;
  R.payRow = el('div', { class: 'st-field', hidden: '' }, [el('label', { for: 'st-pay', text: t('pay.label') }), R.pay]);
  R.buzzText = el('span', { class: 'st-buzz-text' });
  R.buzzRefresh = el('button', { type: 'button', class: 'st-btn st-small', id: 'st-buzz-refresh', text: t('buzz.refresh') });
  R.buzzLink = el('a', { class: 'st-link', href: 'https://civitai.com/user/account', target: '_blank', rel: 'noopener noreferrer', text: t('buzz.open_civitai'), hidden: '' });
  R.buzzSettings = el('button', { type: 'button', class: 'st-link st-linkbtn', text: t('buzz.open_settings'), hidden: '' });
  R.buzzSettings.addEventListener('click', () => openShellSettings('connections#images'));
  R.buzzScope = el('p', { class: 'st-muted st-buzz-scope', text: t('buzz.scope'), hidden: '' });
  R.buzzRow = el('div', { class: 'st-buzz', role: 'status', hidden: '' }, [
    el('div', { class: 'st-buzz-line' }, [R.buzzText, R.buzzRefresh]),
    R.buzzScope, el('div', { class: 'st-buzz-links' }, [R.buzzLink, R.buzzSettings]),
  ]);
  R.browseSort = el('select', { id: 'st-browse-sort', 'aria-label': t('browse.sort') }, BROWSE_SORTS.map((v) => el('option', { value: v, text: t(BROWSE_LABELS[v]) })));
  R.browseFilter = el('input', { type: 'search', id: 'st-browse-filter', class: 'st-browse-filter', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: t('browse.filter_hint'), 'aria-label': t('browse.filter') });
  R.browseRefresh = el('button', { type: 'button', class: 'st-btn st-small', text: t('browse.refresh') });
  const browseClose = el('button', { type: 'button', class: 'st-btn st-small', text: t('common.close') });
  R.browseMsg = el('p', { class: 'st-muted', role: 'status', hidden: '' });
  R.browseList = el('ul', { class: 'st-browse-list' });
  R.browsePanel = el('div', { class: 'st-picker st-browse', id: 'st-browse-panel', hidden: '' }, [
    el('strong', { text: t('browse.title') }), el('div', { class: 'st-muted', text: t('browse.note') }),
    el('div', { class: 'st-row' }, [R.browseSort, R.browseRefresh, browseClose]),
    R.browseFilter, R.browseMsg, R.browseList,
  ]);
  R.ratio = el('select', { id: 'st-ratio' });
  R.count = el('input', { type: 'number', id: 'st-count', min: '1', max: '9', value: '1', inputmode: 'numeric' });
  // The count only shows when the provider can make more than one picture.
  R.countField = field(t('count.label'), R.count);
  R.ratioNote = el('p', { class: 'st-muted st-rationote', hidden: '' });
  R.two = el('div', { class: 'st-two' }, [field(t('ratio.label'), R.ratio, R.ratioNote), R.countField]);
  R.optimizer = el('input', { type: 'checkbox', id: 'st-optimizer' });
  R.optimizerRow = el('div', { class: 'st-check' }, [R.optimizer, el('label', { for: 'st-optimizer', text: t('optimizer.label') }), el('div', { class: 'st-muted', text: t('optimizer.hint') })]);
  R.seed = el('input', { type: 'text', id: 'st-seed', inputmode: 'numeric', placeholder: t('seed.placeholder'), autocomplete: 'off' });
  R.seedRow = field(t('seed.label'), R.seed);
  // The image server's finer settings sit in a closed disclosure, so the form stays clean.
  R.negative = el('textarea', { id: 'st-negative', rows: '3', maxlength: String(NEGATIVE_MAX), placeholder: t('negative.placeholder'), autocomplete: 'off' });
  R.negativeRow = field(t('negative.label'), R.negative);
  R.negativeRow.querySelector('label').setAttribute('for', 'st-negative');
  R.steps = el('input', { type: 'number', id: 'st-steps', min: '1', max: String(STEPS_MAX), step: '1', inputmode: 'numeric', autocomplete: 'off' });
  R.stepsRow = field(t('steps.label'), R.steps);
  R.stepsRow.querySelector('label').setAttribute('for', 'st-steps');
  R.cfg = el('input', { type: 'number', id: 'st-cfg', min: String(CFG_MIN), max: String(CFG_MAX), step: '0.1', inputmode: 'decimal', autocomplete: 'off' });
  R.cfgRow = field(t('cfg.label'), R.cfg);
  R.cfgRow.querySelector('label').setAttribute('for', 'st-cfg');
  R.stepsCfg = el('div', { class: 'st-two' }, [R.stepsRow, R.cfgRow]);
  R.advanced = el('details', { class: 'st-advanced', hidden: '' }, [el('summary', { text: t('advanced.title') }), R.negativeRow, R.stepsCfg]);
  R.file = el('input', { type: 'file', accept: 'image/*', class: 'st-sr', id: 'st-file', tabindex: '-1' });
  R.refPreview = el('div', { class: 'st-refprev' });
  R.refClear = el('button', { type: 'button', class: 'st-btn', text: t('ref.remove'), hidden: '' });
  R.refEdit = el('button', { type: 'button', class: 'st-btn', id: 'st-ref-edit', text: t('ref.edit'), hidden: '' });
  const refUp = el('button', { type: 'button', class: 'st-btn', text: t('ref.upload') });
  const refChat = el('button', { type: 'button', class: 'st-btn', text: t('ref.from_chat') });
  R.pickerGrid = el('div', { class: 'st-pickgrid' });
  const pickerClose = el('button', { type: 'button', class: 'st-btn', text: t('common.close') });
  R.picker = el('div', { class: 'st-picker', hidden: '' }, [el('strong', { text: t('ref.pick_title') }), R.pickerGrid, pickerClose]);
  const editUp = el('button', { type: 'button', class: 'st-btn', id: 'st-edit-up', text: t('ref.upload') });
  const editChat = el('button', { type: 'button', class: 'st-btn', id: 'st-edit-chat', text: t('ref.from_chat') });
  R.editBox = el('div', { class: 'st-field st-ref', hidden: '' }, [
    el('label', { text: t('edit.box') }), el('div', { class: 'st-muted', text: t('edit.box_hint') }),
    el('div', { class: 'st-row' }, [editUp, editChat]),
  ]);
  R.refBox = el('div', { class: 'st-field st-ref' }, [
    el('label', { text: t('ref.label') }), el('div', { class: 'st-muted', text: t('ref.hint') }),
    R.refPreview, el('div', { class: 'st-row' }, [refUp, refChat, R.refEdit, R.refClear]), R.file, R.picker,
  ]);
  R.wfList = el('ul', { class: 'st-workflows', id: 'st-workflows', hidden: '' });
  R.pickerNote = el('p', { class: 'st-muted st-workflows-note', hidden: '' });
  R.pickerSearch = el('input', { type: 'search', id: 'st-picker-search', class: 'st-picker-search', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: t('picker.search_workflows'), 'aria-label': t('picker.search_workflows') });
  R.pickerCount = el('p', { class: 'st-muted st-picker-count', role: 'status', 'aria-live': 'polite' });
  R.pickerEmpty = el('p', { class: 'st-muted st-picker-empty', role: 'status', hidden: '' });
  R.pickerTitle = el('h3', { class: 'st-pickertitle', id: 'st-picker-title', text: t('picker.workflows_title') });
  // The chosen workflow, in the header: a closed card still says what it holds.
  R.pickerChosen = el('span', { class: 'st-picker-chosen', id: 'st-picker-chosen', hidden: '' });
  // The small arrow that opens and closes the gallery.
  R.pickerChevron = el('button', { type: 'button', class: 'st-btn st-small st-picker-chevron', id: 'st-picker-chevron', 'aria-label': t('picker.expand'), 'aria-expanded': 'false', 'aria-controls': 'st-picker-body', hidden: '' }, [
    el('span', { class: 'st-chevron', 'aria-hidden': 'true', text: '▸' }),
  ]);
  R.pickerToggle = el('button', { type: 'button', class: 'st-btn st-small st-picker-toggle', id: 'st-picker-toggle', text: t('picker.choose_model'), hidden: '', 'aria-expanded': 'false', 'aria-controls': 'st-picker-body' });
  R.modelList = el('ul', { class: 'st-picker-models', id: 'st-picker-models', hidden: '' });
  R.pickerBody = el('div', { class: 'st-pickerbody', id: 'st-picker-body' }, [
    R.pickerSearch, R.pickerEmpty, R.wfList, R.modelList,
  ]);
  // The chosen workflow's own description, under the header (a closed card still says what it holds).
  R.pickerDesc = el('p', { class: 'st-muted st-picker-desc', id: 'st-picker-desc', hidden: '' });
  R.pickerCard = el('div', { class: 'st-picker st-pickercard', id: 'st-picker', hidden: '' }, [
    // The note lives in the HEADER: a closed card must not hide the reason it
    // has nothing to show (the image server is loading, or it said no).
    el('div', { class: 'st-pickerhead' }, [R.pickerTitle, R.pickerCount, R.pickerChosen, R.pickerChevron, R.pickerToggle, R.pickerNote]),
    R.pickerDesc,
    R.pickerBody,
  ]);
  // The image server's options: the state of the server, the pinned buttons, and the full list.
  R.serverDot = el('span', { class: 'st-dot', 'aria-hidden': 'true' });
  R.serverStatus = el('span', { class: 'st-server-text', role: 'status', 'aria-live': 'polite' });
  R.optionsBtn = el('button', { type: 'button', class: 'st-btn st-small st-options-btn', id: 'st-options-btn', text: t('options.button'), hidden: '', 'aria-expanded': 'false', 'aria-controls': 'st-server-panel' });
  R.serverPins = el('ul', { class: 'st-pins', 'aria-label': t('options.pinned'), hidden: '' });
  R.serverInvokeNote = el('p', { class: 'st-muted st-server-invoke-note', hidden: '' });
  R.serverNote = el('p', { class: 'st-muted st-server-note', role: 'status', 'aria-live': 'polite', hidden: '' });
  R.server = el('div', { class: 'st-server', id: 'st-server', hidden: '' }, [
    el('div', { class: 'st-server-line' }, [R.serverDot, R.serverStatus, R.optionsBtn]),
    R.serverPins, R.serverInvokeNote, R.serverNote,
  ]);
  R.serverPanelBody = el('div', { class: 'st-server-panelbody' });
  R.serverPanel = el('div', { class: 'st-picker st-server-panel', id: 'st-server-panel', hidden: '', role: 'region', 'aria-label': t('options.title') }, [
    el('strong', { text: t('options.title') }), R.serverPanelBody,
  ]);
  R.optionsBtn.addEventListener('click', toggleOptionsPanel);
  R.serverPanel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.opts.open) { e.stopPropagation(); S.opts.open = false; renderServer(); R.optionsBtn.focus(); }
  });
  R.go = el('button', { type: 'button', class: 'st-btn st-primary st-go', id: 'st-generate', text: t('generate') });
  // Generate rides in a bar that sticks to the bottom of the form column, so
  // it is always in reach while the form scrolls.
  R.reset = el('button', { type: 'button', class: 'st-btn st-reset', id: 'st-reset', text: t('reset'), title: t('reset.tip') });
  R.reset.addEventListener('click', resetForm);
  R.inflight = el('p', { class: 'st-muted st-inflight', role: 'status', 'aria-live': 'polite', hidden: '' });
  R.reloadLast = el('button', { type: 'button', class: 'st-btn st-reload-last', id: 'st-reload-last', text: t('last.reload_short'), title: t('last.reload_tip'), disabled: '' });
  R.reloadLast.addEventListener('click', reloadLast);
  R.goBar = el('div', { class: 'st-gobar' }, [R.go, R.reloadLast, R.reset]);
  R.lastPreview = el('span', { class: 'st-lastbar-prompt st-muted' });
  const lastYes = el('button', { type: 'button', class: 'st-btn st-small st-primary', id: 'st-last-reload', text: t('last.reload') });
  const lastNo = el('button', { type: 'button', class: 'st-btn st-small', id: 'st-last-dismiss', text: t('last.not_now') });
  lastYes.addEventListener('click', reloadLast);
  lastNo.addEventListener('click', dismissLast);
  R.lastBar = el('div', { class: 'st-lastbar', id: 'st-lastbar', role: 'region', 'aria-label': t('last.region'), hidden: '' }, [
    el('div', { class: 'st-lastbar-text' }, [el('strong', { text: t('last.ask') }), R.lastPreview]),
    el('div', { class: 'st-lastbar-actions' }, [lastYes, lastNo]),
  ]);
  R.cost = el('p', { class: 'st-cost', hidden: '' });
  R.h3Hint = el('p', { class: 'st-muted st-h3hint', hidden: '', text: t('models.h3_hint') });
  R.est = el('p', { class: 'st-cost st-estimate', role: 'status', hidden: '' });
  R.spend = el('p', { class: 'st-cost st-spend', role: 'status', hidden: '' });
  R.status = el('p', { class: 'st-status', role: 'status', 'aria-live': 'polite' });
  R.today = el('span', { class: 'st-today' });
  // No provider yet: say so, and (for a profile that may change it) open the
  // shell's Settings -> AI & Connections -> Image generation from here (3.2).
  R.setup = el('button', { type: 'button', class: 'st-btn st-primary', hidden: '', text: t('provider.setup') });
  R.setup.addEventListener('click', () => openShellSettings('connections#images'));
  R.ask = el('p', { class: 'st-muted', hidden: '', text: t('provider.ask_owner') });
  R.noneText = el('p', { text: t('provider.none') });
  R.none = el('div', { class: 'st-none', hidden: '' }, [
    R.noneText, R.setup, R.ask,
  ]);
  // The controls column: it scrolls itself, and at its end the wheel goes to
  // the page, so the results keep moving.
  R.controls = el('section', { class: 'st-controls' }, []);
  R.form = el('div', { class: 'st-form' }, [
    R.lastBar,
    field(t('prompt.label'), R.prompt, R.counter), R.long, R.recentWrap,
    // The picker card sits under the Model field and spans the row: it is the
    // image server's gallery, or a compact chooser for a long model list.
    el('div', { class: 'st-two st-modelrow' }, [field(t('provider.label'), R.provider),
      field(t('model.label'), R.modelBox),
      R.pickerCard]),
    R.server, R.serverPanel,
    R.modelRefresh, R.modelNote,
    R.browseBtn, R.browsePanel,
    R.two,
    R.payRow,
    // The Generate bar is the LAST thing in the form: nothing scrolls under it.
    R.optimizerRow, R.seedRow, R.advanced, R.refBox, R.editBox, R.h3Hint, R.cost, R.est, R.spend, R.buzzRow, R.inflight, R.goBar,
  ]);
  R.controls.append(R.none, R.form, R.status);
  R.sort = el('select', { id: 'st-sort', class: 'st-sort' }, SORTS.map((v) => el('option', { value: v, text: t(SORT_LABELS[v]) })));
  R.sort.value = S.sort;
  R.sortWrap = el('label', { class: 'st-sortwrap', for: 'st-sort' }, [`${t('sort.label')}: `, R.sort]);
  R.deleteBtn = el('button', { type: 'button', id: 'st-delete', class: 'st-btn st-danger-outline', text: t('delete.button'), hidden: '' });
  R.deleteBtn.addEventListener('click', () => openDelete());
  R.selectBtn = el('button', { type: 'button', id: 'st-select', class: 'st-btn', text: t('select.button'), hidden: '' });
  R.selectBtn.addEventListener('click', () => { S.gallery.selecting = !S.gallery.selecting; });
  R.grid = el('div', { class: 'st-grid' });
  R.spoken = el('p', { class: 'st-sr', role: 'alert' });
  R.empty = el('p', { class: 'st-muted st-emptynote', text: t('results.empty') });
  R.dlg = el('div', { class: 'st-dlgwrap', hidden: '' });
  root.append(
    el('header', { class: 'st-head' }, [R.today]),
    el('div', { class: 'st-layout' }, [
      R.controls,
      el('section', { class: 'st-results' }, [
        el('div', { class: 'st-resultshead' }, [el('h2', { text: t('results.title') }), el('div', { class: 'st-headtools' }, [R.sortWrap, R.selectBtn, R.deleteBtn])]),
        R.empty, R.grid, R.spoken]),
    ]),
    R.dlg,
  );

  // The wheel over the controls column: while the column can still move that
  // way, it scrolls itself; at its end the page scrolls, so the results move
  // instead of the page standing still.
  //
  // A wheel over a list INSIDE the column (the workflow gallery, the model
  // list, the picker grid, the browse list, the recent prompts) belongs to
  // that list while the list can still move that way: the column must not
  // swallow it, or the list would only scroll by its scrollbar.
  R.controls.addEventListener('wheel', (ev) => {
    const inner = ev.target && ev.target.closest ? ev.target.closest(INNER_SCROLLPORTS) : null;
    if (inner && R.controls.contains(inner) && canScroll(ev.deltaY, inner)) return;
    if (!wheelShouldChain(ev.deltaY, R.controls)) return;
    ev.preventDefault();
    const se = document.scrollingElement || document.documentElement;
    se.scrollTop = (se.scrollTop || 0) + ev.deltaY;
  }, { passive: false });
  R.prompt.addEventListener('input', refreshForm);
  R.longOk.addEventListener('change', () => { R.go.disabled = !mayGenerate(provider()); });
  // The form is saved on every change (debounced) and at once when the page is left.
  const userEdit = () => { markDirty(); scheduleDraftSave(); };
  R.form.addEventListener('input', userEdit);
  R.form.addEventListener('change', userEdit);
  // A workflow tile, a listed model or a recent prompt is picked by a click, not an input.
  R.form.addEventListener('click', (ev) => {
    const tgt = ev.target;
    // Real picks only: a workflow tile or listed model (both carry data-name) or a recent
    // prompt - never opening the Recent list or a click on empty space.
    if (tgt && tgt.closest && tgt.closest('button[data-name], button.st-recent')) userEdit();
  });
  window.addEventListener('pagehide', () => saveDraftNow({ leaving: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { saveDraftNow({ leaving: true }); stopPolling(); S.poll.since = 0; clearTimeout(S.opts.timer); S.opts.timer = null; }
    else {
      if (S.info && inflightExtra(S.info, running())) startPolling();
      if (S.opts.on && !S.opts.invoking) loadOptions();      // the strip may be out of date
    }
  });
  // Shift/Ctrl/Cmd+Enter = the Generate button, and only while it is enabled.
  R.prompt.addEventListener('keydown', (ev) => {
    if (!isGenerateShortcut(ev)) return;
    ev.preventDefault();
    // One keypress = one job: a bounce right after the last start is ignored.
    const now = Date.now();
    if (now - S.lastKey < SHORTCUT_DEBOUNCE_MS) return;
    if (R.go.disabled) return;
    S.lastKey = now;
    generate();
  });
  R.provider.addEventListener('change', () => {
    // A new provider means a new list: the old filter must not narrow it (and
    // the count must go back to the whole list), and the Model box must not
    // keep a name the new provider never heard of.
    S.picker.query = '';
    R.pickerSearch.value = '';
    clearStaleModel(provider());
    applyDefaultWorkflow();
    refreshForm();
  });
  R.count.addEventListener('change', () => { R.count.value = String(clampCount(R.count.value, caps().max_n)); scheduleEstimate(); });
  // A name typed by hand is kept, and the tile for it (if there is one) is marked.
  // The header follows too: a closed card must not name a workflow the form
  // will not use.
  R.model.addEventListener('input', () => { refreshModelBits(); scheduleEstimate(); markSelected(); renderChosen(); });
  R.modelSelect.addEventListener('change', () => { refreshForm(); });
  R.modelRefresh.addEventListener('click', refreshModels);
  R.pay.addEventListener('change', () => { S.pay = normalizeCurrency(R.pay.value); savePay(S.pay); scheduleEstimate(); });
  R.buzzRefresh.addEventListener('click', () => loadBalance());
  R.browseBtn.addEventListener('click', toggleBrowse);
  R.browseSort.addEventListener('change', () => { S.browse.sort = normalizeBrowseSort(R.browseSort.value); S.browse.rows = []; loadBrowse(false); });
  R.browseRefresh.addEventListener('click', () => loadBrowse(true));
  let browseTimer = 0;
  R.browseFilter.addEventListener('input', () => {
    const before = browseWords(S.browse.query).join(' ');
    S.browse.query = R.browseFilter.value;
    renderBrowse();                              // narrow what is on hand at once
    clearTimeout(browseTimer);
    if (browseWords(S.browse.query).join(' ') === before) return;
    browseTimer = setTimeout(() => loadBrowse(false), 450);   // then ask Civitai for the rest
  });
  browseClose.addEventListener('click', () => { closeBrowse(); R.browseBtn.setAttribute('aria-expanded', 'false'); R.browseBtn.focus(); });
  R.ratio.addEventListener('change', scheduleEstimate);
  R.go.addEventListener('click', (ev) => {
    // The second click of a double-click is not a second job (every Generate is metered).
    if (ev && ev.detail > 1) return;
    generate();
  });
  R.sort.addEventListener('change', () => {
    S.sort = normalizeSort(R.sort.value);
    saveSort(S.sort);
    renderGrid();
  });
  refUp.addEventListener('click', () => { takePicture = setReference; R.file.click(); });
  editUp.addEventListener('click', () => { takePicture = changePart; R.file.click(); });
  editChat.addEventListener('click', () => { takePicture = changePart; openChatPicker(R.editBox); });
  R.file.addEventListener('change', onUpload);
  refChat.addEventListener('click', () => { takePicture = setReference; openChatPicker(R.refBox); });
  pickerClose.addEventListener('click', () => { R.picker.hidden = true; });
  R.refClear.addEventListener('click', () => setReference(null));
  R.refEdit.addEventListener('click', editReference);
  // A press beside the dialog closes it; a brush or a frame that was pulled out over its edge does not.
  let beside = false;
  R.dlg.addEventListener('pointerdown', (e) => { beside = e.target === R.dlg; });
  R.dlg.addEventListener('click', (e) => { if (e.target === R.dlg && beside) closeDialog(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!R.dlg.hidden) closeDialog();
  });
  // The shell's viewer answers an action chosen in its options sheet (ids only).
  onMessage((msg) => {
    if (msg && msg.type === 'dispatch:lightbox-action') runViewerAction(String(msg.action || ''), String(msg.id || ''));
  });
  R.browsePanel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.browse.open) { closeBrowse(); R.browseBtn.setAttribute('aria-expanded', 'false'); R.browseBtn.focus(); }
  });
  // The picker card: type to narrow the list, arrows to walk it, Escape to
  // clear the filter.
  R.pickerSearch.addEventListener('input', () => {
    S.picker.query = R.pickerSearch.value;
    renderPickerList();
  });
  R.pickerToggle.addEventListener('click', () => setPickerOpen(!S.picker.open));
  // The small arrow opens and closes the gallery.
  R.pickerChevron.addEventListener('click', () => setPickerOpen(!S.picker.open));
  R.pickerCard.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!S.picker.query) return;
      R.pickerSearch.value = '';
      S.picker.query = '';
      renderPickerList();
      e.stopPropagation();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (R.pickerBody.hidden) return;      // the card is closed: there is nothing to walk
    const items = pickerItems();
    if (!items.length) return;
    const doc = R.pickerCard.ownerDocument;
    const at = items.indexOf(doc.activeElement);
    const next = e.key === 'ArrowDown'
      ? (at < 0 ? 0 : Math.min(at + 1, items.length - 1))
      : (at < 0 ? items.length - 1 : Math.max(at - 1, 0));
    e.preventDefault();
    items[next].focus();
  });
}

export async function mount(root = document.getElementById('st-root')) {
  ownWindow();             // in a window of its own: covered on return, gone with the session
  theme();
  await ready();
  S.nim = nimOn();
  S.sort = loadSort();
  S.pay = loadPay();
  document.title = t('title');
  root.setAttribute('aria-label', t('title'));
  document.documentElement.lang = document.documentElement.lang || 'en';
  // A picture the image-retention setting removed answers 410 + X-Image-Expired: the tile
  // shows the "image expired" placeholder instead of a broken image (the shell's listener
  // does not reach into this frame).
  installExpiredImages({ t: () => t('expired'), el, icon: () => railIcon(RAIL_ICONS.nim) });
  build(root);
  try {
    await reloadState();
    buildGallery();
    renderRatios();
    S.images = (await api(`${API}/images`)).images;
    renderGrid();
    refreshForm();
    edits.load().catch(() => {});
    // /state answered, so this profile may use Studio and we know its key: only now
    // is the draft read (never before, never on a 403).
    S.profileKey = (S.info && S.info.profile_key) || '';
    S.baseline = serializeDraft(draftForm(), S.info.prompt_max);
    let draft = null;
    let serverRev = 0;
    if (S.info.default && draftKey(DRAFT_PREFIX, S.profileKey)) {
      const got = await loadDraft();
      draft = got.draft;
      serverRev = got.rev;
      // The old per-device copy: moved to the server once (when the server has none), then deleted.
      // If the server cannot be reached the copy stays and is used, so nothing is lost.
      const local = takeLocalDraft((text) => {
        if (!got.ok) return false;
        return !!got.draft || !parseDraft(text);
      });
      const mine = parseDraft(local);
      if (mine && !got.draft) {
        draft = mine;                       // on screen either way; deleted only once the server holds it
        if (got.ok && await putDraft(mine)) takeLocalDraft(() => true);
      }
    } else takeLocalDraft(() => false);
    const pending = takePending();           // a save the server never confirmed, if newer than its copy
    const usePending = !!pending && pending.rev > serverRev;
    if (usePending) draft = pending.draft;
    if (draft) applyDraft(draft);
    S.draftReady = !!draftKey(DRAFT_PREFIX, S.profileKey);
    if (usePending && S.draftReady) { markDirty(); scheduleDraftSave(); }
    loadLast();
    if (inflightExtra(S.info, running())) startPolling();
  } catch (e) {
    root.replaceChildren(el('p', { class: 'st-locked', text: refused(e) ? t('locked') : e.message }));
  }
  document.body.classList.add('st-ready');
}

if (typeof document !== 'undefined' && document.getElementById('st-root') && !globalThis.__ST_NO_AUTOMOUNT) {
  mount();
}
