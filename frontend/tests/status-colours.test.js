// S8 slice 3: status colours come from the theme's status tokens.
//
// The chat's callouts (> [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION]) used GitHub's
// fixed dark-mode hues, so on a light theme the warning label was amber on white (#d29922,
// about 2.3:1); the System dashboard's light-theme levels were hand-picked literals beside the
// theme's. ThemeForge 2.1's --*-text tokens are each theme's status colour checked for text
// contrast, so both read the same way on all 13 themes.
//
// Run: node --test frontend/tests/status-colours.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8');

test('callouts take the theme status text colours, never a fixed hue', () => {
  const app = read('app.css');
  const want = { note: '--info-text', tip: '--success-text', important: '--text-link', warning: '--warning-text', caution: '--danger-text' };
  for (const [kind, token] of Object.entries(want)) {
    const m = new RegExp(`\\.md-callout--${kind}\\s*\\{([^}]*)\\}`).exec(app);
    assert.ok(m, kind);
    assert.match(m[1], new RegExp(`--callout-color:\\s*var\\(${token}\\)`), `${kind} uses ${token}`);
    assert.doesNotMatch(m[1], /#[0-9a-f]{3,8}\b/i, `${kind} has no hex literal`);
  }
});

test('the System dashboard levels use the status text tokens on every theme', () => {
  const dash = read('dashboard.css');
  for (const [lvl, token] of [['ok', '--success-text'], ['warn', '--warning-text'], ['fail', '--danger-text']]) {
    assert.match(dash, new RegExp(`--lvl-${lvl}:\\s*var\\(${token}\\);`), lvl);
  }
  assert.doesNotMatch(dash.replace(/\/\*[\s\S]*?\*\//g, ''), /light-dark\(#/, 'no fixed light-theme literal');
});

test('the theme defines every status text token the app reads', () => {
  const ui = read('ui-theme/ui-theme.css');
  for (const t of ['--info-text', '--success-text', '--warning-text', '--danger-text', '--text-link']) {
    assert.ok(new RegExp(`${t}\\s*:`).test(ui), t);
  }
});
