// Integrations (2.3.7, docs/design/integrations-2-3.md), Settings -> AI & Connections:
//
//   mountQuickSetup(host, deps)      "Use one service for everything": one key, a checklist
//                                    back. deps.open: false = a closed drop-down.
//   mountDeepSeekSection(host, deps) DeepSeek: one key for chat (the web search engine is
//                                    chosen in "What is set up").
//   mountImageSection(host, deps)    Pictures: one form card (service, model, key, Test, one
//                                    Save) and, on the Owner's page only, who else may use
//                                    the image server (each tick saves by itself).
//
// Same contract as llm.js: owns no app state, fetches what it needs itself, and every route
// it calls is operator-only on the server. A key typed here is sent once and never comes back
// (the server answers `has_key` only).

import { t } from './i18n.js?v=5';
import { el, spriteIcon } from './util.js?v=24';
import { actions, button, card, check, checks, more, result, row } from './settings-ui.js?v=1';

async function json(url, opts = {}) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, ...opts });
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    let detail = (body && (body.detail || body.error)) || r.statusText;
    if (detail && typeof detail === 'object') detail = JSON.stringify(detail);
    const err = new Error(String(detail || r.status));
    err.status = r.status;
    throw err;
  }
  return body;
}

const send = (method, url, body) => json(url, {
  method,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body || {}),
});

const errText = (e) => String((e && e.message) || e || '');
const input = (type, id, placeholder) => el('input', { type, id, class: 'ui-input', autocomplete: type === 'password'
  ? 'new-password' : 'off', spellcheck: 'false', placeholder });
const link = (href, text) => el('a', { class: 'set-link', target: '_blank', rel: 'noopener noreferrer', href, text });
/** The bottom of a form card: the one primary, the others, the result line. */
const foot = (...items) => el('div', { class: 'ui-setting cxn-form-foot' }, [actions(...items)]);
/** Append a link (or other node) to a row's hint. */
function withHint(r, ...nodes) {
  const d = r.querySelector('.ui-setting__desc');
  if (d) d.append(' ', ...nodes.filter(Boolean));
  return r;
}

// ===================== One key, every capability =====================

const MARK = { ok: 'check', absent: null, failed: 'x', skipped: null };
const MARK_TEXT = { absent: '—', skipped: '•' };

// The last checklist, kept for the life of the page: connecting Atlas pushes a
// new roster, and the AI tab re-mounts on that, which used to wipe the result
// the operator was reading.
let lastResult = null;

export function renderChecklist(list, rows) {
  list.replaceChildren(...(rows || []).map((r) => el('li', {
    class: `qs-row qs-${r.status}`, dataset: { cap: r.id, status: r.status },
  }, [
    el('span', { class: 'qs-mark', 'aria-hidden': 'true' }, [MARK[r.status] ? spriteIcon(MARK[r.status], 14) : (MARK_TEXT[r.status] || '•')]),
    el('span', { class: 'qs-text' }, [
      el('strong', { text: r.label }),
      r.detail ? el('span', { class: 'qs-detail', text: `: ${r.detail}` }) : null,
    ]),
  ])));
}

export async function mountQuickSetup(host, deps = {}) {
  if (!host) return;
  let plans = [];
  try {
    plans = (await json('/api/llm/quicksetup')).plans || [];
  } catch { host.replaceChildren(); return; }
  const sel = el('select', { id: 'qs-provider', class: 'ui-select' },
    plans.map((p) => el('option', { value: p.id, text: p.label })));
  const key = input('password', 'qs-key', t('integrations.qs_key_placeholder'));
  const docs = link('#', t('llm.docs_link'));
  const res = result();
  res.id = 'qs-result';
  const list = el('ul', { class: 'qs-list', id: 'qs-list' });
  const provRow = row({ label: t('llm.provider'), hint: ' ', control: sel });
  const what = provRow.querySelector('.ui-setting__desc');
  const paint = () => {
    const p = plans.find((x) => x.id === sel.value) || plans[0];
    if (!p) return;
    docs.href = p.docs || '#';
    docs.hidden = !p.docs;
    const caps = [t('integrations.cap_chat', { model: p.chat_model })];
    if (p.images) caps.push(t('integrations.cap_images'));
    if (p.embeddings) caps.push(t('integrations.cap_embeddings'));
    what.textContent = t('integrations.qs_what', { caps: caps.join(', ') });
  };
  sel.addEventListener('change', paint);
  paint();
  const go = button({ id: 'qs-go', kind: 'primary', text: t('integrations.qs_go'), onClick: async () => {
    if (!key.value.trim()) { res.say(t('integrations.qs_need_key'), false); key.focus(); return; }
    go.disabled = true;
    res.say(t('integrations.qs_running'));
    list.replaceChildren();
    try {
      const r = await send('POST', '/api/llm/quicksetup', { provider: sel.value, api_key: key.value.trim() });
      key.value = '';
      const bad = (r.rows || []).some((x) => x.status === 'failed');
      lastResult = { provider: sel.value, rows: r.rows || [], bad };
      renderChecklist(list, r.rows);
      res.say(t(bad ? 'integrations.qs_done_partial' : 'integrations.qs_done'), !bad);
      if (deps.onConfigured) await deps.onConfigured(r);
    } catch (e) {
      res.say(errText(e), false);
    } finally {
      go.disabled = false;
    }
  } });
  if (lastResult) {
    sel.value = lastResult.provider;
    paint();
    renderChecklist(list, lastResult.rows);
    res.say(t(lastResult.bad ? 'integrations.qs_done_partial' : 'integrations.qs_done'), !lastResult.bad);
  }
  // Open when there is nothing to talk to yet (the empty state); a closed
  // drop-down once a connection exists (3.2).
  host.replaceChildren(more({ kind: 'sub', id: 'qs-box', title: t('integrations.qs_title'),
    hint: t('integrations.qs_hint'), open: deps.open !== false },
  card(provRow, withHint(row({ label: t('llm.api_key'), hint: ' ', control: key }), docs), foot(go, res)), list));
}

// ===================== DeepSeek: chat (web search is chosen in the matrix) =====================

/** The status line under the DeepSeek title: key set (last four), what it is used for. */
export function deepseekStatusText(s) {
  if (!s || !s.has_key) return t('integrations.ds_status_none');
  const key = s.key_source === 'env' ? t('integrations.ds_key_env')
    : s.key_hint ? t('integrations.ds_key_hint', { last4: s.key_hint }) : t('integrations.ds_key_set');
  const uses = [];
  if (s.chat) uses.push(t('integrations.ds_uses_chat', { bot: s.chat_bot || 'Atlas', model: s.chat_model }));
  if (s.search) uses.push(t('integrations.ds_uses_search'));
  return `${key} ${uses.length ? t('integrations.ds_uses', { what: uses.join(', ') }) : t('integrations.ds_uses_nothing')}`;
}

/** Bring the web search chooser of "What is set up" into view and focus it. */
function openSearchChooser(deps) {
  // The table's chooser, or the phone list's below 600 px: whichever is on screen.
  const sel = ['cxn-mx-web_search', 'cxn-mxn-web_search'].map((id) => document.getElementById(id))
    .find((n) => n && n.getClientRects().length) || document.getElementById('cxn-mx-web_search');
  if (!sel) { if (deps.openTab) deps.openTab('connections#setup'); return; }
  for (let d = sel.parentElement; d; d = d.parentElement) if (d.tagName === 'DETAILS') d.open = true;
  try { sel.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* ignore */ }
  try { sel.focus({ preventScroll: true }); } catch { /* ignore */ }
}

export async function mountDeepSeekSection(host, deps = {}) {
  if (!host) return;
  let state;
  try { state = await json('/api/deepseek'); } catch { host.replaceChildren(); return; }
  const key = input('password', 'ds-key', t('integrations.ds_key_placeholder'));
  const chat = check({ id: 'ds-chat', label: t('integrations.ds_chat', { model: state.chat_model || 'deepseek-v4-flash' }),
    hint: t('integrations.ds_mix_hint') });
  const keyRow = withHint(row({ label: t('llm.api_key'), hint: ' ', control: key }),
    link(state.docs || 'https://platform.deepseek.com/api_keys', t('llm.docs_link')));
  const status = keyRow.querySelector('.ui-setting__desc').firstChild;
  keyRow.querySelector('.ui-setting__desc').id = 'ds-status';
  const res = result();
  res.id = 'ds-result';
  const paint = () => {
    status.textContent = deepseekStatusText(state);
    chat.input.checked = !!state.chat;
  };
  const say = (text, good) => res.say(text, good);
  const test = button({ id: 'ds-test', text: t('integrations.ds_test'), onClick: async () => {
    if (!key.value.trim() && !state.has_key) { say(t('integrations.qs_need_key'), false); key.focus(); return; }
    test.disabled = true;
    res.say(t('integrations.ds_testing'));
    try {
      const r = await send('POST', '/api/deepseek/test', key.value.trim() ? { api_key: key.value.trim() } : {});
      say(r.message || '', !!r.ok);
    } catch (e) { say(errText(e), false); } finally { test.disabled = false; }
  } });
  const save = button({ id: 'ds-save', kind: 'primary', text: t('integrations.ds_save'), onClick: async () => {
    if (!key.value.trim() && !state.has_key) { say(t('integrations.qs_need_key'), false); key.focus(); return; }
    save.disabled = true;
    res.say(t('integrations.ds_saving'));
    try {
      // The web search engine is chosen in "What is set up": this box sends the current
      // choice back unchanged, so saving a key never switches search on or off.
      const body = { chat: chat.input.checked, search: !!state.search };
      if (key.value.trim()) body.api_key = key.value.trim();
      const r = await send('PUT', '/api/deepseek', body);
      key.value = '';
      state = r;
      paint();
      const warn = r.test && !r.test.ok ? r.test.message : '';
      say([t('integrations.ds_saved'), warn, r.note].filter(Boolean).join(' '), !warn);
      if (deps.onSaved) await deps.onSaved(r);
    } catch (e) { say(errText(e), false); } finally { save.disabled = false; }
  } });
  paint();
  const searchRow = row({ label: t('integrations.ds_search_label'), hint: t('integrations.ds_search_line'),
    control: button({ id: 'ds-search-go', text: t('integrations.ds_search_go'), onClick: () => openSearchChooser(deps) }) });
  host.replaceChildren(more({ kind: 'sub', id: 'ds-box', title: t('integrations.ds_title'),
    hint: t('integrations.ds_hint'), open: !!deps.open },
  card(keyRow, el('div', { class: 'ui-setting' }, [chat]), searchRow, foot(save, test, res))));
}

// ===================== Pictures =====================

const AUTO = '', NONE = 'none', SERVER = 'server';

export function imageStatusText(state) {
  const cfg = (state && state.config) || {};
  const preset = (state.presets || []).find((p) => p.id === cfg.provider);
  if (state.flag_off) return t('integrations.img_status_flag_off');
  if (preset) {
    const src = cfg.key_source === 'shared' ? t('integrations.img_key_shared')
      : cfg.key_source === 'env' ? t('integrations.img_key_env') : '';
    return t('integrations.img_status_api', { provider: preset.label, model: cfg.model || preset.model }) + (src ? ` ${src}` : '');
  }
  if (cfg.provider === NONE) {
    return state.image_server ? t('integrations.img_status_none_server') : t('integrations.img_status_off');
  }
  return state.image_server ? t('integrations.img_status_server') : t('integrations.img_status_off');
}

/** The one-line source of a provider's model list: from its own list (with the time) or from the docs,
 *  plus the server's own note when it has one. '' when there is nothing to say. */
export function imageRefreshSummary(r, selected) {
  const img = (r && r.image) || {};
  const ok = Object.values(img).filter((e) => e && !e.error && !e.cached);
  if (ok.length) return { key: 'integrations.img_models_done', vars: { count: ok.length }, error: false };
  const sel = img[selected];
  if (sel && sel.error && !sel.cached) return { text: String(sel.error), error: true };
  return { key: 'integrations.img_models_cached', vars: {}, error: false, plain: true };
}

export function imageModelsNote(entry, fmt = (iso) => new Date(iso).toLocaleString()) {
  if (!entry || !Array.isArray(entry.models) || !entry.models.length) return '';
  let when = '';
  if (entry.checked_at) {
    try { when = fmt(entry.checked_at); } catch { when = entry.checked_at; }
    if (!when || when === 'Invalid Date') when = entry.checked_at;
  }
  // A docs-only list carries the date the docs were read (static), never "checked not yet".
  const docsDate = entry.checked || when;
  const head = entry.source === 'documented'
    ? (docsDate ? t('integrations.img_models_docs', { when: docsDate }) : t('integrations.img_models_docs_nodate'))
    : t('integrations.img_models_list', { when: when || t('integrations.img_models_never') });
  return entry.note ? `${head} ${entry.note}` : head;
}

/** deps.isProtected: true on the Owner's page (the only page that may read the image
 *  server list); anything else never asks for it. */
export async function mountImageSection(host, deps = {}) {
  if (!host) return;
  let state;
  try { state = await json('/api/llm/image'); } catch (e) {
    host.replaceChildren(el('p', { class: 'ui-error', text: errText(e) }));
    return;
  }
  const presets = state.presets || [];
  const opts = [[AUTO, t('integrations.img_auto')], [NONE, t('integrations.img_none')]];
  if (state.image_server) opts.push([SERVER, t('integrations.img_server')]);
  for (const p of presets) opts.push([p.id, p.label]);
  const sel = el('select', { id: 'img-provider', class: 'ui-select' }, opts.map(([v, label]) => el('option', { value: v, text: label })));
  const base = el('input', { type: 'url', id: 'img-base-url', class: 'ui-input', autocomplete: 'off', spellcheck: 'false', inputmode: 'url' });
  const model = el('input', { type: 'text', id: 'img-model', class: 'ui-input', autocomplete: 'off', spellcheck: 'false', list: 'img-model-list' });
  const modelList = el('datalist', { id: 'img-model-list' });
  const refreshModels = button({ id: 'img-models-refresh', text: t('integrations.img_models_refresh') });
  refreshModels.hidden = true;
  const key = input('password', 'img-key', '');
  const keyEnv = input('text', 'img-key-env', '');
  const docs = link('#', t('llm.docs_link'));
  const res = result();
  res.id = 'img-result';
  const preview = el('img', { class: 'img-preview', id: 'img-preview', alt: t('integrations.img_preview_alt'), hidden: '' });
  const provRow = row({ label: t('integrations.img_provider'), hint: ' ', control: sel });
  const status = provRow.querySelector('.ui-setting__desc');
  status.id = 'img-status';
  const baseRow = row({ label: t('llm.base_url'), control: base });
  const modelRow = row({ label: t('llm.model'), hint: ' ', control: [model, refreshModels, modelList] });
  const modelNote = modelRow.querySelector('.ui-setting__desc');
  modelNote.id = 'img-model-note';
  const keyRow = withHint(row({ label: t('llm.api_key'), hint: t('integrations.img_key_hint'), control: key }), docs);
  const price = el('span', { id: 'img-price' });
  keyRow.querySelector('.ui-setting__desc').append(' ', price);
  const envRow = row({ label: t('llm.key_env_label'), control: keyEnv });
  const apiRows = [baseRow, modelRow, keyRow, envRow];

  const test = button({ id: 'img-test', text: t('integrations.img_test') });
  const paint = (keepInputs = false) => {
    const cfg = state.config || {};
    const p = presets.find((x) => x.id === sel.value);
    for (const r of apiRows) r.hidden = !p;
    test.hidden = !p;
    if (p) {
      const same = cfg.provider === p.id;
      if (!keepInputs) {
        base.value = same && cfg.base_url ? cfg.base_url : p.base_url;
        model.value = same && cfg.model ? cfg.model : p.model;
        keyEnv.value = same ? (cfg.api_key_env || '') : '';
        key.value = '';
      }
      base.placeholder = p.base_url || 'https://…/v1';
      keyEnv.placeholder = p.key_env || 'MY_API_KEY';
      key.placeholder = same && (cfg.has_key || cfg.key_source)
        ? t('llm.api_key_saved') : t('integrations.img_key_placeholder');
      docs.hidden = !p.docs;
      if (p.docs) docs.href = p.docs;
      price.textContent = p.price_note || '';
      const cat = (state.catalog || {})[p.id] || {};
      const names = cat.names || {};
      // Every option carries text as well as value: Chromium shows nothing for a
      // datalist option that has a label and no text.
      modelList.replaceChildren(...(cat.models || []).slice(0, 500).map((m) => (
        el('option', { value: m, text: names[m] || m }))));
      modelNote.textContent = imageModelsNote(cat);
      refreshModels.hidden = !state.can_refresh_models;
    }
    status.textContent = imageStatusText(state);
  };
  sel.value = (state.config && state.config.provider) || AUTO;
  if (![...sel.options].some((o) => o.value === sel.value)) sel.value = AUTO;
  sel.addEventListener('change', () => { preview.hidden = true; res.clear(); paint(); });
  paint();

  const body = () => {
    const p = presets.find((x) => x.id === sel.value);
    // The preset's own base URL / model are sent as blanks so the file keeps
    // following the preset rather than freezing today's default.
    return {
      provider: sel.value,
      base_url: p && base.value.trim() !== p.base_url ? base.value.trim() : '',
      model: p && model.value.trim() !== p.model ? model.value.trim() : '',
      api_key: key.value.trim(),
      api_key_env: keyEnv.value.trim(),
    };
  };

  refreshModels.addEventListener('click', async () => {
    refreshModels.disabled = true;
    refreshModels.textContent = t('integrations.img_models_refreshing');
    try {
      const r = await send('POST', '/api/connections/models/refresh?scope=image', {});
      const fresh = await json('/api/llm/image');
      state = { ...state, catalog: fresh.catalog || state.catalog };
      paint(true);
      const sum = imageRefreshSummary(r, sel.value);
      res.say(sum.text || t(sum.key, sum.vars), sum.error ? false : sum.plain ? null : true);
    } catch (e) {
      res.say(errText(e), false);
    } finally {
      refreshModels.disabled = false;
      refreshModels.textContent = t('integrations.img_models_refresh');
    }
  });
  test.addEventListener('click', async () => {
    test.disabled = true;
    preview.hidden = true;
    res.say(t('integrations.img_testing'));
    try {
      const r = await send('POST', '/api/llm/image/test', body());
      if (r && r.ok) {
        preview.src = r.preview;
        preview.hidden = false;
        res.say(t('integrations.img_test_ok', { kb: Math.round((r.bytes || 0) / 1024) }), true);
      } else {
        res.say((r && r.error) || t('common.unknown'), false);
      }
    } catch (e) {
      res.say(errText(e), false);
    } finally {
      test.disabled = false;
    }
  });
  const save = button({ id: 'img-save', kind: 'primary', text: t('integrations.img_save'), onClick: async () => {
    save.disabled = true;
    try {
      state = await send('PUT', '/api/llm/image', body());
      paint();
      res.say(t('integrations.img_saved'), true);
      if (deps.toast) deps.toast(t('integrations.img_saved'));
    } catch (e) {
      res.say(errText(e), false);
    } finally {
      save.disabled = false;
    }
  } });

  // The Owner's list of the people who may use the image server (drawn only on the
  // Owner's page; the route itself refuses everybody else).
  const serverAccess = el('div', { class: 'img-server-access', id: 'img-server-access', hidden: '' });
  host.replaceChildren(el('section', { class: 'dev-group img-section', id: 'img-section', 'data-anchor': 'pictures',
    'aria-labelledby': 'img-h' }, [
    el('h3', { class: 'dev-group-title', id: 'img-h', text: t('integrations.img_title') }),
    el('p', { class: 'dev-group-hint', text: t('integrations.img_hint') }),
    card(provRow, ...apiRows, foot(save, test, res)),
    preview,
    serverAccess,
  ]));
  if (deps.isProtected === true) await mountServerAccess(serverAccess);
}

// --------------------------------------------------------------------------- //
// Who else may use the image server (the Owner's list, by name)
// --------------------------------------------------------------------------- //

const SERVER_ACCESS_URL = '/api/apps/imagestudio/server-access';
const SERVER_PROFILES_KEY = 'connections.image_access.server_profiles';

/** One tick per profile that may be named; each tick saves the whole list at once. A
 *  refused save puts the tick back and shows the server's sentence under the list. */
async function mountServerAccess(host) {
  if (!host) return;
  let r;
  try { r = await json(SERVER_ACCESS_URL); } catch { return; }
  const rows = (r && r.profiles) || [];
  if (!rows.length) return;
  const err = el('p', { class: 'ui-error', role: 'status', id: 'img-server-access-error' });
  const ticks = rows.map((p) => check({ id: `img-server-access-${p.id}`, label: p.name, value: p.id, checked: !!p.checked,
    onChange: async (on, box) => {
      err.textContent = '';
      const ids = ticks.filter((c) => c.input.checked).map((c) => c.input.value);
      box.disabled = true;
      try {
        await send('PATCH', '/api/settings', { set: { [SERVER_PROFILES_KEY]: ids } });
        const lbl = box.closest('label');
        lbl.classList.remove('settings-flash');
        void lbl.offsetWidth;
        lbl.classList.add('settings-flash');
      } catch (e) {
        box.checked = !on;
        err.textContent = errText(e);
      } finally {
        box.disabled = false;
      }
    } }));
  // The card's title and its one sentence are the first lines inside the tick card.
  host.replaceChildren(el('div', { class: 'ui-settings', role: 'group', 'aria-labelledby': 'img-server-access-h' }, [
    el('div', { class: 'ui-setting img-access-row' }, [
      el('h4', { class: 'set-card-title', id: 'img-server-access-h', text: t('integrations.img_server_access_title') }),
      el('p', { class: 'ui-setting__desc', text: t('integrations.img_server_access_hint') }),
      checks(ticks, { legend: t('integrations.img_server_access_title') }), err])]));
  host.hidden = false;
}
