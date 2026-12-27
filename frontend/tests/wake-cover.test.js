// The cover of a wake check (body.revalidating) and what lies above it: tests/e2e/lock_resume_coldstart.py
// looks at the real page; these pin the rules it depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const CSS = readFileSync(join(STATIC, 'app.css'), 'utf8');
const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');

test('the cover hides the top layer and everything outside #app, whatever it sets itself', () => {
  const rule = /body\.revalidating > :not\(#app\), body\.revalidating > :not\(#app\) \*,\s*body\.revalidating :is\(dialog, \[popover\], :fullscreen\), body\.revalidating :is\(dialog, \[popover\], :fullscreen\) \* \{\s*visibility: hidden !important; transition: none !important;/;
  assert.match(CSS, rule);
  assert.match(CSS, /body\.revalidating ::backdrop \{ visibility: hidden !important;/);
});

test('keys are stopped first of all, and a lock is finished before the cover goes', () => {
  assert.match(MAIN, /if \(!covered\(\)\) return;[\s\S]{0,260}e\.stopImmediatePropagation\(\);[\s\S]{0,140}\}, true\);/);
  const check = MAIN.slice(MAIN.indexOf('const revalidate ='), MAIN.indexOf('revalTimer = setTimeout'));
  const at = ['await signInRequired();', 'await handleLocked();', 'await sessionSettled();', 'window.location.reload();', 'uncover();'].map((x) => check.indexOf(x));
  assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), String(at));
  assert.match(MAIN, /function handleLocked\(\) \{[\s\S]*?return lockToTarget\(\{ reason: idleFor/);
});

test('a second caller gets the promise of the lock or the gate that is running', () => {
  assert.match(MAIN, /lockRun \|\|= runLock\(options\)\.finally/);
  assert.match(MAIN, /if \(gateBusy\) return gateRun;/);
  assert.match(MAIN, /const sessionSettled = \(\) => Promise\.all\(\[lockRun, gateRun, reconcileRun\]\);/);
});
