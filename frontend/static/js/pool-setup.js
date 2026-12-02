// Picture sets made easy (Settings -> Characters): a bot's reaction pictures and its "New picture
// each chat" set, set up in its Details, and the page-level overview of every bot's set.
// Loaded on demand (`import('./pool-setup.js?v=1')`), never at startup.
//
//   GET  /api/pool-pictures/sources?bot_id=   where pictures can come from, who pays
//   POST /api/pool-pictures/preview           example requests for the UNSAVED form, counts, cost
//   POST /api/pool-pictures/test              one test picture (bytes), never stored in a set
//   GET/PUT /api/reactions/prompts, /api/reactions/pool, POST /api/reactions/pool/refill
//   GET /api/avatar-pool, PUT /api/avatar-pool/{id}, GET/PUT .../prompts, POST .../refill
//
// Each setup card is ONE form: nothing in it saves by itself; Save writes the prompts and the
// numbers together. A service that bills per picture never fills a set unasked: Fill now shows
// the count and the estimate and sends nothing until the person confirms. Pure helpers first
// (tests need no DOM), the DOM after. Every string shown from the server is the server's own.

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { api } from './api.js?v=39';
import { card, row, check, checks, more, pill, button, actions, result, empty } from './settings-ui.js?v=1';

// ------------------------------------------------------------------ pure

/** Art style presets for reaction pictures (bank `suffix`). Plain descriptions, no names. */
export const STYLE_PRESETS = Object.freeze([
  { id: 'sticker', key: 'pools.style_sticker', text: 'bold flat vector illustration, thick outlines, single subject, plain background' },
  { id: 'cartoon', key: 'pools.style_cartoon', text: 'soft cartoon illustration, rounded shapes, gentle shading, single subject, plain background' },
  { id: 'sketch', key: 'pools.style_sketch', text: 'pencil sketch, hand-drawn lines, light cross-hatching, single subject, white paper background' },
  { id: 'photo', key: 'pools.style_photo', text: 'simple photo, natural light, soft focus background, single subject' },
]);

/** The preset whose words `suffix` is, or 'own'. */
export function styleOf(suffix) {
  const s = String(suffix || '').trim();
  const p = STYLE_PRESETS.find((x) => x.text === s);
  return p ? p.id : (s ? 'own' : 'sticker');
}

/** A mood id from a name, the way the server folds one (letters, digits, - and _). */
export function moodId(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').toLowerCase().slice(0, 48);
}

const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const int = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Math.round(Number(v)) : d);
const num = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d);
const cats = (bank) => Object.entries((bank && bank.categories) || {});

/** Who is in the picture when the bank names nobody yet: the bot's name and description. */
export const lookFrom = (name, description) => [name, description].map((x) => String(x || '').trim()).filter(Boolean).join(', ');

/** The reaction form from the saved bank, the pool config and the standard moods. A bank with
 *  moods lists them ticked, then the standard ones it lacks unticked (tick to add). */
export function reactionForm(bank, cfg = {}, { botName = '', botDescription = '', defaults = null } = {}) {
  const b = bank || {};
  const own = cats(b).map(([id, c]) => ({ id, label: c.label || id, on: true, prompts: [...(c.prompts || [])], expressions: [...(c.expressions || [])] }));
  const extra = own.length ? cats(defaults).filter(([id]) => !own.some((m) => m.id === id))
    .map(([id, c]) => ({ id, label: c.label || id, on: false, prompts: [...(c.prompts || [])], expressions: [...(c.expressions || [])] })) : [];
  const suffix = String(b.suffix || '').trim() || String((defaults && defaults.suffix) || '').trim();
  const style = styleOf(suffix);
  return {
    base: String(b.base || '').trim() || lookFrom(botName, botDescription),
    style, ownStyle: style === 'own' ? suffix : '',
    keep: { workflow: b.workflow || '', ratio: b.ratio || '1:1', style: b.style || '' },
    moods: [...own, ...extra],
    per_mood: int(cfg.per_mood, 20), daily_add_per_mood: int(cfg.daily_add_per_mood, 2),
    min_per_mood: int(cfg.min_per_mood, 5), refresh_hour: int(cfg.refresh_hour, 4),
    max_per_cycle: int(cfg.max_per_cycle, 6), refill_spent_today: cfg.refill_spent_today !== false,
    overrides: { ...(cfg.per_mood_overrides || {}) }, source: String(cfg.source || ''),
  };
}

/** The standard moods into an empty form (all ticked), with the standard style when none is set. */
export function withDefaults(form, defaults) {
  const moods = cats(defaults).map(([id, c]) => ({ id, label: c.label || id, on: true, prompts: [...(c.prompts || [])], expressions: [...(c.expressions || [])] }));
  const out = { ...form, moods };
  if (form.style === 'sticker' && defaults && defaults.suffix) { out.style = styleOf(defaults.suffix); out.ownStyle = out.style === 'own' ? defaults.suffix : ''; }
  return out;
}

const suffixOf = (form) => (form.style === 'own' ? String(form.ownStyle || '').trim()
  : (STYLE_PRESETS.find((p) => p.id === form.style) || STYLE_PRESETS[0]).text);

/** Form -> { bank, config } for PUT /api/reactions/prompts and /api/reactions/pool (and the preview). */
export function reactionPayload(form) {
  const categories = {};
  for (const m of form.moods) {
    const prompts = m.prompts.map((x) => String(x).trim()).filter(Boolean);
    if (m.on && m.id && prompts.length) categories[m.id] = { label: m.label || m.id, expressions: m.expressions.map((x) => String(x).trim()).filter(Boolean), prompts };
  }
  const overrides = {};
  for (const [k, v] of Object.entries(form.overrides || {})) if (categories[k] && String(v).trim() !== '' && Number.isFinite(Number(v))) overrides[k] = Math.round(Number(v));
  return {
    bank: { version: 1, base: String(form.base || '').trim(), suffix: suffixOf(form), workflow: form.keep.workflow, ratio: form.keep.ratio, style: form.keep.style, categories },
    config: { per_mood: form.per_mood, daily_add_per_mood: form.daily_add_per_mood, min_per_mood: form.min_per_mood,
      refresh_hour: form.refresh_hour, max_per_cycle: form.max_per_cycle, refill_spent_today: !!form.refill_spent_today,
      per_mood_overrides: overrides, source: form.source || '' },
  };
}

/** The avatar form from the saved v5 bank and the pool status. Each variation edits the lines
 *  the server composes from (`expressions`, or `prompts` when a bank has only those). */
export function avatarForm(bank, cfg = {}, { botName = '', botDescription = '' } = {}) {
  const b = bank || {};
  const list = Array.isArray(b.categories) ? b.categories
    : cats(b).map(([name, c]) => ({ name, ...c }));
  return {
    base: String(b.base || '').trim() || (b.identity_source === 'prompt-helper' ? '' : lookFrom(botName, botDescription)),
    background: b.background || 'clean black background', negative: b.negative || '',
    keep: { suffix: b.suffix || '', identity_source: b.identity_source || 'bank', workflow: b.workflow || '', ratio: b.ratio || '1:1' },
    crop_size: num(b.crop_size, 1024), face_percent: num(b.face_percent, 0.55), face_y_percent: num(b.face_y_percent, 0.45),
    variations: list.map((c) => {
      const useExpr = (c.expressions || []).length > 0 || !(c.prompts || []).length;
      return { name: c.name || moodId(c.label), label: c.label || c.name || '', key: useExpr ? 'expressions' : 'prompts',
        lines: [...(useExpr ? c.expressions || [] : c.prompts || [])], other: [...(useExpr ? c.prompts || [] : c.expressions || [])] };
    }),
    target: int(cfg.target, 20), min_ready: int(cfg.min_ready, 5), refresh_hour: int(cfg.refresh_hour, 4),
    max_per_cycle: int(cfg.max_per_cycle, 3), source: String(cfg.source || ''),
  };
}

/** Form -> { bank (the v5 shape), config } for PUT /api/avatar-pool/{id}/prompts and /api/avatar-pool/{id}. */
export function avatarPayload(form) {
  const categories = {};
  for (const v of form.variations) {
    const ls = v.lines.map((x) => String(x).trim()).filter(Boolean);
    const id = v.name || moodId(v.label);
    if (!id || !ls.length) continue;
    const other = (v.other || []).map((x) => String(x).trim()).filter(Boolean);
    categories[id] = { label: v.label || id, expressions: v.key === 'prompts' ? other : ls, prompts: v.key === 'prompts' ? ls : other };
  }
  return {
    bank: { version: 5, base: String(form.base || '').trim(), suffix: form.keep.suffix, identity_source: form.keep.identity_source,
      negative: String(form.negative || '').trim(), categories, crop_size: form.crop_size, face_percent: form.face_percent,
      face_y_percent: form.face_y_percent, workflow: form.keep.workflow, ratio: form.keep.ratio,
      background: String(form.background || '').trim() || 'clean black background' },
    config: { target: form.target, min_ready: form.min_ready, refresh_hour: form.refresh_hour, max_per_cycle: form.max_per_cycle, source: form.source || '' },
  };
}

/** The source a pool's choice resolves to: '' follows the household (`sources.resolved`). */
export function sourceRow(sources, choice) {
  const list = (sources && sources.sources) || [];
  const id = choice || (sources && sources.resolved) || '';
  return list.find((s) => s.id === id) || (id ? { id, label: id, counted: false, may_bill: false, ready: true } : null);
}

/** A source that may bill per picture (`may_bill`) suggests a smaller shelf: 4 per mood (reactions) or 4 sets
 *  (avatar), only for a number the person has not edited and only when it is larger now. */
export const SUGGEST_COUNTED = 4;
export function suggestCounted(kind, form, edited = new Set()) {
  const key = kind === 'avatar' ? 'target' : 'per_mood';
  if (edited.has(key) || !(form[key] > SUGGEST_COUNTED)) return {};
  return { [key]: SUGGEST_COUNTED };
}

/** "€1.20" from {amount, unit}; a unit that is not a currency code reads "12 credits". */
export function money(est, lang) {
  if (!est || !Number.isFinite(Number(est.amount))) return '';
  const u = String(est.unit || '');
  if (/^[a-z]{3}$/i.test(u)) {
    try { return new Intl.NumberFormat(lang || undefined, { style: 'currency', currency: u.toUpperCase() }).format(Number(est.amount)); } catch { /* below */ }
  }
  return `${est.amount} ${u}`.trim();
}

/** The counts line under the examples: how many to fill, per day, and the estimate when counted. */
export function totalsText(pv, lang) {
  if (!pv) return '';
  const out = [t('pools.totals', { fill: pv.to_fill || 0, day: pv.per_day || 0 })];
  if (pv.estimate) out.push(t('pools.estimate', { cost: money(pv.estimate, lang) }));
  else if (pv.may_bill) out.push(t('pools.cost_cannot_tell'));
  return out.join(' ');
}

/** The server's own sentence from a failed call (never an invented one). */
export function serverMessage(e) {
  const b = e && e.body;
  const d = b && (typeof b.detail === 'string' ? b.detail : (b.error && b.error.message));
  return d || String((e && e.message) || e || '').replace(/^\d+:\s*/, '');
}

/** Codes the server stores as a set's `last_error`, in plain words. A sentence the server
 *  wrote in words, or a code not listed here, is shown as it is. */
const PROBLEMS = [['image-cli-unset', 'pools.err_cli_unset'], ['image-cli-missing', 'pools.err_cli_missing'],
  ['image-cli-unavailable', 'pools.err_cli_unavailable'], ['no-prompt-categories', 'pools.err_no_moods'],
  ['no-prompt-bank', 'pools.err_no_bank'], ['generation-failed', 'pools.err_failed'], ['rig-vram-short', 'pools.err_vram'],
  ['rig-backend-down', 'pools.err_backend_down'], ['rig-leased', 'pools.err_leased']];
export function problemText(code) {
  const s = String(code || '').trim();
  const hit = PROBLEMS.find(([c]) => s === c || s.startsWith(`${c} `) || s.startsWith(`${c}(`));
  return hit ? t(hit[1]) : s;
}

/** The cost line of a confirmation: the estimate, or plainly that it cannot be told. */
export const costLine = (asked) => (asked.cost ? t('pools.estimate', { cost: asked.cost }) : t('pools.cost_cannot_tell'));

/** Fill now, with the confirmation for a source that may bill: call with no confirmation; a 409
 *  paid_confirm_needed names its source, count and estimate (or null), and only a yes repeats the
 *  call with `confirm_paid=<that source id>`. A second 409 (the source changed in between) asks
 *  again with the new numbers; after two confirmations the server's sentence ends it. `labelOf`
 *  (may be async) names a source id. Resolves
 *  { state: 'started' | 'cancelled' | 'failed', paid?, message?, asked?, rounds }. */
export const MAX_CONFIRMS = 2;
export async function fillFlow({ call, ask, lang, labelOf = (id) => id }) {
  let confirm = '';
  let asked = null;
  for (let round = 0; ; round += 1) {
    try {
      const r = await call(confirm);
      return { state: 'started', paid: !!confirm, asked, result: r, rounds: round };
    } catch (e) {
      const b = (e && e.body) || {};
      const need = e && e.status === 409 && (e.code === 'paid_confirm_needed' || (b.error && b.error.code) === 'paid_confirm_needed');
      const source = need ? String(b.source || '') : '';
      if (!need || !source || round >= MAX_CONFIRMS) return { state: 'failed', message: serverMessage(e), asked, rounds: round };
      asked = { source, label: String((await labelOf(source)) || source), count: Number(b.to_fill) || 0,
        cost: money(b.estimate, lang), message: serverMessage(e) };
      if (!(await ask(asked))) return { state: 'cancelled', asked, rounds: round + 1 };
      confirm = source;
    }
  }
}

/** The confirmation dialog for a fill that may bill: names the service, the count and the cost. */
const askPaid = (confirm) => (a) => yes(confirm, t('pools.paid_confirm', { service: a.label, count: a.count, cost: costLine(a) }),
  { title: t('pools.paid_title'), okText: t('pools.fill_paid') });

// ------------------------------------------------------------------ DOM helpers

let seq = 0;
const uid = (p) => `${p}-${(seq += 1)}`;
const yes = async (confirm, body, o) => { if (typeof confirm !== 'function') return false; const r = await confirm(body, o); return r === true || r === 'ok'; };
const lang = () => (typeof document !== 'undefined' && document.documentElement.lang) || undefined;
const field = (tag, o = {}) => {
  const n = el(tag, { class: tag === 'select' ? 'ui-select' : 'ui-input', id: uid('pool'), type: tag === 'input' ? (o.type || 'text') : null,
    min: o.min, max: o.max, step: o.step, rows: o.rows, maxlength: o.max_len, 'aria-label': o.aria, dir: tag === 'select' ? null : 'auto' }, o.kids || []);
  if (o.value != null) n.value = String(o.value);
  return n;
};
const numField = (value, min, max, step = 1) => field('input', { type: 'number', value, min: String(min), max: String(max), step: String(step) });
const linesArea = (arr, aria, rows = 3) => field('textarea', { value: (arr || []).join('\n'), rows: String(rows), aria });
const setKids = (node, ...kids) => node.replaceChildren(...kids.filter(Boolean));
const title = (key) => el('h4', { class: 'set-card-title', text: t(key) });

/** The "Pictures come from" select and its note. `onPick(id, row)` after a change. */
function sourcePicker(state, onPick) {
  const sel = field('select');
  const note = el('p', { class: 'ui-setting__desc pool-source-note', hidden: 'hidden' });
  const paint = () => {
    const s = state.sources;
    const res = sourceRow(s, '');
    sel.replaceChildren(el('option', { value: '', text: t('pools.source_household', { name: res ? res.label : t('pools.source_none') }) }),
      ...((s && s.sources) || []).map((x) => {
        const o = el('option', { value: x.id, text: x.ready ? x.label : t('pools.source_not_ready', { name: x.label, reason: x.reason || '' }) });
        if (!x.ready && x.id !== state.form.source) o.disabled = true;
        return o;
      }));
    sel.value = state.form.source || '';
    const cur = sourceRow(s, sel.value);
    const bills = !!(cur && cur.may_bill);
    note.hidden = !bills;
    note.textContent = bills ? [t('pools.paid_note'), cur.counted ? '' : t('pools.cost_cannot_tell'),
      s && s.payer_name ? t('pools.paid_payer', { name: s.payer_name }) : ''].filter(Boolean).join(' ') : '';
  };
  sel.addEventListener('change', () => { state.form.source = sel.value; paint(); onPick(sel.value, sourceRow(state.sources, sel.value)); });
  return { sel, note, paint };
}

/** The shared tail of both setup cards: preview block, Save / Fill now / Test, result, test picture. */
function tail(state, { kind, save, fill, onChange }) {
  const samples = el('ol', { class: 'pool-samples' });
  const totals = el('p', { class: 'ui-setting__desc pool-totals' });
  const why = el('p', { class: 'ui-error pool-why', role: 'status', hidden: 'hidden' });
  const preview = el('div', { class: 'pool-preview', 'aria-live': 'polite' }, [samples, totals]);
  const res = result();
  const pic = el('div', { class: 'pool-test-pic', hidden: 'hidden' });
  let timer = null;
  let gen = 0;
  async function runPreview() {
    if (!state.previewOk) return;
    const mine = (gen += 1);
    const { bank, config } = state.payload();
    let pv;
    try { pv = await api.poolPreview({ kind, bot_id: state.botId, bank, config }); } catch (e) {
      if (e && (e.status === 501 || e.status === 404 || e.status === 405)) { state.previewOk = false; head.hidden = true; preview.hidden = true; testBtn.hidden = true; }
      if (mine === gen) { state.pv = null; gate(); }
      return;
    }
    if (mine !== gen) return;
    state.pv = pv;
    preview.hidden = false; head.hidden = false;
    samples.replaceChildren(...((pv && pv.samples) || []).map((s) => el('li', {}, [el('strong', { text: s.label }), el('span', { text: s.prompt })])));
    if (!samples.children.length) samples.replaceChildren(el('li', { text: t('pools.no_samples') }));
    totals.textContent = totalsText(pv, lang());
    gate();
  }
  /** Fill now and the test picture only when the set can be filled: the preview's verdict, or
   *  before it the chosen source's own readiness. Disabled with the reason, never a failed click. */
  let filling = false;
  function gate() {
    let reason = '';
    if (state.pv) reason = state.pv.allowed === false ? (state.pv.reason || t('pools.err_failed')) : '';
    else if (state.sources) {
      const r = sourceRow(state.sources, state.form.source);
      reason = !r ? t('pools.err_no_source') : (r.ready === false ? (r.reason || t('pools.err_no_source')) : '');
    }
    const cur = state.sources ? sourceRow(state.sources, state.form.source) : null;
    testNote.hidden = !((cur && cur.may_bill) || (state.pv && state.pv.may_bill));
    fillBtn.disabled = !!reason || filling;
    testBtn.disabled = !!reason || testing;
    why.hidden = !reason;
    why.textContent = reason;
  }
  const schedule = () => { onChange(); state.pv = null; gate(); clearTimeout(timer); timer = setTimeout(runPreview, 400); };
  const saveBtn = button({ kind: 'primary', text: t('pools.save'), onClick: async () => {
    saveBtn.disabled = true; res.say(t('pools.saving'));
    try { await save(); res.say(t('pools.saved'), true); } catch (e) { res.say(serverMessage(e), false); } finally { saveBtn.disabled = false; }
  } });
  const fillBtn = button({ text: t('pools.fill'), onClick: async () => {
    filling = true; fillBtn.disabled = true; res.say(t('pools.filling'));
    const out = await fillFlow({ call: fill, lang: lang(), ask: askPaid(state.confirm),
      labelOf: (id) => (sourceRow(state.sources, id) || { label: id }).label });
    filling = false; gate();
    if (out.state === 'started') res.say(t('pools.fill_started'), true);
    else if (out.state === 'cancelled') res.say(t('pools.fill_cancelled'));
    else res.say(out.message, false);
  } });
  let testing = false;
  const testBtn = button({ text: t('pools.test'), onClick: async () => {
    if (testing) return;
    testing = true; testBtn.disabled = true; res.say(t('pools.testing'));
    const { bank, config } = state.payload();
    try {
      const blob = await api.poolTest({ kind, bot_id: state.botId, bank, config });
      const url = URL.createObjectURL(blob);
      const img = el('img', { class: 'pool-test-img', src: url, alt: t('pools.test_alt') });
      img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
      pic.replaceChildren(img); pic.hidden = false;
      res.say(t('pools.test_done'), true);
    } catch (e) { res.say(serverMessage(e), false); } finally { testing = false; gate(); }
  } });
  const testNote = el('p', { class: 'ui-setting__desc pool-test-payer', text: t('pools.test_payer'), hidden: 'hidden' });
  const head = title('pools.preview_title');
  const node = el('div', { class: 'pool-tail' }, [head, preview,
    why, actions(saveBtn, fillBtn, testBtn), testNote, res, pic]);
  preview.hidden = true; head.hidden = true;
  gate();
  return { node, schedule, runPreview, gate, res, saveBtn, fillBtn, testBtn };
}

/** Load the sources list (absent route: no select, quietly). */
async function loadSources(botId) {
  try { return await api.poolSources(botId); } catch { return null; }
}

function statusLine(parts) {
  return el('p', { class: 'ui-setting__desc pool-status', role: 'status' }, parts.filter(Boolean).join(' · '));
}

// ------------------------------------------------------------------ reaction pictures

/** A bot's reaction pictures, in its Details. `opts`: { botId, botName, botDescription, toast,
 *  confirm, openTab }. Resolves to { refresh }. */
export async function mountReactionSetup(host, opts = {}) {
  if (!host) return null;
  const botId = opts.botId;
  host.replaceChildren(el('p', { class: 'ui-setting__desc', text: t('pools.loading') }));
  let prompts; let pool;
  try {
    [prompts, pool] = await Promise.all([api.reactionPrompts(botId), api.reactionPoolStatus(botId).then((r) => (r && r.pool) || {})]);
  } catch (e) { host.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: serverMessage(e) })); return null; }
  const sources = await loadSources(botId);
  const defaults = (prompts && prompts.defaults) || null;
  const state = { botId, sources, confirm: opts.confirm, previewOk: true, edited: new Set(),
    form: reactionForm(prompts && prompts.prompts, pool, { botName: opts.botName, botDescription: opts.botDescription, defaults }) };
  state.payload = () => reactionPayload(state.form);

  const tl = tail(state, {
    kind: 'reactions',
    onChange: () => {},
    save: async () => {
      const { bank, config } = state.payload();
      if (!Object.keys(bank.categories).length) throw new Error(t('pools.need_mood'));
      await api.saveReactionPrompts(botId, bank);
      const r = await api.reactionPool(botId, sources ? config : Object.fromEntries(Object.entries(config).filter(([k]) => k !== 'source')));
      pool = (r && r.pool) || pool;
      paintStatus();
    },
    fill: (src) => api.refillReactionPool(botId, { confirmPaid: src }),
  });
  const changed = () => tl.schedule();

  // Status line
  const statusBox = el('div', { class: 'pool-status-box' });
  function paintStatus() {
    const res = sourceRow(sources, pool.source || '');
    const moods = Object.keys(pool.moods || {}).length || state.form.moods.filter((m) => m.on).length;
    setKids(statusBox, statusLine([t('pools.ready_count', { count: Number(pool.remaining) || 0 }), t('pools.mood_count', { count: moods }),
      res ? t('pools.from', { name: res.label }) : null]),
    pool.last_error ? el('p', { class: 'ui-error', text: t('pools.last_problem', { reason: problemText(pool.last_error) }) }) : null);
  }
  paintStatus();

  // Look
  const base = field('textarea', { value: state.form.base, rows: '2', max_len: '600' });
  base.addEventListener('input', () => { state.form.base = base.value; changed(); });
  const styleSel = field('select', { kids: [...STYLE_PRESETS.map((p) => el('option', { value: p.id, text: t(p.key) })), el('option', { value: 'own', text: t('pools.style_own') })] });
  styleSel.value = state.form.style;
  const own = field('input', { value: state.form.ownStyle, max_len: '300' });
  const ownRow = row({ label: t('pools.style_own_label'), hint: t('pools.style_own_hint'), control: own });
  ownRow.hidden = state.form.style !== 'own';
  styleSel.addEventListener('change', () => { state.form.style = styleSel.value; ownRow.hidden = styleSel.value !== 'own'; changed(); });
  own.addEventListener('input', () => { state.form.ownStyle = own.value; changed(); });
  const look = card(row({ label: t('pools.look_who'), hint: t('pools.look_who_hint'), control: base }),
    row({ label: t('pools.look_style'), control: styleSel }), ownRow);

  // Moods
  const moodsBox = el('div', { class: 'pool-moods' });
  // One editor for the lines of the mood picked in it (edits stay in the form, saved with Save).
  const moodPick = field('select');
  const moodPr = linesArea([], null);
  const moodEx = linesArea([], null);
  let curMood = null;
  const showMood = () => {
    curMood = state.form.moods.find((m) => m.id === moodPick.value) || state.form.moods[0] || null;
    if (curMood) moodPick.value = curMood.id;
    moodPr.value = curMood ? curMood.prompts.join('\n') : '';
    moodEx.value = curMood ? curMood.expressions.join('\n') : '';
  };
  moodPick.addEventListener('change', showMood);
  moodPr.addEventListener('input', () => { if (curMood) { curMood.prompts = lines(moodPr.value); changed(); } });
  moodEx.addEventListener('input', () => { if (curMood) { curMood.expressions = lines(moodEx.value); changed(); } });
  const moodEdit = more({ kind: 'more', title: t('pools.mood_edit') }, card(
    row({ label: t('pools.mood_pick'), control: moodPick }),
    row({ label: t('pools.mood_prompts'), hint: t('pools.mood_prompts_hint'), control: moodPr }),
    row({ label: t('pools.mood_expr'), hint: t('pools.mood_expr_hint', { marker: '{expr}' }), control: moodEx })));
  moodEdit.classList.add('pool-mood-edit');
  function paintMoods() {
    if (!state.form.moods.length) {
      moodEdit.hidden = true;
      moodsBox.replaceChildren(empty({ title: t('pools.moods_empty'), text: t('pools.moods_empty_hint'),
        action: defaults && cats(defaults).length ? button({ text: t('pools.moods_standard'), onClick: () => {
          state.form = withDefaults(state.form, defaults);
          styleSel.value = state.form.style; own.value = state.form.ownStyle; ownRow.hidden = state.form.style !== 'own';
          paintMoods(); paintOverrides(); changed();
        } }) : null }));
      return;
    }
    moodEdit.hidden = false;
    moodsBox.replaceChildren(checks(state.form.moods.map((m) => check({ label: m.label, checked: m.on, value: m.id,
      onChange: (on) => { m.on = on; changed(); } })), { legend: t('pools.moods_title') }));
    const keep = moodPick.value;
    moodPick.replaceChildren(...state.form.moods.map((m) => el('option', { value: m.id, text: m.label })));
    moodPick.value = keep;
    showMood();
  }
  const newName = field('input', { max_len: '60', aria: t('pools.mood_new_name') });
  const newWhat = field('input', { max_len: '600', aria: t('pools.mood_new_what') });
  const addRes = result();
  const addBtn = button({ text: t('pools.mood_add'), onClick: () => {
    const id = moodId(newName.value);
    if (!id || !newWhat.value.trim()) { addRes.say(t('pools.mood_add_needs'), false); return; }
    const had = state.form.moods.find((m) => m.id === id);
    if (had) { had.on = true; had.prompts = [newWhat.value.trim()]; } else state.form.moods.push({ id, label: newName.value.trim(), on: true, prompts: [newWhat.value.trim()], expressions: [] });
    newName.value = ''; newWhat.value = ''; addRes.say(t('pools.mood_added'), true);
    paintMoods(); moodPick.value = id; showMood(); paintOverrides(); changed();
  } });
  const addMore = more({ kind: 'more', title: t('pools.mood_add') }, card(row({ label: t('pools.mood_new_name'), control: newName }),
    row({ label: t('pools.mood_new_what'), hint: t('pools.mood_new_what_hint'), control: newWhat })), actions(addBtn, addRes));

  // How many
  const counts = {};
  const numRow = (key, labelKey, hintKey, min, max) => {
    const f = numField(state.form[key], min, max);
    f.addEventListener('input', () => { state.form[key] = int(f.value, state.form[key]); state.edited.add(key); changed(); });
    counts[key] = f;
    return row({ label: t(labelKey), hint: hintKey ? t(hintKey) : null, control: f });
  };
  const perRow = numRow('per_mood', 'pools.per_mood', 'pools.per_mood_hint', 0, 100);
  const dailyRow = numRow('daily_add_per_mood', 'pools.daily', 'pools.daily_hint', 0, 100);
  const dailyBadge = pill('idle', t('pools.daily_paid'));
  const spent = check({ label: t('pools.refill_spent'), hint: t('pools.refill_spent_hint'), checked: state.form.refill_spent_today,
    onChange: (on) => { state.form.refill_spent_today = on; changed(); } });
  const overridesBox = el('div', { class: 'pool-overrides' });
  function paintOverrides() {
    const on = state.form.moods.filter((m) => m.on);
    overridesBox.replaceChildren(...on.map((m) => {
      const f = numField(state.form.overrides[m.id] ?? '', 0, 100);
      f.placeholder = String(state.form.per_mood);
      f.addEventListener('input', () => { state.form.overrides[m.id] = f.value; changed(); });
      return row({ label: m.label, control: f });
    }));
  }
  const adv = more({ kind: 'adv', title: t('pools.advanced') }, card(
    numRow('min_per_mood', 'pools.min', 'pools.min_hint', 0, 100),
    numRow('refresh_hour', 'pools.hour', 'pools.hour_hint', 0, 23),
    numRow('max_per_cycle', 'pools.max_cycle', 'pools.max_cycle_hint', 1, 50),
    el('div', { class: 'ui-setting pool-check-row' }, [spent])),
  el('p', { class: 'ui-setting__desc', text: t('pools.overrides_hint') }), card(overridesBox));

  // Pictures come from
  const pick = sourcePicker(state, (id, srcRow) => {
    paintCounted(srcRow);
    if (srcRow && srcRow.may_bill) {
      const s = suggestCounted('reactions', state.form, state.edited);
      for (const [k, v] of Object.entries(s)) { state.form[k] = v; counts[k].value = String(v); }
    }
    changed();
  });
  function paintCounted(srcRow) {
    const paid = !!(srcRow && srcRow.may_bill);
    counts.daily_add_per_mood.disabled = paid;
    const label = dailyRow.querySelector('.ui-setting__label');
    if (paid && !dailyBadge.isConnected) label.append(dailyBadge); else if (!paid) dailyBadge.remove();
  }
  const sourceCard = sources ? card(row({ label: t('pools.source'), hint: t('pools.source_hint'), control: pick.sel }), pick.note) : null;
  if (sources) { pick.paint(); paintCounted(sourceRow(sources, state.form.source)); }

  paintMoods(); paintOverrides();
  setKids(host, statusBox, title('pools.look_title'), look, title('pools.moods_title'), moodsBox, moodEdit, addMore,
    title('pools.count_title'), card(perRow, dailyRow), adv,
    sourceCard, tl.node);
  tl.runPreview();
  return { refresh: () => tl.runPreview() };
}

// ------------------------------------------------------------------ New picture each chat

/** A bot's "New picture each chat" set, in its Details. Same opts as mountReactionSetup. */
export async function mountAvatarSetup(host, opts = {}) {
  if (!host) return null;
  const botId = opts.botId;
  host.replaceChildren(el('p', { class: 'ui-setting__desc', text: t('pools.loading') }));
  let bank; let pool;
  try {
    const [p, all] = await Promise.all([api.avatarPoolPrompts(botId), api.avatarPools()]);
    bank = (p && p.prompts) || {};
    pool = ((all && all.pools) || {})[botId] || {};
  } catch (e) { host.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: serverMessage(e) })); return null; }
  const sources = await loadSources(botId);
  const state = { botId, sources, confirm: opts.confirm, previewOk: true, edited: new Set(),
    form: avatarForm(bank, pool, { botName: opts.botName, botDescription: opts.botDescription }) };
  state.payload = () => avatarPayload(state.form);
  const tl = tail(state, {
    kind: 'avatar', onChange: () => {},
    save: async () => {
      const { bank: b, config } = state.payload();
      if (!Object.keys(b.categories).length) throw new Error(t('pools.need_variation'));
      await api.saveAvatarPoolPrompts(botId, b);
      const r = await api.avatarPoolSettings(botId, sources ? config : Object.fromEntries(Object.entries(config).filter(([k]) => k !== 'source')));
      pool = (r && r.pool) || pool;
      paintStatus();
    },
    fill: (src) => api.avatarPoolRefill(botId, { confirmPaid: src }),
  });
  const changed = () => tl.schedule();
  const statusBox = el('div', { class: 'pool-status-box' });
  function paintStatus() {
    const res = sourceRow(sources, pool.source || '');
    setKids(statusBox, statusLine([t('pools.sets_ready', { count: Number(pool.ready) || 0 }), res ? t('pools.from', { name: res.label }) : null]),
      pool.last_error ? el('p', { class: 'ui-error', text: t('pools.last_problem', { reason: problemText(pool.last_error) }) }) : null);
  }
  paintStatus();

  const text = (key, tag, o, labelKey, hintKey) => {
    const f = field(tag, { value: state.form[key], ...o });
    f.addEventListener('input', () => { state.form[key] = f.value; changed(); });
    return row({ label: t(labelKey), hint: hintKey ? t(hintKey) : null, control: f });
  };
  const look = card(text('base', 'textarea', { rows: '2', max_len: '2000' }, 'pools.look_who',
    state.form.keep.identity_source === 'prompt-helper' ? 'pools.look_helper' : 'pools.look_who_hint'),
  text('background', 'input', { max_len: '200' }, 'pools.background', 'pools.background_hint'));

  const varBox = el('div', { class: 'pool-moods' });
  function paintVariations() {
    if (!state.form.variations.length) {
      varBox.replaceChildren(empty({ title: t('pools.var_empty'), text: t('pools.var_empty_hint'),
        action: button({ text: t('pools.var_add'), onClick: () => { addMore.open = true; vName.focus(); } }) }));
      return;
    }
    varBox.replaceChildren(card(...state.form.variations.map((v) => {
      const ta = linesArea(v.lines, t('pools.var_lines_aria', { name: v.label }), 3);
      ta.addEventListener('input', () => { v.lines = lines(ta.value); changed(); });
      const rm = button({ text: t('pools.var_remove'), kind: 'danger', onClick: () => {
        state.form.variations = state.form.variations.filter((x) => x !== v); paintVariations(); changed();
      } });
      rm.setAttribute('aria-label', t('pools.var_remove_aria', { name: v.label }));
      return row({ label: v.label, hint: t('pools.var_lines_hint'), control: [ta, rm] });
    })));
  }
  const vName = field('input', { max_len: '60' });
  const vLines = field('textarea', { rows: '3' });
  const vRes = result();
  const vAdd = button({ text: t('pools.var_add'), onClick: () => {
    const name = moodId(vName.value);
    const ls = lines(vLines.value);
    if (!name || !ls.length) { vRes.say(t('pools.var_add_needs'), false); return; }
    state.form.variations.push({ name, label: vName.value.trim(), key: 'expressions', lines: ls, other: [] });
    vName.value = ''; vLines.value = ''; vRes.say(t('pools.var_added'), true);
    paintVariations(); changed();
  } });
  const addMore = more({ kind: 'more', title: t('pools.var_add') }, card(row({ label: t('pools.var_name'), control: vName }),
    row({ label: t('pools.var_lines'), hint: t('pools.var_lines_hint'), control: vLines })), actions(vAdd, vRes));

  const counts = {};
  const numRow = (key, labelKey, hintKey, min, max, step = 1, parse = int) => {
    const f = numField(state.form[key], min, max, step);
    f.addEventListener('input', () => { state.form[key] = parse(f.value, state.form[key]); state.edited.add(key); changed(); });
    counts[key] = f;
    return row({ label: t(labelKey), hint: hintKey ? t(hintKey) : null, control: f });
  };
  const neg = field('textarea', { value: state.form.negative, rows: '2', max_len: '2000' });
  neg.addEventListener('input', () => { state.form.negative = neg.value; changed(); });
  const adv = more({ kind: 'adv', title: t('pools.advanced') }, card(
    numRow('refresh_hour', 'pools.hour', 'pools.hour_hint', 0, 23),
    numRow('max_per_cycle', 'pools.max_cycle', 'pools.max_cycle_hint', 1, 10),
    row({ label: t('pools.negative'), hint: t('pools.negative_hint'), control: neg })),
  el('p', { class: 'ui-setting__desc', text: t('pools.crop_note') }),
  card(numRow('crop_size', 'pools.crop_size', null, 256, 4096, 1),
    numRow('face_percent', 'pools.face_percent', null, 0.1, 1, 0.05, num),
    numRow('face_y_percent', 'pools.face_y', null, 0, 1, 0.05, num)));

  const pick = sourcePicker(state, (id, srcRow) => {
    if (srcRow && srcRow.may_bill) {
      const s = suggestCounted('avatar', state.form, state.edited);
      for (const [k, v] of Object.entries(s)) { state.form[k] = v; counts[k].value = String(v); }
    }
    changed();
  });
  if (sources) pick.paint();
  paintVariations();
  setKids(host, statusBox, title('pools.look_title'), look, title('pools.var_title'), varBox, addMore,
    title('pools.count_title'), card(numRow('target', 'pools.target', 'pools.target_hint', 0, 100), numRow('min_ready', 'pools.min_ready', 'pools.min_ready_hint', 0, 100)), adv,
    sources ? card(row({ label: t('pools.source'), hint: t('pools.source_hint'), control: pick.sel }), pick.note) : null, tl.node);
  tl.runPreview();
  return { refresh: () => tl.runPreview() };
}

// ------------------------------------------------------------------ overview

/** The state pill of one set: { state, key }. */
export function setState(p) {
  if (p.available === false) return { state: 'bad', key: 'pools.state_off' };
  if (p.last_error) return { state: 'warn', key: 'pools.state_problem' };
  if (!p.has_prompts) return { state: 'warn', key: 'pools.state_no_prompts' };
  if (p.needs_refill || (Number(p.ready) || 0) < (Number(p.min_ready) || 0)) return { state: 'warn', key: 'pools.state_low' };
  return { state: 'ok', key: 'pools.state_ok' };
}

/** The page-level "Picture sets" drop-down: one row per bot with a set. `deps`: { toast, confirm,
 *  openTab, openDetails }. Resolves to { refresh }. */
export async function mountPoolOverview(host, deps = {}) {
  if (!host) return null;
  const say = (m, bad) => { if (deps.toast) deps.toast(m, !!bad); };
  async function refresh() {
    let pools = {}; let names = new Map();
    try {
      const [r, b] = await Promise.all([api.avatarPools(), api.allBots().catch(() => null)]);
      pools = (r && r.pools) || {};
      names = new Map(((b && b.bots) || []).map((x) => [x.id, x.name]));
    } catch (e) { host.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: serverMessage(e) })); return; }
    const ids = Object.keys(pools);
    if (!ids.length) {
      host.replaceChildren(empty({ title: t('pools.none'), text: t('pools.none_hint') }));
      return;
    }
    host.replaceChildren(card(...ids.map((id) => {
      const p = pools[id];
      const name = names.get(id) || id;
      const st = setState(p);
      const fill = button({ text: t('pools.fill'), disabled: p.available === false, onClick: async () => {
        fill.disabled = true;
        const out = await fillFlow({ call: (src) => api.avatarPoolRefill(id, { confirmPaid: src }), lang: lang(), ask: askPaid(deps.confirm),
          labelOf: async (sid) => (sourceRow(await api.poolSources(id).catch(() => null), sid) || { label: sid }).label });
        fill.disabled = false;
        if (out.state === 'started') say(t('pools.fill_started'));
        else if (out.state === 'failed') say(out.message, true);
      } });
      fill.setAttribute('aria-label', t('pools.fill_aria', { name }));
      const open = typeof deps.openDetails === 'function' ? button({ text: t('pools.open_details'), onClick: () => deps.openDetails(id) }) : null;
      if (open) open.setAttribute('aria-label', t('pools.open_details_aria', { name }));
      const r = row({ label: name, hint: [t('pools.sets_ready_of', { count: Number(p.ready) || 0, target: Number(p.target) || 0 }), problemText(p.last_error)].filter(Boolean).join(' · '),
        badges: pill(st.state, t(st.key)), control: [fill, open] });
      r.dataset.bot = id;
      return r;
    })));
  }
  await refresh();
  return { refresh };
}
