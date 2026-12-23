// Settings -> System -> Backups (under the section's one title and its schedule rows): three
// cards of the Settings standard, each under a card title, built with settings-ui.js.
//
//   Encrypted backups   the schedule (read-only here; the switches are ordinary schema rows above),
//                       "Back up now", and every backup the server knows (encrypted archives, the
//                       rotating snapshots, the copies taken before an upgrade) with Verify /
//                       Restore / Delete. A restore is staged and applied at the next start.
//   Support bundle      a redacted zip for a bug report; prompts are left out unless ticked.
//   Profile data        export or erase what DisPatch holds about one profile.
//
// Admins server side (admin_system); this module only decides what to OFFER. Everything that can
// lose data asks first, and a recovery key is shown exactly once.
//
// 4.3: "Show recovery key" (the protected Admin only, after typing the PIN or password again)
// opens a small dialog that shows the generated key once, with Copy; closing it removes the key
// from the page. A restore that cannot put a key back lists it (`re_enter`). Pre-restore copies
// are their own kind and, like pre-migration copies, cannot be deleted from here.

import { w5 as realApi, saveBlob, errorText } from './w5-api.js?v=7';
import { t, fileSize, fullTimestamp } from './i18n.js?v=5';
import { el } from './util.js?v=24';
import { card, row, check, button, actions, result, band } from './settings-ui.js?v=1';

// ------------------------------------------------------------------ pure

/** One-line state of the schedule for the header. */
export function scheduleSummary(s) {
  if (!s) return '';
  if (!s.enabled) return t('bkp.sched_off');
  const age = s.last_archive_age_hours;
  const last = age == null ? t('bkp.never') : t('bkp.hours_ago', { count: Math.round(age) });
  return t('bkp.sched_on', { hours: s.interval_hours, keep: s.keep, last });
}

/** The schedule's last try failed: when and why (the server's own sentence), or ''. */
export function scheduleTrouble(s) {
  const e = s && s.last_error;
  return e && e.message ? t('bkp.last_failed', { when: e.at ? fullTimestamp(e.at) : '', message: e.message }) : '';
}

/** Which actions a listing row offers. */
export function actionsFor(b) {
  return {
    verify: b.kind === 'archive',
    restore: b.restorable !== false,
    remove: b.kind !== 'premigration' && b.kind !== 'prerestore',
    needsPassphrase: b.kind === 'archive',
  };
}

/** The reveal route's body: the credential typed again, as a PIN or as a password. */
export function revealBody(kind, value) {
  const v = String(value || '');
  return kind === 'password' ? { password: v } : { pin: v };
}

/** The sentence that names the keys to enter again, or '' when there are none. */
export function reEnterText(names, key = 'bkp.re_enter_after') {
  const list = (Array.isArray(names) ? names : []).filter(Boolean);
  return list.length ? t(key, { names: list.join(', ') }) : '';
}

/** Should "Show recovery key" be offered? Only when a generated key exists, and not to a caller
 *  known not to be the protected Admin (the server refuses everyone else anyway). */
export function offerReveal(schedule, isProtected) {
  return !!(schedule && schedule.generated_key) && isProtected !== false;
}

/** Map a failed reveal to what the dialog says. */
export function revealError(e) {
  const status = e && e.status;
  if (status === 401) return t('bkp.reveal_wrong');
  if (status === 429) {
    const secs = (e.body && e.body.retry_after) || e.retryAfter || 0;
    return t('bkp.reveal_wait', { seconds: secs });
  }
  if (status === 404) return t('bkp.reveal_none');
  return errorText(e);
}

/** POST the reveal itself, NOT through w5-api: a 401 here is a mistyped PIN, not an ended
 *  session, so it must not trip the "signed out" handler. Never cached by the browser. */
export async function postReveal(body, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl('/api/backups/recovery-key/reveal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    credentials: 'same-origin', cache: 'no-store',
  });
  let b = null;
  try { b = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = (b && (b.detail || (b.error && b.error.message))) || r.statusText || String(r.status);
    const err = new Error(`${r.status}: ${msg}`);
    err.status = r.status;
    err.body = b;
    err.code = b && b.error && b.error.code;
    throw err;
  }
  return b || {};
}

const KIND_KEYS = { archive: 'bkp.kind_archive', snapshot: 'bkp.kind_snapshot', premigration: 'bkp.kind_premigration', prerestore: 'bkp.kind_prerestore' };
export const kindLabel = (kind) => t(KIND_KEYS[kind] || KIND_KEYS.snapshot);
// 4.0 scale: a rotating snapshot is kept as a recent, a daily or a weekly one.
const TIER_KEYS = { recent: 'bkp.tier_recent', daily: 'bkp.tier_daily', weekly: 'bkp.tier_weekly' };
export const tierLabel = (b) => (b && b.kind === 'snapshot' && TIER_KEYS[b.tier] ? t(TIER_KEYS[b.tier]) : '');

// ------------------------------------------------------------------ DOM

/** A card title, its hint, then the card(s): one sub-part of the Backups section. */
function part(title, hint, ...kids) {
  return el('div', { class: 'bkp-section' }, [
    el('h4', { class: 'set-card-title', text: title }),
    hint ? el('p', { class: 'dev-group-hint', text: hint }) : null,
    ...kids,
  ]);
}

/** A row of a card that holds one thing of its own (a tick, a notice, a key box). */
const plain = (cls, ...kids) => el('div', { class: `ui-setting ${cls}` }, kids);

/** Mount into `host`. deps: { api?, toast, confirm(msg, opts), role, isProtected } */
export function mountBackups(host, deps = {}) {
  const api = deps.api || realApi;
  const toast = deps.toast || (() => {});
  const ask = deps.confirm || (async () => true);
  host.textContent = '';
  const owner = deps.role === 'admin' || deps.role == null;   // admin_system; the server decides
  if (!owner) {
    host.append(el('p', { class: 'dev-group-hint', text: t('bkp.owner_only') }));
    return;
  }

  const summary = el('p', { class: 'dev-group-hint bkp-summary', role: 'status' });
  const pending = el('div', { class: 'bkp-pending' });
  pending.hidden = true;
  const trouble = el('div', { class: 'bkp-trouble', role: 'alert' });
  const list = card();
  list.classList.add('bkp-list');
  const pass = el('input', { type: 'password', class: 'ui-input', autocomplete: 'new-password',
    placeholder: t('bkp.passphrase_placeholder') });
  const mediaTick = check({ id: 'bkp-media', label: t('bkp.include_media') });
  const media = mediaTick.input;
  const now = button({ text: t('bkp.now'), kind: 'primary' });
  const keyBox = plain('bkp-key');
  keyBox.setAttribute('role', 'alert');
  keyBox.hidden = true;
  const msg = result();
  const reEnter = plain('bkp-re-enter');
  reEnter.setAttribute('role', 'status');
  reEnter.hidden = true;
  const revealBtn = button({ text: t('bkp.reveal') });
  revealBtn.classList.add('bkp-reveal-btn');
  revealBtn.hidden = true;
  const revealHost = el('div', { class: 'bkp-reveal-host' });
  // 4.3 Fable: a second Admin sees the button, switched off, with the reason (not nothing).
  const revealNote = el('p', { class: 'ui-setting__desc bkp-reveal-note', hidden: '', text: t('bkp.reveal_owner_only') });
  revealBtn.addEventListener('click', () => openReveal());

  const refreshBtn = button({ text: t('bkp.refresh') });
  refreshBtn.classList.add('bkp-refresh');
  refreshBtn.addEventListener('click', () => refresh());

  async function refresh() {
    let d;
    try { d = await api.backups(); } catch (e) { list.replaceChildren(plain('bkp-none', el('p', { class: 'ui-error', role: 'alert', text: errorText(e) }))); return; }
    summary.textContent = scheduleSummary(d.schedule);
    const bad = [scheduleTrouble(d.schedule)];
    const ownerOnly = !!(d.schedule && d.schedule.generated_key) && deps.isProtected === false;
    revealBtn.hidden = !offerReveal(d.schedule, deps.isProtected) && !ownerOnly;
    revealBtn.disabled = ownerOnly;
    revealNote.hidden = !ownerOnly;
    const again = reEnterText(d.schedule && d.schedule.last_restore && d.schedule.last_restore.re_enter);
    reEnter.hidden = !again;
    reEnter.replaceChildren(el('p', { class: 'ui-setting__desc', text: again }));
    list.replaceChildren(...(d.backups.length ? d.backups.map(backupRow) : [plain('bkp-none', el('p', { class: 'ui-setting__desc', text: t('bkp.none') }))]));
    try {
      const p = await api.pendingRestore();
      pending.hidden = !p.pending;
      if (p.error) bad.push(t('bkp.restore_failed', { message: p.error }));
      if (p.pending) {
        const cancel = button({ text: t('bkp.cancel_restore'), onClick: async () => { await api.cancelPendingRestore(); toast(t('bkp.restore_cancelled')); refresh(); } });
        pending.replaceChildren(band({ state: 'warn', text: `${t('bkp.restore_staged_title')} ${t('bkp.restore_staged', { source: p.source || '' })}`, action: cancel }));
      }
    } catch { pending.hidden = true; }
    trouble.replaceChildren(...bad.filter(Boolean).map((text) => band({ state: 'warn', text })));
  }

  /** One backup: name, kind and tier pills, size and date; Verify, Restore, Delete (last). */
  function backupRow(b) {
    const a = actionsFor(b);
    const need = () => (a.needsPassphrase ? (pass.value.trim() || null) : null);
    const verify = a.verify ? button({ text: t('bkp.verify'), onClick: async () => {
      try {
        const r = await api.verifyBackup(b.id, need());
        toast(t('bkp.verified', { files: r.files || 0 }));
      } catch (e) { toast(errorText(e), true); }
    } }) : null;
    const restore = a.restore ? button({ text: t('bkp.restore'), onClick: async () => {
      if (!await ask(t('bkp.restore_confirm', { name: b.name }), { okText: t('bkp.restore'), danger: true })) return;
      try {
        const out = await api.restoreBackup(b.id, need());
        toast(out.message || t('bkp.restore_staged_toast'));
        const missing = reEnterText(out.re_enter, 'bkp.re_enter_staged');
        if (missing) msg.say(missing);
        refresh();
      } catch (e) { toast(errorText(e), true); }
    } }) : null;
    const remove = a.remove ? button({ text: t('bkp.delete'), kind: 'danger', onClick: async () => {
      if (!await ask(t('bkp.delete_confirm', { name: b.name }), { okText: t('bkp.delete'), danger: true })) return;
      try { await api.deleteBackup(b.id); refresh(); } catch (e) { toast(errorText(e), true); }
    } }) : null;
    if (verify) verify.setAttribute('aria-label', t('bkp.verify_aria', { name: b.name }));
    if (restore) restore.setAttribute('aria-label', t('bkp.restore_aria', { name: b.name }));
    if (remove) remove.setAttribute('aria-label', t('bkp.delete_aria', { name: b.name }));
    const r = row({
      label: b.name,
      hint: `${fileSize(b.size)} · ${fullTimestamp(b.created)}${b.encrypted ? ` · ${t('bkp.encrypted')}` : ''}`,
      badges: [el('span', { class: 'ui-badge', text: kindLabel(b.kind) }),
        tierLabel(b) ? el('span', { class: 'ui-badge ui-badge--info bkp-tier', text: tierLabel(b) }) : null],
      control: actions(verify, restore, remove),
    });
    r.classList.add('bkp-row');
    r.dataset.backup = b.id;
    return r;
  }

  now.addEventListener('click', async () => {
    now.disabled = true;
    msg.say(t('bkp.working'));
    try {
      const r = await api.createBackup({ ...(pass.value.trim() ? { passphrase: pass.value.trim() } : {}),
        include_media: media.checked });
      msg.say(t('bkp.done', { name: r.backup.name }), true);
      if (r.recovery_key) showKey(r.recovery_key);
      pass.value = '';
      await refresh();
    } catch (e) { msg.say(errorText(e), false); }
    finally { now.disabled = false; }
  });

  function showKey(key) {
    keyBox.hidden = false;
    keyBox.textContent = '';
    const input = el('input', { type: 'text', readonly: '', class: 'ui-input bkp-key-input', value: key, 'aria-label': t('bkp.key_label') });
    const copy = button({ text: t('bkp.copy'), onClick: async () => {
      try { await navigator.clipboard.writeText(key); toast(t('bkp.copied')); } catch { input.select(); }
    } });
    const done = button({ text: t('bkp.key_saved'), onClick: () => { keyBox.hidden = true; keyBox.textContent = ''; } });
    keyBox.append(el('h4', { class: 'set-card-title', text: t('bkp.key_title') }), el('p', { class: 'ui-setting__desc', text: t('bkp.key_note') }), input, actions(copy, done));
    input.focus();
  }

  // ---- show the generated recovery key again (protected Admin, credential re-entered)
  function closeReveal() {
    revealHost.textContent = '';          // the key leaves the page with the dialog
    revealBtn.disabled = false;
    revealBtn.focus();
  }

  function openReveal() {
    revealHost.textContent = '';
    revealBtn.disabled = true;
    const titleId = `bkp-reveal-title-${Math.random().toString(36).slice(2, 8)}`;
    const dlg = el('div', { class: 'bkp-key bkp-reveal', role: 'dialog', 'aria-labelledby': titleId });
    const kind = el('select', { class: 'ui-select', 'aria-label': t('bkp.reveal_with') }, [
      el('option', { value: 'pin', text: t('bkp.reveal_pin') }),
      el('option', { value: 'password', text: t('bkp.reveal_password') }),
    ]);
    const cred = el('input', { type: 'password', class: 'ui-input', autocomplete: 'current-password',
      'aria-label': t('bkp.reveal_credential') });
    const err = el('p', { class: 'ui-error bkp-reveal-error', role: 'alert' });
    const go = button({ text: t('bkp.reveal_submit'), kind: 'primary' });
    go.type = 'submit';
    const cancel = button({ text: t('bkp.reveal_cancel') });
    const form = el('form', { class: 'bkp-form' }, [kind, cred, actions(go, cancel)]);
    cancel.addEventListener('click', closeReveal);
    dlg.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeReveal(); });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!cred.value) { cred.focus(); return; }
      go.disabled = true;
      err.textContent = '';
      try {
        const body = revealBody(kind.value, cred.value);
        const out = await (api.revealRecoveryKey ? api.revealRecoveryKey(body) : postReveal(body));
        cred.value = '';
        showRevealed(dlg, titleId, out.recovery_key || '');
      } catch (e) {
        cred.value = '';
        err.textContent = revealError(e);
        go.disabled = false;
        cred.focus();
      }
    });
    dlg.append(el('h4', { class: 'set-card-title', id: titleId, text: t('bkp.reveal_title') }), el('p', { class: 'ui-setting__desc', text: t('bkp.reveal_hint') }), form, err);
    revealHost.append(dlg);
    cred.focus();
  }

  function showRevealed(dlg, titleId, key) {
    dlg.textContent = '';
    const input = el('input', { type: 'text', readonly: '', class: 'ui-input bkp-key-input', value: key, 'aria-label': t('bkp.key_label') });
    const copy = button({ text: t('bkp.copy'), onClick: async () => {
      try { await navigator.clipboard.writeText(key); toast(t('bkp.copied')); } catch { input.select(); }
    } });
    const done = button({ text: t('bkp.key_saved'), onClick: closeReveal });
    dlg.append(el('h4', { class: 'set-card-title', id: titleId, text: t('bkp.key_title') }), el('p', { class: 'ui-setting__desc', text: t('bkp.key_note') }), input, actions(copy, done));
    input.focus();
  }

  // ---- support bundle
  const promptsTick = check({ id: 'bkp-prompts', label: t('bkp.include_prompts') });
  const bundle = button({ text: t('bkp.bundle'), kind: 'primary' });
  bundle.addEventListener('click', async () => {
    bundle.disabled = true;
    try {
      const { blob, name } = await api.supportBundle(promptsTick.input.checked);
      saveBlob(blob, name);
      toast(t('bkp.bundle_done'));
    } catch (e) { toast(errorText(e), true); }
    finally { bundle.disabled = false; }
  });

  // ---- profile data
  const who = el('select', { class: 'ui-select' });
  const exportBtn = button({ text: t('bkp.export'), disabled: true });
  const eraseBtn = button({ text: t('bkp.erase'), kind: 'danger', disabled: true });
  who.addEventListener('change', () => { exportBtn.disabled = eraseBtn.disabled = !who.value; });
  api.people().then((d) => {
    who.append(el('option', { value: '', text: t('bkp.pick_profile') }));
    for (const p of d.profiles || []) who.append(el('option', { value: p.id, text: `${p.name} (${t(`role.${p.role}`)})` }));
  }).catch(() => {});
  exportBtn.addEventListener('click', async () => {
    try { const { blob, name } = await api.exportUser(who.value); saveBlob(blob, name); } catch (e) { toast(errorText(e), true); }
  });
  eraseBtn.addEventListener('click', async () => {
    const name = who.options[who.selectedIndex].text;
    if (!await ask(t('bkp.erase_confirm', { name }), { okText: t('bkp.erase'), danger: true })) return;
    try {
      await api.eraseUser(who.value);
      toast(t('bkp.erased'));
      who.remove(who.selectedIndex); who.value = ''; exportBtn.disabled = eraseBtn.disabled = true;
    } catch (e) { toast(errorText(e), true); }
  });

  // Encrypted backups: a form card (passphrase, the tick, Back up now), then the list card.
  const backupForm = card(
    reEnter,
    row({ id: 'bkp-pass', label: t('bkp.passphrase_label'), control: pass }),
    plain('bkp-tick', mediaTick),
    actions(now, revealBtn, msg),
    plain('bkp-reveal-row', revealNote, revealHost),
    keyBox,
  );
  backupForm.classList.add('sys-form');
  const bundleCard = card(plain('bkp-tick', promptsTick), actions(bundle));
  bundleCard.classList.add('sys-form');
  const profileCard = card(row({ id: 'bkp-who', label: t('bkp.profile_label'), control: who }), actions(exportBtn, eraseBtn));
  profileCard.classList.add('sys-form');

  host.append(
    trouble,
    pending,
    part(t('bkp.encrypted_title'), t('bkp.encrypted_hint'), summary, backupForm, list,
      actions(refreshBtn),
      el('p', { class: 'dev-group-hint bkp-file-hint', text: t('bkp.file_hint') })),
    part(t('bkp.bundle_title'), t('bkp.bundle_hint'), bundleCard),
    part(t('bkp.profile_title'), t('bkp.profile_hint'), profileCard),
  );
  refresh();
}
