import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const main = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../android/app/src/main');
const read = file => readFile(path.join(main, file), 'utf8');

test('the phone opens the player that is built into the app, with no second launcher icon', async () => {
  const manifest = await read('AndroidManifest.xml');
  const shell = await read('java/com/forge/receiver/ShellActivity.kt');
  const screens = await read('assets/web/index.html');
  assert.match(shell, /Intent\(this, com\.limelight\.PcView::class\.java\)/);
  assert.match(shell, /@JavascriptInterface fun openPlayer\(\)/);
  assert.match(manifest, /com\.limelight\.PcView[\s\S]*?<intent-filter tools:node="removeAll"/);
  assert.match(manifest, /networkSecurityConfig/);
  assert.doesNotMatch(manifest, /<queries>/);
  assert.match(screens, /id="player"/);
  assert.match(screens, /has\('openPlayer'\)/);
});

test('the build is set up as one app with Moonlight as a library module inside it', async () => {
  const root = path.resolve(main, '../../..');
  const gradle = await readFile(path.join(root, 'app/build.gradle.kts'), 'utf8');
  const settings = await readFile(path.join(root, 'settings.gradle.kts'), 'utf8');
  const moon = await readFile(path.join(root, 'moonlight/app/build.gradle'), 'utf8');
  assert.match(gradle, /implementation\(project\(":moonlight"\)\)/);
  assert.match(gradle, /isCoreLibraryDesugaringEnabled = true/);
  assert.match(settings, /include\(":moonlight"\)/);
  assert.match(moon, /apply plugin: 'com\.android\.library'/);
  assert.doesNotMatch(moon, /applicationId|productFlavors/);
  assert.match(moon, /dir\("\.\.\/libs"\)/);
});

test('the video screen asks for the smallest buffering and never fails if unsupported', async () => {
  const screens = await read('assets/web/index.html');
  assert.match(screens, /jitterBufferTarget/);
  assert.match(screens, /playoutDelayHint/);
  const at = screens.indexOf('jitterBufferTarget');
  assert.match(screens.slice(at - 200, at + 400), /try \{/);
});
