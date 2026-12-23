// Settings -> AI & Connections -> Access for programs: the one key DisPatch makes for scripts and
// other programs (not people) that call it, and whether programs on this computer need it at all.
//
// Replacing the key and the trust switch are the Owner's (the server refuses anybody else); a
// second Admin sees both disabled with "Owner only". What the key allows is shown in words, one per
// machine scope, with the raw id only in a title. The new key is shown once with a Copy button and
// never stored by the page. Loaded on demand by connections.js, so it stays off the startup path.

import { errorText } from './w5-api.js?v=7';
import { t, fullTimestamp } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import * as ui from './settings-ui.js?v=1';

function errText(e) {
  if (!e) return '';
  const known = {
    incorrect_credential: 'signin.wrong',
    permission_denied: 'people.err_denied',
  };
  if (e.code && known[e.code]) return t(known[e.code]);
  return errorText(e);
}

/** One locale key per `MachineScope` (backend/app/contracts/permissions.py). */
const SCOPE_KEYS = {
  inject: 'cxn.scope_inject', daily: 'cxn.scope_daily', threads: 'cxn.scope_threads',
  messages: 'cxn.scope_messages', bots_read: 'cxn.scope_bots_read', files_list: 'cxn.scope_files_list',
  upload: 'cxn.scope_upload', reactions: 'cxn.scope_reactions', avatars: 'cxn.scope_avatars',
  avatar_pool: 'cxn.scope_avatar_pool', image_jobs: 'cxn.scope_image_jobs',
  image_job_callback: 'cxn.scope_image_job_callback', advisor: 'cxn.scope_advisor', apps: 'cxn.scope_apps',
  extensions_read: 'cxn.scope_extensions_read', guide_seed: 'cxn.scope_guide_seed', openapi: 'cxn.scope_openapi',
  health_detail: 'cxn.scope_health_detail', health: 'cxn.scope_health',
};
export const SCOPE_NAMES = Object.keys(SCOPE_KEYS);

/** A machine scope (`machine:inject` or `inject`) in words; an unknown one stays its id. */
export function scopeLabel(scope) {
  const name = String(scope || '').replace(/^machine:/, '');
  return SCOPE_KEYS[name] ? t(SCOPE_KEYS[name]) : String(scope || '');
}

/**
 * The "Access for programs" section, or null when the key state cannot be read.
 *   api          apiTokenInfo(), rotateApiToken(), setMachineAccess({ machineLoopbackTrust })
 *   toast(msg, isErr), confirm(msg, opts) -> Promise<bool>
 *   isProtected  true for the Owner (the protected Admin); anything else reads only
 */
export async function machineAccessGroup({ api, toast = () => {}, confirm = async () => true, isProtected = false } = {}) {
  let info;
  try { info = await api.apiTokenInfo(); } catch { return null; }
  if (!info) return null;
  const ctx = { api, toast, confirm };
  const owner = isProtected === true;
  // A locked control stays visible, disabled, with the reason as a badge.
  const lock = (ctl) => {
    if (owner) return null;
    ctl.disabled = true;
    ctl.title = t('agents.only_owner');
    return el('span', { class: 'ui-badge', title: t('agents.only_owner'), text: t('settings.owner_only_badge') });
  };
  const shown = el('div', { class: 'ui-setting people-key cxn-key-shown', hidden: '' });
  const rotate = ui.button({ id: 'cxn-machine-rotate', text: t(info.has_token ? 'people.machine_rotate' : 'people.machine_create'),
    onClick: async () => {
      if (info.has_token && !await ctx.confirm(t(canKeep && Number(keep.value) ? 'people.machine_rotate_confirm_keep' : 'people.machine_rotate_confirm'), { danger: true })) return;
      rotate.disabled = true;
      try {
        const r = await ctx.api.rotateApiToken(Number(keep.value));
        info.has_token = true;
        info.previous_until = (r && r.previous_until) ?? (Number(keep.value) ? Date.now() / 1000 + Number(keep.value) * 3600 : null);
        status.textContent = keyStatus(info);
        rotate.textContent = t('people.machine_rotate');
        if (r && r.api_token) showKey(shown, r.api_token, ctx);
      } catch (e) { ctx.toast(errText(e), true); } finally { rotate.disabled = !owner; }
    } });
  // Replacing the key stops every script that has the old one. `previous_until` is in the answer of a
  // server that can keep the old key alive for a while; an older one never offers it.
  const keep = el('select', { class: 'ui-select', id: 'cxn-machine-keep' },
    [0, 1, 24, 168].map((h) => el('option', { value: String(h), text: t(`people.machine_keep_${h}`) })));
  keep.disabled = !owner;
  const canKeep = 'previous_until' in info && info.has_token;
  const keyRow = ui.row({ label: t('people.machine_key'),
    hint: keyStatus(info), control: canKeep ? ui.actions(el('label', { class: 'cxn-keep' }, [el('span', { text: t('people.machine_keep') }), keep]), rotate) : rotate, badges: lock(rotate) });
  const status = keyRow.querySelector('.ui-setting__desc');
  status.classList.add('people-machine-status');

  const trust = ui.toggle({ id: 'cxn-machine-trust', label: t('people.machine_trust'), checked: !!info.machine_loopback_trust,
    onChange: async (want) => {
      trust.disabled = true;
      try {
        await ctx.api.setMachineAccess({ machineLoopbackTrust: want });
        ctx.toast(t(want ? 'people.machine_trust_on' : 'people.machine_trust_off'));
      } catch (e) {
        trust.checked = !want;
        ctx.toast(errText(e), true);
      } finally { trust.disabled = !owner; }
    } });
  const trustRow = ui.row({ label: t('people.machine_trust'), hint: t('people.machine_trust_hint'), control: trust, badges: lock(trust) });

  const scopes = info.machine_scopes || [];
  const scopeRow = scopes.length ? el('div', { class: 'ui-setting cxn-scopes-row' }, [
    el('div', { class: 'ui-setting__text' }, [
      el('p', { class: 'ui-setting__label', text: t('people.machine_scopes') }),
      el('div', { class: 'cxn-scopes', role: 'list' }, scopes.map((s) => Object.assign(
        ui.pill(null, scopeLabel(s)), { title: String(s) }))),
    ]),
  ]) : null;
  if (scopeRow) scopeRow.querySelectorAll('.ui-badge').forEach((b) => b.setAttribute('role', 'listitem'));

  return ui.section({ id: 'cxn-machine', anchor: 'machine', title: t('people.machine_title'), hint: t('cxn.machine_what') },
    ui.card(keyRow, shown, scopeRow, trustRow),
    el('div', { class: 'schema-host', dataset: { schema: 'connections#machine' } }));
}

/** Is there a key, and does the one before it still work? */
export function keyStatus(info) {
  if (!info.has_token) return t('people.machine_no_key');
  const until = Number(info.previous_until) * 1000;
  return until > Date.now() ? `${t('people.machine_has_key')} ${t('people.machine_old_until', { when: fullTimestamp(new Date(until).toISOString()) })}` : t('people.machine_has_key');
}

/** The new key, once, with a Copy button. It is never stored by the page. */
function showKey(host, key, ctx) {
  const input = el('input', { type: 'text', readonly: '', value: key, class: 'people-key-input', dir: 'ltr',
    'aria-label': t('people.machine_key_label'), autocomplete: 'off', spellcheck: 'false' });
  const copy = ui.button({ text: t('people.machine_copy'), kind: 'primary', onClick: async () => {
    try {
      await navigator.clipboard.writeText(key);
      ctx.toast(t('people.machine_copied'));
    } catch {
      input.focus(); input.select();
      ctx.toast(t('people.machine_copy_manual'));
    }
  } });
  const done = ui.button({ text: t('people.machine_hide'), onClick: () => { host.replaceChildren(); host.hidden = true; } });
  host.replaceChildren(
    el('p', { class: 'people-key-warn', role: 'status', text: t('people.machine_once') }),
    input,
    ui.actions(copy, done),
  );
  host.hidden = false;
  input.focus(); input.select();
}
