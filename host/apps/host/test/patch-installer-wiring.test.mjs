import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAndroidPatch } from '../../../scripts/make-forge-patch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.resolve(here, '..', '..', '..');
const read = (...p) => readFile(path.join(host, ...p), 'utf8');

test('desktop: every patch IPC channel checks the sender and is exposed on the preload bridge', async () => {
  const main = await read('apps/host/src/main.ts'); const preload = await read('apps/host/src/preload.cts');
  for (const channel of ['patch:status', 'patch:choose', 'patch:apply', 'patch:rollback', 'patch:last-result']) {
    const at = main.indexOf(`ipcMain.handle('${channel}'`); assert.ok(at > 0, channel);
    assert.match(main.slice(at, at + 200), /isTrustedSender/, channel);
    assert.ok(preload.includes(`'${channel}'`), `${channel} missing from preload`);
  }
  assert.doesNotMatch(await read('apps/host/src/ui/app.js'), /Updater is not connected/);
});

test('desktop: the apply handler refuses unsigned patches unless the user confirmed, and only uses a staged id', async () => {
  const main = await read('apps/host/src/main.ts');
  const at = main.indexOf("ipcMain.handle('patch:apply'"); const body = main.slice(at, at + 1600);
  assert.match(body, /stagedPatches\.get\(id\)/); assert.match(body, /signature !== 'verified' && acceptUnsigned !== true/);
});

test('desktop: the runner ships in dist and the build no longer copies scripts that do not exist', async () => {
  const copy = await read('apps/host/scripts/copy-static.mjs');
  assert.match(copy, /apply-patch-runner\.mjs/); assert.doesNotMatch(copy, /apply-local-update|apply-update/);
});

test('crash recovery runs before the app starts normally', async () => {
  const main = await read('apps/host/src/main.ts');
  assert.ok(main.indexOf('findInterruptedTransaction') > 0 && main.indexOf('findInterruptedTransaction') < main.indexOf('registerCoverProtocol();'));
});

test('android: picker accepts zips, verification precedes the install prompt, and APK trust checks are kept', async () => {
  const main = await readFile(path.resolve(host, '..', 'android/app/src/main/java/com/forge/receiver/ShellActivity.kt'), 'utf8');
  const mgr = await readFile(path.resolve(host, '..', 'android/app/src/main/java/com/forge/receiver/update/UpdateManager.kt'), 'utf8');
  assert.match(main, /ACTION_OPEN_DOCUMENT/); assert.match(main, /confirmAppUpdate\(app\)/);
  assert.match(main, /NOT_AN_APP_PACKAGE/, 'a zip that is not an app package must fall through to the screen-bundle installer');
  assert.ok(main.indexOf('prepareFromFile') < main.indexOf('UpdateManager.install(this, update.apk)'));
  for (const needle of [/verifyPackage\(context, out\)/, /Checksum mismatch/, /SUPPORTED_ABIS/, /undeclared file/, /not newer than the installed/]) assert.match(mgr, needle);
});

test('android patch builder writes a zip whose manifest matches its APKs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'forge-apk-'));
  const apk = path.join(dir, 'a.apk'); await writeFile(apk, Buffer.from('PK-fake-apk-bytes'));
  const out = path.join(dir, 'p.zip');
  const { manifest } = await buildAndroidPatch({ versionCode: 11, versionName: '0.0.2', apks: [{ abi: 'arm64-v8a', file: apk }, { abi: 'universal', file: apk }], out });
  assert.equal(manifest.product, 'FORGE-Receiver'); assert.equal(manifest.apks.length, 2);
  const listing = execFileSync('unzip', ['-Z1', out]).toString().split('\n').filter(Boolean);
  assert.deepEqual(listing, ['forge-update.json', 'apk/forge-arm64-v8a.apk', 'apk/forge-universal.apk']);
  assert.equal(execFileSync('unzip', ['-tqq', out]).toString().trim(), '');
  assert.equal(JSON.parse(execFileSync('unzip', ['-p', out, 'forge-update.json']).toString()).versionCode, 11);
  await assert.rejects(buildAndroidPatch({ versionCode: 0, apks: [], out }), /version-code/);
});
