// Settings -> System: the Storage card and the "Generated images: keep" card (4.0 scale round,
// BUILD-PLAN 1.13.4 and 1.13.6). Admin only: the routes answer 403 to anyone else, and main.js
// does not mount the cards for them.
//
//   GET  /api/maintenance/status            last run per step, next run, blocked, running
//   GET  /api/maintenance/storage           size per area, free disk, stray .bak files
//   POST /api/maintenance/storage/refresh   walk the data folder again (202)
//   POST /api/maintenance/run               "Run now" (202)
//   GET  /api/maintenance/images/preview    the dry run: what N months would expire
//   GET/PUT /api/maintenance/retention      the saved setting
//
// No work at import time. `deps` = {api, t, el, toast} so tests can hand in stubs. Both cards are
// built with the Settings builders (settings-ui.js, UI-STANDARD.md): a titled section and one card.

import { section, card as cardOf, row, button, actions, result } from './settings-ui.js?v=1';

/** 1536 -> "1.5 KB". Binary units; whole numbers from MB up read cleaner without a decimal at 100+. */
export function formatBytes(n) {
  let v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  if (i === 0) return `${Math.round(v)} B`;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** The rows of the size table, in display order, with the API's finer areas folded into the
 *  Foundation's labels: reactions = spent + shelf, backups = every tier, database = db + wal. */
export function areaRows(report) {
  const a = (report && report.areas) || {};
  const sum = (...keys) => keys.reduce((s, k) => s + ((a[k] && a[k].bytes) || 0), 0);
  const has = (...keys) => keys.some((k) => a[k] && a[k].bytes != null);
  const rows = [
    ['database', sum('database', 'wal'), has('database', 'wal')],
    ['media', sum('media'), has('media')],
    ['reactions', sum('reactions_spent', 'reactions_shelf'), has('reactions_spent', 'reactions_shelf')],
    ['imagestudio', sum('imagestudio'), has('imagestudio')],
    ['avatars', sum('avatars'), has('avatars')],
    ['avatar_pool', sum('avatar_pool'), has('avatar_pool')],
    ['files', sum('files'), has('files')],
    ['voices', sum('voices'), has('voices')],
    ['backups', sum('backups_6h', 'backups_daily', 'backups_weekly', 'backups_other'), has('backups_6h', 'backups_daily', 'backups_weekly', 'backups_other')],
    ['trash', sum('trash'), has('trash')],
    ['stray', sum('stray_bak'), has('stray_bak')],
    ['rest', sum('other'), has('other')],
  ];
  return rows.filter((r) => r[2]).map(([key, bytes]) => ({ key, bytes }));
}

/** A clean-up step's plain name ("orphan_sweep" -> "Swept up stray files"). The ids are the
 *  server's (maintenance.py STEPS); each has a `storage.step_<id>` string. Without a translator,
 *  or for a step this build has no string for, the id with its underscores opened. */
export function stepLabel(id, t) {
  const plain = String(id || '').replace(/[_.]+/g, ' ');
  if (typeof t !== 'function') return plain;
  const key = `storage.step_${String(id || '').replace(/[^a-z0-9_]/g, '_')}`;
  const v = t(key);
  return v && v !== key && !/^Step /.test(v) ? v : plain;
}

/** The last run's steps that did something or failed, failures first. A step that found nothing
 *  to do is not a line worth reading. */
export function stepRows(lastRun) {
  const all = (lastRun && Array.isArray(lastRun.steps)) ? lastRun.steps : [];
  const steps = all.filter((x) => x.error || (x.rows || 0) > 0);
  return steps.sort((x, y) => (y.error ? 1 : 0) - (x.error ? 1 : 0));
}

/** "2 min 5 s" / "840 ms" for a run's duration. */
export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${Math.round(n)} ms`;
  const s = Math.round(n / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}

const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString();
};

// ------------------------------------------------------------------ Storage card

/** Mount the Storage card into `host` (replaces what an earlier mount left). Returns
 *  {card, stop}: stop() ends the polling (the card also stops itself when it leaves the page). */
export function renderStorageCard(host, deps) {
  if (!host) return null;
  const { api, t, el, toast } = deps;
  for (const old of host.querySelectorAll('[data-anchor="storage"]')) { if (old._stop) old._stop(); old.remove(); }

  const summary = el('span', { class: 'storage-summary', 'aria-live': 'polite' });
  const list = el('ul', { class: 'storage-areas', 'aria-label': t('storage.by_area') });
  const free = el('p', { class: 'ui-setting__desc storage-free' });
  const runBox = el('div', { class: 'storage-run' });
  const stray = el('div', { class: 'storage-stray' });
  const runBtn = button({ text: t('storage.run_now') });
  runBtn.classList.add('storage-run-btn');
  const refreshBtn = button({ text: t('storage.refresh') });
  refreshBtn.classList.add('storage-refresh-btn');
  // Rows: disk use (the bars), the nightly clean-up, then any stray backup files.
  const areas = row({ label: t('storage.by_area'), hint: ' ' });
  areas.querySelector('.ui-setting__desc').replaceChildren(summary);
  areas.querySelector('.ui-setting__text').append(list, free);
  const cleanup = row({ label: t('storage.cleanup'), hint: ' ' });
  cleanup.querySelector('.ui-setting__desc').replaceWith(runBox);
  const card = section({ id: 'storage', anchor: 'storage', title: t('storage.title'), hint: t('storage.sum') },
    cardOf(areas, cleanup, stray), actions(runBtn, refreshBtn));
  card.classList.add('storage-card');
  stray.hidden = true;
  host.append(card);

  let timer = 0;
  let stopped = false;
  let asked = false;          // the first-time folder walk was requested
  const stop = () => { stopped = true; if (timer) { clearTimeout(timer); timer = 0; } };
  card._stop = stop;

  const paint = (status, report) => {
    // sizes
    const rows = areaRows(report);
    const biggest = Math.max(1, ...rows.map((r) => r.bytes));
    list.replaceChildren(...rows.map((r) => el('li', { class: 'storage-area', 'data-area': r.key }, [
      el('span', { class: 'storage-area-name', text: t(`storage.${r.key}`) }),
      el('span', { class: 'storage-area-bar', 'aria-hidden': 'true' }, [
        (() => { const b = el('span', { class: 'storage-area-fill' }); b.style.width = `${Math.max(1, Math.round((r.bytes / biggest) * 100))}%`; return b; })(),
      ]),
      el('span', { class: 'storage-area-size', text: formatBytes(r.bytes) }),
    ])));
    if (report && report.measured_at) {
      summary.textContent = `${t('storage.measured', { when: when(report.measured_at) })} · ${t('storage.total')}: ${formatBytes(report.total_bytes)}`;
    } else {
      summary.textContent = (report && report.scanning) ? t('storage.scanning') : t('storage.never_run');
    }
    free.textContent = (report && report.free_disk_bytes != null)
      ? `${t('storage.free')}: ${formatBytes(report.free_disk_bytes)}` : '';
    // last run, per step
    const last = status && status.last_run;
    const parts = [];
    if (status && status.running) parts.push(el('p', { class: 'storage-running', role: 'status', text: t('storage.running') }));
    else if (status && status.blocked) parts.push(el('p', { class: 'storage-blocked', role: 'status', text: t('storage.blocked') }));
    if (last) {
      parts.push(el('p', { class: 'storage-lastrun' + (last.ok === false ? ' failed' : ''), text: t('storage.last_run', { when: when(last.started), duration: formatDuration(last.ms) }) }));
      const steps = stepRows(last);
      if (!steps.length) {
        parts.push(el('p', { class: 'storage-step-none ui-setting__desc', text: t('storage.step_none') }));
      } else {
        parts.push(el('ul', { class: 'storage-steps' }, steps.map((s) => el('li', { class: 'storage-step' + (s.error ? ' failed' : ''), 'data-step': s.step }, [
          el('span', { class: 'storage-step-name', text: stepLabel(s.step, t) }),
          el('span', { class: 'storage-step-note', text: s.error ? t('storage.step_failed', { step: stepLabel(s.step, t), error: s.error }) : t('storage.step_rows', { count: s.rows || 0 }) }),
        ]))));
      }
    } else if (status && !status.running) {
      parts.push(el('p', { class: 'storage-lastrun', text: t('storage.never_run') }));
    }
    if (status && status.next_run) parts.push(el('p', { class: 'storage-nextrun ui-setting__desc', text: t('storage.next_run', { when: when(status.next_run) }) }));
    runBox.replaceChildren(...parts);
    // stray .bak files: listed, never deleted (a row of the card, only when there are some)
    const files = (report && report.stray) || [];
    stray.hidden = !files.length;
    if (files.length) {
      stray.className = 'ui-setting storage-stray';
      const r = row({ label: t('storage.stray'), hint: t('storage.stray_hint') });
      r.querySelector('.ui-setting__text').append(el('ul', { class: 'storage-stray-list' }, files.map((f) => el('li', {}, [
        el('code', { text: f.name }), el('span', { class: 'storage-area-size', text: ` ${formatBytes(f.bytes)}` }),
      ]))));
      stray.replaceChildren(...r.childNodes);
    } else stray.replaceChildren();
    const busy = !!(status && status.running) || !!(report && report.scanning);
    runBtn.disabled = !!(status && (status.running || status.blocked));
    runBtn.textContent = (status && status.running) ? t('storage.running') : t('storage.run_now');
    refreshBtn.disabled = !!(report && report.scanning);
    return busy;
  };

  const load = async () => {
    if (stopped) return;
    if (!card.isConnected) { stop(); return; }
    let status = null; let report = null;
    try {
      [status, report] = await Promise.all([api.maintenanceStatus(), api.maintenanceStorage()]);
    } catch (e) {
      if (e && e.status === 403) { stop(); card.remove(); return; }
      summary.textContent = (e && e.message) || String(e);
      return;
    }
    if (stopped) return;
    // Nothing measured yet (a fresh install, or the nightly run has not happened): walk the folder once.
    if (report && !report.measured_at && !report.scanning && !asked) {
      asked = true;
      try { await api.maintenanceStorageRefresh(); report = { ...report, scanning: true }; } catch { /* the button is still there */ }
    }
    const busy = paint(status, report);
    if (busy) timer = setTimeout(load, 3000);
  };

  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true;
    try { await api.maintenanceRun(); toast(t('storage.started')); } catch (e) { toast((e && e.message) || String(e), true); }
    stop(); stopped = false; load();
  });
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try { await api.maintenanceStorageRefresh(); } catch (e) { toast((e && e.message) || String(e), true); }
    stop(); stopped = false; load();
  });

  const ready = load();
  return { card, stop, ready };
}

// ------------------------------------------------------------------ Generated images card

export const MONTHS_DEFAULT = 12;
export const MONTHS_MIN = 1;
export const MONTHS_MAX = 120;

/** The months field as the API wants it, or null when it is not a whole number in range. */
export function parseMonths(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= MONTHS_MIN && n <= MONTHS_MAX ? n : null;
}

/** Total of the preview's "protected" counts (they are keyed by reason). */
export function protectedTotal(preview) {
  const p = (preview && preview.protected) || {};
  return Object.values(p).reduce((s, v) => s + (Number(v) || 0), 0);
}

/** The value the card currently shows: 'forever' or the months. */
export function cardValue(mode, monthsRaw) {
  if (mode !== 'months') return { mode: 'forever', months: null };
  return { mode: 'months', months: parseMonths(monthsRaw) };
}

/** Save is allowed for 'forever' (the safe direction) or for months that were previewed as is. */
export function canSave(value, previewed) {
  if (value.mode === 'forever') return true;
  return value.months !== null && !!previewed && previewed.mode === 'months' && previewed.months === value.months;
}

const K_MODE = 'system.retention.images.mode';
const K_MONTHS = 'system.retention.images.months';

export function renderRetentionCard(host, deps) {
  if (!host) return null;
  const { api, t, el, toast } = deps;
  for (const old of host.querySelectorAll('[data-anchor="retention"]')) old.remove();

  const mode = el('select', { id: 'retention-images-mode', class: 'ui-select retention-mode', disabled: 'disabled', 'aria-label': t('retention.images_title') }, [
    el('option', { value: 'forever', text: t('retention.forever') }),
    el('option', { value: 'months', text: t('retention.months') }),
  ]);
  const months = el('input', {
    id: 'retention-images-months', class: 'ui-input retention-months', type: 'number', inputmode: 'numeric',
    min: String(MONTHS_MIN), max: String(MONTHS_MAX), step: '1', value: String(MONTHS_DEFAULT),
    'aria-label': t('retention.months_label'),
  });
  const monthsWrap = el('label', { class: 'retention-months-wrap' }, [months, el('span', { class: 'retention-months-unit', text: t('retention.months_label') })]);
  monthsWrap.hidden = true;
  const check = button({ text: t('retention.check') });
  check.classList.add('retention-check');
  const save = button({ text: t('retention.save'), kind: 'primary', disabled: true });
  save.classList.add('retention-save');
  const res = result();
  res.classList.add('retention-result');
  // One form card (UI-STANDARD 5b): the choice, then Save (the one primary), Check, the result.
  const keepRow = row({ id: 'retention-images-mode', label: t('retention.images_title'), hint: t('retention.hint'), control: [mode, monthsWrap] });
  const form = cardOf(keepRow, actions(save, check, res));
  form.classList.add('sys-form');
  const card = section({ id: 'retention', anchor: 'retention', title: t('retention.group'), hint: t('retention.trash_note') }, form);
  card.classList.add('retention-card');
  mode.removeAttribute('aria-label');   // the row's label names it
  host.append(card);

  let saved = { mode: 'forever', months: null };
  let previewed = null;           // {mode, months} of the last good preview
  let seq = 0;

  const value = () => cardValue(mode.value, months.value);
  const sync = () => {
    const v = value();
    monthsWrap.hidden = mode.value !== 'months';
    check.disabled = v.mode === 'forever' || v.months === null;
    save.disabled = !canSave(v, previewed)
      || (v.mode === saved.mode && v.months === saved.months);
    months.setAttribute('aria-invalid', mode.value === 'months' && v.months === null ? 'true' : 'false');
  };
  const invalidate = () => { previewed = null; seq += 1; res.clear(); res.classList.remove('retention-error'); sync(); };

  mode.addEventListener('change', () => {
    // N months starts at 12 (the default) when it was just picked
    if (mode.value === 'months' && parseMonths(months.value) === null) months.value = String(MONTHS_DEFAULT);
    invalidate();
  });
  months.addEventListener('input', invalidate);

  check.addEventListener('click', async () => {
    const v = value();
    if (v.mode !== 'months' || v.months === null) return;
    const mine = ++seq;
    check.disabled = true;
    res.say(t('common.loading'));
    try {
      const p = await api.imagePreview(v.months);
      if (mine !== seq) return;               // the field moved on while this was in flight
      previewed = { mode: 'months', months: v.months };
      const exp = p.would_expire || {};
      const kept = protectedTotal(p);
      res.say('');
      res.replaceChildren(
        el('span', { class: 'retention-dry', text: `${t('retention.dry_run', { count: exp.count || 0, size: formatBytes(exp.bytes || 0) })}.` }),
        el('span', { class: 'retention-protected', text: ` ${t('retention.protected', { count: kept })}.` }),
      );
    } catch (e) {
      if (mine !== seq) return;
      previewed = null;
      res.say((e && e.message) || String(e), false);
      res.classList.add('retention-error');
    } finally {
      if (mine === seq) sync();
    }
  });

  save.addEventListener('click', async () => {
    const v = value();
    if (!canSave(v, previewed)) return;
    save.disabled = true;
    try {
      const body = v.mode === 'months'
        ? { [K_MODE]: 'months', [K_MONTHS]: v.months }
        : { [K_MODE]: 'forever' };
      await api.setRetention(body);
      saved = v.mode === 'months' ? { mode: 'months', months: v.months } : { mode: 'forever', months: saved.months };
      toast(t('retention.saved'));
    } catch (e) {
      toast((e && e.message) || String(e), true);
    } finally {
      sync();
    }
  });

  const ready = Promise.resolve(api.retention()).then((r) => {
    const vals = (r && r.values) || {};
    const m = vals[K_MODE] === 'months' ? 'months' : 'forever';
    const n = parseMonths(vals[K_MONTHS]);
    saved = { mode: m, months: m === 'months' ? n : null };
    mode.value = m;
    months.value = String(n || MONTHS_DEFAULT);
    mode.disabled = false;
    sync();
  }).catch((e) => {
    if (e && e.status === 403) card.remove();
    else res.say((e && e.message) || String(e), false);
  });
  sync();
  return { card, ready };
}
