// Integrations (2.3.7, docs/design/integrations-2-3.md):
//
//   mountQuickSetup(host, deps)   Settings → AI & Connections: "Set up everything
//                                 with one provider" — one key, a checklist back.
//                                 deps.open: false = a closed disclosure.
//   mountImageSection(host, deps) Settings → AI & Connections: "Image generation" —
//                                 provider, base URL, model, key, Test, Save.
//   catalogGroup(deps)            Settings → Plugins & Apps: "Works with DisPatch"
//                                 (under Discover more), one card per companion
//                                 (app/catalog.yaml) with its live status, plus
//                                 "Show setup guide".
//
// Same contract as llm.js: owns no app state, fetches what it needs itself,
// and every route it calls is operator-only on the server. A key typed here is
// sent once and never comes back (the server answers `has_key` only).

import { t } from './i18n.js?v=5';
import { el, spriteIcon } from './util.js?v=23';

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

function field(labelText, control, note) {
  const id = control.id;
  return el('div', { class: 'sec-field' }, [
    el('label', { for: id, text: labelText }),
    control,
    note || null,
  ]);
}

const note = (text, id) => el('p', { class: 'sec-note muted', id, text });

// ===================== One key, every capability =====================

const MARK = { ok: 'check', absent: null, failed: 'x', skipped: null };
const MARK_TEXT = { absent: '—', skipped: '•' };

// The last checklist, kept for the life of the page: connecting Atlas pushes a
// new roster, and the AI tab re-mounts on that — which used to wipe the result
// the operator was reading.
let lastResult = null;

export function renderChecklist(list, rows) {
  list.replaceChildren(...(rows || []).map((r) => el('li', {
    class: `qs-row qs-${r.status}`, dataset: { cap: r.id, status: r.status },
  }, [
    el('span', { class: 'qs-mark', 'aria-hidden': 'true' }, [MARK[r.status] ? spriteIcon(MARK[r.status], 14) : (MARK_TEXT[r.status] || '•')]),
    el('span', { class: 'qs-text' }, [
      el('strong', { text: r.label }),
      r.detail ? el('span', { class: 'qs-detail', text: ` — ${r.detail}` }) : null,
    ]),
  ])));
}

export async function mountQuickSetup(host, deps = {}) {
  if (!host) return;
  let plans = [];
  try {
    plans = (await json('/api/llm/quicksetup')).plans || [];
  } catch { host.replaceChildren(); return; }
  const sel = el('select', { id: 'qs-provider' },
    plans.map((p) => el('option', { value: p.id, text: p.label })));
  const key = el('input', {
    type: 'password', id: 'qs-key', autocomplete: 'off', spellcheck: 'false',
    placeholder: t('integrations.qs_key_placeholder'),
  });
  const docs = el('a', { class: 'llm-docs', target: '_blank', rel: 'noopener noreferrer',
    text: t('llm.docs_link'), title: t('llm.docs_link'), 'aria-label': t('llm.docs_link') });
  const what = note('', 'qs-what');
  const go = el('button', { type: 'button', class: 'btn-primary', id: 'qs-go',
    text: t('integrations.qs_go'), title: t('integrations.qs_go'), 'aria-label': t('integrations.qs_go') });
  const result = el('span', { class: 'llm-result', id: 'qs-result', role: 'status', 'aria-live': 'polite' });
  const list = el('ul', { class: 'qs-list', id: 'qs-list' });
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
  go.addEventListener('click', async () => {
    if (!key.value.trim()) { result.textContent = t('integrations.qs_need_key'); result.className = 'llm-result bad'; key.focus(); return; }
    go.disabled = true;
    result.className = 'llm-result';
    result.textContent = t('integrations.qs_running');
    list.replaceChildren();
    try {
      const r = await send('POST', '/api/llm/quicksetup', { provider: sel.value, api_key: key.value.trim() });
      key.value = '';
      const bad = (r.rows || []).some((x) => x.status === 'failed');
      lastResult = { provider: sel.value, rows: r.rows || [], bad };
      renderChecklist(list, r.rows);
      result.textContent = t(bad ? 'integrations.qs_done_partial' : 'integrations.qs_done');
      result.className = `llm-result ${bad ? 'bad' : 'good'}`;
      if (deps.onConfigured) await deps.onConfigured(r);
    } catch (e) {
      result.textContent = errText(e);
      result.className = 'llm-result bad';
    } finally {
      go.disabled = false;
    }
  });
  if (lastResult) {
    sel.value = lastResult.provider;
    paint();
    renderChecklist(list, lastResult.rows);
    result.textContent = t(lastResult.bad ? 'integrations.qs_done_partial' : 'integrations.qs_done');
    result.className = `llm-result ${lastResult.bad ? 'bad' : 'good'}`;
  }
  // Open when there is nothing to talk to yet (the empty state); a closed
  // disclosure once a connection exists (3.2).
  host.replaceChildren(el('details', { class: 'qs-box llm-body', id: 'qs-box', open: deps.open === false ? null : '' }, [
    el('summary', { text: t('integrations.qs_title') }),
    note(t('integrations.qs_hint')),
    field(t('llm.provider'), sel, docs),
    field(t('llm.api_key'), key, what),
    el('div', { class: 'llm-test-row' }, [go, result]),
    list,
  ]));
}

// ===================== DeepSeek: chat, web search, or both =====================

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

export async function mountDeepSeekSection(host, deps = {}) {
  if (!host) return;
  let state;
  try { state = await json('/api/deepseek'); } catch { host.replaceChildren(); return; }
  const status = el('p', { class: 'sec-note', id: 'ds-status', role: 'status' });
  const key = el('input', {
    type: 'password', id: 'ds-key', autocomplete: 'off', spellcheck: 'false',
    placeholder: t('integrations.ds_key_placeholder'),
  });
  const box = (id, label) => {
    const input = el('input', { type: 'checkbox', class: 'ui-checkbox', id });
    return [input, el('label', { class: 'ds-toggle', for: id }, [input, el('span', { text: ` ${label}` })])];
  };
  const [chat, chatRow] = box('ds-chat', t('integrations.ds_chat', { model: state.chat_model || 'deepseek-v4-flash' }));
  const [search, searchRow] = box('ds-search', t('integrations.ds_search'));
  const docs = el('a', { class: 'llm-docs', target: '_blank', rel: 'noopener noreferrer',
    href: state.docs || 'https://platform.deepseek.com/api_keys', text: t('llm.docs_link') });
  const test = el('button', { type: 'button', class: 'btn-secondary', id: 'ds-test', text: t('integrations.ds_test') });
  const save = el('button', { type: 'button', class: 'btn-primary', id: 'ds-save', text: t('integrations.ds_save') });
  const result = el('span', { class: 'llm-result', id: 'ds-result', role: 'status', 'aria-live': 'polite' });
  const paint = () => {
    status.textContent = deepseekStatusText(state);
    chat.checked = !!state.chat;
    search.checked = !!state.search;
  };
  const say = (text, good) => { result.textContent = text; result.className = `llm-result ${good ? 'good' : 'bad'}`; };
  test.addEventListener('click', async () => {
    if (!key.value.trim() && !state.has_key) { say(t('integrations.qs_need_key'), false); key.focus(); return; }
    test.disabled = true;
    result.className = 'llm-result';
    result.textContent = t('integrations.ds_testing');
    try {
      const r = await send('POST', '/api/deepseek/test', key.value.trim() ? { api_key: key.value.trim() } : {});
      say(r.message || '', !!r.ok);
    } catch (e) { say(errText(e), false); } finally { test.disabled = false; }
  });
  save.addEventListener('click', async () => {
    if (!key.value.trim() && !state.has_key) { say(t('integrations.qs_need_key'), false); key.focus(); return; }
    save.disabled = true;
    result.className = 'llm-result';
    result.textContent = t('integrations.ds_saving');
    try {
      const body = { chat: chat.checked, search: search.checked };
      if (key.value.trim()) body.api_key = key.value.trim();
      const r = await send('PUT', '/api/deepseek', body);
      key.value = '';
      state = r;
      paint();
      const warn = r.test && !r.test.ok ? r.test.message : '';
      say([t('integrations.ds_saved'), warn, r.note].filter(Boolean).join(' '), !warn);
      if (deps.onSaved) await deps.onSaved(r);
    } catch (e) { say(errText(e), false); } finally { save.disabled = false; }
  });
  paint();
  host.replaceChildren(el('details', { class: 'qs-box llm-body', id: 'ds-box', open: deps.open ? '' : null }, [
    el('summary', { text: t('integrations.ds_title') }),
    note(t('integrations.ds_hint')),
    status,
    field(t('llm.api_key'), key, docs),
    el('div', { class: 'sec-field ds-uses' }, [chatRow, searchRow]),
    note(t('integrations.ds_mix_hint')),
    el('div', { class: 'llm-test-row' }, [test, save, result]),
  ]));
}

// ===================== Image generation =====================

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

export async function mountImageSection(host, deps = {}) {
  if (!host) return;
  let state;
  try { state = await json('/api/llm/image'); } catch (e) {
    host.replaceChildren(note(errText(e)));
    return;
  }
  const presets = state.presets || [];
  const sel = el('select', { id: 'img-provider' });
  const opts = [[AUTO, t('integrations.img_auto')], [NONE, t('integrations.img_none')]];
  if (state.image_server) opts.push([SERVER, t('integrations.img_server')]);
  for (const p of presets) opts.push([p.id, p.label]);
  for (const [v, label] of opts) sel.append(el('option', { value: v, text: label }));
  const base = el('input', { type: 'url', id: 'img-base-url', autocomplete: 'off', spellcheck: 'false', inputmode: 'url' });
  const model = el('input', { type: 'text', id: 'img-model', autocomplete: 'off', spellcheck: 'false', list: 'img-model-list' });
  const modelList = el('datalist', { id: 'img-model-list' });
  const modelNote = note('', 'img-model-note');
  const refreshModels = el('button', { type: 'button', class: 'btn-secondary', id: 'img-models-refresh',
    text: t('integrations.img_models_refresh'), hidden: '' });
  const key = el('input', { type: 'password', id: 'img-key', autocomplete: 'off', spellcheck: 'false' });
  const keyEnv = el('input', { type: 'text', id: 'img-key-env', autocomplete: 'off', spellcheck: 'false' });
  const docs = el('a', { class: 'llm-docs', target: '_blank', rel: 'noopener noreferrer', text: t('llm.docs_link'), title: t('llm.docs_link'), 'aria-label': t('llm.docs_link') });
  const price = note('', 'img-price');
  const status = el('p', { class: 'sec-note', id: 'img-status', role: 'status' });
  const test = el('button', { type: 'button', class: 'btn-secondary', id: 'img-test', text: t('integrations.img_test') });
  const save = el('button', { type: 'button', class: 'btn-primary', id: 'img-save', text: t('integrations.img_save') });
  const result = el('span', { class: 'llm-result', id: 'img-result', role: 'status', 'aria-live': 'polite' });
  const preview = el('img', { class: 'img-preview', id: 'img-preview', alt: t('integrations.img_preview_alt'), hidden: '' });
  // The Owner's list of the people who may use the image server (drawn only for
  // the Owner; the route itself refuses everybody else).
  const serverAccess = el('div', { class: 'sec-field img-server-access', id: 'img-server-access', hidden: '' });
  const apiFields = el('div', { class: 'img-api-fields', id: 'img-api-fields' }, [
    field(t('llm.base_url'), base),
    field(t('llm.model'), model, el('span', {}, [modelNote, refreshModels])),
    modelList,
    field(t('llm.api_key'), key, note(t('integrations.img_key_hint'))),
    field(t('llm.key_env_label'), keyEnv),
    el('div', {}, [docs, price]),
  ]);

  const paint = (keepInputs = false) => {
    const cfg = state.config || {};
    const p = presets.find((x) => x.id === sel.value);
    apiFields.hidden = !p;
    test.hidden = !p;
    if (p) {
      const same = cfg.provider === p.id;
      if (!keepInputs) {
        base.value = same && cfg.base_url ? cfg.base_url : p.base_url;
        model.value = same && cfg.model ? cfg.model : p.model;
        keyEnv.value = same ? (cfg.api_key_env || '') : '';
        key.value = '';
      }
      base.readOnly = false;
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
  sel.addEventListener('change', () => { preview.hidden = true; result.textContent = ''; paint(); });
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
      result.textContent = sum.text || t(sum.key, sum.vars);
      result.className = sum.error ? 'llm-result bad' : sum.plain ? 'llm-result' : 'llm-result good';
    } catch (e) {
      result.textContent = errText(e);
      result.className = 'llm-result bad';
    } finally {
      refreshModels.disabled = false;
      refreshModels.textContent = t('integrations.img_models_refresh');
    }
  });
  test.addEventListener('click', async () => {
    test.disabled = true;
    preview.hidden = true;
    result.className = 'llm-result';
    result.textContent = t('integrations.img_testing');
    try {
      const r = await send('POST', '/api/llm/image/test', body());
      if (r && r.ok) {
        preview.src = r.preview;
        preview.hidden = false;
        result.textContent = t('integrations.img_test_ok', { kb: Math.round((r.bytes || 0) / 1024) });
        result.className = 'llm-result good';
      } else {
        result.textContent = (r && r.error) || t('common.unknown');
        result.className = 'llm-result bad';
      }
    } catch (e) {
      result.textContent = errText(e);
      result.className = 'llm-result bad';
    } finally {
      test.disabled = false;
    }
  });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      state = await send('PUT', '/api/llm/image', body());
      paint();
      result.textContent = t('integrations.img_saved');
      result.className = 'llm-result good';
      if (deps.toast) deps.toast(t('integrations.img_saved'));
    } catch (e) {
      result.textContent = errText(e);
      result.className = 'llm-result bad';
    } finally {
      save.disabled = false;
    }
  });

  host.replaceChildren(el('section', { class: 'img-section llm-body', id: 'img-section', 'aria-labelledby': 'img-h' }, [
    el('h3', { class: 'dev-group-title', id: 'img-h', text: t('integrations.img_title') }),
    note(t('integrations.img_hint')),
    field(t('integrations.img_provider'), sel, status),
    apiFields,
    serverAccess,
    el('div', { class: 'llm-test-row' }, [test, save, result]),
    preview,
  ]));
  mountServerAccess(serverAccess);
}

// --------------------------------------------------------------------------- //
// Today's picture spending against the daily limits (Owner / Admins)
// --------------------------------------------------------------------------- //

const SPEND_WHAT = { usd: 'integrations.spend_usd', buzz: 'integrations.spend_buzz',
  'pictures:openai': 'integrations.spend_openai', 'pictures:xai': 'integrations.spend_xai' };

/** An amount in a counter's own unit: $0.04, 1,200 Buzz, 30 pictures. */
export function spendAmountText(unit, value) {
  const n = Number(value) || 0;
  if (unit === 'usd') return `$${n.toFixed(2)}`;
  const txt = Math.round(n).toLocaleString('en-US');
  return t(unit === 'buzz' ? 'integrations.spend_buzz_unit' : 'integrations.spend_pictures_unit', { n: txt });
}

/** One row per counter that has been used today or has a limit worth showing. */
export function spendRows(doc) {
  const rows = [];
  const add = (who, lines) => {
    for (const ln of lines || []) {
      if (!SPEND_WHAT[ln.unit] || !(ln.used > 0)) continue;
      rows.push(t('integrations.spend_row', {
        who, what: t(SPEND_WHAT[ln.unit]), used: spendAmountText(ln.unit, ln.used),
        cap: ln.cap > 0 ? spendAmountText(ln.unit, ln.cap) : t('integrations.spend_unlimited') }));
    }
  };
  add(t('integrations.spend_everyone'), doc && doc.install);
  for (const p of (doc && doc.profiles) || []) add(p.name || '?', p.lines);
  return rows;
}

/** Today's use against the daily limits. Moved to the Spending section (js/cxn-overview.js). */
export async function mountSpendUsage(host) {
  if (!host) return;
  let doc;
  try { doc = await json('/api/image-spend'); } catch { return; }     // a page that may not see it draws nothing
  const rows = spendRows(doc);
  host.replaceChildren(
    el('h4', { class: 'dev-group-title', text: t('integrations.spend_title') }),
    note(t('integrations.spend_hint')),
    rows.length ? el('ul', { class: 'sec-list', id: 'img-spend-list' }, rows.map((r) => el('li', { text: r })))
      : note(t('integrations.spend_none')),
  );
  host.hidden = false;
}

// --------------------------------------------------------------------------- //
// Who else may use the image server (the Owner's list, by name)
// --------------------------------------------------------------------------- //

const SERVER_ACCESS_URL = '/api/apps/imagestudio/server-access';
const SERVER_PROFILES_KEY = 'connections.image_access.server_profiles';

/** The Owner's list of the people who may use the image server: one box per profile
 *  that may be named. A page that is not the Owner's never sees it (the route says
 *  so), and a refused save shows the server's sentence instead of a toast. */
async function mountServerAccess(host) {
  if (!host) return;
  let r;
  try { r = await json(SERVER_ACCESS_URL); } catch { return; }
  const rows = (r && r.profiles) || [];
  if (!rows.length) return;
  const boxes = new Map();
  const list = el('ul', { class: 'img-access-list', id: 'img-server-access-list' });
  for (const p of rows) {
    const id = `img-server-access-${p.id}`;
    const input = el('input', { type: 'checkbox', class: 'ui-checkbox', id, checked: p.checked ? '' : null });
    boxes.set(p.id, input);
    list.append(el('li', {}, [el('label', { class: 'bkp-check', for: id }, [input, ' ', p.name])]));
  }
  const save = el('button', { type: 'button', class: 'btn-secondary', id: 'img-server-access-save',
    text: t('integrations.img_server_access_save') });
  const result = el('span', { class: 'llm-result', role: 'status', 'aria-live': 'polite' });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const ids = rows.filter((p) => boxes.get(p.id).checked).map((p) => p.id);
      await send('PATCH', '/api/settings', { set: { [SERVER_PROFILES_KEY]: ids } });
      result.textContent = t('integrations.img_server_access_saved');
      result.className = 'llm-result good';
    } catch (e) {
      // The server's own sentence (a 403 from a page that is not the Owner's):
      // never a success toast for a save that did not happen.
      result.textContent = errText(e);
      result.className = 'llm-result bad';
    } finally {
      save.disabled = false;
    }
  });
  host.replaceChildren(
    el('h4', { class: 'dev-group-title', text: t('integrations.img_server_access_title') }),
    note(t('integrations.img_server_access_hint')),
    list,
    el('div', { class: 'llm-test-row' }, [save, result]),
  );
  host.hidden = false;
}

// ===================== Works with DisPatch =====================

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
      class: 'cat-link', text: t('integrations.repo_link') }));
  } else if (entry.repo_note) {
    links.push(el('span', { class: 'cat-note', text: entry.repo_note }));
  }
  if (entry.docs) {
    links.push(el('a', { href: entry.docs, target: '_blank', rel: 'noopener noreferrer',
      class: 'cat-link', text: t('integrations.howto_link') }));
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
  const guideBtn = el('button', { type: 'button', class: 'btn-secondary', id: 'cat-guide',
    text: t('integrations.show_guide') });
  guideBtn.addEventListener('click', async () => {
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
  });
  const section = el('section', { class: 'dev-group', id: 'plugins-catalog', 'aria-labelledby': 'plugins-catalog-h' }, [
    el('h3', { class: 'dev-group-title', id: 'plugins-catalog-h', text: t('integrations.catalog_title') }),
    el('p', { class: 'dev-group-hint', text: t('integrations.catalog_hint') }),
    el('div', { class: 'ext-actions' }, [guideBtn]),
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
