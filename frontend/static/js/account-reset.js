// Settings -> You -> Account: "My data", one card of rows (UI-STANDARD 2): Download my chats,
// Restore from a backup, Archive chats older than (main.js hands the row in), and last
// "Reset this profile" (preview with counts, blunt confirm, token, 409 on a stale preview).
//
//   GET  /api/me/reset/preview -> {counts:{bots,chats,pictures,files,voices}, token, expires_in,
//                                  keeps_voices, outcome:"atlas"|"household"}
//   POST /api/me/reset {token} -> {deleted:{...}, keeps_voices}      409 reset_stale: look again
//   GET  /api/me/export        -> the caller's chats and bot setup as a download
//
// main.js calls initAccountReset() once at boot; settings-nav.js SECTION_HOOKS runs
// renderAccountReset() when Account mounts. Nothing runs at import time.

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { section, card, row, button, actions, result } from './settings-ui.js?v=1';
import { profileReq, withShell, initBotEditor } from './bot-editor.js?v=7';

let shell = {};
/** Called once at boot with the shell's helpers. */
export function initAccountReset(deps = {}) {
  shell = deps || {};
  initBotEditor(deps);
}

// ------------------------------------------------------------------ pure helpers

/** The blunt sentences for a preview, in order. `shared` = the profile everyone lands on. */
export function confirmLines(preview, { name = '', shared = false } = {}) {
  const c = (preview && preview.counts) || {};
  const lines = [
    t('reset.confirm_counts', {
      bots: Number(c.bots || 0), chats: Number(c.chats || 0), pictures: Number(c.pictures || 0), files: Number(c.files || 0),
    }),
    preview && preview.outcome === 'household' ? t('reset.confirm_basic') : t('reset.confirm_atlas'),
  ];
  // Only when there is something to keep (a Basic profile, or one that never cloned, has none).
  if (preview && preview.keeps_voices !== false && Number(c.voices || 0) > 0) lines.push(t('reset.voices_kept'));
  if (shared) lines.push(t('reset.shared_warning'));
  void name;
  return lines;
}

/** Is the signed-in profile the shared default one (/api/auth/status default_profile)? */
export function isSharedProfile(auth) {
  const a = auth || {};
  const mine = a.profile && a.profile.id;
  const def = a.default_profile && (a.default_profile.id || a.default_profile);
  return !!(mine && def && mine === def);
}

// ------------------------------------------------------------------ DOM

/** Add the "My data" section to the Account pane `host`. Safe to call again on every mount.
 *  deps.archiveRow(): the "Archive chats older than" row, or null when this profile has none. */
export function renderAccountReset(host, deps = {}) {
  if (!host) return;
  const d = withShell({ ...shell, ...deps });
  for (const old of host.querySelectorAll('[data-anchor="reset"], [data-anchor="mydata"]')) old.remove();

  const auth = (d.state && d.state.auth) || {};
  const name = (auth.profile && auth.profile.name) || '';
  const shared = isSharedProfile(auth);

  const panel = el('div', { class: 'ar-confirm', role: 'alertdialog', 'aria-labelledby': 'ar-confirm-title', hidden: 'hidden' });
  const status = result();
  const openBtn = button({ id: 'ar-open', text: t('reset.button'), kind: 'danger' });

  const closePanel = () => { panel.hidden = true; panel.replaceChildren(); openBtn.disabled = false; openBtn.focus(); };

  async function showPreview(stale = false) {
    openBtn.disabled = true;
    status.clear();
    let preview;
    try {
      preview = await profileReq('GET', '/api/me/reset/preview');
    } catch (e) {
      status.say(e.message, false); openBtn.disabled = false; return;
    }
    const confirmBtn = button({ id: 'ar-confirm', text: t('reset.confirm_button'), kind: 'danger' });
    const cancelBtn = button({ id: 'ar-cancel', text: t('common.cancel'), onClick: closePanel });
    panel.replaceChildren(...[
      el('h4', { class: 'set-card-title ar-title', id: 'ar-confirm-title', text: t('reset.confirm_title', { name }) }),
      stale ? el('p', { class: 'ui-error', role: 'alert', text: t('reset.stale') }) : null,
      ...confirmLines(preview, { name, shared }).map((l) => el('p', { class: 'ar-line', text: l })),
      actions(cancelBtn, confirmBtn),
    ].filter(Boolean));
    panel.hidden = false;
    cancelBtn.focus();
    panel.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } };
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true; cancelBtn.disabled = true;
      try {
        await profileReq('POST', '/api/me/reset', { json: { token: preview.token } });
      } catch (e) {
        if (e.status === 409 || e.code === 'reset_stale') { await showPreview(true); return; }
        panel.replaceChildren(el('p', { class: 'ui-error', role: 'alert', text: e.message }),
          actions(button({ text: t('common.close'), onClick: closePanel })));
        return;
      }
      panel.hidden = true; panel.replaceChildren();
      status.say(t('reset.done'), true);
      if (d.toast) d.toast(t('reset.done'));
      if (typeof d.onReset === 'function') d.onReset();
      else setTimeout(() => { try { location.reload(); } catch { /* not in a page */ } }, 900);
    });
  }
  openBtn.addEventListener('click', () => showPreview(false));

  // Download: a link the browser saves (same look as the other row buttons).
  const exportRow = row({ label: t('reset.export'), hint: t('reset.export_hint'),
    control: el('a', { class: 'btn-secondary', id: 'ar-export', href: '/api/me/export', download: '', text: t('reset.export_button') }) });
  // Restore: an Admin puts the whole household back from a backup (System -> Backups);
  // anyone else is told who to ask.
  const restoreRow = d.admin
    ? row({ label: t('reset.restore_label'), hint: t('reset.restore_admin'),
      control: button({ id: 'ar-restore', text: t('reset.restore_open'), onClick: () => { if (typeof d.openTab === 'function') d.openTab('system#backups'); } }) })
    : row({ label: t('reset.restore_label'), hint: t('reset.restore_user') });
  if (!d.admin) restoreRow.querySelector('.ui-setting__desc').id = 'ar-restore-user';
  let archive = null;
  try { archive = typeof d.archiveRow === 'function' ? d.archiveRow() : null; } catch { archive = null; }
  // Reset: destructive, so last; the confirm panel opens under it inside the same card.
  const resetRow = row({ label: t('reset.title'),
    hint: [t(auth && auth.role === 'basic' ? 'reset.desc_basic' : 'reset.desc'), shared ? t('reset.shared_warning') : ''].filter(Boolean).join(' '),
    control: [openBtn, status] });
  resetRow.dataset.anchor = 'reset';
  resetRow.querySelector('.ui-setting__text').append(panel);
  const dataGroup = section({ id: 'ar-data', anchor: 'mydata', title: t('reset.my_data') },
    card(exportRow, restoreRow, archive, resetRow));
  // The closed "Good to know" notice stays the last thing on the page.
  const notices = host.querySelector(':scope > details.settings-notices');
  if (notices) notices.before(dataGroup); else host.append(dataGroup);
}
