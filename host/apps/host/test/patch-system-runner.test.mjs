import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const runner = path.join(projectRoot, 'scripts', 'forge-patch-runner.mjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function makeTransaction() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'forge-runner-test-'));
  const workspace = path.join(base, 'workspace');
  const userData = path.join(base, 'user-data');
  const id = randomUUID();
  const targetRel = 'apps/host/src/example.ts';
  const original = Buffer.from('export const result = "before";\n');
  const replacement = Buffer.from('export const result = "after";\n');
  await mkdir(path.join(workspace, 'apps/host/src'), { recursive: true });
  await mkdir(path.join(workspace, 'apps/host/src/ui'), { recursive: true });
  await mkdir(path.join(userData, 'patch-kit/transactions', id, 'payload', 'apps/host/src'), { recursive: true });
  await writeFile(path.join(workspace, 'package.json'), JSON.stringify({ name: 'forge-runner-test' }));
  await writeFile(path.join(workspace, 'apps/host/package.json'), JSON.stringify({ name: '@forge/host' }));
  await writeFile(path.join(workspace, 'apps/host/src/main.ts'), 'export const main = true;\n');
  await writeFile(path.join(workspace, 'apps/host/src/ui/index.html'), '<html></html>\n');
  await writeFile(path.join(workspace, targetRel), original);
  await writeFile(path.join(userData, 'patch-kit/transactions', id, 'payload', targetRel), replacement);
  await writeFile(path.join(userData, 'patch-kit/transactions', id, 'transaction.json'), JSON.stringify({
    format: 'forge-patch-transaction-v2', version: 2, id, state: 'prepared',
    description: 'Runner integration test', workspace, createdAt: new Date().toISOString(),
    files: [{ path: targetRel, beforeSha256: sha(original), sha256: sha(replacement) }],
  }));
  return { base, workspace, userData, id, target: path.join(workspace, targetRel), original, replacement, transaction: path.join(userData, 'patch-kit/transactions', id) };
}

function invoke(transaction, mode) {
  return spawnSync(process.execPath, [runner, mode, transaction.transaction, transaction.userData], {
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
}

function parseSuccess(result) {
  assert.equal(result.status, 0, `runner failed: ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

test('runner applies, journals and keeps a transaction using one shared transaction ID', async () => {
  const tx = await makeTransaction();
  try {
    const applied = parseSuccess(invoke(tx, 'apply'));
    assert.equal(applied.ok, true);
    assert.equal(applied.files, 1);
    assert.equal(applied.id, tx.id);
    assert.deepEqual(await readFile(tx.target), tx.replacement);

    const manifest = JSON.parse(await readFile(path.join(tx.transaction, 'transaction.json'), 'utf8'));
    const journal = JSON.parse(await readFile(path.join(applied.backup, 'transaction.json'), 'utf8'));
    assert.equal(manifest.state, 'applied-awaiting-approval');
    assert.equal(journal.state, 'applied-awaiting-approval');
    assert.equal(journal.id, tx.id, 'runner manifest and backup journal must share the same ID');

    const kept = parseSuccess(invoke(tx, 'keep'));
    assert.equal(kept.kept, true);
    const lastPatch = JSON.parse(await readFile(path.join(tx.userData, 'manual-patcher/last-patch.json'), 'utf8'));
    assert.equal(lastPatch.id, tx.id);
    assert.equal(lastPatch.files[0].afterSha256, sha(tx.replacement));
  } finally { await rm(tx.base, { recursive: true, force: true }); }
});

test('runner rolls back an applied transaction and refuses a repeat/invalid state transition', async () => {
  const tx = await makeTransaction();
  try {
    parseSuccess(invoke(tx, 'apply'));
    const rolledBack = parseSuccess(invoke(tx, 'rollback'));
    assert.equal(rolledBack.ok, true);
    assert.deepEqual(rolledBack.restored, ['apps/host/src/example.ts']);
    assert.deepEqual(await readFile(tx.target), tx.original);
    const manifest = JSON.parse(await readFile(path.join(tx.transaction, 'transaction.json'), 'utf8'));
    assert.equal(manifest.state, 'rolled-back');
    assert.notEqual(invoke(tx, 'rollback').status, 0, 'a completed transaction cannot be rolled back twice');
  } finally { await rm(tx.base, { recursive: true, force: true }); }
});
