// How a bot's messages are drawn (`text_style`): standard, role play, or rules of its own. The
// rules are the kit's JSON (ui-theme/parts/markdown.rules.md); the kit says what is wrong with
// them while they are typed, and a sample shows what they do.

import { t } from './i18n.js?v=5';
import { el } from './util.js?v=25';
import { setHTML } from './trusted-html.js?v=1';
import { renderMarkdown } from './markdown.js?v=47';
import { row } from './settings-ui.js?v=2';

const START = { extends: 'roleplay', rules: [{ name: 'plan', open: '||', close: '||', style: 'accent', hide: true }] };

/** What is typed, read: { style } or { error }, and the kit's list of rules it cannot use. */
export function readRules(text) {
  let style;
  try { style = JSON.parse(text); } catch (e) { return { error: t('chars.text_style_json', { error: e.message }), problems: [] }; }
  if (!style || typeof style !== 'object') return { error: t('chars.text_style_shape'), problems: [] };
  return { style, problems: window.UIComponents.markdown.check(style).map((p) => (p.name ? `${p.name}: ${p.message}` : p.message)) };
}

/** { node, value, error }: `value` is the style to save, `error` why what is typed cannot be. */
export function textStyleField({ id, value = 'standard', disabled = false }) {
  const own = typeof value === 'object' && value !== null;
  const off = disabled ? { disabled: 'disabled' } : {};
  const select = el('select', { class: 'ui-select', id, ...off }, [['standard', t('chars.text_style_standard')],
    ['roleplay', t('chars.text_style_roleplay')], ['custom', t('chars.text_style_custom')]].map(([v, text]) => el('option', { value: v, text })));
  select.value = own ? 'custom' : value;
  const rules = el('textarea', { class: 'ui-input cp-style-rules', id: `${id}-rules`, rows: '8', spellcheck: 'false', dir: 'ltr', 'aria-describedby': `${id}-said`, ...off });
  rules.value = JSON.stringify(own ? value : START, null, 2);
  const rulesLabel = el('label', { for: `${id}-rules`, text: t('chars.text_style_rules') });
  const said = el('div', { class: 'cp-style-said', id: `${id}-said`, role: 'status' });
  const sample = el('div', { class: 'cp-style-sample', dir: 'auto', role: 'group', 'aria-label': t('chars.text_style_sample') });
  const read = () => (select.value === 'custom' ? readRules(rules.value) : { style: select.value, problems: [] });

  function paint() {
    const custom = select.value === 'custom', { style, error, problems } = read();
    rulesLabel.hidden = rules.hidden = said.hidden = !custom;
    rules.toggleAttribute('aria-invalid', !!error);
    if (error) rules.setAttribute('aria-invalid', 'true');
    said.replaceChildren(...(error || problems.length
      ? [error, ...problems].filter(Boolean).map((text) => el('p', { class: 'ui-error', text }))
      : [el('p', { class: 'muted', text: t('chars.text_style_ok') })]));
    if (!error) setHTML(sample, renderMarkdown(t('chars.text_style_sample_text'), { noMedia: true, noLocal: true, style }));
  }
  select.addEventListener('change', paint);
  rules.addEventListener('input', paint);
  paint();
  const node = row({ label: t('chars.text_style'), hint: t('chars.text_style_hint'), control: [select, rulesLabel, rules, said, sample] });
  node.classList.add('cp-block');
  node.dataset.feature = 'text_style';
  return { node, get value() { return read().style; }, get error() { return read().error || ''; } };
}
