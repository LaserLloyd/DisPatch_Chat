// The cover of a wake check (body.revalidating) and what lies above it: tests/e2e/lock_resume_coldstart.py
// looks at the real page; these pin the rules it depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (p) => readFileSync(join(STATIC, p), 'utf8');
const CSS = read('wake-cover.css');
const COVER = read('js/wake-cover.js');
const SDK = read('js/app-sdk.js');
const MAIN = read('js/main.js');

test('the cover hides the top layer and everything outside #app, whatever it sets itself', () => {
  const rule = /body\.revalidating > :not\(#app\), body\.revalidating > :not\(#app\) \*,\s*body\.revalidating :is\(dialog, \[popover\], :fullscreen\), body\.revalidating :is\(dialog, \[popover\], :fullscreen\) \* \{\s*visibility: hidden !important; transition: none !important;/;
  assert.match(CSS, rule);
  assert.match(CSS, /body\.revalidating ::backdrop \{ visibility: hidden !important;/);
});

test('keys are stopped first of all; the cover goes last, and a failure starts the page over', () => {
  assert.match(COVER, /if \(!covered\(\)\) return;[\s\S]{0,260}e\.stopImmediatePropagation\(\);[\s\S]{0,140}\}, true\);/);
  const check = COVER.slice(COVER.indexOf('const check ='), COVER.indexOf('timer = setTimeout'));
  const at = ['cover();', 'await settled(s);', 'restart();', 'uncover();'].map((x) => check.indexOf(x));
  assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), String(at));
});

test('the shell: a lock is finished before the page may be seen, and other windows are told', () => {
  const own = MAIN.slice(MAIN.indexOf('const wake = createWakeCover({'), MAIN.indexOf('focus: (hadSplit, had)'));
  const at = ['await signInRequired();', 'await handleLocked();', 'await sessionSettled();'].map((x) => own.indexOf(x));
  assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), String(at));
  assert.match(MAIN, /function handleLocked\(\) \{[\s\S]*?return lockToTarget\(\{ reason: idleFor/);
  assert.match(MAIN, /async function reboot\([^)]*\) \{\n  announceSession\(\);/);
  assert.match(read('index.html'), /href="\/static\/wake-cover\.css\?v=1"/);
});

test('an app page in its own window: only there, and never shown again for anybody else', () => {
  const own = SDK.slice(SDK.indexOf('export function ownWindow'), SDK.indexOf('// Test hook'));
  assert.match(own, /if \(typeof document === 'undefined' \|\| inFrame\(\)\) return null;/);
  assert.match(own, /await first;\s+if \(who\(s\) !== mine\) throw/);
  assert.match(own, /onSessionNews\(\(\) => \{[^\n]*again\(\);/);
  assert.match(readFileSync(join(STATIC, '..', '..', 'apps', 'imagestudio', 'static', 'index.html'), 'utf8'), /wake-cover\.css\?v=1/);
  const studio = readFileSync(join(STATIC, '..', '..', 'apps', 'imagestudio', 'static', 'studio.js'), 'utf8');
  assert.match(studio, /export async function mount\([^\n]*\{\n  ownWindow\(\);/);
});

test('a second caller gets the promise of the lock or the gate that is running', () => {
  assert.match(MAIN, /lockRun \|\|= runLock\(options\)\.finally/);
  assert.match(MAIN, /if \(gateBusy\) return gateRun;/);
  assert.match(MAIN, /const sessionSettled = \(\) => Promise\.all\(\[lockRun, gateRun, reconcileRun\]\);/);
});
