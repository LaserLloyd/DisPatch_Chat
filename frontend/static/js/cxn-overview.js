// Settings -> AI & Connections: the parts that read the whole page at a glance.
//
//   What is set up   one row per job (chat, pictures, web search, voice ...), the service
//                    doing it now, and a mark for every service that could
//                    (GET /api/setup/overview)
//   Discover         what DisPatch can connect to, open while there are no connections
//   Web search       one line per search engine: ready or what it needs, Test, docs
//   Permissions      who may use what, per profile type (read-only; People edits it)
//   Spending         the daily limits and today's use, as rows
//   Notices          the three "good to know" lines
//
// Loaded on demand by main.js (import('./cxn-overview.js?v=N')): it is not part of
// the startup graph. Owns no app state: it fetches what it needs and takes a few
// callbacks (all optional) from the caller.
//
// Security: every read here is one an Admin may make (the overview is manage_connections
// and carries no key); the choosers write only through PATCH /api/settings
// (connections.default, tools.web_search_provider, connections.image_pool_source). A
// refused read (403) hides the section it feeds.

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { button, card, more, pill, result, row } from './settings-ui.js?v=1';

// ---------------------------------------------------------------- requests

async function json(url, opts = {}) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, ...opts });
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    let detail = (body && (body.detail || body.error)) || r.statusText;
    if (detail && typeof detail === 'object') detail = detail.message || JSON.stringify(detail);
    const err = new Error(String(detail || r.status));
    err.status = r.status;
    throw err;
  }
  return body;
}

const send = (method, url, body) => json(url, {
  method,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
});

const errText = (e) => String((e && e.message) || e || '');

// ---------------------------------------------------------------- pure helpers

const ROLE_COLS = Object.freeze(['owner', 'admin', 'user', 'basic']);
const PERM_ROWS = Object.freeze(['use_chat', 'use_images', 'use_lookups', 'use_voice', 'voice_lab',
  'attach_files', 'choose_backend', 'create_characters', 'dispatch_agents']);

/** The permissions grid from GET /api/people: one row per permission, one cell per
 *  profile type. A cell is 'on' (the type has it), 'grantable' (off, an Admin can
 *  switch it on for one person) or 'never'. The Owner column is always 'on'. */
export function permGrid(data) {
  const d = data || {};
  const has = (table, role, perm) => Array.isArray(table && table[role]) && table[role].includes(perm);
  const cellFor = (role, perm) => {
    if (role === 'owner') return 'on';
    if (has(d.role_never, role, perm)) return 'never';
    if (has(d.role_permissions, role, perm)) return 'on';
    if (has(d.role_grantable, role, perm)) return 'grantable';
    return 'never';
  };
  return {
    cols: [...ROLE_COLS],
    rows: PERM_ROWS.map((perm) => ({ perm,
      cells: Object.fromEntries(ROLE_COLS.map((role) => [role, cellFor(role, perm)])) })),
  };
}

const SPEND_UNITS = [
  ['usd', 'connections.image_spend.profile_usd_per_day', 'connections.image_spend.install_usd_per_day'],
  ['buzz', 'connections.image_spend.profile_buzz_per_day', 'connections.image_spend.install_buzz_per_day'],
  ['pictures', 'connections.image_spend.profile_pictures_per_day', 'connections.image_spend.install_pictures_per_day'],
];

/** The daily limits from GET /api/settings `values`: 'none' when every one is 0
 *  (no limit), else one { unit, profile, install } per unit that has a limit. */
export function spendSummary(values) {
  const v = values || {};
  const num = (k) => {
    const x = v[k] && typeof v[k] === 'object' ? v[k].value : v[k];
    const n = Number(x);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const out = [];
  for (const [unit, pk, ik] of SPEND_UNITS) {
    const profile = num(pk), install = num(ik);
    if (profile > 0 || install > 0) out.push({ unit, profile, install });
  }
  return out.length ? out : 'none';
}

const SPEND_WHAT = { usd: 'integrations.spend_usd', buzz: 'integrations.spend_buzz',
  'pictures:openai': 'integrations.spend_openai', 'pictures:xai': 'integrations.spend_xai' };

/** An amount in a counter's own unit: $0.04, 1,200 Buzz, 30 pictures. */
export function spendAmountText(unit, value) {
  const n = Number(value) || 0;
  if (unit === 'usd') return `$${n.toFixed(2)}`;
  const txt = Math.round(n).toLocaleString('en-US');
  return t(unit === 'buzz' ? 'integrations.spend_buzz_unit' : 'integrations.spend_pictures_unit', { n: txt });
}

/** One { who, text } per counter used today (GET /api/image-spend). */
export function spendRows(doc) {
  const rows = [];
  const add = (who, lines) => {
    for (const ln of lines || []) {
      if (!SPEND_WHAT[ln.unit] || !(ln.used > 0)) continue;
      rows.push({ who, text: t('integrations.spend_row', {
        what: t(SPEND_WHAT[ln.unit]), used: spendAmountText(ln.unit, ln.used),
        cap: ln.cap > 0 ? spendAmountText(ln.unit, ln.cap) : t('integrations.spend_unlimited') }) });
    }
  };
  add(t('integrations.spend_everyone'), doc && doc.install);
  for (const p of (doc && doc.profiles) || []) add(p.name || '?', p.lines);
  return rows;
}

function spendLine(summary) {
  if (summary === 'none') return t('cxnx.spend_none');
  const money = (unit, n) => (n > 0 ? spendAmountText(unit === 'pictures' ? 'pictures:any' : unit, n) : t('integrations.spend_unlimited'));
  const parts = summary.map((s) => [
    t('cxnx.spend_person', { amount: money(s.unit, s.profile) }),
    t('cxnx.spend_all', { amount: money(s.unit, s.install) }),
  ].join(', '));
  return t('cxnx.spend_line', { limits: parts.join('; ') });
}

// ---- Works with DisPatch (the Discover drop-down)

const STATUS_KEY = {
  connected: 'integrations.st_connected',
  installed: 'integrations.st_installed',
  not_configured: 'integrations.st_not_configured',
  bundled: 'integrations.st_bundled',
  unknown: 'integrations.st_unknown',
};

export function catalogCard(entry) {
  const links = [];
  if (entry.repo) {
    links.push(el('a', { href: entry.repo, target: '_blank', rel: 'noopener noreferrer',
      class: 'cat-link set-link', text: t('integrations.repo_link') }));
  } else if (entry.repo_note) {
    links.push(el('span', { class: 'cat-note', text: entry.repo_note }));
  }
  if (entry.docs) {
    links.push(el('a', { href: entry.docs, target: '_blank', rel: 'noopener noreferrer',
      class: 'cat-link set-link', text: t('integrations.howto_link') }));
  }
  return el('div', { class: `cat-card cat-${entry.status}`, dataset: { cat: entry.id, status: entry.status } }, [
    el('div', { class: 'cat-head' }, [
      el('strong', { class: 'cat-name', text: entry.name }),
      el('span', { class: `cat-status cat-status-${entry.status}`, text: t(STATUS_KEY[entry.status] || STATUS_KEY.unknown) }),
    ]),
    el('p', { class: 'cat-summary', text: entry.summary }),
    entry.detail ? el('p', { class: 'cat-detail muted', text: entry.detail }) : null,
    entry.connects ? el('p', { class: 'cat-connects muted', text: entry.connects }) : null,
    entry.toggle ? el('p', { class: 'cat-toggle muted', text: t('integrations.toggle_below') }) : null,
    links.length ? el('p', { class: 'cat-links' }, links) : null,
  ]);
}

export function catalogGroup(deps = {}) {
  const body = el('div', { class: 'dev-group-body cat-grid', id: 'plugins-catalog-body' },
    [el('p', { class: 'muted', text: t('common.loading') })]);
  const guideBtn = button({ id: 'cat-guide', text: t('integrations.show_guide'), onClick: async () => {
    guideBtn.disabled = true;
    try {
      await send('POST', '/api/guide/seed?name=set-up-add-ons', {});
      if (deps.toast) deps.toast(t('integrations.guide_added'));
      if (deps.onGuide) await deps.onGuide();
    } catch (e) {
      if (deps.toast) deps.toast(e.status === 409 ? t('integrations.guide_exists') : errText(e), e.status !== 409);
    } finally {
      guideBtn.disabled = false;
    }
  } });
  const section = el('section', { class: 'dev-group', id: 'plugins-catalog', 'aria-labelledby': 'plugins-catalog-h' }, [
    el('h3', { class: 'dev-group-title', id: 'plugins-catalog-h', text: t('integrations.catalog_title') }),
    el('p', { class: 'dev-group-hint', text: t('integrations.catalog_hint') }),
    el('div', { class: 'set-actions' }, [guideBtn]),
    body,
  ]);
  const load = deps.loadCatalog || (() => json('/api/plugins/catalog'));
  section.ready = (async () => {
    try {
      const r = await load();
      body.replaceChildren(...(r.entries || []).map(catalogCard));
    } catch (e) {
      body.replaceChildren(el('p', { class: 'muted', role: 'alert', text: errText(e) }));
    }
  })();
  return section;
}

// ---- What is set up

const JOB_LABEL = {
  chat: 'cxnx.job_chat', pictures: 'cxnx.job_pictures', pool_pictures: 'cxnx.job_pool_pictures',
  web_search: 'cxnx.job_web_search', voice: 'cxnx.job_voice', knowledge: 'cxnx.job_knowledge',
  agents: 'cxnx.job_agents', lookups: 'cxnx.job_lookups',
};
const STATE = {
  working: ['ok', 'cxnx.st_working'], unchecked: ['idle', 'cxnx.st_unchecked'],
  problem: ['bad', 'cxnx.st_problem'], off: ['idle', 'cxnx.st_off'],
};
/** The marks a cell can show (data-mark) and their words, in legend order. */
const MARK_WORD = {
  chosen: 'cxnx.mk_chosen', unchecked: 'cxnx.mk_unchecked', problem: 'cxnx.mk_problem',
  ready: 'cxnx.mk_ready', needs_key: 'cxnx.mk_needs_key', needs_setup: 'cxnx.mk_needs_setup',
};
/** Names the server writes in English for the services that are not proper nouns. */
const SERVICE_NAME = {
  'image:server': 'cxnx.svc_image_server', 'image:tool': 'cxnx.svc_tool', 'image:custom': 'cxnx.svc_custom',
  'voice:addon': 'cxnx.svc_voice', 'builtin:lookups': 'cxnx.svc_builtin',
};
const OPTION_NAME = {
  'connections.image_pool_source': { auto: 'cxnx.opt_auto', tool: 'cxnx.opt_tool', server: 'cxnx.opt_server',
    custom: 'cxnx.svc_custom' },
  'connections.default': { '': 'cxnx.opt_none' },
};
const OPEN = {
  'connections#images': 'cxnx.open_images', voice: 'cxnx.open_voice', 'connections#agents': 'cxnx.open_agents',
  'plugins#lookups': 'cxnx.open_lookups', 'connections#quick-setup': 'cxnx.open_quick',
};
/** The server's reason codes, in the reader's language ({name}: the service in the row). A
 *  reason without a code (a connection's own test message, a provider's) is shown as it is. */
const REASON = {
  no_chat_chosen: 'cxnx.reason_no_chat_chosen', no_chat_service: 'cxnx.reason_no_chat_service',
  chat_not_capable: 'cxnx.reason_chat_not_capable', chat_needs_key: 'cxnx.reason_chat_needs_key',
  default_test_failed: 'cxnx.reason_default_test_failed', pictures_flag_off: 'cxnx.reason_pictures_flag_off',
  picture_key_missing: 'cxnx.reason_picture_key_missing', picture_needs_setup: 'cxnx.reason_picture_needs_setup',
  pictures_off: 'cxnx.reason_pictures_off', no_picture_service: 'cxnx.reason_no_picture_service',
  no_pool_source: 'cxnx.reason_no_pool_source', pool_source_unknown: 'cxnx.reason_pool_source_unknown',
  pool_not_ready: 'cxnx.reason_pool_not_ready', search_unknown: 'cxnx.reason_search_unknown',
  search_lookups_off: 'cxnx.reason_search_lookups_off', search_not_ready: 'cxnx.reason_search_not_ready',
  search_last_failed: 'cxnx.reason_search_last_failed', voice_incompatible: 'cxnx.reason_voice_incompatible',
  voice_failed: 'cxnx.reason_voice_failed', voice_disabled: 'cxnx.reason_voice_disabled',
  voice_not_installed: 'cxnx.reason_voice_not_installed', no_knowledge: 'cxnx.reason_no_knowledge',
  no_agents: 'cxnx.reason_no_agents', lookups_off: 'cxnx.reason_lookups_off',
};
/** Words after a chooser option that cannot be picked yet (the server sends `why`). */
const WHY = { needs_key: 'cxnx.opt_why_key', needs_setup: 'cxnx.opt_why_setup' };

/** A job's reason as the reader reads it. */
export function reasonText(job, svc) {
  const k = REASON[job && job.reason_code];
  return k ? t(k, { name: svc ? serviceName(svc) : '' }) : String((job && job.reason) || '');
}

/** Where a job with nothing to choose from is set up. */
const SET_UP_AT = { chat: 'connections#quick-setup', pool_pictures: 'connections#images' };

/** The cell mark as drawn: the chosen cell of a job that is in use but not checked yet
 *  draws "unchecked"; everything else is the server's mark. */
export function shownMark(job, mark) {
  return mark === 'chosen' && job && job.state === 'unchecked' ? 'unchecked' : mark;
}

/** The overview's columns: one per connection (the household's services), then Other. */
export function matrixColumns(doc) {
  const services = (doc && doc.services) || [];
  return { conns: services.filter((s) => s.kind === 'connection'), others: services.filter((s) => s.kind !== 'connection') };
}

export function serviceName(svc) {
  if (!svc) return '';
  return SERVICE_NAME[svc.id] ? t(SERVICE_NAME[svc.id]) : String(svc.name || svc.id);
}

/** The value a setting job's chooser shows: the chosen service's setting value, or what the
 *  settings document says (pool pictures: "auto" resolves to a service, so only the setting knows). */
export function currentValue(job, settingValues = {}) {
  const ch = job.change || {};
  const stored = settingValues[ch.key];
  if (stored !== undefined && stored !== null) return String(stored);
  const id = String(job.chosen || '');
  if (ch.key === 'connections.default') return id.startsWith('conn:') ? id.slice(5) : '';
  if (job.id === 'web_search') {
    if (id.startsWith('search:')) return id.slice(7);
    return id.startsWith('conn:') ? 'deepseek' : 'duckduckgo';
  }
  return 'auto';
}

export function optionLabel(key, o) {
  const k = (OPTION_NAME[key] || {})[o.value];
  const base = k ? t(k) : String(o.label || o.value);
  return o.disabled ? t(WHY[o.why] || 'cxnx.opt_why_setup', { name: base }) : base;
}

// ---------------------------------------------------------------- sections

const q = (pane, sel) => pane.querySelector(sel);

function note(text, cls = 'muted') { return el('p', { class: cls, text }); }

/** Scroll to a place in this pane (opening the drop-downs around it) and focus its field. */
function reveal(pane, sel, focusSel) {
  const node = typeof sel === 'string' ? q(pane, sel) : sel;
  if (!node) return false;
  for (let d = node; d && d !== pane; d = d.parentElement) if (d.tagName === 'DETAILS') d.open = true;
  try { node.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* ignore */ }
  const f = (focusSel && node.querySelector(focusSel)) || node.querySelector('input:not([type=hidden]):not(:disabled), select:not(:disabled), button:not(:disabled)');
  if (f) { try { f.focus({ preventScroll: true }); } catch { /* ignore */ } }
  return true;
}

/** Pick a picture service in the Pictures form and focus the field it still needs. */
function revealPicture(pane, pid, field) {
  const sel = q(pane, '#img-provider');
  if (sel && pid && [...sel.options].some((o) => o.value === pid)) {
    sel.value = pid;
    sel.dispatchEvent(new (pane.ownerDocument.defaultView.Event)('change'));
  }
  return reveal(pane, '#img-section', field);
}

// The schema row of each engine's key or address (server setting ids, tools.search_*).
const SEARCH_FIELD = { searxng: 'search_searxng_url', brave: 'search_brave_key', tavily: 'search_tavily_key' };

/** A mark's button: where it changes. */
function goToService(pane, deps, svc, mark, focusChooser) {
  const openTab = deps.openTab || (() => {});
  if (mark === 'ready' && focusChooser && focusChooser()) return;
  const id = svc.id;
  const needs = mark === 'needs_key' || mark === 'needs_setup';
  if (id.startsWith('conn:')) {
    const cid = id.slice(5);
    if (needs && cid === 'deepseek' && reveal(pane, '#ds-box', '#ds-key')) return;
    const node = [...pane.querySelectorAll('.cxn-card')].find((c) => c.dataset.connection === cid);
    if (node && reveal(pane, node)) return;
    if (reveal(pane, '#cxn-host')) return;
  } else if (id.startsWith('image:')) {
    const pid = id.slice(6);
    if (pid === 'tool') {
      if (reveal(pane, '[data-key="connections.image_cli"]')) return;
    } else if (pid !== 'server' && pid !== 'civitai'
      && revealPicture(pane, pid, mark === 'needs_setup' ? '#img-base-url' : needs ? '#img-key' : '#img-provider')) return;
    if (reveal(pane, '#img-section')) return;
  } else if (id.startsWith('search:')) {
    const field = SEARCH_FIELD[id.slice(7)];
    if (id === 'search:deepseek' && reveal(pane, '#ds-box', '#ds-key')) return;
    if (needs && field && reveal(pane, `[data-key$=".${field}"]`)) return;
    if (reveal(pane, '#cxn-search')) return;
  } else if (id.startsWith('agent:')) {
    if (reveal(pane, '#cxn-agents')) return;
  }
  openTab(svc.target || 'connections');
}

async function mountDiscover(pane, deps, connCount) {
  const host = q(pane, '#cxn-discover-host');
  if (!host) return;
  host.replaceChildren(note(t('cxnx.disc_intro')), catalogGroup({ toast: deps.toast, loadCatalog: deps.loadCatalog }));
  const box = q(pane, '#cxn-discover');
  if (box && connCount != null) box.open = connCount === 0;
}

function markButton(pane, deps, job, svc, mark, chooser) {
  const shown = shownMark(job, mark);
  const word = `${serviceName(svc)}: ${t(MARK_WORD[shown])}`;
  const b = el('button', { type: 'button', class: 'set-mark', 'data-mark': shown, title: word,
    dataset: { service: svc.id } }, [el('span', { class: 'sr-only', text: word })]);
  b.addEventListener('click', () => goToService(pane, deps, svc, mark, chooser));
  return b;
}

/** The pieces of a job's "Using now": the state pill, the chosen service's name, the one way
 *  forward (a chooser that saves at once, or an "Open …" button) and the reason. `idPrefix`
 *  keeps the wide table's and the phone list's choosers apart (`cxn-mx-` / `cxn-mxn-`). */
function nowParts(pane, deps, job, byId, values, reload, idPrefix) {
  const [kind, word] = STATE[job.state] || STATE.off;
  const svc = byId.get(job.chosen);
  const ch = job.change || {};
  const label = t(JOB_LABEL[job.id] || 'cxnx.job_chat');
  const out = { pill: pill(kind, t(word)), name: svc ? el('span', { class: 'cxn-mx-service', text: serviceName(svc) }) : null,
    chooser: null, err: null, open: null, focus: null,
    reason: job.reason ? el('span', { class: 'cxn-mx-reason', text: reasonText(job, svc) }) : null };
  const openTab = deps.openTab || (() => {});
  if (ch.kind === 'setting') {
    const opts = ch.options || [];
    const sel = el('select', { class: 'ui-select', id: `${idPrefix}${job.id}`, 'aria-label': label,
      dataset: { key: ch.key } }, opts.map((o) => el('option', { value: o.value, text: optionLabel(ch.key, o),
      disabled: o.disabled ? '' : null })));
    const was = currentValue(job, values);
    if (![...sel.options].some((o) => o.value === was)) sel.append(el('option', { value: was, text: was }));
    sel.value = was;
    const err = el('p', { class: 'ui-error', role: 'status' });
    sel.addEventListener('change', async () => {
      sel.disabled = true;
      err.textContent = '';
      try {
        await send('PATCH', '/api/settings', { set: { [ch.key]: sel.value } });
        if (deps.toast) deps.toast(t('cxnx.mx_saved'));
        await reload(job.id);
      } catch (e) {
        sel.value = was;
        err.textContent = errText(e);
        sel.disabled = false;
      }
    });
    Object.assign(out, { chooser: sel, err, focus: () => { sel.focus(); return true; } });
    // Nothing to choose from yet: one way forward.
    const usable = opts.filter((o) => !o.disabled && o.value !== '' && o.value !== 'auto');
    if (!usable.length && SET_UP_AT[job.id]) {
      out.open = button({ text: t(OPEN[SET_UP_AT[job.id]]), onClick: () => openTab(SET_UP_AT[job.id]) });
    }
  } else if (ch.kind === 'link') {
    out.open = button({ text: t(OPEN[ch.target] || 'cxnx.open_images'), onClick: () => openTab(ch.target) });
  }
  return out;
}

/** "Using now" in the table: the pill and the chooser on one line (the chooser names the
 *  service), or the pill and the name with the button under them; then the reason. */
function nowCell(pane, deps, job, byId, values, reload) {
  const p = nowParts(pane, deps, job, byId, values, reload, 'cxn-mx-');
  const line = el('div', { class: 'cxn-mx-line' }, p.chooser ? [p.pill, p.chooser] : [p.pill, p.name]);
  const td = el('td', { class: 'set-matrix-now', 'data-label': t('cxnx.mx_now') },
    [line, p.err, p.chooser ? null : p.open, p.chooser ? p.open : null, p.reason]);
  return { td, focus: p.focus };
}

const legendItems = () => [
  ...Object.entries(MARK_WORD).map(([m, k]) => el('span', {}, [
    el('span', { class: 'set-mark', 'data-mark': m, 'aria-hidden': 'true' }), t(k)])),
  el('span', { text: t('cxnx.mk_blank') })];

function legend() {
  return el('p', { class: 'set-matrix-legend', id: 'cxn-mx-legend' }, legendItems());
}

/** The Other cell: services that are chosen, ready or half set up are named; the ones with
 *  nothing set up at all (the server's `untouched`) fold into one "N more can be added". */
export function otherMarks(others, cells) {
  const shown = [], folded = [];
  for (const s of others) {
    const m = cells[s.id];
    if (!m) continue;
    (s.untouched && (m === 'needs_key' || m === 'needs_setup') ? folded : shown).push(s);
  }
  return { shown, folded };
}

function moreButton(pane, deps, folded) {
  const names = folded.map(serviceName).join(', ');
  const kind = folded[0].kind;
  return el('button', { type: 'button', class: 'set-link cxn-mx-more', title: names,
    'aria-label': `${t('cxnx.mx_more', { count: folded.length })}: ${names}`,
    text: t('cxnx.mx_more', { count: folded.length }),
    onclick: () => {
      if (kind === 'image' && reveal(pane, '#img-section', '#img-provider')) return;
      if (kind === 'search' && reveal(pane, '#cxn-search')) return;
      if (kind === 'agent' && reveal(pane, '#cxn-agents')) return;
      (deps.openTab || (() => {}))(folded[0].target || 'connections');
    } });
}

const named = (pane, deps, job, s, mark, focus) => el('span', { class: 'cxn-mx-named' }, [
  markButton(pane, deps, job, s, mark, focus), el('span', { 'aria-hidden': 'true', text: serviceName(s) })]);

/** The matrix: one row per job, Using now, one column per connection, then Other. */
export function renderMatrix(pane, deps, doc, values = {}, reload = async () => {}) {
  const { conns, others } = matrixColumns(doc);
  const byId = new Map(((doc && doc.services) || []).map((s) => [s.id, s]));
  const head = el('tr', {}, [
    el('th', { scope: 'col', text: t('cxnx.mx_job') }),
    el('th', { scope: 'col', text: t('cxnx.mx_now') }),
    ...conns.map((c) => el('th', { scope: 'col', text: serviceName(c) })),
    el('th', { scope: 'col', text: t('cxnx.mx_other') }),
  ]);
  const body = ((doc && doc.jobs) || []).map((job) => {
    const cells = job.cells || {};
    const now = nowCell(pane, deps, job, byId, values, reload);
    const tds = conns.map((c) => {
      const m = cells[c.id];
      return el('td', { 'data-label': serviceName(c) }, m ? [markButton(pane, deps, job, c, m, now.focus)] : []);
    });
    const { shown, folded } = otherMarks(others, cells);
    const other = shown.map((s) => named(pane, deps, job, s, cells[s.id], now.focus));
    if (folded.length) other.push(moreButton(pane, deps, folded));
    return el('tr', { dataset: { job: job.id, state: job.state } }, [
      el('th', { scope: 'row', text: t(JOB_LABEL[job.id] || 'cxnx.job_chat') }),
      now.td, ...tds,
      el('td', { class: 'cxn-mx-other', 'data-label': t('cxnx.mx_other') }, other.length ? other : []),
    ]);
  });
  const table = el('table', { class: 'ui-table ui-table--compact set-matrix', id: 'cxn-matrix',
    'aria-describedby': 'cxn-mx-legend' }, [el('thead', {}, [head]), el('tbody', {}, body)]);
  return [
    el('div', { class: 'cxn-mx-wide' }, [
      el('div', { class: 'ui-table-wrap', 'data-narrow': 'cards', tabindex: '0', role: 'region',
        'aria-label': t('cxnx.mx_region') }, [table]),
      legend(),
    ]),
    renderNarrow(pane, deps, doc, values, reload),
  ];
}

/** The same jobs for a phone (shown instead of the table below 600 px): job name and state
 *  pill, the chooser (or the service and its button), the reason, and every other service of
 *  the job in one closed "Other choices (N)". */
export function renderNarrow(pane, deps, doc, values = {}, reload = async () => {}) {
  const services = (doc && doc.services) || [];
  const byId = new Map(services.map((s) => [s.id, s]));
  const items = ((doc && doc.jobs) || []).map((job) => {
    const cells = job.cells || {};
    const p = nowParts(pane, deps, job, byId, values, reload, 'cxn-mxn-');
    const jobName = t(JOB_LABEL[job.id] || 'cxnx.job_chat');
    const line = p.chooser ? [p.chooser] : [p.name, p.open].filter(Boolean);
    const rest = services.filter((s) => cells[s.id] && s.id !== job.chosen);
    const { shown, folded } = otherMarks(rest, cells);
    const marks = shown.map((s) => named(pane, deps, job, s, cells[s.id], p.focus));
    if (folded.length) marks.push(moreButton(pane, deps, folded));
    const count = shown.length + folded.length;
    return el('li', { class: 'cxn-mxn-job', dataset: { job: job.id, state: job.state } }, [
      el('div', { class: 'cxn-mxn-head' }, [el('span', { class: 'cxn-mxn-name', text: jobName }), p.pill]),
      line.length ? el('div', { class: 'cxn-mxn-line' }, line) : null,
      p.chooser && p.open ? p.open : null,
      p.err, p.reason,
      count ? more({ kind: 'more', title: t('cxnx.mx_others', { count }) },
        el('div', { class: 'cxn-mxn-others' }, marks)) : null,
    ]);
  });
  return el('div', { class: 'cxn-mx-narrow', role: 'region', 'aria-label': t('cxnx.mx_region') }, [
    el('ul', { class: 'cxn-mxn-list', id: 'cxn-matrix-narrow' }, items),
    more({ kind: 'more', title: t('cxnx.mx_legend_title') },
      el('p', { class: 'set-matrix-legend', id: 'cxn-mxn-legend' }, legendItems())),
  ]);
}

async function mountSetup(pane, deps, state) {
  const host = q(pane, '#cxn-setup-host');
  if (!host) return null;
  let doc, values = {};
  try {
    [doc, values] = await Promise.all([
      json('/api/setup/overview'),
      json('/api/settings?group=connections').then((d) => {
        const v = (d && d.values) || {};
        state.settings = v;
        const pool = v['connections.image_pool_source'];
        return pool && typeof pool === 'object' ? { 'connections.image_pool_source': pool.value } : {};
      }).catch(() => ({})),
    ]);
  } catch (e) {
    if (e.status === 403 || e.status === 401) { host.hidden = true; host.replaceChildren(); return null; }
    host.hidden = false;
    host.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: errText(e) }));
    return null;
  }
  host.hidden = false;
  const reload = async (jobId) => {
    await mountSetup(pane, deps, state);
    for (const r of jobId ? pane.querySelectorAll(`#cxn-matrix tr[data-job="${jobId}"], #cxn-matrix-narrow li[data-job="${jobId}"]`) : []) {
      r.classList.remove('settings-flash'); void r.offsetWidth; r.classList.add('settings-flash');
    }
  };
  host.replaceChildren(...renderMatrix(pane, deps, doc, values, reload));
  state.overview = doc;
  const View = pane.ownerDocument.defaultView;
  pane.dispatchEvent(new View.CustomEvent('cxn:overview', { detail: doc }));
  return doc;
}

// ---- Web search

/** One provider's pill: [kind, key]. */
export function searchPill(p, chosen) {
  if (p.id === chosen) return p.ready ? ['ok', 'cxnx.srch_in_use'] : ['bad', 'cxnx.srch_in_use'];
  if (p.ready) return ['info', 'cxnx.srch_ready'];
  return p.kind === 'url' ? ['warn', 'cxnx.srch_needs_address'] : ['warn', 'cxnx.srch_needs_key'];
}

function searchLast(p) {
  const last = p.last;
  if (!last || last.ok == null) return p.ready ? t('cxnx.srch_last_none') : String(p.reason || '');
  return last.ok ? t('cxnx.srch_last_ok') : t('cxnx.srch_last_bad', { message: String(last.message || '') });
}

async function mountSearch(pane) {
  const host = q(pane, '#cxn-search-host');
  if (!host) return;
  let doc;
  try { doc = await json('/api/search/providers'); } catch {
    // Not built on this server yet (501), refused or offline: the key and address rows below still work.
    host.replaceChildren();
    return;
  }
  const chosen = doc && doc.chosen;
  const rows = ((doc && doc.providers) || []).map((p) => {
    const [kind, key] = searchPill(p, chosen);
    const res = result();
    const test = button({ text: t('cxnx.srch_test'), disabled: !p.ready, onClick: async () => {
      test.disabled = true;
      res.say(t('cxnx.srch_testing'));
      try {
        const r = await send('POST', '/api/search/test', { provider: p.id });
        res.say(String((r && r.message) || ''), !!(r && r.ok));
      } catch (e) { res.say(errText(e), false); } finally { test.disabled = false; }
    } });
    const docs = p.docs ? el('a', { class: 'set-link', href: p.docs, target: '_blank', rel: 'noopener noreferrer',
      text: t('cxnx.srch_docs') }) : null;
    const r = row({ label: String(p.label || p.id), hint: searchLast(p), badges: pill(kind, t(key)),
      control: [test, docs, res] });
    r.dataset.provider = p.id;
    return r;
  });
  host.replaceChildren(...(rows.length ? [card(...rows)] : []));
}

// ---- Permissions, spending, notices

function glyph(cell) {
  // Content glyphs (the words follow for screen readers).
  const g = cell === 'on' ? '✓' : cell === 'grantable' ? '○' : '–'; // forgeui: allow-icons
  const words = cell === 'on' ? t('cxnx.perm_on') : cell === 'grantable' ? t('cxnx.perm_grantable') : t('cxnx.perm_never');
  return el('td', { class: `cxn-perm-cell cxn-perm-${cell}` }, [
    el('span', { 'aria-hidden': 'true', text: g }),
    el('span', { class: 'sr-only', text: words }),
  ]);
}

const ROLE_LABEL = {
  owner: () => t('cxnx.perm_owner'), admin: () => t('role.admin'),
  user: () => t('role.user'), basic: () => t('role.basic'),
};

async function mountPerms(pane, deps) {
  const section = q(pane, '#cxn-perms');
  const host = q(pane, '#cxn-perms-host');
  if (!host) return;
  let data;
  try { data = await json('/api/people'); } catch {
    if (section) section.hidden = true;
    host.replaceChildren();
    return;
  }
  if (section) section.hidden = false;
  const grid = permGrid(data);
  const head = el('tr', {}, [
    el('th', { scope: 'col', class: 'cxn-perm-what', text: t('cxnx.perm_what') }),
    ...grid.cols.map((c) => el('th', { scope: 'col', text: ROLE_LABEL[c]() })),
  ]);
  const body = grid.rows.map((r) => el('tr', {}, [
    el('th', { scope: 'row', class: 'cxn-perm-what', text: t(`perms.${r.perm}`) }),
    ...grid.cols.map((c) => glyph(r.cells[c])),
  ]));
  const people = button({ text: t('cxnx.perm_people'), onClick: () => { if (deps.openTab) deps.openTab('people'); } });
  // What the three marks mean, in words under the grid (each cell also says it to a screen reader).
  const legendLine = el('p', { class: 'set-matrix-legend cxn-perm-legend', id: 'cxn-perm-legend' }, ['on', 'grantable', 'never']
    .map((c) => `${c === 'on' ? '✓' : c === 'grantable' ? '○' : '–'} ${t(`cxnx.perm_${c}`)}`).join(' · ')); // forgeui: allow-icons
  host.replaceChildren(
    note(t('cxnx.perm_hint'), 'dev-group-hint'),
    el('div', { class: 'ui-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('cxn.perm_title') }, [
      el('table', { class: 'ui-table ui-table--compact cxn-perm-table', 'aria-describedby': 'cxn-perm-legend' },
        [el('thead', {}, [head]), el('tbody', {}, body)])]),
    legendLine,
    el('div', { class: 'set-actions' }, [people]),
  );
}

async function mountSpending(pane, state) {
  const host = q(pane, '#cxn-spend-host');
  if (!host) return;
  let values = state.settings;
  if (!values) {
    try { values = ((await json('/api/settings?group=connections')) || {}).values || {}; } catch {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
  }
  host.hidden = false;
  const rows = [row({ label: t('cxnx.spend_limits'), control: el('span', { class: 'cxn-spend-line', id: 'cxn-spend-line',
    text: spendLine(spendSummary(values)) }) })];
  let doc = null;
  try { doc = await json('/api/image-spend'); } catch { /* a page that may not see it shows the limits only */ }
  if (doc) {
    const used = spendRows(doc);
    rows.push(row({ label: t('integrations.spend_title'), hint: t('integrations.spend_hint'),
      control: used.length ? null : el('span', { text: t('integrations.spend_none') }) }));
    for (const u of used) rows.push(row({ label: u.who, control: el('span', { text: u.text }) }));
  }
  host.replaceChildren(card(...rows));
}

function mountNotices(pane) {
  const host = q(pane, '#cxn-notices-host');
  if (!host) return;
  host.replaceChildren(note(t('cxnx.notice_keys')), note(t('cxnx.notice_billing')), note(t('cxnx.notice_privacy')));
}

// ---------------------------------------------------------------- entry

/** Fill the overview hosts of the Connections pane. Every dep is optional:
 *  { toast, confirm, openTab, isProtected, voiceState, mountSchema, loadCatalog }.
 *  Returns { refresh } (also run on the pane's `cxn:changed` event). After every load of
 *  the overview the pane gets a `cxn:overview` event whose detail is the document. */
export async function mountCxnOverview(pane, deps = {}) {
  if (!pane) return { refresh: async () => {} };
  const state = { settings: null, overview: null };
  const run = async (fn, ...a) => { try { return await fn(...a); } catch { return null; } };

  mountNotices(pane);
  const doc = await run(mountSetup, pane, deps, state);
  const connCount = doc ? matrixColumns(doc).conns.length : null;
  await Promise.all([
    run(mountDiscover, pane, deps, connCount),
    run(mountSearch, pane),
    run(mountPerms, pane, deps),
    run(mountSpending, pane, state),
  ]);

  const refresh = async () => {
    state.settings = null;
    await run(mountSetup, pane, deps, state);
    await Promise.all([run(mountSearch, pane), run(mountSpending, pane, state)]);
  };
  // One listener per pane for its whole life; it runs the LATEST mount's refresh, so a
  // remount (new deps, new state) is what a later change repaints.
  pane.__cxnOverviewRefresh = refresh;
  if (!pane.__cxnOverviewBound) {
    pane.__cxnOverviewBound = true;
    pane.addEventListener('cxn:changed', () => {
      const fn = pane.__cxnOverviewRefresh;
      if (typeof fn === 'function') fn();
    });
  }
  return { refresh };
}
