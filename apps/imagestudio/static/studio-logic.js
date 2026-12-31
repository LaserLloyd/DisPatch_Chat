// Image Studio — the pure half of the page (no DOM, no fetch), so the rules
// that matter are one `node --test` away: the generate shortcut, the prompt
// counter, how many pictures a provider allows, the avatar crop and what a
// request body looks like.

export const PROMPT_MAX = 1500;
/** The most Image Studio ever sends, "Send anyway" or not (the server's state.prompt_max). */
export const PROMPT_HARD_MAX = 4000;

/** Shift+Enter, Ctrl+Enter or Cmd+Enter starts a generation; plain Enter stays a newline.
 *  Never while an IME composition is in flight (Enter confirms a candidate), and a held
 *  key (auto-repeat) is one press, not many. */
export function isGenerateShortcut(ev) {
  if (!ev || ev.key !== 'Enter' || ev.isComposing || ev.repeat) return false;
  return !!(ev.ctrlKey || ev.metaKey || ev.shiftKey) && !ev.altKey;
}

/** A second shortcut press this soon after the last is a bounce, not a new job. */
export const SHORTCUT_DEBOUNCE_MS = 250;

/** Ctrl+Enter, or Cmd+Enter on a Mac, for the button's tooltip (Shift+Enter works too). */
export function shortcutLabel(platform = '') {
  return /mac|iphone|ipad/i.test(String(platform)) ? '⌘+Enter' : 'Ctrl+Enter';
}

/** The prompt counter: how many characters, the cap and whether it is over. */
export function promptStatus(text, max = PROMPT_MAX) {
  // Counted as the server counts: the trimmed text, in code points (Python's len).
  const n = [...String(text || '').trim()].length;
  return { n, max, over: n > max, empty: !String(text || '').trim() };
}

/** Whether Generate may run (it is also the gate for the shortcut). ``max`` is the chosen
 *  provider's limit; a prompt over it may go only with "Send anyway" ticked, and never
 *  past ``hardMax``. */
export function canGenerate({ prompt, busy, provider, max = PROMPT_MAX, hardMax = PROMPT_HARD_MAX, sendAnyway = false }) {
  const p = promptStatus(prompt, max);
  const tooLong = p.n > hardMax || (p.over && !sendAnyway);
  return !busy && !!provider && !p.empty && !tooLong;
}

/** What the form says under a prompt that is too long, as a locale key and its values,
 *  or null when it is not. ``over`` is what the provider gets ("cut" or "whole"). */
export function longPromptNote(text, max, hardMax = PROMPT_HARD_MAX, over = 'whole') {
  const p = promptStatus(text, max);
  if (!p.over) return null;
  if (p.n > hardMax) return { key: 'prompt.too_long', vars: { n: p.n, max: hardMax }, box: false };
  if (over === 'refuse') return { key: 'prompt.too_long_source', vars: { n: p.n, max }, box: false };
  return { key: over === 'cut' ? 'prompt.over_cut' : 'prompt.over_whole', vars: { n: p.n, max }, box: true };
}

/** Whether Generate may run now. Running jobs never block it: the page and the
 *  server each cap how many a profile has in flight (state.max_in_flight). */
export function canStartAnother(running, max) {
  return !(Number.isFinite(max) && max > 0 && running >= max);
}

/** 1..max for the image count, whatever was typed. */
export function clampCount(value, max) {
  const hi = Math.max(1, Math.trunc(Number(max)) || 1);
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? Math.min(hi, Math.max(1, n)) : 1;
}

/** A seed field -> null (blank) or a non-negative integer; NaN for junk. */
export function parseSeed(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  if (!/^\d{1,10}$/.test(s)) return NaN;
  const n = Number(s);
  return n <= 2147483647 ? n : NaN;
}

export const NEGATIVE_MAX = 1000;
export const STEPS_MAX = 200;
export const CFG_MIN = 0.1;
export const CFG_MAX = 30;

/** A steps field -> null (blank or not a whole number 1..200) or the integer. */
export function parseSteps(text) {
  const s = String(text == null ? '' : text).trim();
  if (!/^\d{1,4}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= STEPS_MAX ? n : null;
}

/** A CFG field -> null (blank or outside 0.1..30) or the number. */
export function parseCfg(text) {
  const s = String(text == null ? '' : text).trim();
  if (!/^\d{1,2}(\.\d{1,3})?$|^\.\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n >= CFG_MIN && n <= CFG_MAX ? n : null;
}

/** The seed job `index` (0-based) of a count sent as separate requests carries, so the
 *  pictures differ: seed + index, never past the largest seed. No seed stays no seed. */
export function jobSeed(seed, index) {
  if (seed == null || !Number.isFinite(Number(seed))) return null;
  return Math.min(2147483647, Number(seed) + Math.max(0, Math.trunc(Number(index)) || 0));
}

/** The POST /generate body for the form's current state. */
export function buildRequest(form, caps) {
  const body = {
    prompt: String(form.prompt || '').trim(),
    provider: form.provider || '',
    model: String(form.model || '').trim(),
    ratio: form.ratio || '1:1',
    n: clampCount(form.n, caps.max_n),
  };
  if (caps.optimizer && form.optimizer) body.optimizer = true;
  if (caps.seed) {
    const seed = parseSeed(form.seed);
    if (seed !== null && !Number.isNaN(seed)) body.seed = seed;
  }
  if (caps.negative) {
    const negative = clip(String(form.negative || '').trim(), NEGATIVE_MAX);
    if (negative) body.negative = negative;
  }
  if (caps.steps) {
    const steps = parseSteps(form.steps);
    if (steps !== null) body.steps = steps;
  }
  if (caps.cfg) {
    const cfg = parseCfg(form.cfg);
    if (cfg !== null) body.cfg = cfg;
  }
  if (caps.reference && form.reference) body.reference = form.reference;
  if (caps.mask && body.reference && form.mask) body.mask = form.mask;
  if (form.allowLong) body.allow_long = true;
  const currency = normalizeCurrency(form.currency);
  if (currency) body.currency = currency;
  return body;
}

// ---------------------------------------------------------------- aspect ratios

/** The plain name of an aspect ratio, as a locale key (never English in the DOM).
 *  Two ratios share a name (4:3 and 3:2 are both "Landscape"; 3:4 and 2:3 are both
 *  "Portrait"), so the ratio itself always rides beside the name. */
export const RATIO_NAMES = {
  '1:1': 'ratio.square',
  '4:3': 'ratio.landscape',
  '3:2': 'ratio.landscape',
  '16:9': 'ratio.wide',
  '21:9': 'ratio.ultrawide',
  '3:4': 'ratio.portrait',
  '2:3': 'ratio.portrait',
  '9:16': 'ratio.portrait_tall',
};

/** The locale key of a ratio's name; '' for a ratio this table does not name. */
export function ratioLabel(ratio) {
  return RATIO_NAMES[String(ratio || '').trim()] || '';
}

/** "Square (1:1)" -- the name and the ratio, so two ratios of one name can be told
 *  apart. A ratio with no name is shown as it is. */
export function ratioText(ratio, translate = (key) => key) {
  const key = ratioLabel(ratio);
  const name = key ? translate(key) : '';
  return name ? `${name} (${ratio})` : String(ratio || '');
}

/** The aspect-ratio control for the chosen workflow.
 *  `workflow` is its row from GET /workflows; `newKind` says the server answers `supports`;
 *  `all` is the page's own ratio list; `current` the value now selected.
 *  Returns {fixed, options: [{value, size}], value}:
 *    - the workflow lists ratios: only those, the current one kept when it is among them
 *      (else the first), each with its pixel size when the server gave one;
 *    - it lists none on a new-kind server: one fixed size, the control is switched off;
 *    - anything else (another provider, an older server): the page's list as it always was. */
export function ratioChoices({ workflow, newKind, all = [], current = '' } = {}) {
  const list = workflow && Array.isArray(workflow.ratios)
    ? workflow.ratios.filter((r) => typeof r === 'string' && r) : null;
  const sizes = (workflow && workflow.sizes && typeof workflow.sizes === 'object') ? workflow.sizes : {};
  if (newKind && workflow && list && list.length) {
    return {
      fixed: false,
      options: list.map((value) => ({ value, size: typeof sizes[value] === 'string' ? sizes[value] : '' })),
      value: list.includes(current) ? current : list[0],
    };
  }
  if (newKind && workflow && list && !list.length) {
    return { fixed: true, options: all.map((value) => ({ value, size: '' })), value: current || all[0] || '1:1' };
  }
  return { fixed: false, options: all.map((value) => ({ value, size: '' })), value: current };
}

/** "2:3 · 1024x1536": a picture's ratio with the size the server really rendered. */
export function ratioWithSize(row) {
  const size = typeof (row && row.size) === 'string' ? row.size.trim() : '';
  const ratio = row && row.ratio ? String(row.ratio) : '';
  return [ratio, size].filter(Boolean).join(' · ');
}

/** The workflow to put on the form: the current one when the server has it, else the
 *  server's default, else '' (nothing is invented). */
export function pickWorkflow(rows, current) {
  const list = Array.isArray(rows) ? rows : [];
  const name = String(current || '').trim();
  if (name && list.some((w) => w && w.name === name)) return name;
  const def = list.find((w) => w && w.is_default === true);
  return def ? def.name : '';
}

/** The notes a generate answer carries: short plain strings, at most three. */
export function resultNotes(answer) {
  const raw = answer && Array.isArray(answer.notes) ? answer.notes : [];
  return raw.filter((n) => typeof n === 'string' && n.trim()).map((n) => clip(n.trim(), 240)).slice(0, 3);
}

/** The square to cut from a w x h picture for an avatar face. `pos` 0..1 slides
 *  the square along the long side (0.5 = centred; portraits default higher). */
export function cropRect(w, h, pos = 0.5) {
  const size = Math.min(w, h);
  const p = Math.min(1, Math.max(0, Number.isFinite(pos) ? pos : 0.5));
  return w >= h
    ? { sx: Math.round((w - size) * p), sy: 0, size }
    : { sx: 0, sy: Math.round((h - size) * p), size };
}

/** Where the crop starts for a given picture: faces sit in the upper third of
 *  a portrait, the middle of a landscape. */
export function defaultCropPos(w, h) {
  return h > w ? 0.25 : 0.5;
}

/** The square of the picture editor as the fractions an avatar route takes, or null when the picture
 *  was also turned, flipped or changed in colour: those a square cannot say. */
export function avatarSquare(e) {
  if (e.turn || e.flipX || e.flipY || e.angle || e.matrix) return null;
  const { width, height } = e.original;
  return { crop_x: e.x / width, crop_y: e.y / height, crop_size: e.width / Math.min(width, height) };
}

/** Gallery items for the shell's lightbox, oldest -> newest, from result rows. */
export function galleryItems(rows, { source = 'Image Studio', optimizerNote, sentNote } = {}) {
  return rows.map((r) => ({
    src: r.url, downloadUrl: r.url, caption: r.prompt || '', id: String(r.id || ''),
    info: galleryInfo(r, source, optimizerNote, sentNote),
    name: `${(r.id || 'image').slice(0, 12)}${/\.[a-z0-9]{2,4}$/i.test(r.url) ? r.url.slice(r.url.lastIndexOf('.')) : '.png'}`,
  }));
}

/** The next index in a gallery: one step, and the ends stop (no wrap-around, the
 *  way the shell's own lightbox steps). The index in use stays where it is when
 *  the step would leave the list. */
export function stepIndex(index, dir, length) {
  const n = Math.trunc(Number(length)) || 0;
  if (n <= 0) return 0;
  const at = Math.min(n - 1, Math.max(0, Math.trunc(Number(index)) || 0));
  const next = at + (dir > 0 ? 1 : -1);
  return (next < 0 || next >= n) ? at : next;
}

/** The lightbox details for one result: prompt, model (provider · model), seed, when. */
export function galleryInfo(r, source = 'Image Studio', optimizerNote = 'optimizer on', sentNote = null) {
  const info = { source };
  if (r.prompt) info.prompt = String(r.prompt);
  // Made from part of the prompt (MiniMax took its first 1500 characters): the details say so.
  const of = [...String(r.prompt || '')].length;
  const sent = Number(r.prompt_sent);
  if (typeof sentNote === 'function' && Number.isFinite(sent) && sent > 0 && sent < of) info.prompt_sent = sentNote(sent, of);
  // With the provider's optimizer on, the model may have drawn a rewritten prompt; the
  // prompt shown and copied stays what was typed, and the model line says so.
  const model = [r.provider, r.model, r.optimizer ? optimizerNote : ''].filter(Boolean).join(' · ');
  if (model) info.model = model;
  if (r.seed != null && r.seed !== '') info.seed = String(r.seed);
  if (r.created_at) {
    const d = new Date(r.created_at);
    info.created = Number.isNaN(d.getTime()) ? String(r.created_at) : d.toLocaleString();
  }
  return info;
}

/** What an estimate depends on: same key = same answer, so no new call. Blank when
 *  there is nothing to estimate yet (no prompt, no provider). */
export function estimateKey(form) {
  const prompt = String(form.prompt || '').trim();
  if (!prompt || !form.provider) return '';
  return JSON.stringify([form.provider, String(form.model || '').trim(), form.ratio || '1:1', form.n, prompt,
    normalizeCurrency(form.currency)]);
}

/** The model name a result tile shows: the provider's friendly name for a model id when it
 *  has one (Civitai's AIRs read as "Juggernaut XL (Ragnarok)"), else the id as stored. */
export function modelLabel(r, providers = []) {
  const p = (providers || []).find((x) => x && x.id === r.provider);
  const names = (p && p.model_names) || {};
  return (r.model && names[r.model]) || r.model_name || r.model || '';
}

/** The note shown for a metered provider. */
export function isMetered(provider) {
  return !!(provider && provider.price_note);
}

// ---------------------------------------------------------------- the wheel

/** The scroll areas inside the controls column: the workflow gallery, the
 *  model list, the picker grid, the Civitai browse list and the recent
 *  prompts. A wheel over one of these belongs to that list while the list can
 *  still move that way. */
export const INNER_SCROLLPORTS = '.st-workflows, .st-picker-models, .st-pickgrid, .st-browse-list, .st-recents';

/** Whether a box can still move in the wheel's direction.
 *
 *  True = the wheel scrolls this box itself; false = there is nothing left to
 *  scroll that way (it is not a scrollport, or it is already at that end). */
export function canScroll(deltaY, box = {}) {
  const scrollTop = Number(box.scrollTop) || 0;
  const scrollHeight = Number(box.scrollHeight) || 0;
  const clientHeight = Number(box.clientHeight) || 0;
  if (scrollHeight <= clientHeight + 1) return false;     // not a scrollport
  const d = Number(deltaY) || 0;
  if (d > 0) return scrollTop + clientHeight < scrollHeight - 1;   // room below
  if (d < 0) return scrollTop > 0;                                  // room above
  return false;      // a wheel that goes nowhere anyway
}

/** Whether a wheel over the controls column belongs to the page.
 *
 *  The column scrolls itself while it still has room that way; at its end the
 *  page takes the wheel, so the results move instead of the page standing
 *  still. True = hand the wheel to the page (and keep the column where it is),
 *  false = let the column scroll.
 *
 *  A column that is not a scrollport at all (it is shorter than its box) always
 *  hands the wheel over: there is nothing of its own to scroll. */
export function wheelShouldChain(deltaY, box = {}) {
  return !canScroll(deltaY, box);
}

// ---------------------------------------------------------------- sort + clear

/** The two orders the results grid offers. Newest first is the default for a
 *  viewer with no saved choice (3.1.0 to 4.0 showed oldest first). */
export const SORTS = ['oldest', 'newest'];

/** A stored or picked sort value -> one of SORTS. No saved preference = newest first. */
export function normalizeSort(value) {
  return SORTS.includes(value) ? value : 'newest';
}

/** Rows (as /images returns them, oldest first) in display order. Never mutates. */
export function sortRows(rows, order) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  return normalizeSort(order) === 'newest' ? list.reverse() : list;
}

/** "Clear from here down": the ids of the picture `id` and every picture after
 *  it in the grid's order -- what POST /clear removes for the same order. */
export function clearFromHere(rows, id, order) {
  const shown = sortRows(rows, order);
  const i = shown.findIndex((r) => r && r.id === id);
  return i < 0 ? [] : shown.slice(i).map((r) => r.id);
}

// ---------------------------------------------------------------- delete by age

/** The scopes the Delete dialog offers; the server turns each into a window from ITS clock. */
export const DELETE_SCOPES = ['hour', 'day', 'all'];

export function normalizeScope(value) {
  return DELETE_SCOPES.includes(value) ? value : 'hour';
}

/** The locale key of the confirmation question for a scope and count. */
export function deleteConfirmKey(scope, n) {
  const k = DELETE_CONFIRM[normalizeScope(scope)];
  return n === 1 ? k.one : k.many;
}
// Literal keys (the locale test finds every key by its quoted name).
const DELETE_CONFIRM = {
  hour: { many: 'delete.confirm_hour', one: 'delete.confirm_hour_one' },
  day: { many: 'delete.confirm_day', one: 'delete.confirm_day_one' },
  all: { many: 'delete.confirm_all', one: 'delete.confirm_all_one' },
};
export const DELETE_SCOPE_LABELS = { hour: 'delete.scope_hour', day: 'delete.scope_day', all: 'delete.scope_all' };

/** The metadata a picture carries into a chat, so the chat's Details panel shows the
 *  prompt it was made from (not the caption typed when sending). */
export function sendMetadata(r) {
  const meta = { source: 'image-studio', image_id: r.id };
  if (r.prompt) meta.prompt = String(r.prompt);
  const model = [r.provider, r.model].filter(Boolean).join(' · ');
  if (model) meta.model = model;
  if (r.seed != null && r.seed !== '') meta.seed = r.seed;
  // The provider's optimizer may have drawn a rewritten prompt; the Details panel says so.
  if (r.optimizer) meta.optimizer = true;
  return meta;
}

// ---------------------------------------------------------------- Buzz type + balance

/** Which Buzz pays for a Civitai picture. '' = let Civitai choose. */
export const CURRENCIES = ['blue', 'yellow'];

/** A stored or picked value -> 'blue', 'yellow' or '' (anything else). */
export function normalizeCurrency(value) {
  return CURRENCIES.includes(value) ? value : '';
}

/** Whole numbers with the viewer's separators: 1234 -> "1,234". Never throws. */
export function formatCount(n, locale) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  try { return new Intl.NumberFormat(locale || undefined).format(Math.trunc(v)); } catch { return String(Math.trunc(v)); }
}

/** The balance map -> display parts, yellow first, then blue, then any other type A-Z.
 *  Junk entries (non-numbers, odd type names) are dropped. */
export function balanceParts(balances) {
  if (!balances || typeof balances !== 'object') return [];
  const rank = (k) => (k === 'yellow' ? 0 : k === 'blue' ? 1 : 9);
  return Object.entries(balances)
    .filter(([k, v]) => /^[a-z]{1,16}$/.test(k) && typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([type, n]) => ({ type, n: Math.trunc(n) }));
}

/** "1,234 yellow · 56 blue". `label(type)` gives the (translated) type name; '' when there is nothing. */
export function balanceLine(balances, label = (x) => x, locale) {
  return balanceParts(balances).map((p) => `${formatCount(p.n, locale)} ${label(p.type)}`).join(' · ');
}

// ---------------------------------------------------------------- model browser

/** The four lists the Browse panel offers (the server's sort names). */
export const BROWSE_SORTS = ['week', 'month', 'rated', 'new'];

export function normalizeBrowseSort(value) {
  return BROWSE_SORTS.includes(value) ? value : 'week';
}

/** 286000 -> "286k", 1250000 -> "1.3M", 950 -> "950". */
export function compactCount(n) {
  const v = Math.max(0, Math.trunc(Number(n) || 0));
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(v);
}

/** One row of the Browse list as plain text: "Name · Illustrious · 286k downloads".
 *  `downloads` is the already-translated "{n} downloads" text. */
export function browseLabel(row, downloads) {
  return [row && row.name, row && row.base, downloads].filter(Boolean).join(' · ');
}

/** Keep only well-formed rows from /civitai/models (the server already checks; this keeps a
 *  wrong reply from reaching the DOM). */
export function cleanBrowseRows(rows) {
  const ok = /^urn:air:sdxl:checkpoint:civitai:\d+@\d+$/;
  return (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.name === 'string' && r.name && ok.test(String(r.air)));
}

/** The Browse filter's words: whitespace folded, lower-cased, at most 60 characters (the
 *  server's limit), duplicates dropped. '' -> []. */
export const BROWSE_QUERY_MAX = 60;
export function browseWords(query) {
  const q = String(query || '').split(/\s+/).filter(Boolean).join(' ').slice(0, BROWSE_QUERY_MAX).trim();
  return [...new Set(q.toLowerCase().split(' ').filter(Boolean))];
}

/** Whether a Browse row's NAME holds every filter word (case-blind). No words: every row. */
export function browseMatches(row, words) {
  if (!words || !words.length) return true;
  const name = String((row && row.name) || '').toLowerCase();
  return words.every((w) => name.includes(w));
}

/** The names the Model box and the tiles show for picked models: AIR -> name. */
export function rememberModelName(names, row) {
  return { ...(names || {}), [row.air]: row.name };
}

/** The model the form will send: the typed one, else the provider's default. */
export function activeModel(provider, typed = '') {
  const m = String(typed || '').trim();
  return m || (provider && provider.model) || '';
}

/** What ``model`` can do on ``provider``: the per-model row when the server sent one,
 *  else the provider-wide ``supports`` (a typed id the server has never heard of). */
export function modelCaps(provider, model) {
  const none = { reference: false, optimizer: false, seed: false, max_n: 1 };
  if (!provider) return none;
  const by = provider.supports_by_model || {};
  if (by[model]) return by[model];
  // A typed id the server has never listed but that is plainly an H3 model gets H3's caps.
  if (isH3Model(provider, model)) {
    const known = Object.keys(by).find((m) => isH3Model(provider, m));
    return known ? by[known] : { reference: false, optimizer: true, seed: false, max_n: 10 };
  }
  return provider.supports || none;
}

// ---------------------------------------------------------------- a part drawn anew

/** Who may draw it, for the dialog's list: [{value, parts}], the one to start with first. A server with
 *  several workflows chooses by the picture ("Automatic") or takes the one named. A paid service comes
 *  first only when it is the one the form has chosen. */
export function editChoices(sources, preferred = '') {
  const rank = (s) => (s.id === preferred ? 0 : s.price_note ? 2 : 1);
  return [...(sources || [])].sort((a, b) => rank(a) - rank(b)).flatMap((s) => {
    const ways = s.ways || [];
    const auto = ways.length ? { key: 'edit.auto' } : null;
    const first = { value: `${s.id}|`, parts: [{ text: s.label }, auto].filter(Boolean) };
    if (ways.length < 2) return [first];
    return [first, ...ways.map((w) => ({
      value: `${s.id}|${w.id}`,
      parts: [{ text: w.name }, STYLES[w.style] && { key: STYLES[w.style] }, !w.works && { key: 'edit.broken' }].filter(Boolean),
    }))];
  });
}
const STYLES = { drawn: 'edit.for_drawn', photo: 'edit.for_photo' };

/** A chosen value as the request's fields. */
export function startedEdit(value) {
  const at = String(value).indexOf('|');
  return { provider: String(value).slice(0, at), model: String(value).slice(at + 1) };
}

/** Whether to say that the new part will look drawn: what draws it does so in a drawn style, and the
 *  picture is a photo or may be one. `who`: {style, way} from /edits/who. */
export function drawsInStyle(sources, value, who) {
  const { provider, model } = startedEdit(value);
  const s = (sources || []).find((x) => x.id === provider);
  const way = ((s && s.ways) || []).find((w) => w.id === (model || (who && who.way)));
  return !!way && way.style === 'drawn' && !(who && who.style === 'drawn');
}

/** How an open edit stands, as a locale key and its values. */
export function editLine(job) {
  if (job.away) return ['edit.away'];
  if (job.state === 'running') return Number.isFinite(job.percent) ? ['edit.drawing_percent', { n: job.percent }] : ['edit.drawing'];
  return Number.isFinite(job.position) ? ['edit.waiting_place', { n: job.position }] : ['edit.waiting'];
}

/** What ``provider`` gets of a prompt over its limit sent anyway: "cut" (the first
 *  prompt_max characters) or "whole" (the provider decides). */
export function modelPromptOver(provider, model) {
  if (!provider) return 'whole';
  const by = provider.prompt_over_by_model || {};
  if (by[model]) return by[model];
  // A MiniMax model typed in by hand (not in the list): the server's rule by its name.
  if (provider.shape === 'minimax' && model) return isH3Model(provider, model) ? 'whole' : 'cut';
  return provider.prompt_over || 'whole';
}

/** MiniMax image-01's documented limit; mirrors image_providers.MINIMAX_PROMPT_MAX (a test
 *  holds the two together). H3 models take PROMPT_HARD_MAX. */
export const MINIMAX_PROMPT_MAX = 1500;

/** The longest prompt ``model`` takes on ``provider``. */
export function modelPromptMax(provider, model, fallback = PROMPT_MAX) {
  if (!provider) return fallback;
  const by = provider.prompt_max_by_model || {};
  if (by[model]) return by[model];
  if (provider.shape === 'minimax' && model) return isH3Model(provider, model) ? PROMPT_HARD_MAX : MINIMAX_PROMPT_MAX;
  return provider.prompt_max || fallback;
}

/** True for a MiniMax H3 model: slow (up to 10 minutes) and billed even when the call is dropped. */
export function isH3Model(provider, model) {
  return !!provider && provider.shape === 'minimax' && /^MiniMax-H3-Image/.test(String(model || ''));
}

/** The small line under the model field: {key, vars} for t(), or null. */
export function modelsNote(provider) {
  if (!provider) return null;
  const date = String(provider.models_checked_at || '').slice(0, 10);
  const label = provider.label;
  if (provider.models_source === 'endpoint') {
    return { key: date ? 'models.note_endpoint' : 'models.note_endpoint_nodate', vars: { label, date } };
  }
  if (provider.models_source === 'mixed') {
    return { key: date ? 'models.note_mixed' : 'models.note_endpoint_nodate', vars: { label, date } };
  }
  if (provider.models_source === 'documented') {
    // The date the docs were read is static; the time a key was last checked is not what this says.
    const docs = String(provider.models_checked || '').slice(0, 10) || date;
    if (provider.id === 'minimax') {
      return { key: docs ? 'models.note_docs' : 'models.note_docs_nodate', vars: { label, date: docs } };
    }
    return docs ? { key: 'models.note_docs_generic', vars: { label, date: docs } } : null;
  }
  return null;
}

/** One plain sentence about a refresh: {key, vars, error}. Never says "updated" when nothing was:
 *  only entries without an error and not served from the cooldown count. */
export function refreshSummary(result, providers = []) {
  const res = (result && result.results) || {};
  const label = (id) => ((providers.find((p) => p.id === id) || {}).label) || id;
  const entries = Object.entries(res).filter(([, r]) => r);
  const failed = entries.filter(([, r]) => r.error && !r.cached);
  const fresh = entries.filter(([, r]) => !r.error && !r.cached);
  const live = fresh.filter(([, r]) => r.source === 'endpoint');
  if (live.length) {
    const [id, r] = live[0];
    return { key: r.count === 1 ? 'models.refreshed_one' : 'models.refreshed', vars: { n: r.count, name: label(id) }, error: false };
  }
  if (failed.length) {
    return { key: 'models.refresh_failed', vars: { name: label(failed[0][0]), error: String(failed[0][1].error) }, error: true };
  }
  if (fresh.length) return { key: 'models.refresh_docs_only', vars: {}, error: false };
  if (entries.length) return { key: 'models.refresh_cached', vars: {}, error: false };
  return { key: 'models.refresh_docs_only', vars: {}, error: false };
}

/** After a refresh, keep the Civitai checkpoints picked in Browse (the server's list is only the defaults). */
export function keepBrowsePicks(oldProviders, freshProviders) {
  return (freshProviders || []).map((p) => {
    if (p.shape !== 'civitai') return p;
    const old = (oldProviders || []).find((o) => o.id === p.id);
    const extra = ((old && old.models) || []).filter((m) => !(p.models || []).includes(m));
    return extra.length ? { ...p, models: [...(p.models || []), ...extra] } : p;
  });
}

// ---------------------------------------------------------------- the form draft
//
// The page lives in a frame the shell unloads whenever Studio is left, so the
// form is kept on THIS device (localStorage, key `dispatch-imagestudio-draft:<profile key>`,
// the key coming from GET /state `profile_key`). Form values only: no picture,
// no data: URL, no reference image (it is not restored). Pure rules here; the
// page does the reading and writing.

export const DRAFT_VERSION = 1;
export const DRAFT_MAX_BYTES = 8192;
/** The form fields a draft may carry, and nothing else. */
const DRAFT_STRINGS = ['provider', 'model', 'prompt', 'ratio', 'seed', 'negative', 'steps', 'cfg'];

/** Whether `key` is a profile key the server hands out (16 hex chars, or the open install's). */
export function isProfileKey(key) {
  return typeof key === 'string' && (key === 'install' || /^[0-9a-f]{16}$/.test(key));
}

/** The localStorage key for a profile's draft, or '' when the key is not a profile key. */
export function draftKey(prefix, profileKey) {
  return isProfileKey(profileKey) ? `${prefix}${profileKey}` : '';
}

const clip = (v, max) => {
  const s = typeof v === 'string' ? v : (v == null ? '' : String(v));
  return s.length > max ? s.slice(0, max) : s;
};
const isDataUrl = (s) => /^\s*data:/i.test(s);

/** The draft object for a form: only the known fields, bounded, never a data: URL. */
export function draftFromForm(form, promptMax = PROMPT_MAX) {
  const f = form || {};
  const d = {
    v: DRAFT_VERSION,
    provider: clip(f.provider, 64), model: clip(f.model, 200),
    prompt: clip(f.prompt, promptMax), ratio: clip(f.ratio, 16),
    seed: clip(f.seed, 12),
    negative: clip(f.negative, NEGATIVE_MAX), steps: clip(String(f.steps == null ? '' : f.steps).replace(/\D/g, ''), 4), cfg: clip(f.cfg, 6),
    n: Math.trunc(Number(f.n)) || 1, optimizer: !!f.optimizer,
  };
  for (const k of DRAFT_STRINGS) if (isDataUrl(d[k])) d[k] = '';
  return d;
}

/** The JSON text to store, or '' when there is nothing to store. Over the byte cap the
 *  prompt is cut until it fits (the other fields are short and bounded). */
export function serializeDraft(form, promptMax = PROMPT_MAX) {
  const d = draftFromForm(form, promptMax);
  let text = JSON.stringify(d);
  while (text.length > DRAFT_MAX_BYTES && d.prompt) {
    d.prompt = d.prompt.slice(0, Math.max(0, d.prompt.length - Math.max(64, text.length - DRAFT_MAX_BYTES)));
    text = JSON.stringify(d);
  }
  return text.length > DRAFT_MAX_BYTES ? '' : text;
}

/** Stored text -> a draft object, or null (missing, junk, another version, oversized). */
export function parseDraft(text) {
  if (typeof text !== 'string' || !text || text.length > DRAFT_MAX_BYTES) return null;
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || o.v !== DRAFT_VERSION) return null;
  return draftFromForm(o);
}

/** What of a draft still fits the page: {provider, model, prompt, ratio, seed, n, optimizer}
 *  with every piece that does not fit dropped (missing key), the rest kept.
 *
 *   ctx = { providers: [{id, configured, models, shape}], ratios: [..], workflowNames: [..] }
 *
 *  The provider stays only if it is offered AND usable. A model stays only if that provider
 *  can take it: the image server's names are checked once its gallery is in (until then
 *  `workflowNames` is empty and the name is kept for the page's own stale-name rule); a
 *  provider with a model list takes only names on it (Civitai takes typed ids); a provider
 *  that lists none takes any. A workflow name never rides to another provider. */
export function resolveDraft(draft, ctx) {
  const out = {};
  if (!draft) return out;
  const providers = (ctx && ctx.providers) || [];
  const p = providers.find((x) => x && x.id === draft.provider && x.configured);
  if (p) {
    out.provider = p.id;
    const name = String(draft.model || '').trim();
    const wf = (ctx && ctx.workflowNames) || [];
    if (name) {
      const server = p.id === 'workflows';
      const models = server ? wf : (p.models || []);
      const isWorkflow = wf.includes(name);
      if (!server && isWorkflow) { /* a workflow name never travels */ }
      else if (server ? (!models.length || models.includes(name))
        : (p.shape === 'civitai' || !models.length || models.includes(name))) out.model = name;
    }
  }
  if (typeof draft.prompt === 'string' && draft.prompt) out.prompt = draft.prompt;
  if (((ctx && ctx.ratios) || []).includes(draft.ratio)) out.ratio = draft.ratio;
  if (typeof draft.seed === 'string' && /^\d{1,10}$/.test(draft.seed)) out.seed = draft.seed;
  if (typeof draft.negative === 'string' && draft.negative) out.negative = draft.negative;
  if (typeof draft.steps === 'string' && /^\d{1,4}$/.test(draft.steps)) out.steps = draft.steps;
  if (typeof draft.cfg === 'string' && /^(\d{1,2}(\.\d{1,3})?|\.\d{1,3})$/.test(draft.cfg)) out.cfg = draft.cfg;
  if (Number.isFinite(draft.n) && draft.n >= 1) out.n = draft.n;      // clamped to the model's cap by the page
  if (draft.optimizer === true) out.optimizer = true;
  return out;
}

/** The "N pictures still being made" count that is NOT this page's own running jobs. */
export function inflightExtra(info, runningHere) {
  const n = Math.trunc(Number(info && info.in_flight)) || 0;
  return Math.max(0, n - (Math.trunc(Number(runningHere)) || 0));
}

export const INFLIGHT_POLL_MS = 4000;
export const INFLIGHT_POLL_CAP_MS = 10 * 60 * 1000;

/** Keep polling for pictures the server is still making? Stops at zero, when the page
 *  is hidden, and after the time cap. */
export function pollShouldContinue({ extra, elapsedMs, hidden }) {
  return extra > 0 && !hidden && elapsedMs < INFLIGHT_POLL_CAP_MS;
}

// ---------------------------------------------------------------- the last generation
//
// GET /last answers the settings this profile last pressed Generate with (the server's
// record, so it works on another device and after browser storage was cleared). These
// turn it into a draft the page already knows how to put back, and say whether it is
// any different from what the form shows now.

/** The server's last-generation record -> a draft (see parseDraft), or null. */
export function lastToDraft(last) {
  if (!last || typeof last !== 'object' || typeof last.prompt !== 'string' || !last.prompt) return null;
  return draftFromForm({
    provider: last.provider, model: last.model, prompt: last.prompt, ratio: last.ratio,
    seed: last.seed == null ? '' : String(last.seed), n: last.n, optimizer: last.optimizer === true,
    negative: last.negative == null ? '' : String(last.negative),
    steps: last.steps == null ? '' : String(last.steps), cfg: last.cfg == null ? '' : String(last.cfg),
  });
}

/** Does the form (draftForm() values) hold anything other than the last generation? */
export function lastDiffers(last, form) {
  const a = lastToDraft(last);
  if (!a) return false;
  const b = draftFromForm(form);
  return ['provider', 'model', 'prompt', 'ratio', 'seed', 'n', 'optimizer', 'negative', 'steps', 'cfg']
    .some((k) => String(a[k]).trim() !== String(b[k]).trim());
}

/** The one-line preview of a prompt for the "Reload last generation?" bar. */
export function lastPreview(last, max = 90) {
  const p = String((last && last.prompt) || '').replace(/\s+/g, ' ').trim();
  return p.length > max ? `${p.slice(0, max - 1)}…` : p;
}


// ---------------------------------------------------------------- the daily spend notice

/** Which spend counter each paid provider draws on (the server's units). */
const SPEND_UNIT = { minimax: 'usd', civitai: 'buzz', openai: 'pictures:openai', xai: 'pictures:xai' };

/** The one-line "80% of today's limit" notice for the chosen provider, or null: the profile's own
 *  counter first, then the household's. `spend` is GET /state `spend`. */
export function spendNotice(spend, providerId) {
  const unit = SPEND_UNIT[providerId];
  if (!spend || !unit) return null;
  for (const [who, rows] of [['profile', spend.lines], ['install', spend.install]]) {
    const ln = (Array.isArray(rows) ? rows : []).find((r) => r && r.unit === unit && r.cap > 0 && r.near);
    if (ln) return { who, unit, pct: Math.floor(ln.share * 100), used: ln.used, cap: ln.cap };
  }
  return null;
}

/** An amount in the counter's own unit: $0.04, 1,200 Buzz or 30 pictures. */
export function spendAmount(unit, value, t) {
  const n = Number(value) || 0;
  if (unit === 'usd') return `$${n.toFixed(2)}`;
  if (unit === 'buzz') return t('spend.amount_buzz', { n: Math.round(n).toLocaleString('en-US') });
  return t('spend.amount_pictures', { n: Math.round(n).toLocaleString('en-US') });
}

// ---------------------------------------------------------------- the image server's options
//
// GET /server-options lists buttons that control the render server itself. These are the
// pure rules for what the strip and the panel show; the page only draws them. Every
// string the server sends is data: it is shown as text and never used as markup.

export const OPTIONS_REFRESH_MIN_S = 10;
export const OPTIONS_REFRESH_DEFAULT_S = 15;
export const OPTIONS_PINS_DEFAULT_MAX = 12;
const PARAM_TYPES = ['string', 'integer', 'number', 'boolean'];

const plain = (v, max = 400) => clip(typeof v === 'string' ? v : '', max);

function cleanParam(p) {
  if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name) return null;
  return {
    name: p.name,
    label: plain(p.label, 200),
    type: PARAM_TYPES.includes(p.type) ? p.type : 'string',
    required: p.required === true,
    choices: Array.isArray(p.choices) ? p.choices.filter((c) => typeof c === 'string').slice(0, 200) : [],
  };
}

/** The answer of GET /server-options (or of an invoke) as the page uses it, or null when
 *  the server has no options list. Junk rows are dropped; nothing here throws. */
export function normalizeOptions(r) {
  if (!r || typeof r !== 'object' || r.available === false) return null;
  const rows = (Array.isArray(r.rows) ? r.rows : []).filter((x) => x && typeof x.id === 'string' && x.id).map((x) => ({
    id: x.id,
    group: typeof x.group === 'string' ? x.group : '',
    label: plain(x.label, 120) || x.id,
    description: plain(x.description),
    active: x.active === true,
    available: x.available === true,
    reason: plain(x.reason),
    interrupts: x.interrupts === true,
    params: (Array.isArray(x.params) ? x.params : []).map(cleanParam).filter(Boolean),
  }));
  const groups = (Array.isArray(r.groups) ? r.groups : []).filter((g) => g && typeof g.id === 'string' && g.id)
    .map((g) => ({ id: g.id, description: plain(g.description) }));
  const st = r.status && typeof r.status === 'object' ? r.status : {};
  const refresh = Number(r.refresh_s);
  const max = Math.trunc(Number(r.pins_max));
  return {
    status: { canRender: st.can_render === true, reason: plain(st.reason, 200), gpu: plain(st.gpu, 200) },
    groups, rows,
    refreshS: Number.isFinite(refresh) && refresh > 0 ? refresh : OPTIONS_REFRESH_DEFAULT_S,
    canInvoke: r.can_invoke === true,
    invokeNote: plain(r.invoke_note),
    pins: cleanPins(r.pins),
    pinsMax: max > 0 ? max : OPTIONS_PINS_DEFAULT_MAX,
  };
}

/** A pin list from the server: strings only, no repeats, in order. */
export function cleanPins(pins) {
  const out = [];
  for (const id of Array.isArray(pins) ? pins : []) if (typeof id === 'string' && id && !out.includes(id)) out.push(id);
  return out;
}

/** The rows the strip shows as buttons: the profile's pins in pin order. An id the server
 *  no longer lists is skipped, never an error. */
export function pinnedRows(rows, pins) {
  const by = new Map((rows || []).map((r) => [r.id, r]));
  return cleanPins(pins).map((id) => by.get(id)).filter(Boolean);
}

/** The groups in the order the server gave them, each with its rows; rows of a group the
 *  server did not list come last under a group with no description. Empty groups go. */
export function groupRows(groups, rows) {
  const known = new Set((groups || []).map((g) => g.id));
  const out = (groups || []).map((g) => ({ id: g.id, description: g.description, rows: (rows || []).filter((r) => r.group === g.id) }));
  const rest = (rows || []).filter((r) => !known.has(r.group));
  if (rest.length) out.push({ id: '', description: '', rows: rest });
  return out.filter((g) => g.rows.length);
}

/** A pin toggled: the new list, or a refusal at the limit. Unpinning always works. */
export function togglePin(pins, id, max = OPTIONS_PINS_DEFAULT_MAX) {
  const list = cleanPins(pins);
  if (list.includes(id)) return { ok: true, pins: list.filter((x) => x !== id) };
  if (list.length >= max) return { ok: false, pins: list };
  return { ok: true, pins: [...list, id] };
}

/** Does an option need values before it can run? */
export function needsParams(row) {
  return !!row && (row.params || []).some((p) => p.required);
}

/** How an option's button looks and behaves right now.
 *   selected: it is the current condition (shown as selected, never as an error);
 *   disabled: pressing it does nothing now (not allowed, not available, or another one is running);
 *   hint: why it is not available, shown as text and as the title, only for a row that is
 *         unavailable and not already in effect. */
export function optionState(row, { canInvoke, busy = false } = {}) {
  const selected = !!row.active;
  const unavailable = !row.available;
  const hint = unavailable && !selected ? (row.reason || row.description || '') : '';
  return {
    selected,
    disabled: !canInvoke || unavailable || !!busy,
    hint,
    title: row.reason || row.description || row.label,
  };
}

/** The status line of the strip: {key, vars, ok}. A reason code like `no_suitable_gpu`
 *  reads as words. */
export function statusLine(status) {
  const s = status || {};
  if (s.canRender) return s.gpu ? { key: 'server.rendering', vars: { gpu: s.gpu }, ok: true } : { key: 'server.ready', vars: {}, ok: true };
  const reason = String(s.reason || '').replace(/_/g, ' ').trim();
  return reason ? { key: 'server.cannot_reason', vars: { reason }, ok: false } : { key: 'server.cannot', vars: {}, ok: false };
}

/** The starting values of an option's small form. A parameter named `workflow` starts on
 *  the workflow chosen in the form when the option can take it. */
export function defaultParamValues(params, workflow = '') {
  const out = {};
  for (const p of params || []) {
    if (p.type === 'boolean') { if (p.required) out[p.name] = false; }
    else if (p.name === 'workflow' && workflow && (!p.choices.length || p.choices.includes(workflow))) out[p.name] = workflow;
    else out[p.name] = '';
  }
  return out;
}

/** The `params` object to send for the values typed, or null while the form is not valid
 *  (a required value missing, a number that is not one, a choice off the list).
 *  A blank optional value (and an untouched optional box) is left out. */
export function buildParams(params, values) {
  const out = {};
  for (const p of params || []) {
    const v = values ? values[p.name] : undefined;
    if (p.type === 'boolean') {
      // A box nobody touched sends nothing (the server's own default stands), unless it is required.
      if (v === undefined) { if (p.required) out[p.name] = false; } else out[p.name] = v === true;
      continue;
    }
    const raw = String(v == null ? '' : v).trim();
    if (!raw) { if (p.required) return null; continue; }
    if (p.choices.length && !p.choices.includes(raw)) return null;
    if (p.type === 'integer') {
      if (!/^-?\d{1,15}$/.test(raw)) return null;
      out[p.name] = Number(raw);
    } else if (p.type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) return null;
      out[p.name] = n;
    } else out[p.name] = raw;
  }
  return out;
}

/** The request body of POST /server-options/invoke. */
export function invokeBody(row, values) {
  const params = buildParams(row.params, values);
  if (params === null) return null;
  return Object.keys(params).length ? { id: row.id, params } : { id: row.id };
}

/** Seconds between two reloads of the options, never faster than the floor. */
export function optionsRefreshMs(refreshS) {
  const s = Number(refreshS);
  return Math.max(OPTIONS_REFRESH_MIN_S, Number.isFinite(s) && s > 0 ? s : OPTIONS_REFRESH_DEFAULT_S) * 1000;
}

/** Reload the options on a timer? Only while the image server is the chosen provider, the
 *  page can be seen, no option is running, and the profile was not refused. */
export function optionsShouldRefresh({ on, hidden, invoking, denied }) {
  return !!on && !hidden && !invoking && !denied;
}
