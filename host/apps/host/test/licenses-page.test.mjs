import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toPlainText, androidBlock, desktopBlock, readBlock, BEGIN, END } from '../../../scripts/sync-licenses.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const rel = file => readFileSync(path.join(root, file), 'utf8');
const NOTICES = ['THIRD_PARTY_NOTICES.md', 'host/apps/host/THIRD_PARTY_NOTICES.md', 'android/app/src/main/assets/THIRD_PARTY_NOTICES.md'];
const ANDROID_HTML = 'android/app/src/main/assets/web/index.html';
const DESKTOP_HTML = 'host/apps/host/src/ui/index.html';
// Built from pieces so this file does not trip its own scan.
const NAMES = new RegExp('sun' + 'shine|moon' + 'light', 'i');

test('every copy of the notices file is identical', () => {
  const first = rel(NOTICES[0]);
  for (const copy of NOTICES.slice(1)) assert.equal(rel(copy), first, copy);
});

test('both Settings screens show exactly the current notices text', () => {
  const text = toPlainText(rel(NOTICES[0]));
  assert.equal(readBlock(rel(ANDROID_HTML)), androidBlock(text), 'run: node host/scripts/sync-licenses.mjs');
  assert.equal(readBlock(rel(DESKTOP_HTML)), desktopBlock(text), 'run: node host/scripts/sync-licenses.mjs');
});

test('the in-app text credits the programs and hides developer notes', () => {
  const text = toPlainText(rel(NOTICES[0]));
  assert.match(text, NAMES);
  assert.match(text, /FFmpeg/);
  assert.doesNotMatch(text, /Developer notes|Do not copy their code|Do not swap/);
});

test('the two program names appear only in the licenses text, never on screens the person sees', () => {
  // Moonlight and Sunshine now run inside FORGE, so code, build files and the bundled Moonlight source name them.
  // What must stay clean is everything shown to the person: the PC screens and the phone screens and strings.
  const screens = ['host/apps/host/src/ui', 'android/app/src/main/assets/web', 'android/app/src/main/res'];
  const textExt = new Set(['.js', '.html', '.css', '.xml', '.svg', '.json']);
  const hits = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      const relative = path.relative(root, full).split(path.sep).join('/');
      if (!textExt.has(path.extname(name).toLowerCase()) || NOTICES.includes(relative)) continue;
      let body = readFileSync(full, 'utf8');
      const start = body.indexOf(BEGIN), end = body.indexOf(END);
      if (start >= 0 && end > start) body = body.slice(0, start) + body.slice(end + END.length);
      if (NAMES.test(body)) hits.push(relative);
    }
  };
  for (const dir of screens) walk(path.join(root, dir));
  assert.deepEqual(hits, []);
});
