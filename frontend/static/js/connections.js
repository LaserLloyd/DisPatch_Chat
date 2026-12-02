// Settings -> AI & Connections: the servers DisPatch talks to.
//
// One card per connection (name, type, address, the result of its last Test, the characters that use
// it) with Test / Edit / Delete, an "Add a connection" form (pick a type, address, key, Test before you
// save) and "Find servers", which looks for StudioForge, LM Studio, Ollama and OpenAI-compatible
// servers on this computer (and, if you ask, the home network). A key is typed once and never shown
// again; an existing connection shows "key saved" and lets you replace or remove it.
//
// Each card also shows a status pill, capability chips, a metrics line and an Advanced "Offer this
// service for" (the stored capabilities list, not a permission). Below the list: "Other keys" (Civitai,
// and Access for programs from machine-access.js, loaded on demand) and the "Add a custom key" box.
//
// The server does the real work (address checks, the SSRF guard, the Test); this file only turns its
// answers into plain sentences and decides what to offer. Pure helpers are exported for the tests.

import { w5 as realApi, errorText } from './w5-api.js?v=5';
import { api as coreApi } from './api.js?v=38';
import { t, relTimeLong } from './i18n.js?v=5';
import { el, spriteIcon } from './util.js?v=24';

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

/** The chips a card shows: what this service is set up to do, in the household's words. */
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
  connected: { key: 'cxn.status_connected', icon: 'circle-check' },
  unchecked: { key: 'cxn.status_unchecked', icon: 'clock' },
  problem: { key: 'cxn.status_problem', icon: 'triangle-alert' },
};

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

function field(label, input, hint) {
  if (!input.id) input.id = `cxn-${Math.random().toString(36).slice(2, 8)}`;
  const kids = [el('label', { for: input.id, text: label }), input];
  if (hint) kids.push(el('span', { class: 'people-field-hint', text: hint }));
  return el('div', { class: 'sec-field people-field' }, kids);
}

function resultBox() {
  return el('div', { class: 'cxn-result', role: 'status', 'aria-live': 'polite', hidden: '' });
}

function paintResult(box, r, onPickModel) {
  const [kind, head, detail] = describeTest(r);
  box.hidden = false;
  box.className = `cxn-result cxn-${kind}`;
  box.textContent = '';
  box.append(el('strong', { text: head }));
  if (detail) box.append(' ', el('span', { text: detail }));
  if (r && r.ok && r.models && r.models.length && onPickModel) {
    const list = el('div', { class: 'cxn-models' }, r.models.slice(0, 12).map((m) => {
      const b = el('button', { type: 'button', class: 'btn-secondary cxn-model', text: m });
      b.addEventListener('click', () => onPickModel(m));
      return b;
    }));
    box.append(el('p', { class: 'muted', text: t('cxn.pick_model') }), list);
  }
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

/** The "Only the Owner can ..." line, with its lock icon and a hover title. */
function ownerNote(key) {
  return el('span', { class: 'people-field-hint cxn-owner-only', title: t(key) }, [spriteIcon('lock', 12), ` ${t(key)}`]);
}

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

/**
 * Mount into `pane`. deps: { api?, toast, confirm(msg, opts), openTab(tab), onChanged(),
 * botName(id) -> the character's display name for "Used by", isProtected?,
 * pane? (the whole AI & Connections page: holds #cxn-custom-key-host and gets the cxn-no-civitai
 * class), mountSchema?(host) (fills the .schema-host slots of a block built here),
 * machineApi? (apiTokenInfo / rotateApiToken / setMachineAccess; defaults to api.js unless a
 * test api was injected) }
 * After every change to the list (add, edit, delete, what a service is offered for, adopt, a custom
 * key) `cxn:changed` is dispatched on `pane`: the routing table listens.
 */
export async function mountConnections(pane, deps = {}) {
  const api = deps.api || realApi;
  const owner = await resolveProtected(deps);
  const toast = deps.toast || (() => {});
  const ask = deps.confirm || (async () => true);
  pane.textContent = '';
  const state = { types: [], list: [], editing: null, mode: null, catalog: {},
    civitaiSet: null, deepseekSet: false, deepseekSearch: false, deepseekState: null };
  // The page around this list (P1 passes it): the custom-key box and the pane-wide class live there.
  const page = deps.pane || null;
  // The list changed: the shell's hook, and `cxn:changed` on the page so the routing table
  // (cxn-overview.js) reads the connections again.
  const changed = (detail = { kind: 'list' }) => {
    if (deps.onChanged) deps.onChanged();
    const win = page && page.ownerDocument && page.ownerDocument.defaultView;
    const CE = (win && win.CustomEvent) || globalThis.CustomEvent;
    if (page && typeof page.dispatchEvent === 'function' && CE) page.dispatchEvent(new CE('cxn:changed', { detail }));
  };
  const top = el('div', { class: 'cxn-top' }, [
    el('h3', { class: 'dev-group-title', text: t('cxn.title') }),
    el('p', { class: 'dev-group-hint', text: t('cxn.hint') }),
  ]);
  const addBtn = el('button', { type: 'button', class: 'btn-primary', text: t('cxn.add') });
  const findBtn = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.find') });
  const lanBox = el('input', { type: 'checkbox', id: 'cxn-lan', class: 'ui-checkbox' });
  const adoptBtn = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.adopt'), title: t('cxn.adopt_title') });
  const refreshAllBtn = el('button', { type: 'button', class: 'btn-secondary', id: 'cxn-refresh-all', text: t('cxn.refresh_all'), title: t('cxn.refresh_all_title') });
  const refreshNote = el('span', { class: 'people-field-hint cxn-refresh-note', role: 'status', 'aria-live': 'polite' });
  const addHint = el('span', { class: 'people-field-hint cxn-add-hint', text: t('cxn.add_hint') });
  const bar = el('div', { class: 'cxn-bar' }, [addBtn, addHint, findBtn, refreshAllBtn, el('label', { class: 'bkp-check', for: 'cxn-lan' }, [lanBox, ' ', t('cxn.lan')]), adoptBtn, refreshNote]);
  const found = el('div', { class: 'cxn-found dev-group-body', hidden: '' });
  const formHost = el('div', { class: 'cxn-formhost' });
  const listHost = el('div', { class: 'cxn-list dev-group-body' });
  // "Other keys": a stable host after the list; load() repaints the list, never this.
  const otherHost = el('div', { class: 'cxn-other-host' });
  pane.append(top, bar, found, formHost, listHost, otherHost);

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
        state.deepseekSet = !!(d && d.has_key); state.deepseekSearch = !!(d && d.search);
      } catch { state.deepseekState = null; /* keep what the list says */ }
    }
    // Civitai's who-may-make-pictures rows mean nothing until there is a Civitai key.
    if (page && page.classList) page.classList.toggle('cxn-no-civitai', state.civitaiSet === false);
  }

  async function load() {
    try {
      const d = await api.connections();
      state.types = d.types;
      state.list = d.connections.map((c) => ({ ...c, is_default: !!d.default && c.id === d.default }));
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
      listHost.append(el('p', { class: 'muted cxn-empty', text: t('cxn.empty') }));
      return;
    }
    for (const c of state.list) listHost.append(card(c));
  }

  function card(c) {
    const [kind, head, detail] = describeStored(c);
    const test = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.test'), 'aria-label': t('cxn.test_aria', { name: c.name }) });
    const edit = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.edit'), 'aria-label': t('cxn.edit_aria', { name: c.name }) });
    const refresh = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.refresh_one'), 'aria-label': t('cxn.refresh_one_aria', { name: c.name }) });
    const modelsEl = el('span', { class: 'dev-row-hint cxn-models-line', text: modelsLine(c, state.catalog[c.id]) });
    refresh.addEventListener('click', async () => {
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
    const del = el('button', { type: 'button', class: 'btn-secondary danger-text', text: t('cxn.delete'), 'aria-label': t('cxn.delete_aria', { name: c.name }) });
    const res = resultBox();
    test.addEventListener('click', async () => {
      test.disabled = true;
      res.hidden = false; res.className = 'cxn-result cxn-idle'; res.textContent = t('cxn.testing');
      try {
        const r = await api.testConnection(c.id);
        paintResult(res, r);
        Object.assign(c, r.connection || {});
        deps.onChanged && deps.onChanged();
      } catch (e) { paintResult(res, { ok: false, message: errorText(e) }); }
      finally { test.disabled = false; }
    });
    edit.addEventListener('click', () => openForm(c));
    del.addEventListener('click', async () => {
      if (!await ask(t('cxn.delete_confirm', { name: c.name }), { okText: t('cxn.delete'), danger: true })) return;
      try { await api.deleteConnection(c.id); toast(t('cxn.deleted')); changed({ kind: 'delete', id: c.id }); load(); }
      catch (e) { toast(errorText(e), true); }
    });
    const users = usedByText(c.in_use_by, deps.botName, 5, Number(c.in_use_personal || 0));
    const st = STATUS[statusOf(c)];
    const pill = el('span', { class: `cxn-pill cxn-pill-${statusOf(c)}` }, [spriteIcon(st.icon, 12), ` ${t(st.key)}`]);
    const chips = el('span', { class: 'cxn-chips', role: 'list', 'aria-label': t('cxn.allow_some') },
      capabilityChips(c, { deepseekSearch: state.deepseekSearch }).filter((x) => x.on)
        .map((x) => el('span', { class: 'cxn-chip', role: 'listitem', text: chipLabel(x.id) })));
    const metrics = metricsLine(c);
    const cred = c.credential || {};
    return el('div', { class: 'dev-row cxn-card', dataset: { connection: c.id } }, [
      el('span', { class: 'dev-row-text' }, [
        el('span', { class: 'cxn-card-head' }, [
          el('strong', { text: c.name }), nameSaysType(c) ? null : el('span', { class: 'ui-badge', text: c.type_label }),
          c.is_default ? el('span', { class: 'ui-badge ui-badge--info', text: t('cxn.default') }) : null,
          pill,
        ]),
        chips.childNodes.length ? chips : null,
        el('span', { class: 'dev-row-hint cxn-url', text: c.base_url }),
        el('span', { class: `dev-row-hint cxn-status cxn-${kind}`, text: detail ? `${head} · ${detail}` : head }),
        metrics ? el('span', { class: 'dev-row-hint cxn-metrics', text: metrics }) : null,
        el('span', { class: 'dev-row-hint', text: `${cred.has_key ? t('cxn.key_saved') : (cred.kind === 'env' ? t('cxn.key_env', { name: cred.env }) : t('cxn.no_key'))} · ${users}` }),
        modelsEl,
        res,
      ]),
      test, refresh, edit, del,
      cardAdvanced(c),
    ]);
  }

  /** Advanced, per card: what this service is offered for. "Allow everything" (on when the
   *  stored list covers all the type offers) hides the single ticks; unticking it shows them.
   *  This is the existing `capabilities` field, not a permission: who may use a service is
   *  decided in People and per bot. */
  function cardAdvanced(c) {
    const type = state.types.find((x) => x.id === c.type) || { capabilities: [] };
    const offered = [...new Set([...(type.capabilities || []), ...(c.capabilities || [])])]
      .filter((x) => CAP_KEYS[x]);
    const uid = `cxn-allow-${String(c.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const all = el('input', { type: 'checkbox', class: 'ui-checkbox', id: `${uid}-all` });
    all.checked = allowsAll(c, type);
    const some = el('fieldset', { class: 'cxn-capfield cxn-allow-some' }, [el('legend', { text: t('cxn.allow_some') })]);
    const ticks = offered.map((cap) => {
      const cb = el('input', { type: 'checkbox', class: 'ui-checkbox', id: `${uid}-${cap}`, value: cap });
      cb.checked = (c.capabilities || []).includes(cap);
      some.append(el('label', { class: 'bkp-check', for: cb.id }, [cb, ' ', t(CAP_KEYS[cap])]));
      return cb;
    });
    some.hidden = all.checked;
    const err = el('p', { class: 'lock-error', role: 'alert', hidden: '' });
    const save = async (caps, undo, focusId) => {
      err.hidden = true;
      try {
        const r = await api.patchConnection(c.id, { capabilities: caps });
        c.capabilities = (r && Array.isArray(r.capabilities)) ? r.capabilities : caps;
        toast(t('cxn.saved'));
        changed({ kind: 'capabilities', id: c.id });
        // Redraw this card only (its chips change), with Advanced still open and focus kept.
        const node = det.closest('.cxn-card');
        if (node) {
          const next = card(c);
          const d = next.querySelector('.cxn-card-adv');
          if (d) d.open = true;
          node.replaceWith(next);
          const f = focusId && next.querySelector(`[id="${focusId}"]`);
          if (f) f.focus();
        }
      } catch (e) { undo(); err.textContent = errorText(e); err.hidden = false; }
    };
    all.addEventListener('change', () => {
      some.hidden = all.checked;
      if (!all.checked) return;   // unticking only reveals the single ticks
      const before = [...(c.capabilities || [])];
      const caps = [...new Set([...before, ...(type.capabilities || [])])];
      ticks.forEach((cb) => { cb.checked = caps.includes(cb.value); });
      save(caps, () => { all.checked = false; some.hidden = false; }, all.id);
    });
    for (const cb of ticks) {
      cb.addEventListener('change', () => {
        const caps = ticks.filter((x) => x.checked).map((x) => x.value);
        // An empty list would drop the service from every bot picker without a word: keep the tick.
        if (!caps.length) {
          cb.checked = true;
          err.textContent = t('cxn.allow_keep_one'); err.hidden = false;
          return;
        }
        save(caps, () => { cb.checked = !cb.checked; }, cb.id);
      });
    }
    const det = el('details', { class: 'cxn-card-adv' }, [
      el('summary', { text: t('cxn.card_adv') }),
      el('label', { class: 'bkp-check', for: all.id }, [all, ' ', t('cxn.allow_all')]),
      some,
      el('p', { class: 'dev-row-hint', text: t('cxn.allow_models_note') }),
      err,
    ]);
    return det;
  }

  function closeForm() { formHost.textContent = ''; state.editing = null; }

  function openForm(existing, preset) {
    closeForm();
    state.editing = existing || null;
    const editing = !!existing;
    const typeSel = el('select', { class: 'ui-select' },
      state.types.map((x) => el('option', { value: x.id, text: x.label })));
    const name = el('input', { type: 'text', class: 'ui-input', maxlength: '80' });
    const url = el('input', { type: 'url', class: 'ui-input', autocomplete: 'off', spellcheck: 'false', placeholder: 'http://127.0.0.1:1234/v1' });
    const key = el('input', { type: 'password', class: 'ui-input', autocomplete: 'new-password' });
    const env = el('input', { type: 'text', class: 'ui-input', autocomplete: 'off', spellcheck: 'false', placeholder: 'OPENAI_API_KEY' });
    const model = el('input', { type: 'text', class: 'ui-input', autocomplete: 'off', spellcheck: 'false', list: 'cxn-models' });
    const modelList = el('datalist', { id: 'cxn-models' });
    const clear = el('input', { type: 'checkbox', class: 'ui-checkbox', id: 'cxn-clear' });
    const caps = el('div', { class: 'cxn-caps', role: 'group', 'aria-label': t('cxn.capabilities') });
    const result = resultBox();
    const keyRow = field(t('cxn.key'), key);
    const keyHint = el('span', { class: 'people-field-hint' });
    keyRow.append(keyHint);
    const envRow = el('details', { class: 'cxn-adv' }, [el('summary', { text: t('cxn.key_env_title') }), field(t('cxn.key_env_label'), env, t('cxn.key_env_hint'))]);
    if (!owner) {
      // A second Admin may keep the variable a connection already names, never name a new one.
      env.disabled = true;
      env.title = t('cxn.owner_only_env');
      envRow.append(ownerNote('cxn.owner_only_env'));
    }
    const urlNote = ownerNote('cxn.owner_only_move');
    urlNote.hidden = true;
    const clearRow = el('label', { class: 'bkp-check', for: 'cxn-clear', hidden: '' }, [clear, ' ', t('cxn.clear_key')]);
    const save = el('button', { type: 'button', class: 'btn-primary', text: editing ? t('cxn.save') : t('cxn.add_save') });
    const testBtn = el('button', { type: 'button', class: 'btn-secondary', text: t('cxn.test') });
    const cancel = el('button', { type: 'button', class: 'btn-secondary', text: t('common.cancel') });
    const err = el('p', { class: 'lock-error', role: 'alert', hidden: '' });

    const paintCaps = (selected, offered) => {
      caps.textContent = '';
      for (const cap of ['chat', 'vision', 'images', 'embeddings', 'tools', 'agent']) {
        const id = `cxn-cap-${cap}`;
        const cb = el('input', { type: 'checkbox', id, class: 'ui-checkbox', value: cap });
        cb.checked = selected.includes(cap);
        caps.append(el('label', { class: 'bkp-check', for: id }, [cb, ' ', t(CAP_KEYS[cap])]));
      }
      void offered;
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
      url.readOnly = false;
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
      default_model: model.value, capabilities: selectedCaps(), clearKey: clear.checked,
    });
    const pickModel = (m) => { model.value = m; };
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      result.hidden = false; result.className = 'cxn-result cxn-idle'; result.textContent = t('cxn.testing');
      try {
        const g = gather();
        const r = await api.testConnectionForm({ type: g.type, base_url: g.base_url, api_key: g.api_key,
          ...(editing ? { use_connection: existing.id } : {}) });
        paintResult(result, r, pickModel);
        if (r.models) { modelList.textContent = ''; r.models.forEach((m) => modelList.append(el('option', { value: m, text: m }))); }
      } catch (e) { paintResult(result, { ok: false, message: errorText(e) }); }
      finally { testBtn.disabled = false; }
    });
    save.addEventListener('click', async () => {
      err.hidden = true;
      save.disabled = true;
      try {
        const g = gather();
        if (editing) await api.patchConnection(existing.id, formPayload(g, { editing: true }));
        else await api.createConnection(formPayload(g));
        toast(t('cxn.saved'));
        closeForm();
        changed({ kind: editing ? 'edit' : 'add', id: editing ? existing.id : '' });
        await load();
      } catch (e) {
        err.textContent = errorText(e); err.hidden = false;
      } finally { save.disabled = false; }
    });
    cancel.addEventListener('click', closeForm);

    formHost.append(el('div', { class: 'cxn-form dev-group' }, [
      el('h3', { class: 'dev-group-title', text: editing ? t('cxn.edit_title', { name: existing.name }) : t('cxn.add_title') }),
      field(t('cxn.type'), typeSel), field(t('cxn.name'), name), field(t('cxn.address'), url, t('cxn.address_hint')), urlNote,
      keyRow, envRow, clearRow,
      field(t('cxn.default_model'), model, t('cxn.default_model_hint')), modelList,
      el('fieldset', { class: 'cxn-capfield' }, [el('legend', { text: t('cxn.capabilities') }), caps]),
      err, result,
      el('div', { class: 'cxn-actions' }, [testBtn, save, cancel]),
    ]));
    name.focus();
  }

  addBtn.addEventListener('click', () => openForm(null));
  findBtn.addEventListener('click', async () => {
    findBtn.disabled = true;
    found.hidden = false; found.textContent = t('cxn.searching');
    try {
      const d = await api.discoverConnections({ lan: lanBox.checked });
      found.textContent = '';
      if (!d.found.length) { found.append(el('p', { class: 'muted', text: t('cxn.found_none') })); return; }
      found.append(el('p', { class: 'dev-group-hint', text: t('cxn.found_title', { count: d.found.length }) }));
      for (const f of d.found) {
        const add = el('button', { type: 'button', class: 'btn-secondary', text: f.already_added ? t('cxn.already_added') : t('cxn.use_this'), 'aria-label': t('cxn.use_aria', { name: f.product }) });
        if (f.already_added) add.disabled = true;
        add.addEventListener('click', () => { openForm(null, { type: f.type, base_url: f.base_url, label: f.product }); });
        found.append(el('div', { class: 'dev-row' }, [
          el('span', { class: 'dev-row-text' }, [el('strong', { text: f.product }), ' ', el('span', { class: 'dev-row-hint', text: `${f.base_url}${f.version ? ` · ${f.version}` : ''}${f.models && f.models.length ? ` · ${t('cxn.ok_models', { count: f.models.length })}` : ''}` })]),
          add,
        ]));
      }
    } catch (e) { found.textContent = errorText(e); }
    finally { findBtn.disabled = false; }
  });
  refreshAllBtn.addEventListener('click', async () => {
    refreshAllBtn.disabled = true;
    refreshAllBtn.textContent = t('cxn.refreshing');
    refreshNote.textContent = '';
    try {
      const r = await api.refreshAllModels();
      const sum = refreshAllSummary(r);
      refreshNote.textContent = t(sum.key, sum.vars);
      toast(t(sum.key, sum.vars), sum.error);
      deps.onChanged && deps.onChanged();
      await load();
    } catch (e) { refreshNote.textContent = errorText(e); toast(errorText(e), true); }
    finally { refreshAllBtn.disabled = false; refreshAllBtn.textContent = t('cxn.refresh_all'); }
  });
  adoptBtn.addEventListener('click', async () => {
    try {
      const r = await api.adoptConnections();
      toast(r.linked ? t('cxn.adopted', { count: r.linked }) : t('cxn.adopted_none'));
      changed({ kind: 'adopt' });
      load();
    } catch (e) { toast(errorText(e), true); }
  });

  // ---- Other keys: Civitai and Access for programs ----------------------------------
  async function buildOther() {
    const civitai = el('div', { class: 'dev-row dev-row-block cxn-keycard' }, [
      el('span', { class: 'dev-row-text' }, [
        el('strong', { text: 'Civitai' }),
        el('span', { class: 'dev-row-hint', text: t('cxn.civitai_what') }),
      ]),
      el('div', { class: 'schema-host', dataset: { schema: 'connections#keys' } }),
    ]);
    const keysGroup = el('section', { class: 'dev-group cxn-other', id: 'cxn-other', 'aria-labelledby': 'cxn-other-h',
      dataset: { anchor: 'keys' } }, [
      el('h3', { class: 'dev-group-title', id: 'cxn-other-h', text: t('cxn.other_title') }),
      el('div', { class: 'dev-group-body' }, [civitai]),
    ]);
    const parts = [keysGroup];
    const machineApi = deps.machineApi || (deps.api ? null : coreApi);
    if (machineApi && typeof machineApi.apiTokenInfo === 'function') {
      try {
        const mod = await import('./machine-access.js?v=2');
        const g = await mod.machineAccessGroup({ api: machineApi, toast, confirm: ask, isProtected: owner });
        if (g) parts.push(g);
      } catch { /* the card is optional; People's audit still shows key changes */ }
    }
    otherHost.replaceChildren(...parts);
    if (typeof deps.mountSchema === 'function') {
      try { deps.mountSchema(otherHost); } catch { /* the shell fills the slots on its own pass too */ }
    }
  }

  // ---- Add a custom key ----------------------------------------------------------------
  const ckHost = page && typeof page.querySelector === 'function' ? page.querySelector('#cxn-custom-key-host') : null;
  function paintCustomKey() {
    if (!ckHost) return;
    const tpls = keyTemplates(state.types, {
      civitaiSet: state.civitaiSet === true, deepseekSet: state.deepseekSet,
      deepseekReadable: !!(dsGet && dsPut && state.deepseekState),
      added: state.list.map((c) => c.type), owner,
    });
    if (!tpls.length) { ckHost.replaceChildren(el('p', { class: 'muted', text: t('cxn.ck_none') })); return; }
    const sel = el('select', { class: 'ui-select', id: 'cxn-ck-kind' },
      tpls.map((x) => el('option', { value: x.id, text: x.label })));
    const chips = el('span', { class: 'cxn-chips', role: 'list' });
    const lead = el('span', { text: `${t('cxn.ck_enables')} ` });
    const enables = el('p', { class: 'cxn-ck-enables' }, [lead, chips]);
    const kindNote = el('p', { class: 'dev-row-hint cxn-ck-note', hidden: '' });
    const key = el('input', { type: 'password', class: 'ui-input', id: 'cxn-ck-key', autocomplete: 'new-password', spellcheck: 'false' });
    const url = el('input', { type: 'url', class: 'ui-input', id: 'cxn-ck-url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://host/v1' });
    const urlRow = field(t('cxn.ck_address'), url);
    const docs = el('a', { class: 'llm-docs cxn-ck-docs', target: '_blank', rel: 'noopener noreferrer', text: t('llm.docs_link') });
    const keyRow = field(t('cxn.ck_paste'), key);
    keyRow.append(docs);
    const save = el('button', { type: 'button', class: 'btn-primary', text: t('cxn.ck_save') });
    const msg = el('p', { class: 'people-field-hint cxn-ck-msg', role: 'status', 'aria-live': 'polite' });
    const err = el('p', { class: 'lock-error', role: 'alert', hidden: '' });
    const pick = () => tpls.find((x) => x.id === sel.value) || tpls[0];
    const paint = () => {
      const x = pick();
      chips.replaceChildren(...x.enables.map((id) => el('span', { class: 'cxn-chip', role: 'listitem', text: chipLabel(id) })));
      urlRow.hidden = !x.needsUrl;
      // DeepSeek's key switches nothing on: its chips say what the key can be used for.
      lead.textContent = `${t(x.lead || 'cxn.ck_enables')} `;
      kindNote.hidden = !x.note;
      kindNote.textContent = x.note ? t(x.note) : '';
      docs.hidden = !x.docs;
      if (x.docs) docs.href = x.docs; else docs.removeAttribute('href');
    };
    sel.addEventListener('change', () => { err.hidden = true; msg.textContent = ''; paint(); });
    save.addEventListener('click', async () => {
      const x = pick();
      const k = key.value.trim();
      err.hidden = true; msg.textContent = '';
      if (!k) { err.textContent = t('cxn.key_required_hint'); err.hidden = false; key.focus(); return; }
      if (x.needsUrl && !url.value.trim()) { err.textContent = t('cxn.bad_url'); err.hidden = false; url.focus(); return; }
      save.disabled = true;
      try {
        if (x.kind === 'civitai') {
          await api.patchSettings({ 'connections.image_civitai_key': k });
        } else if (x.kind === 'deepseek') {
          if (!dsPut || !dsGet) throw new Error(t('cxn.bad_other'));
          // Store the key and change nothing else: read what chat and web search use now and
          // send it back as it is (the routing table is where DeepSeek is switched on for a job).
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
        if (m) m.textContent = done;
        changed({ kind: x.kind, id: x.id });
      } catch (e) {
        err.textContent = errorText(e); err.hidden = false;
      } finally { save.disabled = false; }
    });
    ckHost.replaceChildren(el('div', { class: 'cxn-ck' }, [
      field(t('cxn.ck_template'), sel), enables, kindNote, keyRow, urlRow, err, msg,
      el('div', { class: 'cxn-actions' }, [save]),
    ]));
    paint();
  }

  await Promise.all([load(), buildOther()]);
  return { reload: load, openForm, count: () => state.list.length };
}
