// Settings builders (UI-STANDARD.md); callers pass translated text.
import { el } from './util.js?v=24';

const isField = (n) => /^(INPUT|SELECT|TEXTAREA)$/.test(n?.tagName);
const kids = (a) => a.flat().filter((c) => c != null);
const MORE = { sub: 'settings-sub', adv: 'settings-adv', notes: 'settings-notices', more: 'set-more' };
const PILL = { ok: 'success', warn: 'warning', bad: 'danger', idle: 'idle', info: 'info' };
const BTN = { primary: 'btn-primary', danger: 'btn-secondary danger' };
const p = (c, text) => (text ? el('p', { class: c, text }) : null);
function input(type, cls, o) {
  const i = el('input', { type, class: cls, id: o.id, name: o.name, value: o.value, role: o.role, 'aria-label': o.aria });
  Object.assign(i, { checked: !!o.checked, disabled: !!o.disabled });
  const r = type === 'radio';
  if (o.onChange) i.addEventListener('change', () => { if (!r || i.checked) o.onChange(r ? o.value : i.checked, i); });
  return i;
}
const option = (i, o) => el('label', { class: 'ui-check' }, [i, el('span', { text: o.label }),
  o.hint ? el('small', { class: 'ui-check__hint', text: o.hint }) : null]);
/** Titled section. */
export function section({ id, anchor, title, hint } = {}, ...children) {
  const h = id ? `${id}-h` : null;
  return el('section', { class: 'dev-group', id, 'data-anchor': anchor, 'aria-labelledby': h },
    [el('h3', { class: 'dev-group-title', id: h, text: title }), p('dev-group-hint', hint), ...kids(children)]);
}
/** Card of rows. */
export const card = (...rows) => el('div', { class: 'ui-settings' }, kids(rows));
/** Setting row (label for, aria-describedby). */
export function row({ id, label, hint, control, badges } = {}) {
  const ctl = kids([control]);
  const f = isField(ctl[0]) ? ctl[0] : null;
  const cid = id || f?.id || null;
  const did = hint && cid ? `${cid}-desc` : null;
  if (f && cid) f.id = cid;
  if (f && did) f.setAttribute('aria-describedby', did);
  return el('div', { class: 'ui-setting', 'data-kind': f?.type === 'checkbox' ? 'toggle' : null }, [
    el('div', { class: 'ui-setting__text' }, [
      el('div', { class: 'ui-setting__label' }, [el('label', { for: f ? cid : null, text: label }), ...kids([badges])]),
      hint ? el('p', { class: 'ui-setting__desc', id: did, text: hint }) : null]),
    el('div', { class: 'ui-setting__control' }, ctl)]);
}
/** Switch; label = aria-label. */
export const toggle = ({ label, ...o }) => input('checkbox', null, { ...o, role: 'switch', aria: label });
/** Checkbox with text; `.input` is the box. */
export function check(o) {
  const l = option(input('checkbox', 'ui-checkbox', o), o);
  return Object.assign(l, { input: l.firstChild });
}
/** Checkbox list. */
export const checks = (items = [], { inline, legend } = {}) => el('div',
  { class: `set-checks${inline ? ' set-checks--inline' : ''}`, role: 'group', 'aria-label': legend },
  items.map((it) => (it?.nodeType ? it : check(it))));
/** Radio options. */
export const choices = ({ name, legend, value, options, onChange }) => el('div',
  { class: 'set-choices', role: 'radiogroup', 'aria-label': legend },
  options.map((o) => option(input('radio', 'ui-radio',
    { name, value: o.value, disabled: o.disabled, checked: `${o.value}` === `${value}`, onChange }), o)));
/** Drop-down by kind; `.body`. */
export function more({ kind, title, hint, open, id, anchor } = {}, ...body) {
  const b = el('div', { class: kind === 'sub' ? 'settings-sub-body' : null }, kids(body));
  const d = el('details', { class: MORE[kind] || MORE.more, id, 'data-anchor': anchor }, [
    el('summary', {}, [el('span', { text: title }), hint ? el('span', { class: 'settings-sub-hint', text: hint }) : null]), b]);
  return Object.assign(d, { open: !!open, body: b });
}
/** Status pill. */
export const pill = (state, text) => el('span',
  { class: `ui-badge${PILL[state] ? ` ui-badge--${PILL[state]}` : ''}`, 'data-state': state, text });
/** Button: primary, danger, secondary. */
export function button({ id, text, kind, onClick, disabled }) {
  const b = el('button', { type: 'button', id, text, class: BTN[kind] || 'btn-secondary' });
  b.disabled = !!disabled;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}
/** Button row. */
export const actions = (...buttons) => el('div', { class: 'set-actions' }, kids(buttons));
/** Result line: say(text, ok). */
export function result() {
  const r = el('span', { class: 'set-result', role: 'status', 'aria-live': 'polite' });
  r.say = (text, ok) => {
    r.textContent = text;
    if (ok == null) r.removeAttribute('data-state'); else r.dataset.state = ok ? 'ok' : 'bad';
  };
  r.clear = () => r.say('');
  return r;
}
/** Empty state. */
export const empty = ({ title, text, action }) => el('div', { class: 'ui-empty' },
  [p('ui-empty__title', title), p('ui-empty__desc', text), action ? el('div', { class: 'ui-empty__actions' }, [action]) : null]);
/** Page status band. */
export const band = ({ state = 'info', text, action }) => el('div', { class: 'set-band', 'data-state': state, role: 'status' },
  [el('span', { class: 'set-band-text', text }), action || null]);
