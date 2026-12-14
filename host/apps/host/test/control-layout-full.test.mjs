import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CONTROL_CATALOG, GAMEPAD_AXES, GAMEPAD_BUTTONS, createDefaultLayout, validateControlLayout } from '../../../packages/shared/dist/index.js';

const here = new URL('./', import.meta.url);
const candidates = ['../../../../android/', '../../../android/', '../../receiver/android/'].map(p => new URL(`${p}app/src/main/java/com/forge/receiver/`, here));
const androidRoot = candidates.find(u => fs.existsSync(new URL('gameplay/ControlLayout.kt', u)));
const readKt = rel => fs.readFileSync(new URL(rel, androidRoot), 'utf8');
const hasAndroid = Boolean(androidRoot);

test('default layout is the full controller and is valid', () => {
  const layout = createDefaultLayout('action');
  assert.equal(validateControlLayout(layout), true);
  const ids = layout.controls.map(c => c.id).sort();
  assert.deepEqual(ids, ['a', 'b', 'dpad', 'l1', 'l2', 'l3', 'lstick', 'r1', 'r2', 'r3', 'rstick', 'select', 'start', 'x', 'y']);
});

test('every control sends something the PC virtual controller understands', () => {
  for (const c of CONTROL_CATALOG) {
    if (c.type === 'dpad') continue; // sends DpadUp/Down/Left/Right, checked below
    if (c.type === 'stick') {
      assert.ok(GAMEPAD_AXES.includes(`${c.action}X`) && GAMEPAD_AXES.includes(`${c.action}Y`), `${c.id}: ${c.action}X/Y is not a PC axis`);
    } else {
      assert.ok(GAMEPAD_BUTTONS.includes(c.action), `${c.id}: ${c.action} is not a PC button`);
    }
  }
  for (const dir of ['DpadUp', 'DpadDown', 'DpadLeft', 'DpadRight']) assert.ok(GAMEPAD_BUTTONS.includes(dir));
});

test('default controls do not overlap each other', () => {
  const rects = CONTROL_CATALOG.map(c => ({ id: c.id, l: c.x, t: c.y, r: c.x + c.width, b: c.y + c.height }));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    const overlap = a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    assert.equal(overlap, false, `${a.id} overlaps ${b.id}`);
  }
});

test('default controls stay clear of the top-right Exit button', () => {
  // Exit is ~84dp wide plus 12dp margins on a screen at least 640dp wide: the right 15% of the top 16%.
  for (const c of CONTROL_CATALOG) assert.ok(!(c.x + c.width > 0.85 && c.y < 0.16), `${c.id} sits under Exit`);
});

test('Android catalog matches the shared catalog exactly', { skip: !hasAndroid && 'Android source not found next to host' }, () => {
  const src = readKt('gameplay/ControlLayout.kt');
  const re = /ControlLayoutItem\("([^"]+)","([^"]+)","([^"]+)","([^"]+)",([\d.]+)f,([\d.]+)f,([\d.]+)f,([\d.]+)f,([\d.]+)f,(\d+)\)/g;
  const kotlin = [...src.matchAll(re)].map(m => ({ id: m[1], type: m[2], action: m[3], label: m[4], x: +m[5], y: +m[6], width: +m[7], height: +m[8], opacity: +m[9], z: +m[10] }));
  assert.equal(kotlin.length, CONTROL_CATALOG.length);
  for (const k of kotlin) {
    const shared = CONTROL_CATALOG.find(c => c.id === k.id);
    assert.ok(shared, `Kotlin has ${k.id} but shared does not`);
    assert.deepEqual(k, { ...shared });
  }
});

const readScreens = () => fs.readFileSync(new URL('../../../assets/web/index.html', androidRoot), 'utf8');

test('Screens send axes for sticks and zero them when released', { skip: !hasAndroid && 'Android source not found next to host' }, () => {
  const html = readScreens();
  assert.match(html, /frame\('gamepad-axis', 'move', code, v\)/);
  assert.match(html, /axis\(c\.action \+ 'X'/);
  assert.match(html, /axis\(c\.action \+ 'Y'/);
  assert.match(html, /axis\(c\.action \+ 'X', 0, true\)/, 'held axes must be zeroed when a touch ends');
});

test('Android layout rules keep every control on screen and within the 24 control limit', { skip: !hasAndroid && 'Android source not found next to host' }, () => {
  const ops = readKt('gameplay/ControlLayout.kt');
  assert.match(ops, /const val MAX_CONTROLS = 24/);
  assert.match(ops, /coerceIn\(0f, 1f - it\.width\)/);
  assert.match(ops, /coerceIn\(0f, 1f - it\.height\)/);
  const store = readKt('gameplay/ControlLayoutStore.kt');
  assert.match(store, /ControlLayoutOps\.fromJson\(raw\) \?: DefaultLayouts\.action\(\)/, 'a damaged save must fall back to the default');
  const shell = readKt('ShellActivity.kt');
  assert.match(shell, /ControlLayoutStore\.load\(this@ShellActivity\)/);
});

test('Android reconnect asks the LAN for the PC before using saved addresses', { skip: !hasAndroid && 'Android source not found next to host' }, () => {
  const shell = readKt('ShellActivity.kt');
  assert.match(shell, /LanDiscovery\.findAll\(/);
  const lan = readKt('network/LanDiscovery.kt');
  assert.match(lan, /DISCOVERY_PORT = 48601/);
  assert.match(lan, /FORGE-DISCOVER\/1/);
  assert.match(lan, /isHomeNetworkAddress\(sourceAddress\)/);
});

test('PS style only changes labels; Android keeps sending Xbox codes', { skip: !hasAndroid && 'Android source not found next to host' }, () => {
  const src = readKt('gameplay/ControlLayout.kt');
  for (const code of ['u2715', 'u25CB', 'u25A1', 'u25B3']) assert.match(src, new RegExp(code));
  const html = readScreens();
  assert.match(html, /style === 'ps' && PS\[c\.action\] \? PS\[c\.action\] : c\.label/, 'PS style must only change the label text');
  assert.match(html, /\\u2715/);
});
