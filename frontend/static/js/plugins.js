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

import { api as realApi } from './api.js?v=37';
import { t } from './i18n.js?v=5';
import { el } from './util.js?v=23';
import { COMMANDS, commandBlock } from './voice-absent.js?v=23';
import { SOURCE_URL } from './about.js?v=27';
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

function errText(e) {
  return String((e && e.message) || e || '').replace(/^\d{3}:\s*/, '');
}

function group(id, title, hint, body) {
  return el('section', { class: 'dev-group', id, 'aria-labelledby': `${id}-h` }, [
    el('h3', { class: 'dev-group-title', id: `${id}-h`, text: title }),
    hint ? el('p', { class: 'dev-group-hint', text: hint }) : null,
    body,
  ]);
}

/** A row: name + one-line explanation on the start side, a switch at the end. */
function switchRow({ name, hints = [], checked, label, onChange, dataset = {} }) {
  const cb = el('input', { type: 'checkbox', 'aria-label': label });
  cb.checked = !!checked;
  cb.addEventListener('change', () => onChange(cb));
  return el('div', { class: 'dev-row plugins-row', dataset }, [
    el('span', { class: 'dev-row-text' }, [
      el('strong', { text: name }),
      ...hints.filter(Boolean),
    ]),
    cb,
  ]);
}

const hintLine = (text, cls = '') =>
  el('span', { class: 'dev-row-hint' + (cls ? ` ${cls}` : ''), text });

function extensionRow(ext, deps, a) {
  const states = stateLabel();
  const version = ext.version ? ` v${ext.version}` : '';
  const hints = [hintLine(states[ext.state] || ext.state, `plugins-state plugins-state-${ext.state}`)];
  // The server's own text for a failed / incompatible add-on (already scrubbed
  // of home paths); shown verbatim and left-to-right, never parsed.
  if (ext.detail && ext.state !== 'ok') {
    const d = hintLine(ext.detail, 'ext-detail');
    d.setAttribute('dir', 'ltr');
    hints.push(d);
  }
  const pending = hintLine(t('plugins.restart_hint'), 'plugins-restart');
  pending.hidden = !ext.restart_pending;
  hints.push(pending);
  return switchRow({
    name: `${ext.name || ext.id}${version}`,
    hints,
    checked: ext.enabled,
    label: t('plugins.switch_aria', { name: ext.name || ext.id }),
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
  const open = el('button', {
    type: 'button', class: 'btn-secondary plugins-voice-open', text: t('plugins.voice_open'),
  });
  open.addEventListener('click', () => deps.openTab && deps.openTab('voice'));
  return el('div', { class: 'dev-row dev-row-block plugins-row plugins-voice-missing' }, [
    el('span', { class: 'dev-row-text' }, [
      el('strong', { text: t('plugins.voice_missing_title') }),
      hintLine(t('plugins.voice_missing_hint')),
    ]),
    commandBlock(COMMANDS.install),
    el('div', { class: 'ext-actions' }, [open]),
  ]);
}

function addonsBody(data, deps, a) {
  const rows = (data.extensions || []).map((e) => extensionRow(e, deps, a));
  if (!(data.voice && data.voice.installed)) rows.push(voiceMissingRow(deps));
  if (!rows.length) rows.push(el('div', { class: 'dev-row' }, [hintLine(t('plugins.addons_empty'))]));
  return el('div', { class: 'dev-group-body', id: 'plugins-addons-body' }, rows);
}

/** A lookup's name for people: its translated label, else its id made readable. */
export function lookupLabel(id) {
  const key = `plugins.lookup_${id}`;
  if (has(key)) return t(key);
  const s = String(id || '').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function lookupsBody(data, deps, a) {
  const live = data.livetools || { enabled: true, names: [] };
  const names = el('ul', { class: 'plugins-names', 'aria-label': t('plugins.lookups_names') },
    (live.names || []).map((n) => el('li', { class: 'plugins-chip', title: n, text: lookupLabel(n) })));
  const row = switchRow({
    name: t('plugins.lookups_name'),
    hints: [hintLine(t('plugins.lookups_hint')), hintLine(t('plugins.lookups_note'))],
    checked: live.enabled,
    label: t('plugins.lookups_aria'),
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
  return el('div', { class: 'dev-group-body', id: 'plugins-lookups-body' }, [
    row,
    el('div', { class: 'dev-row dev-row-block' }, [names]),
  ]);
}

const GUIDE_URL = `${SOURCE_URL}/blob/main/docs/custom-tools.md`;

function guideAnchor() {
  return el('a', {
    class: 'plugins-guide-link', href: GUIDE_URL, target: '_blank', rel: 'noopener noreferrer',
    text: t('plugins.guide'),
  });
}

/** The lookups group's two pointers: where the search engine is chosen, and how to add a source. */
function lookupsExtras(deps) {
  const go = el('button', { type: 'button', class: 'btn-secondary plugins-search-moved', text: t('plugins.search_moved') });
  go.addEventListener('click', () => deps.openTab && deps.openTab('connections#routing'));
  return [
    el('div', { class: 'dev-row dev-row-action plugins-row' }, [go]),
    el('div', { class: 'dev-row dev-row-block plugins-row plugins-lookups-add' }, [
      el('span', { class: 'dev-row-text' }, [
        el('strong', { text: t('plugins.lookups_add') }),
        hintLine(t('plugins.lookups_add_hint')),
      ]),
      el('div', { class: 'ext-actions' }, [guideAnchor()]),
    ]),
  ];
}

function shortcutsGroup(deps) {
  let node = null;
  try { node = typeof deps.links === 'function' ? deps.links() : null; } catch { node = null; }
  if (!node) return null;
  // The editor draws its own small heading; the group header says it now.
  const head = node.querySelector && node.querySelector(':scope > span:first-child');
  if (head && head.querySelector('strong')) head.remove();
  const g = group('plugins-shortcuts', t('plugins.shortcuts_title'), t('plugins.shortcuts_hint'),
    el('div', { class: 'dev-group-body' }, [node]));
  g.dataset.anchor = 'shortcuts';
  return g;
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
  const intro = el('p', { class: 'muted modal-hint plugins-intro', text: t('plugins.intro') });
  const shortcuts = shortcutsGroup(deps);
  const head = [intro, shortcuts].filter(Boolean);
  // Not an Admin (or not told): the intro and this device's shortcuts, no admin call.
  if (!deps.canAdmin) {
    pane.replaceChildren(...head);
    return;
  }
  const toolsHost = el('div', { class: 'tools-pane plugins-tools-host', id: 'plugins-tools-host' });
  pane.replaceChildren(...head, el('p', { class: 'muted modal-hint', text: t('common.loading') }));
  let data = null;
  let loadError = null;
  try {
    data = await a.plugins();
  } catch (e) {
    loadError = e;
  }
  if (mine !== seq) return;                         // a newer mount took over
  const parts = [...head];
  const toolsGroup = group('plugins-tools', t('plugins.tools_title'), t('plugins.tools_hint'), toolsHost);
  toolsGroup.dataset.anchor = 'tools';
  parts.push(toolsGroup);
  if (data) {
    const body = lookupsBody(data, deps, a);
    body.append(...lookupsExtras(deps));
    const g = group('plugins-lookups', t('plugins.lookups_title'), null, body);
    g.dataset.anchor = 'lookups';
    parts.push(g);
    const ad = group('plugins-addons', t('plugins.addons_title'), t('plugins.addons_hint'),
      addonsBody(data, deps, a));
    ad.dataset.anchor = 'addons';
    parts.push(ad);
  } else {
    const retry = el('button', { type: 'button', class: 'btn-secondary', text: t('common.retry') });
    retry.addEventListener('click', () => mountPluginsSettings(pane, deps));
    parts.push(group('plugins-addons', t('plugins.addons_title'), null,
      el('div', { class: 'dev-group-body' }, [
        el('div', { class: 'dev-row dev-row-action', role: 'alert' }, [
          hintLine(t('plugins.load_failed', { error: errText(loadError) })), retry]),
      ])));
  }
  parts.push(el('details', { class: 'settings-adv', dataset: { adv: 'plugins', anchor: 'advanced' } }, [
    el('summary', { text: t('settings.advanced') }),
    // The built-in tools' rows are drawn under their own gear in the tools table.
    el('div', { class: 'schema-host', dataset: { schema: 'plugins', schemaClaims: BUILTIN_TOOL_ANCHORS.join(' ') } }),
  ]));
  parts.push(el('details', { class: 'settings-notices', dataset: { anchor: 'notices' } }, [
    el('summary', { text: t('settings.notices_title') }),
    el('div', { class: 'settings-notices-body' }, [
      el('p', { class: 'dev-group-hint', text: t('plugins.notice_host') }),
      el('p', { class: 'dev-group-hint', text: t('plugins.notice_sites') }),
    ]),
  ]));
  pane.replaceChildren(...parts);
  // The tools table renders into its own host and loads its own list.
  await deps.mountTools(toolsHost, {
    toolSettings: deps.toolSettings, features: deps.toolSettingsFeatures || [], isProtected: !!deps.isProtected,
  });
}
