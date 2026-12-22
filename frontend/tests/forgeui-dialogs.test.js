// S8 slice 4: DisPatch's confirm and prompt are ThemeForge's dialogs.
//
// The app's own uiDialog built a <dialog> with no accessible name or description, put focus on
// the dangerous button, and let the Enter that commits a Japanese or Chinese IME composition
// submit a prompt. UIComponents.confirm / .prompt (ThemeForge 2.1) do all three right and draw a
// bottom sheet on a phone, so uiConfirm and uiPrompt hand over to them, with DisPatch's words,
// and keep uiDialog only as the fallback when ui-components.js is not there. Kept as DisPatch's:
// askDialog (counts, an optional third button), the toast (one polite line, the sr-status live
// region), the menus (their own placement and the phone sheet), the settings switches.
// Behaviour in a browser: the drive's "dialogs" surface (capture.py).
//
// Run: node --test frontend/tests/forgeui-dialogs.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const MAIN = readFileSync(join(STATIC, 'js/main.js'), 'utf8');
const KIT = readFileSync(join(STATIC, 'ui-theme/ui-components.js'), 'utf8');

function fnIn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is defined`);
  const open = src.indexOf(') {', start) + 2;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced ${name}`);
}

test('uiConfirm and uiPrompt use UIComponents with DisPatch\'s words, and fall back to uiDialog', async () => {
  // Run the two functions against a fake kit, the way main.js defines them.
  const src = ['const uiKit = () => (typeof window !== \'undefined\' && window.UIComponents) || null;',
    fnIn(MAIN, 'uiConfirm'), fnIn(MAIN, 'uiPrompt')].join('\n');
  const calls = [];
  const window = { UIComponents: {
    confirm: async (o) => { calls.push(['confirm', o]); return true; },
    prompt: async (o) => { calls.push(['prompt', o]); return 'new name'; } } };
  const t = (k) => `T(${k})`;
  const uiDialog = async (o) => { calls.push(['fallback', o]); return 'fb'; };
  const make = new Function('window', 't', 'uiDialog', `const cancelOnBackdrop = (a) => a; ${src}; return { uiConfirm, uiPrompt };`);
  const { uiConfirm, uiPrompt } = make(window, t, uiDialog);
  assert.equal(await uiConfirm('Delete it?', { danger: true, okText: 'Delete', title: 'Delete chat' }), true);
  assert.deepEqual(calls[0], ['confirm', { title: 'Delete chat', label: 'Delete chat', message: 'Delete it?', danger: true, confirmLabel: 'Delete', cancelLabel: 'T(common.cancel)' }]);
  // no title: the dialog is still named in the reader's language, not the library's English default
  await uiConfirm('Sure?');
  assert.equal(calls.at(-1)[1].label, 'T(common.confirm)');
  calls.pop();
  assert.equal(await uiPrompt('Rename', 'old'), 'new name');
  assert.deepEqual(calls[1], ['prompt', { title: 'Rename', value: 'old', confirmLabel: 'T(common.save)', cancelLabel: 'T(common.cancel)' }]);
  const bare = make({}, t, uiDialog);
  assert.equal(await bare.uiConfirm('x'), 'fb');
  assert.equal(calls[2][0], 'fallback', 'no kit: the app\'s own dialog');
});

test('the library dialog has what the app\'s lacked: a name, a description, IME-safe Enter, a safe default', () => {
  assert.match(KIT, /dialog\.setAttribute\('aria-labelledby', h\.id\)/);
  assert.match(KIT, /dialog\.setAttribute\('aria-describedby', body\.id\)/);
  assert.match(KIT, /e\.key === 'Enter' && !e\.isComposing && e\.keyCode !== 229/);
  assert.match(KIT, /o\.danger \? actions\.firstChild : ok/, 'a danger confirm starts on Cancel');
  const old = fnIn(MAIN, 'uiDialog');
  assert.doesNotMatch(old, /aria-labelledby/, 'documents why: the fallback has no accessible name');
});

test('the app\'s .ui-dialog rule is scoped to its own dialogs, so the library dialog keeps its padding', () => {
  const css = readFileSync(join(STATIC, 'app.css'), 'utf8');
  assert.doesNotMatch(css, /(^|\n)\.ui-dialog \{/, 'a bare .ui-dialog rule set the library dialog\'s padding to 0');
  assert.match(css, /\n\.ui-dialog\.dp-dialog \{[^}]*padding: 0;/);
  assert.match(MAIN, /el\('dialog', \{ class: 'ui-dialog dp-dialog' \}\)/);
  assert.match(readFileSync(join(STATIC, 'js/railmenu.js'), 'utf8'), /class: 'ui-dialog dp-dialog rail-arrange'/);
});

test('the library\'s own words follow the reader\'s language: at start and on a switch', () => {
  assert.match(MAIN, /const syncKitWords = \(\) => \{ uiKit\(\)\?\.loadLocale\?\.\(document\.documentElement\.lang \|\| 'en'\); \};\s*document\.addEventListener\('i18n:change', syncKitWords\);\s*syncKitWords\(\);/);
  const sw = readFileSync(join(STATIC, 'sw.js'), 'utf8');
  for (const l of ['ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh']) {
    assert.ok(sw.includes(`'/static/ui-theme/locales/${l}.json'`), `${l} is precached, so it is there offline`);
    const words = JSON.parse(readFileSync(join(STATIC, `ui-theme/locales/${l}.json`), 'utf8'));
    for (const k of ['close', 'dismiss', 'copied', 'confirm']) assert.ok(words[k], `${l}.${k}`);
  }
});
