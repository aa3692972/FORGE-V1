import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const main = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'), '../android/app/src/main');
async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full)); else out.push(full);
  }
  return out;
}

// AAPT2 fails the whole APK build on one unresolved @color/@string/@style/@drawable/@mipmap reference,
// and the Android project has never been compiled, so this static check catches that class of mistake early.
test('every Android XML resource reference resolves to something that exists', async () => {
  const files = await walk(path.join(main, 'res'));
  const xml = [...files.filter(f => f.endsWith('.xml')), path.join(main, 'AndroidManifest.xml')];
  const defined = new Set();
  // Resources from the built-in player (Moonlight library module) are merged into the app, so they count as defined.
  const moonRes = path.join(main, '../../../moonlight/app/src/main/res');
  const libFiles = await walk(moonRes);
  const definers = [...files.map(f => [f, path.join(main, 'res')]), ...libFiles.map(f => [f, moonRes])];
  for (const [file, base] of definers) {
    const rel = path.relative(base, file).split(path.sep);
    const folder = rel[0].replace(/-.*$/, '');
    if (['drawable', 'mipmap', 'layout'].includes(folder)) defined.add(`${folder}/${path.basename(file).replace(/\.[^.]+$/, '')}`);
    if (folder === 'values') {
      const text = await readFile(file, 'utf8');
      for (const m of text.matchAll(/<(color|string|style|dimen|integer|bool)\s+name="([^"]+)"/g)) defined.add(`${m[1]}/${m[2]}`);
    }
  }
  const missing = [];
  for (const file of xml) {
    const text = await readFile(file, 'utf8');
    for (const m of text.matchAll(/@(color|string|style|dimen|drawable|mipmap|layout)\/([A-Za-z0-9_.]+)/g)) {
      if (!defined.has(`${m[1]}/${m[2]}`) && !defined.has(`${m[1]}/${m[2].replace(/\./g, '_')}`)) missing.push(`${path.basename(file)} -> @${m[1]}/${m[2]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('no WebRTC library is bundled: the WebView screens make the video connection', async () => {
  const gradle = await readFile(path.join(main, '../../build.gradle.kts'), 'utf8');
  assert.doesNotMatch(gradle, /webrtc-sdk/);
  const client = await readFile(path.join(main, 'java/com/forge/receiver/network/ReceiverSignalingClient.kt'), 'utf8');
  assert.doesNotMatch(client, /org\.webrtc/);
});
