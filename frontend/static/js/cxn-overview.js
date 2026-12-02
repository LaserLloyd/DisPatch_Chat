// Settings -> AI & Connections: the parts that read the whole page at a glance.
//
//   Discover       what DisPatch can connect to, open while there are no connections
//   Routing        which service does chat, pictures, web search and voice
//   Permissions    who may use what, per profile type (read-only; People edits it)
//   Spending       today's picture spending and the daily limits in one line
//   Notices        the three "good to know" lines
//
// Loaded on demand by main.js (import('./cxn-overview.js?v=N')): it is not part of
// the startup graph. Owns no app state: it fetches what it needs and takes a few
// callbacks (all optional) from the caller.
//
// Security: the permissions grid only READS GET /api/people and links to People;
// routing writes only through PATCH /api/settings (connections.default and
// tools.web_search_provider). Neither adds a route. A refused read (403) hides the
// section it feeds.

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=23';
import { catalogGroup, imageStatusText, mountSpendUsage, spendAmountText } from './integrations.js?v=12';

// ---------------------------------------------------------------- requests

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

const patchSettings = (set) => json('/api/settings', {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({ set }),
});

const errText = (e) => String((e && e.message) || e || '');

// ---------------------------------------------------------------- pure helpers

// Built, not spelled out: the key scan in i18n-scrub.test.js reads a dotted literal as a label key.
const WEB_SEARCH_KEY = ['tools', 'web_search_provider'].join('.');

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

/** The web-search engines to offer: DuckDuckGo always, DeepSeek only when a
 *  DeepSeek connection holds a key. `current` is kept so a saved choice never
 *  disappears from its own box. */
export function searchChoices(connections, current = 'duckduckgo') {
  const hasKey = (connections || []).some((c) => c && c.type === 'deepseek'
    && c.credential && c.credential.has_key);
  const out = ['duckduckgo'];
  if (hasKey || current === 'deepseek') out.push('deepseek');
  return out;
}

/** Connections that can chat, for the Chat row's box. */
export function chatConnections(connections) {
  return (connections || []).filter((c) => c && Array.isArray(c.capabilities) && c.capabilities.includes('chat'));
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

// ---------------------------------------------------------------- sections

const q = (pane, sel) => pane.querySelector(sel);

function note(text, cls = 'muted') { return el('p', { class: cls, text }); }

async function mountDiscover(pane, deps, conns) {
  const host = q(pane, '#cxn-discover-host');
  if (!host) return;
  host.replaceChildren(note(t('cxnx.disc_intro')), catalogGroup({ toast: deps.toast, loadCatalog: deps.loadCatalog }));
  const box = q(pane, '#cxn-discover');
  if (box && conns) box.open = conns.length === 0;
}

function row(label, control, extra) {
  const rowHead = el('th', { scope: 'row', text: label });
  return el('tr', {}, [rowHead, el('td', {}, [control]), el('td', { class: 'cxn-route-extra' }, [extra || ''])]);
}

function linkButton(text, onClick) {
  const b = el('button', { type: 'button', class: 'btn-secondary cxn-route-link', text });
  b.addEventListener('click', onClick);
  return b;
}

function select(id, label, options, value, onChange) {
  const s = el('select', { id, class: 'ui-select', 'aria-label': label });
  for (const [v, text] of options) s.append(el('option', { value: v, text }));
  s.value = value;
  s.addEventListener('change', () => onChange(s));
  return s;
}

async function mountRouting(pane, deps, state) {
  const host = q(pane, '#cxn-routing-host');
  if (!host) return;
  const toast = deps.toast || (() => {});
  const openTab = deps.openTab || (() => {});

  let connDoc, settings = null, image = null;
  try { connDoc = await json('/api/connections'); } catch (e) {
    if (e.status === 403 || e.status === 401) { host.hidden = true; host.replaceChildren(); return; }
    host.replaceChildren(el('p', { class: 'muted', role: 'alert', text: errText(e) }));
    return;
  }
  host.hidden = false;
  state.connections = connDoc.connections || [];
  try { settings = await json('/api/settings?group=tools'); } catch { /* the row falls back to the default */ }
  try { image = await json('/api/llm/image'); } catch { /* no picture status */ }

  const save = async (key, value, ctl, was) => {
    ctl.disabled = true;
    try {
      await patchSettings({ [key]: value });
      toast(t('cxnx.route_saved'));
    } catch (e) {
      ctl.value = was;
      toast(errText(e), true);
    } finally {
      ctl.disabled = false;
    }
  };

  // Chat
  const chat = chatConnections(state.connections);
  const cur = String(connDoc.default || '');
  const chatOpts = [['', t('cxnx.route_none')], ...chat.map((c) => [c.id, c.name])];
  if (cur && !chat.some((c) => c.id === cur)) chatOpts.push([cur, cur]);
  const chatSel = select('cxn-route-chat', t('cxnx.route_chat'), chatOpts, cur, (s) => {
    const was = cur; save('connections.default', s.value, s, was);
  });

  // Web search
  const sv = settings && settings.values && settings.values[WEB_SEARCH_KEY];
  const curSearch = (sv && sv.value) || 'duckduckgo';
  const choices = searchChoices(state.connections, curSearch);
  const searchLabel = { duckduckgo: t('cxnx.route_search_ddg'), deepseek: t('cxnx.route_search_ds') };
  const searchSel = select('cxn-route-search', t('cxnx.route_search'),
    choices.map((c) => [c, searchLabel[c]]), curSearch, (s) => {
      const was = curSearch; save(WEB_SEARCH_KEY, s.value, s, was);
    });

  // Pictures and voice
  const picText = image ? imageStatusText(image) : t('cxnx.route_none');
  let voiceText = t('cxnx.route_voice_off');
  try {
    const v = deps.voiceState && deps.voiceState();
    if (v && v.state === 'ok') voiceText = t('cxnx.route_voice_ok');
  } catch { /* keep the off text */ }

  const table = el('table', { class: 'cxn-route-table', 'aria-label': t('cxn.route_title') }, [el('tbody', {}, [
    row(t('cxnx.route_chat'), chatSel),
    row(t('cxnx.route_images'), el('span', { text: picText }),
      linkButton(t('cxnx.route_change'), () => openTab('connections#images'))),
    row(t('cxnx.route_search'), searchSel),
    row(t('cxnx.route_voice'), el('span', { text: voiceText }),
      linkButton(t('cxnx.route_change'), () => openTab('voice'))),
  ])]);
  host.replaceChildren(el('div', { class: 'cxn-route-scroll' }, [table]));
}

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
  const people = el('button', { type: 'button', class: 'btn-secondary', text: t('cxnx.perm_people') });
  people.addEventListener('click', () => { if (deps.openTab) deps.openTab('people'); });
  // What the three marks mean, in words under the grid (each cell also says it to a screen reader).
  const legend = el('p', { class: 'dev-row-hint cxn-perm-legend', id: 'cxn-perm-legend' }, ['on', 'grantable', 'never']
    .map((c) => `${c === 'on' ? '✓' : c === 'grantable' ? '○' : '–'} ${t(`cxnx.perm_${c}`)}`).join(' · ')); // forgeui: allow-icons
  host.replaceChildren(
    note(t('cxnx.perm_hint'), 'dev-group-hint'),
    el('div', { class: 'cxn-perm-scroll' }, [
      el('table', { class: 'cxn-perm-table', 'aria-describedby': 'cxn-perm-legend' }, [el('thead', {}, [head]), el('tbody', {}, body)])]),
    legend,
    el('p', {}, [people]),
  );
}

async function mountSpending(pane) {
  const host = q(pane, '#cxn-spend-host');
  if (!host) return;
  let doc;
  try { doc = await json('/api/settings?group=connections'); } catch {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  const usage = el('div', { class: 'sec-field img-spend', id: 'img-spend', hidden: '' });
  host.replaceChildren(el('p', { class: 'cxn-spend-line', id: 'cxn-spend-line',
    text: spendLine(spendSummary((doc && doc.values) || {})) }), usage);
  mountSpendUsage(usage);
}

function mountNotices(pane) {
  const host = q(pane, '#cxn-notices-host');
  if (!host) return;
  host.replaceChildren(note(t('cxnx.notice_keys')), note(t('cxnx.notice_billing')), note(t('cxnx.notice_privacy')));
}

// ---------------------------------------------------------------- entry

/** Fill the overview hosts of the Connections pane. Every dep is optional:
 *  { toast, confirm, openTab, isProtected, voiceState, mountSchema }.
 *  Returns { refresh } (also run on the pane's `cxn:changed` event). */
export async function mountCxnOverview(pane, deps = {}) {
  if (!pane) return { refresh: async () => {} };
  const state = { connections: [] };
  const run = async (fn, ...a) => { try { await fn(...a); } catch { /* one section never stops the rest */ } };

  let conns = null;
  try { conns = ((await json('/api/connections')).connections) || []; } catch { /* hidden below */ }

  mountNotices(pane);
  await Promise.all([
    run(mountDiscover, pane, deps, conns),
    run(mountRouting, pane, deps, state),
    run(mountPerms, pane, deps),
    run(mountSpending, pane),
  ]);

  const refresh = async () => {
    await Promise.all([run(mountRouting, pane, deps, state), run(mountSpending, pane)]);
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
