// Settings -> AI & Connections -> Access for programs: the one key DisPatch makes for scripts and
// other programs (not people) that call it, and whether programs on this computer need it at all.
//
// Moved here from People (people.js machineGroup) unchanged in behaviour. Replacing the key and the
// trust switch are the Owner's (the server refuses anybody else); a second Admin reads them. The new
// key is shown once with a Copy button and never stored by the page. Loaded on demand by
// connections.js (import('./machine-access.js?v=2')), so it stays off the startup path.

import { errorText } from './w5-api.js?v=5';
import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';

function errText(e) {
  if (!e) return '';
  const known = {
    incorrect_credential: 'signin.wrong',
    permission_denied: 'people.err_denied',
  };
  if (e.code && known[e.code]) return t(known[e.code]);
  return errorText(e);
}

const hintLine = (text, cls = '') =>
  el('span', { class: 'dev-row-hint' + (cls ? ` ${cls}` : ''), text });

/**
 * The "Access for programs" group, or null when the key state cannot be read.
 *   api          apiTokenInfo(), rotateApiToken(), setMachineAccess({ machineLoopbackTrust })
 *   toast(msg, isErr), confirm(msg, opts) -> Promise<bool>
 *   isProtected  true for the Owner (the protected Admin); anything else reads only
 */
export async function machineAccessGroup({ api, toast = () => {}, confirm = async () => true, isProtected = false } = {}) {
  let info;
  try { info = await api.apiTokenInfo(); } catch { return null; }
  if (!info) return null;
  const ctx = { api, toast, confirm };
  const status = hintLine(info.has_token ? t('people.machine_has_key') : t('people.machine_no_key'), 'people-machine-status');
  const owner = isProtected === true;
  const ownerOnly = owner ? null : hintLine(t('agents.only_owner'), 'people-owner-only');
  const shown = el('div', { class: 'people-key', hidden: '' });
  const rotate = el('button', { type: 'button', class: 'btn-secondary', text: t(info.has_token ? 'people.machine_rotate' : 'people.machine_create') });
  rotate.addEventListener('click', async () => {
    if (info.has_token && !await ctx.confirm(t('people.machine_rotate_confirm'), { danger: true })) return;
    rotate.disabled = true;
    try {
      const r = await ctx.api.rotateApiToken();
      info.has_token = true;
      status.textContent = t('people.machine_has_key');
      rotate.textContent = t('people.machine_rotate');
      if (r && r.api_token) showKey(shown, r.api_token, ctx);
    } catch (e) { ctx.toast(errText(e), true); } finally { rotate.disabled = !owner; }
  });

  const trust = el('input', { type: 'checkbox', 'aria-label': t('people.machine_trust_aria') });
  trust.checked = !!info.machine_loopback_trust;
  if (!owner) {
    rotate.disabled = true;
    trust.disabled = true;
    rotate.title = t('agents.only_owner');
    trust.title = t('agents.only_owner');
  }
  trust.addEventListener('change', async () => {
    const want = trust.checked;
    trust.disabled = true;
    try {
      await ctx.api.setMachineAccess({ machineLoopbackTrust: want });
      ctx.toast(t(want ? 'people.machine_trust_on' : 'people.machine_trust_off'));
    } catch (e) {
      trust.checked = !want;
      ctx.toast(errText(e), true);
    } finally { trust.disabled = !owner; }
  });

  const scopes = (info.machine_scopes || []).length
    ? hintLine(t('people.machine_scopes', { scopes: info.machine_scopes.join(', ') }))
    : null;

  const id = 'cxn-machine';
  return el('section', { class: 'dev-group', id, 'aria-labelledby': `${id}-h`, dataset: { anchor: 'machine' } }, [
    el('h3', { class: 'dev-group-title', id: `${id}-h`, text: t('people.machine_title') }),
    el('p', { class: 'dev-group-hint', text: t('people.machine_intro') }),
    el('p', { class: 'dev-group-hint cxn-machine-what', text: t('cxn.machine_what') }),
    el('div', { class: 'dev-group-body', id: 'cxn-machine-body' }, [
      el('div', { class: 'dev-row dev-row-block' }, [
        el('span', { class: 'dev-row-text' }, [el('strong', { text: t('people.machine_key') }), status, scopes, ownerOnly]),
        rotate,
      ]),
      el('div', { class: 'dev-row dev-row-block' }, [shown]),
      el('div', { class: 'dev-row plugins-row' }, [
        el('span', { class: 'dev-row-text' }, [
          el('strong', { text: t('people.machine_trust') }),
          hintLine(t('people.machine_trust_hint')),
        ]),
        trust,
      ]),
      el('div', { class: 'schema-host', dataset: { schema: 'connections#machine' } }),
    ]),
  ]);
}

/** The new key, once, with a Copy button. It is never stored by the page. */
function showKey(host, key, ctx) {
  const input = el('input', { type: 'text', readonly: '', value: key, class: 'people-key-input', dir: 'ltr',
    'aria-label': t('people.machine_key_label'), autocomplete: 'off', spellcheck: 'false' });
  const copy = el('button', { type: 'button', class: 'btn-primary', text: t('people.machine_copy') });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(key);
      ctx.toast(t('people.machine_copied'));
    } catch {
      input.focus(); input.select();
      ctx.toast(t('people.machine_copy_manual'));
    }
  });
  const done = el('button', { type: 'button', class: 'btn-secondary', text: t('people.machine_hide') });
  done.addEventListener('click', () => { host.replaceChildren(); host.hidden = true; });
  host.replaceChildren(
    el('p', { class: 'people-key-warn', role: 'status', text: t('people.machine_once') }),
    input,
    el('div', { class: 'bm-actions' }, [copy, done]),
  );
  host.hidden = false;
  input.focus(); input.select();
}
