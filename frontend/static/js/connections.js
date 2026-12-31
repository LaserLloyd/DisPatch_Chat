// Settings -> AI & Connections -> Services: the servers DisPatch talks to.
//
// One list card, one item per service: name, type and status pills, address, one metrics line,
// "In use for" (from the `cxn:overview` event cxn-overview.js dispatches on the page), the model
// list and an Advanced "Offer this service for" (the stored capabilities list, not a permission).
// A toolbar adds, finds and refreshes; the Add / Edit form is one form card. Below: "Other keys"
// (Civitai, and Access for programs from machine-access.js, loaded on demand) and the
// "Add a custom key" form. A key is typed once and never shown again.
//
// The server does the real work (address checks, the SSRF guard, the Test); this file turns its
// answers into plain sentences. Pure helpers are exported for the tests.

import { w5 as realApi, errorText } from './w5-api.js?v=9';
import { api as coreApi } from './api.js?v=42';
import { t, relTimeLong } from './i18n.js?v=5';
import { el, spriteIcon } from './util.js?v=25';
import { saveBarFor } from './save-bar.js?v=1';
import * as ui from './settings-ui.js?v=2';

// ------------------------------------------------------------------ pure

/** The words for a Test result: [kind, headline, detail], kind = ok | warn | bad | idle. */
export function describeTest(r) {
  if (!r) return ['idle', t('cxn.not_tested'), ''];
  if (r.ok) {
    const bits = [];
    if (typeof r.latency_ms === 'number') bits.push(t('cxn.latency', { ms: r.latency_ms }));
    if (r.product) bits.push(r.version ? `${r.product} ${r.version}` : r.product);
    const n = (r.models && r.models.length) || 0;
    if (r.models_listed === false) return ['ok', t('cxn.ok_no_models'), bits.join(' · ')];
    // Reachable but offering nothing is not a success (3.2): usually a key without
    // access, or the wrong address.
    if (!n) return ['warn', t('cxn.ok_models', { count: 0 }), [t('cxn.check_key_url'), ...bits].join(' · ')];
    return ['ok', t('cxn.ok_models', { count: n }), bits.join(' · ')];
  }
  switch (r.problem) {
    case 'auth': return ['bad', t('cxn.bad_auth'), r.fix || r.message || ''];
    case 'unreachable': return ['bad', t('cxn.bad_unreachable'), r.fix || r.message || ''];
    case 'blocked_target': return ['bad', t('cxn.bad_blocked'), r.message || ''];
    case 'invalid_url': return ['bad', t('cxn.bad_url'), r.message || ''];
    case 'no_model_list': return ['warn', t('cxn.warn_no_list'), r.fix || r.message || ''];
    default: return ['bad', t('cxn.bad_other'), r.message || r.fix || ''];
  }
}

/** "Models: N · updated <time> · from the provider's list" for one card, or the plain-words error.
 *  `entry` is the catalog row (source / checked_at / error) when the server sent one. */
/** One sentence for the header "Refresh available models" result. Only an entry with no error that was
 *  not served from the cooldown counts as refreshed; a result where nothing was refreshed never says so. */
export function refreshAllSummary(r) {
  const conns = Object.values((r && r.connections) || {}).filter(Boolean);
  const imgs = Object.values((r && r.image) || {}).filter(Boolean);
  const ok = (e) => !e.error && !e.cached;
  const n = conns.filter(ok).length;
  if (n) return { key: 'cxn.refreshed_all', vars: { count: n }, error: false };
  const bad = conns.find((e) => e.error && !e.cached);
  if (bad) return { key: 'cxn.models_error', vars: { error: String(bad.error) }, error: true };
  const ni = imgs.filter(ok).length;
  if (!conns.length && ni) return { key: 'integrations.img_models_done', vars: { count: ni }, error: false };
  if (conns.some((e) => e.cached) || imgs.some((e) => e.cached)) return { key: 'cxn.refresh_cached', vars: {}, error: false };
  return { key: 'cxn.refresh_nothing', vars: {}, error: false };
}

export function modelsLine(c, entry, fmt = (iso) => new Date(iso).toLocaleString()) {
  const n = (c && c.models && c.models.length) || 0;
  const e = entry || {};
  const when = e.checked_at || (c && c.models_checked_at) || '';
  let head;
  if (!when) head = t('cxn.models_never', { count: n });
  else {
    let shown = when;
    try { const s = fmt(when); if (s && s !== 'Invalid Date') shown = s; } catch { /* keep the raw stamp */ }
    head = t(e.source === 'documented' ? 'cxn.models_docs' : 'cxn.models_list', { count: n, when: shown });
  }
  const line = e.error ? `${head} · ${t('cxn.models_error', { error: e.error })}` : head;
  // The names themselves, so the list is readable without opening the form: the
  // first eight, then an ellipsis when there are more.
  const ids = (c && c.models) || [];
  if (!ids.length) return line;
  return `${line} · ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ' …' : ''}`;
}

/** The stored last_test of a connection, in the same shape. The stored test keeps no model
 *  list (the connection carries it), so the connection's own list is used. */
export const describeStored = (c) => describeTest(c.last_test && Object.keys(c.last_test).length
  ? { ...c.last_test, models: Array.isArray(c.last_test.models) ? c.last_test.models : (c.models || []) }
  : null);

/** "Used by" as names, at most `max`, then "+N more". `nameOf(id)` maps a character id
 *  (household characters); `personal` is how many personal bots of other profiles use it
 *  (a count: their names are not the Admin's to read). */
export function usedByText(ids, nameOf = (id) => id, max = 5, personal = 0) {
  const list = (ids || []).map((id) => nameOf(id) || id);
  if (!list.length && !(personal > 0)) return t('cxn.unused');
  // The personal-bot count is always said, after the names and outside the "+N more" cut.
  const shown = [...list.slice(0, max), ...(personal > 0 ? [t('cxn.personal_bots', { count: personal })] : [])].join(', ');
  return list.length > max
    ? t('cxn.used_by_more', { names: shown, count: list.length - max })
    : t('cxn.used_by', { names: shown });
}

/** Does the connection's name already say its type? Then the type chip is noise. */
export const nameSaysType = (c) => !!(c && c.type_label && String(c.name || '').toLowerCase().includes(String(c.type_label).toLowerCase()));

/** What a key turns on (Add a custom key), in the household's words. */
export const CAP_CHIPS = ['chat', 'images', 'tools', 'web_search', 'voice', 'other'];
const CHIP_KEYS = {
  chat: 'cxn.chip_chat', images: 'cxn.chip_images', tools: 'cxn.chip_tools',
  web_search: 'cxn.chip_web_search', voice: 'cxn.chip_voice', other: 'cxn.chip_other',
};
export const chipLabel = (id) => (CHIP_KEYS[id] ? t(CHIP_KEYS[id]) : id);

/** The stored `capabilities` list (chat, vision, images, embeddings, tools, agent) as the six
 *  chips. Web search is DeepSeek's alone today (on when its search switch is on); no connection
 *  does voice yet (the voice add-on has its own servers). */
export function capabilityChips(conn, { deepseekSearch = false } = {}) {
  const caps = new Set((conn && conn.capabilities) || []);
  const on = {
    chat: caps.has('chat'),
    images: caps.has('images'),
    tools: caps.has('tools') || caps.has('agent'),
    web_search: !!(conn && conn.type === 'deepseek' && deepseekSearch),
    voice: false,
    other: caps.has('vision') || caps.has('embeddings'),
  };
  return CAP_CHIPS.map((id) => ({ id, on: on[id] }));
}

/** One word for a card's state, from its stored Test: never colour alone (the pill has a word
 *  and an icon too). */
export function statusOf(conn) {
  const [kind] = describeStored(conn || {});
  if (kind === 'ok') return 'connected';
  if (kind === 'idle') return 'unchecked';
  return 'problem';
}
const STATUS = {
  connected: ['ok', 'cxn.status_connected', 'circle-check'],
  unchecked: ['idle', 'cxn.status_unchecked', 'clock'],
  problem: ['warn', 'cxn.status_problem', 'triangle-alert'],
};

/** Job ids of the `GET /api/setup/overview` document, in words (a job's own `label` wins). */
const JOB_KEYS = {
  chat: 'cxn.chip_chat', pictures: 'cxn.job_pictures', images: 'cxn.job_pictures',
  pool_pictures: 'cxn.job_pool', reaction_pictures: 'cxn.job_pool', pool: 'cxn.job_pool',
  web_search: 'cxn.chip_web_search', search: 'cxn.chip_web_search', voice: 'cxn.chip_voice',
  embeddings: 'cxn.job_knowledge', knowledge: 'cxn.job_knowledge', knowledge_search: 'cxn.job_knowledge',
  agents: 'cxn.job_agents', lookups: 'cxn.job_lookups', live_lookups: 'cxn.job_lookups',
};

/** "In use for": the jobs of the overview whose cell for this connection (`conn:<id>`) is
 *  `chosen`, as [{id, label}]. No overview yet: nothing. */
export function inUseJobs(overview, connectionId) {
  const sid = `conn:${connectionId}`;
  return ((overview && overview.jobs) || [])
    .filter((j) => j && j.cells && j.cells[sid] === 'chosen')
    .map((j) => ({ id: j.id, label: j.label || (JOB_KEYS[j.id] ? t(JOB_KEYS[j.id]) : String(j.id).replace(/_/g, ' ')) }));
}

const CIVITAI_DOCS = 'https://civitai.com/user/account';

/** The kinds of key "Add a custom key" offers: every connection type that takes a key (the
 *  OpenAI-compatible type as "Other service", always offered since there can be many), plus
 *  Civitai (the Owner's: the server refuses anybody else) and DeepSeek (its own box: saving a key
 *  there leaves chat and web search as they are, so it is offered only when that box could be
 *  read). A service that already has a key is left out.
 *  `added`: the type ids of the connections already there. */
export function keyTemplates(types, { civitaiSet = false, deepseekSet = false, deepseekReadable = true, added = [], owner = true } = {}) {
  const have = new Set(added);
  const out = [];
  let other = null;
  for (const ty of types || []) {
    if (!ty || ty.key === 'none') continue;
    const enables = capabilityChips({ type: ty.id, capabilities: ty.capabilities }).filter((c) => c.on).map((c) => c.id);
    if (ty.id === 'deepseek') {
      if (!deepseekSet && deepseekReadable) {
        out.push({ id: 'deepseek', label: ty.label, docs: ty.docs || '', needsUrl: false,
          enables: ['chat', 'web_search'], kind: 'deepseek', note: 'cxn.ck_ds_note', lead: 'cxn.ck_can_use' });
      }
      continue;
    }
    if (ty.id === 'openai_compatible') {
      other = { id: ty.id, label: t('cxn.ck_other'), docs: '', needsUrl: true, enables, kind: 'connection' };
      continue;
    }
    if (have.has(ty.id)) continue;
    out.push({ id: ty.id, label: ty.label, docs: /^https:\/\//.test(ty.docs || '') ? ty.docs : '',
      needsUrl: !ty.base_url, enables, kind: 'connection' });
  }
  if (!civitaiSet && owner) {
    out.push({ id: 'civitai', label: 'Civitai', docs: CIVITAI_DOCS, needsUrl: false, enables: ['images'], kind: 'civitai' });
  }
  if (other) out.push(other);
  return out;
}

/** "12 ms · 4 models · checked 5 minutes ago": what the last Test measured, in one line. */
export function metricsLine(c, { when = relTimeLong } = {}) {
  const lt = (c && c.last_test) || {};
  const bits = [];
  if (typeof lt.latency_ms === 'number') bits.push(t('cxn.latency', { ms: lt.latency_ms }));
  const n = (c && c.models && c.models.length) || 0;
  if (n) bits.push(t('cxn.metric_models', { count: n }));
  if (lt.at) { const w = when(lt.at); if (w) bits.push(t('cxn.metric_checked', { when: w })); }
  return bits.join(' · ');
}

/** "Allow everything" is on when the stored list covers all the type offers. */
export function allowsAll(conn, type) {
  const have = new Set((conn && conn.capabilities) || []);
  const offered = (type && type.capabilities) || [];
  return offered.length > 0 && offered.every((x) => have.has(x));
}

/** The values the "Add" form starts with for a type. */
const CAP_KEYS = {
  chat: 'cxn.cap_chat', vision: 'cxn.cap_vision', images: 'cxn.cap_images',
  embeddings: 'cxn.cap_embeddings', tools: 'cxn.cap_tools', agent: 'cxn.cap_agent',
};

export function formDefaults(type) {
  return {
    type: type.id, name: type.label, base_url: type.base_url || '',
    needsKey: type.key !== 'none', keyRequired: type.key === 'required',
    editableUrl: !!type.editable_base_url || !type.base_url,
    keyEnv: type.key_env || '', capabilities: [...(type.capabilities || [])],
  };
}

/** The request body for create / patch from the form fields. A blank key on an EXISTING connection
 *  leaves the stored key alone; clearKey removes it; an env name switches to a variable. */
export function formPayload(f, { editing = false } = {}) {
  const o = {};
  if (!editing) o.type = f.type;
  if (f.name != null) o.name = f.name.trim();
  if (f.base_url != null) o.base_url = f.base_url.trim();
  if (f.api_key && f.api_key.trim()) o.api_key = f.api_key.trim();
  else if (f.api_key_env && f.api_key_env.trim()) o.api_key_env = f.api_key_env.trim();
  else if (editing && f.clearKey) o.clear_key = true;
  if (f.default_model != null) o.default_model = f.default_model.trim();
  if (Array.isArray(f.capabilities)) o.capabilities = f.capabilities;
  return o;
}

// ------------------------------------------------------------------ DOM

/** A button whose accessible name starts with its visible text: "Test: Home server". */
const named = (text, name, kind, onClick) => {
  const b = ui.button({ text, kind, onClick });
  if (name) b.setAttribute('aria-label', `${text}: ${name}`);
  return b;
};

/** A Test result on a result line: ok, a warning (no colour) or a failure. */
function sayTest(line, r) {
  const [kind, head, detail] = describeTest(r);
  line.say(detail ? `${head} · ${detail}` : head, kind === 'ok' ? true : (kind === 'bad' ? false : null));
}

/** The status pill: word + icon, never colour alone. */
function statusPill(c) {
  const [state, key, icon] = STATUS[statusOf(c)];
  const p = ui.pill(state, t(key));
  p.prepend(spriteIcon(icon, 12));
  return p;
}

/** Is the person the main Admin (the Owner)? 4.3 #31: naming a server environment variable as a
 *  connection's key, and moving a keyed connection to another server, are the Owner's alone.
 *  `deps.isProtected` when the shell knows; else GET /api/auth/me; unreadable = not the Owner
 *  (fail closed: the server refuses with env_key_owner_only either way). */
export async function resolveProtected(deps = {}) {
  if (typeof deps.isProtected === 'boolean') return deps.isProtected;
  const me = typeof deps.me === 'function' ? deps.me : coreApi.me;
  try { const r = await me(); return !!(r && r.protected); } catch { return false; }
}

/** The "Only the Owner can ..." line, with its lock icon. */
const ownerNote = (key) => el('p', { class: 'ui-setting__desc cxn-owner-only' }, [spriteIcon('lock', 12), ` ${t(key)}`]);

/** A JSON call for the routes w5-api.js does not wrap (the DeepSeek box), shaped like its errors. */
async function fetchJson(url, { method = 'GET', body } = {}) {
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  let b = null;
  try { b = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    let detail = (b && (b.detail || b.error)) || r.statusText;
    if (detail && typeof detail === 'object') detail = detail.message || JSON.stringify(detail);
    const e = new Error(String(detail || r.status));
    e.status = r.status;
    throw e;
  }
  return b;
}

/** A form card's last part: the error, the buttons, the result line. */
const formFoot = (...kids) => el('div', { class: 'cxn-form-foot' }, kids);
const errLine = () => el('p', { class: 'ui-error', role: 'alert', hidden: '' });
const showErr = (e, text) => { e.textContent = text; e.hidden = !text; };

/**
 * Mount into `pane`. deps: { api?, toast, confirm(msg, opts), openTab(tab), onChanged(),
 * botName(id) -> the character's display name for "Used by", isProtected?,
 * pane? (the whole AI & Connections page: holds #cxn-custom-key-host, gets the cxn-no-civitai
 * class, and carries the `cxn:overview` event the "In use for" lines read),
 * mountSchema?(host) (fills the .schema-host slots of a block built here),
 * machineApi? (apiTokenInfo / rotateApiToken / setMachineAccess; defaults to api.js unless a
 * test api was injected) }
 * After every change to the list (add, edit, delete, what a service is offered for, adopt, a custom
 * key) `cxn:changed` is dispatched on `pane`: the overview listens.
 */
export async function mountConnections(pane, deps = {}) {
  const api = deps.api || realApi;
  const owner = await resolveProtected(deps);
  const toast = deps.toast || (() => {});
  const ask = deps.confirm || (async () => true);
  pane.textContent = '';
  const state = { types: [], list: [], catalog: {}, overview: null,
    civitaiSet: null, deepseekSet: false, deepseekState: null };
  // The page around this list (P1 passes it): the custom-key box and the pane-wide class live there.
  const page = deps.pane || null;
  const changed = (detail = { kind: 'list' }) => {
    if (deps.onChanged) deps.onChanged();
    const win = page && page.ownerDocument && page.ownerDocument.defaultView;
    const CE = (win && win.CustomEvent) || globalThis.CustomEvent;
    if (page && typeof page.dispatchEvent === 'function' && CE) page.dispatchEvent(new CE('cxn:changed', { detail }));
  };
  // "In use for" comes from the overview the What is set up matrix loads (one truth for both).
  if (page && typeof page.addEventListener === 'function') {
    if (page._cxnOverview) page.removeEventListener('cxn:overview', page._cxnOverview);
    page._cxnOverview = (e) => { state.overview = e.detail || null; paintInUse(); };
    page.addEventListener('cxn:overview', page._cxnOverview);
  }

  // ---- Toolbar -------------------------------------------------------------------------
  const lan = ui.check({ id: 'cxn-lan', label: t('cxn.lan') });
  const refreshNote = ui.result();
  refreshNote.classList.add('cxn-refresh-note');
  const addBtn = ui.button({ text: t('cxn.add'), kind: 'primary', onClick: () => openForm(null) });
  const findBtn = ui.button({ text: t('cxn.find'), onClick: () => find() });
  const refreshAllBtn = ui.button({ id: 'cxn-refresh-all', text: t('cxn.refresh_all'), onClick: () => refreshAll() });
  refreshAllBtn.title = t('cxn.refresh_all_title');
  const adoptBtn = ui.button({ text: t('cxn.adopt'), onClick: () => adopt() });
  adoptBtn.title = t('cxn.adopt_title');
  const bar = ui.actions(addBtn, findBtn, refreshAllBtn, adoptBtn, refreshNote);
  bar.classList.add('cxn-bar');
  const foundNote = el('p', { class: 'dev-group-hint cxn-found-note', role: 'status', 'aria-live': 'polite' });
  const found = el('div', { class: 'dev-group-body cxn-found-list' });
  const formHost = el('div', { class: 'cxn-formhost' });
  const listHost = el('div', { class: 'dev-group-body cxn-list' });
  // "Other keys": a stable host after the list; load() repaints the list, never this.
  const otherHost = el('div', { class: 'cxn-other-host' });
  pane.append(ui.section({ id: 'cxn-services', title: t('cxn.title'), hint: t('cxn.hint') },
    bar, el('div', { class: 'cxn-lan' }, [lan]), foundNote, found, formHost, listHost), otherHost);

  // Reads the page needs beyond the list. With an injected api (tests, older shells) only what it
  // offers is called; the real one reads the settings values and the DeepSeek box.
  const readSettings = typeof api.settings === 'function' ? () => api.settings() : null;
  const dsGet = typeof api.deepseek === 'function' ? () => api.deepseek()
    : (deps.api ? null : () => fetchJson('/api/deepseek'));
  const dsPut = typeof api.putDeepseek === 'function' ? (b) => api.putDeepseek(b)
    : (deps.api ? null : (b) => fetchJson('/api/deepseek', { method: 'PUT', body: b }));

  async function loadKeys() {
    if (readSettings) {
      try {
        const v = await readSettings();
        const row = ((v && v.values) || {})['connections.image_civitai_key'];
        state.civitaiSet = row ? !!row.set : null;
      } catch { state.civitaiSet = null; }
    }
    if (dsGet) {
      try {
        const d = await dsGet();
        state.deepseekState = d && typeof d === 'object' ? d : null;
        state.deepseekSet = !!(d && d.has_key);
      } catch { state.deepseekState = null; /* keep what the list says */ }
    }
    // Civitai's who-may-make-pictures rows mean nothing until there is a Civitai key.
    if (page && page.classList) page.classList.toggle('cxn-no-civitai', state.civitaiSet === false);
  }

  async function load() {
    try {
      const d = await api.connections();
      state.types = d.types;
      state.list = d.connections;
    } catch (e) {
      listHost.textContent = errorText(e);
      return;
    }
    // One call for every card's source / checked-at / error; a miss just leaves the plain line.
    const catalog = typeof api.modelsCatalog === 'function'
      ? api.modelsCatalog().then((m) => (m && m.connections) || {}, () => ({}))
      : Promise.resolve(state.catalog);
    const [cat] = await Promise.all([catalog, loadKeys()]);
    state.catalog = cat || {};
    if (!dsGet && state.list.some((c) => c.type === 'deepseek' && c.credential && c.credential.has_key)) state.deepseekSet = true;
    paintList();
    paintCustomKey();
  }

  function paintList() {
    listHost.textContent = '';
    if (!state.list.length) {
      listHost.append(ui.empty({ text: t('cxn.empty'), action: ui.button({ text: t('cxn.find'), onClick: () => find() }) }));
      return;
    }
    for (const c of state.list) listHost.append(item(c));
  }

  /** Fill every card's "In use for" line from the last overview. */
  function paintInUse() {
    for (const node of listHost.querySelectorAll('.cxn-card')) {
      const line = node.querySelector('.cxn-inuse');
      if (line) fillInUse(line, node.dataset.connection);
    }
  }
  function fillInUse(line, id) {
    const jobs = inUseJobs(state.overview, id);
    line.replaceChildren(...(jobs.length ? [el('span', { text: t('cxn.in_use_for') }), ...jobs.map((j) => ui.pill(null, j.label))] : []));
    line.hidden = !jobs.length;
  }

  /** One service in the list card. */
  function item(c) {
    const st = statusOf(c);
    const [, head, detail] = describeStored(c);
    const res = ui.result();
    const modelsEl = el('p', { class: 'dev-row-hint cxn-models-line', text: modelsLine(c, state.catalog[c.id]) });
    const test = named(t('cxn.test'), c.name, null, async () => {
      test.disabled = true;
      res.say(t('cxn.testing'));
      try {
        const r = await api.testConnection(c.id);
        sayTest(res, r);
        Object.assign(c, r.connection || {});
        deps.onChanged && deps.onChanged();
      } catch (e) { sayTest(res, { ok: false, message: errorText(e) }); }
      finally { test.disabled = false; }
    });
    const refresh = named(t('cxn.refresh_one'), null, null, async () => {
      refresh.disabled = true;
      refresh.textContent = t('cxn.refreshing');
      try {
        const r = await api.refreshModels(c.id);
        Object.assign(c, r.connection || {});
        state.catalog[c.id] = r.catalog || {};
        modelsEl.textContent = modelsLine(c, state.catalog[c.id])
          + (state.catalog[c.id].cached ? ` · ${t('cxn.refresh_cached')}` : '');
        deps.onChanged && deps.onChanged();
      } catch (e) { modelsEl.textContent = t('cxn.models_error', { error: errorText(e) }); }
      finally { refresh.disabled = false; refresh.textContent = t('cxn.refresh_one'); }
    });
    refresh.setAttribute('aria-label', t('cxn.refresh_one_aria', { name: c.name }));
    const edit = named(t('cxn.edit'), c.name, null, () => openForm(c));
    const del = named(t('cxn.delete'), c.name, 'danger', async () => {
      if (!await ask(t('cxn.delete_confirm', { name: c.name }), { okText: t('cxn.delete'), danger: true })) return;
      try { await api.deleteConnection(c.id); toast(t('cxn.deleted')); changed({ kind: 'delete', id: c.id }); load(); }
      catch (e) { toast(errorText(e), true); }
    });
    const cred = c.credential || {};
    const key = cred.has_key ? t('cxn.key_saved') : (cred.kind === 'env' ? t('cxn.key_env', { name: cred.env }) : t('cxn.no_key'));
    const metrics = metricsLine(c);
    const inUse = el('p', { class: 'dev-row-hint cxn-inuse', hidden: '' });
    fillInUse(inUse, c.id);
    const hint = (text, cls = '') => el('p', { class: `dev-row-hint ${cls}`.trim(), text });
    return el('div', { class: 'dev-row dev-row-block cxn-card', dataset: { connection: c.id } }, [
      el('div', { class: 'cxn-card-head' }, [
        el('h4', { class: 'set-card-title', text: c.name }),
        nameSaysType(c) ? null : ui.pill(null, c.type_label),
        statusPill(c),
      ]),
      hint(c.base_url, 'cxn-url'),
      // Why it needs attention; "Connected" and "Not checked yet" say it all on the pill.
      st === 'problem' ? hint(detail ? `${head} · ${detail}` : head, 'cxn-status') : null,
      metrics ? hint(metrics, 'cxn-metrics') : null,
      inUse,
      hint(`${key} · ${usedByText(c.in_use_by, deps.botName, 5, Number(c.in_use_personal || 0))}`),
      modelsEl,
      ui.actions(test, refresh, edit, del),
      res,
      offerFor(c),
    ]);
  }

  /** Advanced, per card: what this service is offered for. "Allow everything" (on when the
   *  stored list covers all the type offers) hides the single ticks; unticking it shows them.
   *  Each tick saves at once. This is the existing `capabilities` field, not a permission: who
   *  may use a service is decided in People and per bot. */
  function offerFor(c) {
    const type = state.types.find((x) => x.id === c.type) || { capabilities: [] };
    const offered = [...new Set([...(type.capabilities || []), ...(c.capabilities || [])])]
      .filter((x) => CAP_KEYS[x]);
    const uid = `cxn-allow-${String(c.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const err = errLine();
    const save = async (caps, undo, focusId) => {
      showErr(err, '');
      try {
        const r = await api.patchConnection(c.id, { capabilities: caps });
        c.capabilities = (r && Array.isArray(r.capabilities)) ? r.capabilities : caps;
        toast(t('cxn.saved'));
        changed({ kind: 'capabilities', id: c.id });
        // Redraw this card only, with Advanced still open and focus kept.
        const node = det.closest('.cxn-card');
        if (node) {
          const next = item(c);
          const d = next.querySelector('details.set-more');
          if (d) d.open = true;
          node.replaceWith(next);
          const f = focusId && next.querySelector(`[id="${focusId}"]`);
          if (f) f.focus();
        }
      } catch (e) { undo(); showErr(err, errorText(e)); }
    };
    const ticks = offered.map((cap) => ui.check({ id: `${uid}-${cap}`, value: cap, label: t(CAP_KEYS[cap]),
      checked: (c.capabilities || []).includes(cap),
      onChange: (on, cb) => {
        const caps = ticks.filter((x) => x.input.checked).map((x) => x.input.value);
        // An empty list would drop the service from every bot picker without a word: keep the tick.
        if (!caps.length) { cb.checked = true; showErr(err, t('cxn.allow_keep_one')); return; }
        save(caps, () => { cb.checked = !on; }, cb.id);
      } }));
    const some = el('div', { class: 'cxn-allow-some' }, [
      el('p', { class: 'dev-row-hint', text: t('cxn.allow_some') }),
      ui.checks(ticks, { inline: true, legend: t('cxn.allow_some') }),
    ]);
    const all = ui.check({ id: `${uid}-all`, label: t('cxn.allow_all'), checked: allowsAll(c, type),
      onChange: (on) => {
        some.hidden = on;
        if (!on) return;   // unticking only reveals the single ticks
        const caps = [...new Set([...(c.capabilities || []), ...(type.capabilities || [])])];
        ticks.forEach((x) => { x.input.checked = caps.includes(x.input.value); });
        save(caps, () => { all.input.checked = false; some.hidden = false; }, all.input.id);
      } });
    some.hidden = all.input.checked;
    const det = ui.more({ kind: 'more', title: t('cxn.card_adv') },
      all, some, el('p', { class: 'dev-row-hint', text: t('cxn.allow_models_note') }), err);
    return det;
  }

  // ---- Add / Edit: one form card ----------------------------------------------------------
  function closeForm() { formHost.textContent = ''; }

  function openForm(existing, preset) {
    closeForm();
    const editing = !!existing;
    const input = (attrs) => el('input', { class: 'ui-input', autocomplete: 'off', spellcheck: 'false', ...attrs });
    const typeSel = el('select', { class: 'ui-select', id: 'cxn-f-type' },
      state.types.map((x) => el('option', { value: x.id, text: x.label })));
    const name = input({ type: 'text', id: 'cxn-f-name', maxlength: '80', spellcheck: null });
    const url = input({ type: 'url', id: 'cxn-f-url', placeholder: 'http://127.0.0.1:1234/v1' });
    const key = input({ type: 'password', id: 'cxn-f-key', autocomplete: 'new-password', spellcheck: null });
    const env = input({ type: 'text', id: 'cxn-f-env', placeholder: 'OPENAI_API_KEY' });
    const model = input({ type: 'text', id: 'cxn-f-model', list: 'cxn-models' });
    const modelList = el('datalist', { id: 'cxn-models' });
    const clear = ui.check({ id: 'cxn-clear', label: t('cxn.clear_key') });
    const caps = el('div');
    const result = ui.result();
    const picks = el('div', { class: 'cxn-models', hidden: '' });
    const keyRow = ui.row({ label: t('cxn.key'), hint: ' ', control: key });
    const keyHint = keyRow.querySelector('.ui-setting__desc');
    const envMore = ui.more({ kind: 'more', title: t('cxn.key_env_title') },
      ui.row({ label: t('cxn.key_env_label'), hint: t('cxn.key_env_hint'), control: env }));
    envMore.classList.add('cxn-adv');
    if (!owner) {
      // A second Admin may keep the variable a connection already names, never name a new one.
      env.disabled = true;
      env.title = t('cxn.owner_only_env');
      envMore.body.append(ownerNote('cxn.owner_only_env'));
    }
    const envRow = envMore;
    const urlNote = ownerNote('cxn.owner_only_move');
    urlNote.hidden = true;
    const urlRow = ui.row({ label: t('cxn.address'), hint: t('cxn.address_hint'), control: url });
    urlRow.querySelector('.ui-setting__text').append(urlNote);
    const clearRow = el('div', { class: 'ui-setting', hidden: '' }, [clear]);
    const err = errLine();

    const paintCaps = (selected) => {
      caps.replaceChildren(ui.checks(['chat', 'vision', 'images', 'embeddings', 'tools', 'agent'].map((cap) => (
        { id: `cxn-cap-${cap}`, value: cap, label: t(CAP_KEYS[cap]), checked: selected.includes(cap) })),
      { inline: true, legend: t('cxn.capabilities') }));
    };
    const selectedCaps = () => [...caps.querySelectorAll('input:checked')].map((i) => i.value);
    const typeOf = () => state.types.find((x) => x.id === typeSel.value) || state.types[0];

    function applyType(resetFields) {
      const d = formDefaults(typeOf());
      if (resetFields) { name.value = d.name; url.value = d.base_url; env.value = owner ? d.keyEnv : ''; paintCaps(d.capabilities); }
      keyRow.hidden = !d.needsKey;
      envRow.hidden = !d.needsKey;
      key.required = d.keyRequired && !editing;
      keyHint.textContent = d.keyRequired ? t('cxn.key_required_hint') : t('cxn.key_optional_hint');
      url.placeholder = d.base_url || 'http://host:port/v1';
    }

    if (editing) {
      typeSel.value = existing.type; typeSel.disabled = true;
      name.value = existing.name; url.value = existing.base_url; model.value = existing.default_model || '';
      env.value = existing.credential.env || '';
      paintCaps(existing.capabilities || []);
      applyType(false);
      key.placeholder = existing.credential.has_key ? t('cxn.key_saved_placeholder') : '';
      clearRow.hidden = !existing.credential.has_key;
      // Moving a connection that holds a key (stored or a variable) sends that key to the new
      // server: the Owner's call, unless a new key is typed or the key removed at the same time.
      urlNote.hidden = owner || !(existing.credential.has_key || existing.credential.kind === 'env');
      (existing.models || []).forEach((m) => modelList.append(el('option', { value: m, text: m })));
    } else {
      typeSel.value = (preset && preset.type) || state.types[0].id;
      applyType(true);
      if (preset) { url.value = preset.base_url; if (preset.label) name.value = preset.label; }
    }
    typeSel.addEventListener('change', () => applyType(true));

    const gather = () => ({
      type: typeSel.value, name: name.value, base_url: url.value, api_key: key.value, api_key_env: env.value,
      default_model: model.value, capabilities: selectedCaps(), clearKey: clear.input.checked,
    });
    const testBtn = ui.button({ text: t('cxn.test'), onClick: async () => {
      testBtn.disabled = true;
      picks.hidden = true;
      result.say(t('cxn.testing'));
      try {
        const g = gather();
        const r = await api.testConnectionForm({ type: g.type, base_url: g.base_url, api_key: g.api_key,
          ...(editing ? { use_connection: existing.id } : {}) });
        sayTest(result, r);
        if (r.models) {
          modelList.replaceChildren(...r.models.map((m) => el('option', { value: m, text: m })));
          if (r.ok && r.models.length) {
            picks.replaceChildren(el('p', { class: 'dev-row-hint', text: t('cxn.pick_model') }),
              ...r.models.slice(0, 12).map((m) => ui.button({ text: m, onClick: () => { model.value = m; } })));
            picks.hidden = false;
          }
        }
      } catch (e) { sayTest(result, { ok: false, message: errorText(e) }); }
      finally { testBtn.disabled = false; }
    } });
    const store = async () => {
      showErr(err, '');
      try {
        const g = gather();
        if (editing) await api.patchConnection(existing.id, formPayload(g, { editing: true }));
        else await api.createConnection(formPayload(g));
        toast(t('cxn.saved'));
        closeForm();
        changed({ kind: editing ? 'edit' : 'add', id: editing ? existing.id : '' });
        await load();
      } catch (e) {
        throw new Error(errorText(e));
      }
    };
    const cancel = ui.button({ text: t('common.cancel'), onClick: closeForm });

    formHost.append(el('div', { class: 'cxn-form' }, [
      el('h4', { class: 'set-card-title', text: editing ? t('cxn.edit_title', { name: existing.name }) : t('cxn.add_title') }),
      ui.card(
        ui.row({ label: t('cxn.type'), control: typeSel }),
        ui.row({ label: t('cxn.name'), control: name }),
        urlRow, keyRow, envRow, clearRow,
        ui.row({ label: t('cxn.default_model'), hint: t('cxn.default_model_hint'), control: [model, modelList] }),
        el('div', { class: 'ui-setting cxn-caps-row' }, [el('p', { class: 'ui-setting__label', text: t('cxn.capabilities') }), caps]),
        formFoot(err, ui.actions(testBtn, cancel), result, picks),
      ),
    ]));
    // A new one is filled in and not yet added: the bar is there at once.
    saveBarFor(formHost.lastElementChild, { onSave: store, onDiscard: () => openForm(existing, preset), unsaved: !existing });
    name.focus();
  }

  async function find() {
    findBtn.disabled = true;
    found.textContent = '';
    foundNote.textContent = t('cxn.searching');
    try {
      const d = await api.discoverConnections({ lan: lan.input.checked });
      foundNote.textContent = d.found.length ? t('cxn.found_title', { count: d.found.length }) : t('cxn.found_none');
      for (const f of d.found) {
        const use = f.already_added
          ? ui.button({ text: t('cxn.already_added'), disabled: true })
          : named(t('cxn.use_this'), f.product, null, () => openForm(null, { type: f.type, base_url: f.base_url, label: f.product }));
        found.append(el('div', { class: 'dev-row' }, [
          el('span', { class: 'dev-row-text' }, [el('strong', { text: f.product }), el('span', { class: 'dev-row-hint',
            text: `${f.base_url}${f.version ? ` · ${f.version}` : ''}${f.models && f.models.length ? ` · ${t('cxn.metric_models', { count: f.models.length })}` : ''}` })]),
          use,
        ]));
      }
    } catch (e) { foundNote.textContent = errorText(e); }
    finally { findBtn.disabled = false; }
  }

  async function refreshAll() {
    refreshAllBtn.disabled = true;
    refreshAllBtn.textContent = t('cxn.refreshing');
    refreshNote.clear();
    try {
      const r = await api.refreshAllModels();
      const sum = refreshAllSummary(r);
      refreshNote.say(t(sum.key, sum.vars), !sum.error);
      deps.onChanged && deps.onChanged();
      await load();
    } catch (e) { refreshNote.say(errorText(e), false); }
    finally { refreshAllBtn.disabled = false; refreshAllBtn.textContent = t('cxn.refresh_all'); }
  }

  async function adopt() {
    try {
      const r = await api.adoptConnections();
      refreshNote.say(r.linked ? t('cxn.adopted', { count: r.linked }) : t('cxn.adopted_none'), true);
      // Nothing left to move: the button has done its job for this visit.
      adoptBtn.hidden = !r.linked;
      changed({ kind: 'adopt' });
      load();
    } catch (e) { refreshNote.say(errorText(e), false); }
  }

  // ---- Other keys: Civitai and Access for programs ----------------------------------
  async function buildOther() {
    const keysGroup = ui.section({ id: 'cxn-other', anchor: 'keys', title: t('cxn.other_title') },
      el('h4', { class: 'set-card-title', text: 'Civitai' }),
      el('p', { class: 'dev-group-hint', text: t('cxn.civitai_what') }),
      el('div', { class: 'schema-host', dataset: { schema: 'connections#keys' } }));
    const parts = [keysGroup];
    const machineApi = deps.machineApi || (deps.api ? null : coreApi);
    if (machineApi && typeof machineApi.apiTokenInfo === 'function') {
      try {
        const mod = await import('./machine-access.js?v=6');
        const g = await mod.machineAccessGroup({ api: machineApi, toast, confirm: ask, isProtected: owner });
        if (g) parts.push(g);
      } catch { /* the card is optional; People's audit still shows key changes */ }
    }
    otherHost.replaceChildren(...parts);
    if (typeof deps.mountSchema === 'function') {
      try { deps.mountSchema(otherHost); } catch { /* the shell fills the slots on its own pass too */ }
    }
  }

  // ---- Add a custom key: one form card ------------------------------------------------------
  const ckHost = page && typeof page.querySelector === 'function' ? page.querySelector('#cxn-custom-key-host') : null;
  function paintCustomKey() {
    if (!ckHost) return;
    const tpls = keyTemplates(state.types, {
      civitaiSet: state.civitaiSet === true, deepseekSet: state.deepseekSet,
      deepseekReadable: !!(dsGet && dsPut && state.deepseekState),
      added: state.list.map((c) => c.type), owner,
    });
    if (!tpls.length) { ckHost.replaceChildren(ui.empty({ text: t('cxn.ck_none') })); return; }
    const sel = el('select', { class: 'ui-select', id: 'cxn-ck-kind' },
      tpls.map((x) => el('option', { value: x.id, text: x.label })));
    const chips = el('span', { class: 'cxn-ck-chips' });
    const lead = el('span');
    const enables = el('p', { class: 'ui-setting__desc cxn-ck-enables' }, [lead, chips]);
    const kindNote = el('p', { class: 'ui-setting__desc cxn-ck-note', hidden: '' });
    const kindRow = ui.row({ label: t('cxn.ck_template'), control: sel });
    kindRow.querySelector('.ui-setting__text').append(enables, kindNote);
    const key = el('input', { type: 'password', class: 'ui-input', id: 'cxn-ck-key', autocomplete: 'new-password', spellcheck: 'false' });
    const url = el('input', { type: 'url', class: 'ui-input', id: 'cxn-ck-url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://host/v1' });
    const urlRow = ui.row({ label: t('cxn.ck_address'), control: url });
    const docs = el('a', { class: 'set-link cxn-ck-docs', target: '_blank', rel: 'noopener noreferrer', text: t('llm.docs_link') });
    const keyRow = ui.row({ label: t('cxn.ck_paste'), control: key });
    keyRow.querySelector('.ui-setting__text').append(docs);
    const msg = ui.result();
    msg.classList.add('cxn-ck-msg');
    const err = errLine();
    const pick = () => tpls.find((x) => x.id === sel.value) || tpls[0];
    const paint = () => {
      const x = pick();
      chips.replaceChildren(...x.enables.map((id) => ui.pill(null, chipLabel(id))));
      urlRow.hidden = !x.needsUrl;
      // DeepSeek's key switches nothing on: its chips say what the key can be used for.
      lead.textContent = `${t(x.lead || 'cxn.ck_enables')} `;
      kindNote.hidden = !x.note;
      kindNote.textContent = x.note ? t(x.note) : '';
      docs.hidden = !x.docs;
      if (x.docs) docs.href = x.docs; else docs.removeAttribute('href');
    };
    sel.addEventListener('change', () => { showErr(err, ''); msg.clear(); paint(); });
    const save = ui.button({ text: t('cxn.ck_save'), kind: 'primary', onClick: async () => {
      const x = pick();
      const k = key.value.trim();
      showErr(err, ''); msg.clear();
      if (!k) { showErr(err, t('cxn.key_required_hint')); key.focus(); return; }
      if (x.needsUrl && !url.value.trim()) { showErr(err, t('cxn.bad_url')); url.focus(); return; }
      save.disabled = true;
      try {
        if (x.kind === 'civitai') {
          await api.patchSettings({ 'connections.image_civitai_key': k });
        } else if (x.kind === 'deepseek') {
          if (!dsPut || !dsGet) throw new Error(t('cxn.bad_other'));
          // Store the key and change nothing else: read what chat and web search use now and
          // send it back as it is (What is set up is where DeepSeek is chosen for a job).
          const cur = await dsGet();
          if (!cur || typeof cur !== 'object') throw new Error(t('cxn.bad_other'));
          await dsPut({ api_key: k, chat: !!cur.chat, search: !!cur.search });
        } else {
          const ty = state.types.find((y) => y.id === x.id) || {};
          const d = formDefaults(ty);
          await api.createConnection(formPayload({
            type: d.type, name: d.name, base_url: x.needsUrl ? url.value : d.base_url, api_key: k,
            capabilities: d.capabilities,
          }));
        }
        // The key is never drawn again: the box is emptied and the list says "key saved".
        key.value = ''; url.value = '';
        const done = t('cxn.ck_saved', { name: x.label });
        toast(done);
        await load();
        const m = ckHost.querySelector('.cxn-ck-msg');
        if (m && m.say) m.say(done, true);
        changed({ kind: x.kind, id: x.id });
      } catch (e) {
        showErr(err, errorText(e));
      } finally { save.disabled = false; }
    } });
    ckHost.replaceChildren(ui.card(kindRow, keyRow, urlRow, formFoot(err, ui.actions(save), msg)));
    paint();
  }

  await Promise.all([load(), buildOther()]);
  return { reload: load, openForm, count: () => state.list.length };
}
