// Settings -> Tools: one place that answers "what is installed and what is on".
// Contract: docs/design/platform-2-3.md section 3, reshaped by the settings overhaul.
//
// Everyone sees the intro and "Shortcuts on this device" (the caller's own
// links editor, `deps.links()`); nothing else is drawn and no admin API is
// called for a profile that is not an Admin (`deps.canAdmin`). An Admin also
// gets, in the Settings modal's own group/row style (.dev-group / .dev-row, so
// every palette applies and this file carries no colour):
//
//   Your tools       the tools table plus the guided "Add a tool" flow. js/tools.js
//                    owns both; this module only gives them a host element.
//   Lookups          the install-wide switch for app/livetools (PUT
//                    /api/plugins/livetools), the lookups by name, a pointer to
//                    where the search engine is chosen, and how to add a source.
//   Add-ons          one row per extension the host knows (GET /api/plugins):
//                    name, version, state and an install-wide switch bound to
//                    PUT /api/plugins/extensions/{id} (takes effect after a
//                    restart). When the voice add-on is not installed, a row
//                    says so and shows the install command (voice-absent.js).
//   Advanced         the built-in tools' own settings rows.
//   Good to know     a closed note about where apps and page folders run.
//
// Pure-ish: nothing runs at import time. Everything app-shaped arrives through
// `deps` ({ mountTools(host, opts), toast(msg, isErr), openTab(id), canAdmin,
// isProtected, links?(), api? }), which is also how the tests drive it without
// main.js. A missing dep degrades: no `links` = no shortcuts section.

import { api as realApi } from './api.js?v=40';
import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { section, card, row, toggle, more, pill, button } from './settings-ui.js?v=1';
import { COMMANDS, commandBlock } from './voice-absent.js?v=26';
import { SOURCE_URL } from './about.js?v=28';
import { has } from './i18n.js?v=5';

let seq = 0;          // a newer mount supersedes a slower, older one

/** The settings anchors of the built-in tools (tools.js draws them under each ⚙). */
export const BUILTIN_TOOL_ANCHORS = ['tool:harness', 'tool:studioforge', 'tool:mail', 'tool:practice'];

const stateLabel = () => ({
  ok: t('plugins.state_ok'),
  incompatible: t('plugins.state_incompatible'),
  failed: t('plugins.state_failed'),
  disabled: t('plugins.state_disabled'),
});
const STATE_PILL = { ok: 'ok', incompatible: 'warn', failed: 'bad', disabled: 'idle' };

function errText(e) {
  return String((e && e.message) || e || '').replace(/^\d{3}:\s*/, '');
}

const group = (id, title, hint, body, anchor) => section({ id, anchor, title, hint }, body);
const desc = (text, cls = '') => el('p', { class: `ui-setting__desc${cls ? ` ${cls}` : ''}`, text });
let uid = 0;

/** A row: name + explanation on the start side, a switch at the end that saves at once. */
function switchRow({ name, hint, extra = [], badges, checked, onChange, dataset = {} }) {
  const cb = toggle({ id: `plugins-sw-${++uid}`, checked, onChange: () => onChange(cb) });
  const r = row({ label: name, hint, badges, control: cb });
  r.firstChild.append(...extra);
  r.classList.add('plugins-row');
  Object.assign(r.dataset, dataset);
  return r;
}

function extensionRow(ext, deps, a) {
  const state = pill(STATE_PILL[ext.state] || 'idle', stateLabel()[ext.state] || ext.state);
  state.classList.add('plugins-state', `plugins-state-${ext.state}`);
  const extra = [];
  // The server's own text for a failed / incompatible add-on (already scrubbed
  // of home paths); shown verbatim and left-to-right, never parsed.
  if (ext.detail && ext.state !== 'ok') {
    const d = desc(ext.detail, 'ext-detail');
    d.setAttribute('dir', 'ltr');
    extra.push(d);
  }
  const pending = desc(t('plugins.restart_hint'), 'plugins-restart');
  pending.hidden = !ext.restart_pending;
  extra.push(pending);
  return switchRow({
    name: `${ext.name || ext.id}${ext.version ? ` v${ext.version}` : ''}`,
    badges: state,
    extra,
    checked: ext.enabled,
    dataset: { ext: ext.id },
    onChange: async (cb) => {
      const want = cb.checked;
      cb.disabled = true;
      try {
        await a.setPluginExtension(ext.id, want);
        ext.enabled = want;
        // A switch takes effect at the next start: the hint shows while the
        // choice and the running state disagree — the server's own
        // `restart_pending` rule (plugins_api._extension_rows). "Running" is
        // not the only loaded state: a failed or incompatible add-on is still
        // loaded until a restart, so switching it off is pending too.
        pending.hidden = want !== (ext.state === 'disabled');
      } catch (e) {
        cb.checked = !want;
        deps.toast(t('plugins.save_failed', { error: errText(e) }), true);
      } finally {
        cb.disabled = false;
      }
    },
  });
}

function voiceMissingRow(deps) {
  const open = button({ text: t('plugins.voice_open'), onClick: () => deps.openTab && deps.openTab('voice') });
  open.classList.add('plugins-voice-open');
  const r = row({ label: t('plugins.voice_missing_title'), hint: t('plugins.voice_missing_hint'), control: open });
  r.firstChild.append(commandBlock(COMMANDS.install));
  r.classList.add('plugins-row', 'plugins-voice-missing');
  return r;
}

function addonsBody(data, deps, a) {
  const rows = (data.extensions || []).map((e) => extensionRow(e, deps, a));
  if (!(data.voice && data.voice.installed)) rows.push(voiceMissingRow(deps));
  if (!rows.length) rows.push(row({ label: t('plugins.addons_empty') }));
  return Object.assign(card(...rows), { id: 'plugins-addons-body' });
}

/** A lookup's name for people: its translated label, else its id made readable. */
export function lookupLabel(id) {
  const key = `plugins.lookup_${id}`;
  if (has(key)) return t(key);
  const s = String(id || '').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

const GUIDE_URL = `${SOURCE_URL}/blob/main/docs/custom-tools.md`;

/** Built-in lookups: the install-wide switch, the lookups by name, where the search engine is
 *  chosen, and how to add a source. */
function lookupsBody(data, deps, a) {
  const live = data.livetools || { enabled: true, names: [] };
  const names = el('ul', { class: 'plugins-names', 'aria-label': t('plugins.lookups_names') },
    (live.names || []).map((n) => el('li', { class: 'ui-badge plugins-chip', title: n, text: lookupLabel(n) })));
  const sw = switchRow({
    name: t('plugins.lookups_name'),
    hint: t('plugins.lookups_hint'),
    extra: [desc(t('plugins.lookups_note'))],
    checked: live.enabled,
    dataset: { livetools: '1' },
    onChange: async (cb) => {
      const want = cb.checked;
      cb.disabled = true;
      try {
        await a.setPluginLivetools(want);
        deps.toast(t(want ? 'plugins.lookups_on' : 'plugins.lookups_off'));
      } catch (e) {
        cb.checked = !want;
        deps.toast(t('plugins.save_failed', { error: errText(e) }), true);
      } finally {
        cb.disabled = false;
      }
    },
  });
  const go = button({ text: t('plugins.search_choose'), onClick: () => deps.openTab && deps.openTab('connections#search') });
  go.classList.add('plugins-search-moved');
  const add = row({ label: t('plugins.lookups_add'), hint: t('plugins.lookups_add_hint'),
    control: el('a', { class: 'set-link plugins-guide-link', href: GUIDE_URL, target: '_blank', rel: 'noopener noreferrer', text: t('plugins.guide') }) });
  add.classList.add('plugins-lookups-add');
  return Object.assign(card(sw, el('div', { class: 'ui-setting' }, [names]),
    row({ label: t('plugins.search_moved'), control: go }), add), { id: 'plugins-lookups-body' });
}

function shortcutsGroup(deps) {
  let node = null;
  try { node = typeof deps.links === 'function' ? deps.links() : null; } catch { node = null; }
  if (!node) return null;
  // The section title names it: an older editor's own heading goes.
  const head = node.querySelector && node.querySelector(':scope > span:first-child');
  if (head && head.querySelector('strong')) head.remove();
  return group('plugins-shortcuts', t('plugins.shortcuts_title'), t('plugins.shortcuts_hint'), node, 'shortcuts');
}

/** True when `pane` was last built for the other side of canAdmin (or never built). */
export function pluginsPaneStale(pane, canAdmin) {
  if (!pane || !pane.dataset) return false;
  return pane.dataset.mountedAdmin !== (canAdmin ? '1' : '0');
}

/**
 * Settings -> Tools came on screen: (re)build the pane.
 *   pane   #spane-plugins
 *   deps   { mountTools(hostEl, opts) -> Promise, toast(msg, isErr), openTab(id), canAdmin,
 *            isProtected, links?() -> Element, api? }
 */
export async function mountPluginsSettings(pane, deps) {
  const a = deps.api || realApi;
  const mine = ++seq;
  // The role this pane was built for: a profile switch while it is open remounts it
  // (main.js applyAuthChrome asks pluginsPaneStale), so one role never sees another's view.
  if (pane && pane.dataset) pane.dataset.mountedAdmin = deps.canAdmin ? '1' : '0';
  const intro = el('p', { class: 'set-intro plugins-intro', text: t('plugins.intro') });
  const shortcuts = shortcutsGroup(deps);
  const head = [intro];
  // Not an Admin (or not told): the intro and this device's shortcuts, no admin call.
  if (!deps.canAdmin) {
    pane.replaceChildren(...head, ...[shortcuts].filter(Boolean));
    return;
  }
  const toolsHost = el('div', { class: 'plugins-tools-host', id: 'plugins-tools-host' });
  pane.replaceChildren(...head, el('p', { class: 'set-intro', role: 'status', text: t('common.loading') }));
  let data = null;
  let loadError = null;
  try {
    data = await a.plugins();
  } catch (e) {
    loadError = e;
  }
  if (mine !== seq) return;                         // a newer mount took over
  const parts = [...head, group('plugins-tools', t('plugins.tools_title'), t('plugins.tools_hint'), toolsHost, 'tools')];
  if (shortcuts) parts.push(shortcuts);             // this device's own, after the household's tools
  if (data) {
    parts.push(group('plugins-lookups', t('plugins.lookups_title'), null, lookupsBody(data, deps, a), 'lookups'),
      group('plugins-addons', t('plugins.addons_title'), t('plugins.addons_hint'), addonsBody(data, deps, a), 'addons'));
  } else {
    parts.push(group('plugins-addons', t('plugins.addons_title'), null,
      card(el('div', { class: 'ui-setting', role: 'alert' }, [
        desc(t('plugins.load_failed', { error: errText(loadError) })),
        button({ text: t('common.retry'), onClick: () => mountPluginsSettings(pane, deps) })])), 'addons'));
  }
  const adv = more({ kind: 'adv', title: t('settings.advanced'), anchor: 'advanced' },
    // The built-in tools' rows are drawn under their own gear in the tools table.
    el('div', { class: 'schema-host', dataset: { schema: 'plugins', schemaClaims: BUILTIN_TOOL_ANCHORS.join(' ') } }));
  adv.dataset.adv = 'plugins';
  parts.push(adv, more({ kind: 'notes', title: t('settings.notices_title'), anchor: 'notices' },
    el('p', { text: t('plugins.notice_host') }), el('p', { text: t('plugins.notice_sites') })));
  pane.replaceChildren(...parts);
  // The tools table renders into its own host and loads its own list.
  await deps.mountTools(toolsHost, {
    toolSettings: deps.toolSettings, features: deps.toolSettingsFeatures || [], isProtected: !!deps.isProtected,
  });
}
