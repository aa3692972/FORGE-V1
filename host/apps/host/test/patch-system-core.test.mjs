import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm, stat, realpath } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildForgeContext,
  normalizePatchPath,
  parseForgePatch,
  prepareForgePatch,
  applyPreparedPatch,
  rollbackPreparedPatch,
  sha256Hex,
  PATCH_TEXT_HEADER,
} from '../dist/patch-system/core.js';

async function makeForgeWorkspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forge-patch-v2-'));
  await mkdir(path.join(root, 'apps/host/src/ui'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'forge-prototype', private: true }));
  await writeFile(path.join(root, 'apps/host/package.json'), JSON.stringify({ name: '@forge/host' }));
  await writeFile(path.join(root, 'apps/host/src/main.ts'), 'export const main = true;\n');
  await writeFile(path.join(root, 'apps/host/src/ui/index.html'), '<html></html>\n');
  await writeFile(path.join(root, 'apps/host/src/feature.ts'), 'export const value = 1;\r\nexport const stable = true;\r\n');
  await writeFile(path.join(root, 'README.md'), '# FORGE\n');
  await writeFile(path.join(root, '.env'), 'GEMINI_API_KEY="not-a-real-key-just-a-test-value"\n');
  await writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await mkdir(path.join(root, 'node_modules/package'), { recursive: true });
  await writeFile(path.join(root, 'node_modules/package/index.js'), 'not source');
  await writeFile(path.join(root, 'oversized.ts'), 'x'.repeat(300 * 1024));
  return root;
}

function makeV2Patch(filePath, before, replacement, summary = 'Update feature') {
  return `${PATCH_TEXT_HEADER}\n\`\`\`json\n${JSON.stringify({
    format: 'forge-patch-v2',
    description: 'Patch core test',
    files: [{ path: filePath, baseSha256: sha256Hex(Buffer.from(before)), summary, content: replacement }],
  }, null, 2)}\n\`\`\`\n`;
}

test('path validation rejects traversal, Windows special names, protected paths and binary targets', () => {
  for (const value of ['../package.json', '/outside.ts', 'C:/outside.ts', 'apps\\host\\src\\main.ts', 'CON.ts', 'apps/host/src/patch-system/core.ts', 'scripts/forge-patch-kit.ps1', 'scripts/forge-patch-runner.mjs', 'package.json', 'apps/host/package.json', '.env', 'assets/game.exe']) {
    assert.throws(() => normalizePatchPath(value), undefined, `expected rejection for ${value}`);
  }
  assert.equal(normalizePatchPath('apps/host/src/feature.ts'), 'apps/host/src/feature.ts');
  assert.equal(normalizePatchPath('docs/feature notes.md'), 'docs/feature notes.md');
});

test('context scan uses full hashes, is bounded, excludes secrets/lockfiles/dependencies and does not reveal the local workspace path', async () => {
  const root = await makeForgeWorkspace();
  try {
    const bundle = await buildForgeContext(root);
    assert.equal(bundle.workspace, await realpath(root));
    assert.match(bundle.text, /^=== FORGE-CONTEXT v2 ===/);
    assert.match(bundle.text, /baseSha256=[0-9a-f]{64}/);
    assert.ok(!bundle.text.includes(root), 'local file-system path must not be sent to the AI provider');
    assert.ok(!bundle.text.includes('not-a-real-key-just-a-test-value'));
    assert.ok(!bundle.text.includes('lockfileVersion'));
    assert.ok(!bundle.text.includes('not source'));
    assert.ok(bundle.skipped.some(item => item.path === '.env'));
    assert.ok(bundle.skipped.some(item => item.path === 'oversized.ts'));
    assert.ok(bundle.bytes <= 3 * 1024 * 1024);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('v2 parser handles markdown fences and braces/newlines in string contents', () => {
  const before = 'export const value = 1;\r\nexport const stable = true;\r\n';
  const replacement = 'export const value = 2;\nexport const message = "{ not json }";\n';
  const patch = parseForgePatch(makeV2Patch('apps/host/src/feature.ts', before, replacement));
  assert.equal(patch.format, 'forge-patch-v2');
  assert.equal(patch.files[0].content, replacement);
  assert.equal(patch.files[0].baseSha256, sha256Hex(Buffer.from(before)));
});

test('legacy v1 input remains importable but passes through the new patch validation pipeline', async () => {
  const root = await makeForgeWorkspace();
  try {
    const original = await readFile(path.join(root, 'apps/host/src/feature.ts'));
    const base = sha256Hex(original).slice(0, 16);
    const legacy = `FORGE-PATCH v1\nDESCRIPTION: legacy compatibility\n<<<FILE path=apps/host/src/feature.ts base=${base} summary="Legacy update">>>\nexport const value = 3;\nexport const stable = true;\n<<<END FILE>>>\n`;
    const prepared = await prepareForgePatch(root, legacy);
    assert.equal(prepared.review.files.length, 1);
    assert.equal(prepared.files[0].contents.toString(), 'export const value = 3;\r\nexport const stable = true;\r\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('patch validation rejects stale hashes, duplicate case paths, engine updates and invalid UTF-8 replacements', async () => {
  const root = await makeForgeWorkspace();
  try {
    const file = path.join(root, 'apps/host/src/feature.ts');
    const original = await readFile(file);
    const stale = makeV2Patch('apps/host/src/feature.ts', 'old content', 'new content');
    await assert.rejects(prepareForgePatch(root, stale), /source file changed/i);

    const duplicate = {
      format: 'forge-patch-v2', description: 'duplicate', files: [
        { path: 'apps/host/src/feature.ts', baseSha256: sha256Hex(original), content: 'one', summary: 'one' },
        { path: 'apps/host/src/Feature.ts', baseSha256: sha256Hex(original), content: 'two', summary: 'two' },
      ],
    };
    await assert.rejects(prepareForgePatch(root, duplicate), /case-colliding/i);

    const engine = makeV2Patch('apps/host/src/patch-system/core.ts', 'anything', 'rewrite');
    await assert.rejects(prepareForgePatch(root, engine), /protected/i);
    await assert.rejects(prepareForgePatch(root, makeV2Patch('package.json', 'anything', 'rewrite')), /protected/i);
    const weakHash = { format: 'forge-patch-v2', description: 'weak hash', files: [{ path: 'README.md', baseSha256: sha256Hex(await readFile(path.join(root, 'README.md'))).slice(0, 16), content: '# Edited', summary: 'weak' }] };
    await assert.rejects(prepareForgePatch(root, weakHash), /full 64-character/i);

    const invalid = {
      format: 'forge-patch-v2', description: 'bad encoding', files: [
        { path: 'apps/host/src/feature.ts', baseSha256: sha256Hex(original), content: '\u0000binary', summary: 'bad' },
      ],
    };
    await assert.rejects(prepareForgePatch(root, invalid), /binary/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('apply is transactional, journalled and rollback restores original bytes', async () => {
  const root = await makeForgeWorkspace();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'forge-patch-data-'));
  try {
    const file = path.join(root, 'apps/host/src/feature.ts');
    const original = await readFile(file);
    const prepared = await prepareForgePatch(root, makeV2Patch('apps/host/src/feature.ts', original.toString(), 'export const value = 9;\nexport const stable = true;\n'));
    const applied = await applyPreparedPatch(root, prepared, path.join(dataRoot, 'backups'));
    assert.equal((await readFile(file, 'utf8')).startsWith('export const value = 9'), true);
    const journal = JSON.parse(await readFile(path.join(applied.backup, 'transaction.json'), 'utf8'));
    assert.equal(journal.format, 'forge-patch-transaction-v2');
    assert.equal(journal.state, 'applied-awaiting-approval');
    const restored = await rollbackPreparedPatch(root, applied.backup, prepared.files.map(item => ({ path: item.path, beforeSha256: item.originalHash, afterSha256: item.newHash })), applied.id);
    assert.deepEqual(restored, ['apps/host/src/feature.ts']);
    assert.deepEqual(await readFile(file), original);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('failed multi-file transaction restores already replaced files and leaves an explicit journal state', async () => {
  const root = await makeForgeWorkspace();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'forge-patch-data-'));
  try {
    const firstPath = 'apps/host/src/feature.ts';
    const firstFile = path.join(root, ...firstPath.split('/'));
    const firstOriginal = await readFile(firstFile);
    const secondPath = 'README.md';
    const secondFile = path.join(root, secondPath);
    const secondOriginal = await readFile(secondFile);
    const prepared = await prepareForgePatch(root, {
      format: 'forge-patch-v2', description: 'failure case', files: [
        { path: firstPath, baseSha256: sha256Hex(firstOriginal), summary: 'First', content: 'export const value = 44;\n' },
        { path: secondPath, baseSha256: sha256Hex(secondOriginal), summary: 'Second', content: '# Updated\n' },
      ],
    });
    let backupFromJournal = '';
    await assert.rejects(applyPreparedPatch(root, prepared, path.join(dataRoot, 'backups'), (state, completed) => {
      if (state === 'applying' && completed === 1) {
        // Simulate another process editing the next file between preflight and commit.
        writeFileSync(secondFile, '# external edit\n');
      }
    }), /changed during patch application/i);
    assert.deepEqual(await readFile(firstFile), firstOriginal);
    assert.equal((await readFile(secondFile, 'utf8')).startsWith('# external edit'), true);
    const backupBase = path.join(dataRoot, 'backups');
    const dirs = await (await import('node:fs/promises')).readdir(backupBase);
    assert.equal(dirs.length, 1);
    backupFromJournal = dirs[0];
    const journal = JSON.parse(await readFile(path.join(backupBase, backupFromJournal, 'transaction.json'), 'utf8'));
    assert.equal(journal.state, 'rolled-back');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('failed apply never overwrites an external edit made after an earlier replacement', async () => {
  const root = await makeForgeWorkspace();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'forge-patch-data-'));
  try {
    const firstPath = 'apps/host/src/feature.ts';
    const firstFile = path.join(root, firstPath);
    const firstOriginal = await readFile(firstFile);
    const secondPath = 'README.md';
    const secondFile = path.join(root, secondPath);
    const secondOriginal = await readFile(secondFile);
    const prepared = await prepareForgePatch(root, {
      format: 'forge-patch-v2', description: 'external edit recovery', files: [
        { path: firstPath, baseSha256: sha256Hex(firstOriginal), content: 'export const value = 71;\n', summary: 'First' },
        { path: secondPath, baseSha256: sha256Hex(secondOriginal), content: '# Patched\n', summary: 'Second' },
      ],
    });
    await assert.rejects(applyPreparedPatch(root, prepared, path.join(dataRoot, 'backups'), (state, completed) => {
      if (state === 'applying' && completed === 1) {
        writeFileSync(firstFile, 'export const value = 999; // external edit\n');
        writeFileSync(secondFile, '# external edit\n');
      }
    }), /Automatic rollback was incomplete/i);
    assert.equal(await readFile(firstFile, 'utf8'), 'export const value = 999; // external edit\n');
    assert.equal(await readFile(secondFile, 'utf8'), '# external edit\n');
    const backupDirs = await (await import('node:fs/promises')).readdir(path.join(dataRoot, 'backups'));
    const journal = JSON.parse(await readFile(path.join(dataRoot, 'backups', backupDirs[0], 'transaction.json'), 'utf8'));
    assert.equal(journal.state, 'manual-recovery-required');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('interrupted rollback restores the applied version and can then be retried safely', async () => {
  const root = await makeForgeWorkspace();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'forge-patch-data-'));
  try {
    const featurePath = 'apps/host/src/feature.ts';
    const readmePath = 'README.md';
    const featureFile = path.join(root, featurePath);
    const readmeFile = path.join(root, readmePath);
    const featureOriginal = await readFile(featureFile);
    const readmeOriginal = await readFile(readmeFile);
    const prepared = await prepareForgePatch(root, {
      format: 'forge-patch-v2', description: 'interrupted rollback', files: [
        { path: featurePath, baseSha256: sha256Hex(featureOriginal), content: 'export const value = 81;\n', summary: 'Feature' },
        { path: readmePath, baseSha256: sha256Hex(readmeOriginal), content: '# Patched README\n', summary: 'Readme' },
      ],
    });
    const applied = await applyPreparedPatch(root, prepared, path.join(dataRoot, 'backups'));
    const rollbackFiles = prepared.files.map(item => ({ path: item.path, beforeSha256: item.originalHash, afterSha256: item.newHash, mode: item.mode }));
    await assert.rejects(rollbackPreparedPatch(root, applied.backup, rollbackFiles, applied.id, (state, completed) => {
      if (state === 'rolling-back' && completed === 1) throw new Error('simulated interruption');
    }), /previously applied files were restored and verified/i);
    assert.equal(await readFile(featureFile, 'utf8'), 'export const value = 81;\r\n');
    assert.equal(await readFile(readmeFile, 'utf8'), '# Patched README\n');
    let journal = JSON.parse(await readFile(path.join(applied.backup, 'transaction.json'), 'utf8'));
    assert.equal(journal.state, 'rollback-failed-recovered');
    assert.ok(journal.files.every(entry => entry.state === 'applied'));

    const restored = await rollbackPreparedPatch(root, applied.backup, rollbackFiles, applied.id);
    assert.deepEqual(restored.sort(), [featurePath, readmePath].sort());
    assert.deepEqual(await readFile(featureFile), featureOriginal);
    assert.deepEqual(await readFile(readmeFile), readmeOriginal);
    journal = JSON.parse(await readFile(path.join(applied.backup, 'transaction.json'), 'utf8'));
    assert.equal(journal.state, 'rolled-back');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('symlink targets are not accepted by the patch validator', async () => {
  const root = await makeForgeWorkspace();
  try {
    const realFile = path.join(root, 'apps/host/src/feature.ts');
    const linkFile = path.join(root, 'apps/host/src/link.ts');
    await symlink(realFile, linkFile).catch(() => {});
    if ((await stat(linkFile).catch(() => null))?.isFile()) {
      const patch = {
        format: 'forge-patch-v2', description: 'link test', files: [
          { path: 'apps/host/src/link.ts', baseSha256: sha256Hex(await readFile(realFile)), content: 'export const safe = true;\n' },
        ],
      };
      await assert.rejects(prepareForgePatch(root, patch), /symbolic link|reparse point/i);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
