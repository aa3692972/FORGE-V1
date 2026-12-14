/**
 * FORGE Patch System 2.0 — deterministic, provider-independent patch core.
 * No Electron APIs, shell execution, or network access belong in this module.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const PATCH_CONTEXT_HEADER = 'FORGE-CONTEXT v2';
export const PATCH_TEXT_HEADER = 'FORGE-PATCH v2';
export const LEGACY_PATCH_TEXT_HEADER = 'FORGE-PATCH v1';
export const PATCH_FILE_END = '<<<END FILE>>>';

export const PATCH_LIMITS = Object.freeze({
  maxScannedFiles: 30_000,
  maxIncludedFiles: 1_000,
  maxContextFileBytes: 256 * 1024,
  maxContextBytes: 3 * 1024 * 1024,
  maxPatchFiles: 40,
  maxPatchFileBytes: 8 * 1024 * 1024,
  maxPatchTotalBytes: 24 * 1024 * 1024,
  maxPatchTextChars: 32 * 1024 * 1024,
  maxPathChars: 300,
});

const CONTEXT_EXTENSIONS = new Set([
  '.ts', '.cts', '.mts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.html',
  '.kt', '.kts', '.xml', '.gradle', '.properties', '.yml', '.yaml', '.bat', '.ps1',
  '.txt', '.csv', '.sha256', '.toml', '.jsonc', '.svg', '.sql', '.sh'
]);
const PATCH_EXTENSIONS = new Set([
  '.ts', '.cts', '.mts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.html',
  '.kt', '.kts', '.xml', '.gradle', '.properties', '.yml', '.yaml', '.bat', '.ps1',
  '.txt', '.csv', '.sha256', '.toml', '.jsonc', '.svg', '.sql', '.sh'
]);
const SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'release', 'coverage',
  'backups', '.next', '.turbo', '.cache', '.gradle', '.idea', '.vscode', 'target'
]);
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb']);
const PATCH_DENIED_FILES = new Set(['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb', '.npmrc', '.yarnrc.yml']);
const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;
const SECRET_PATTERNS: RegExp[] = [
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd)\s*["']?\s*[:=]\s*["'][^"'\r\n]{12,}["']/i,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bsk-[A-Za-z0-9_-]{24,}\b/,
  /-----BEGIN OPENSSH PRIVATE KEY-----/i,
];
const DENIED_SEGMENTS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'release', 'coverage',
  'backups', '.ssh', 'secrets', 'secret', 'credentials', 'certs', 'certificates'
]);
const DENIED_NAMES = /^(?:\.env(?:\..*)?|id_rsa|id_ed25519|known_hosts|authorized_keys)$/i;
const DENIED_EXTENSIONS = new Set(['.pem', '.pfx', '.p12', '.key', '.keystore', '.jks', '.cer', '.crt']);
const SELF_PROTECTED = new Set([
  'apps/host/src/ai-patcher.ts',
  'apps/host/src/ai-engineer.ts',
  'apps/host/src/ai-engineer-instructions.ts',
  'scripts/forge-patch-kit.ps1',
  'scripts/forge-patch-runner.mjs',
]);
function isPatchEnginePath(relative: string): boolean {
  const lower = relative.toLowerCase();
  return SELF_PROTECTED.has(lower) || lower.startsWith('apps/host/src/patch-system/') || lower === 'apps/host/src/patch-system';
}
const FORGE_MARKERS = [
  'apps/host/src/main.ts',
  'apps/host/src/ui/index.html',
  'apps/host/package.json',
];

export type ContextSkipped = { path: string; reason: string };
export type ContextBundle = {
  text: string;
  fileCount: number;
  bytes: number;
  skipped: ContextSkipped[];
  truncated: boolean;
  workspace: string;
};
export type PatchDocumentFile = {
  path: string;
  baseSha256: string;
  content: string;
  summary: string;
};
export type PatchDocument = { format: 'forge-patch-v2'; description: string; files: PatchDocumentFile[]; legacy?: true };
export type PreparedPatchFile = {
  path: string;
  summary: string;
  originalHash: string;
  newHash: string;
  oldBytes: number;
  newBytes: number;
  mode: number;
  contents: Buffer;
};
export type PatchReview = {
  id: string;
  description: string;
  workspace: string;
  createdAt: string;
  files: Array<Omit<PreparedPatchFile, 'contents'>>;
};
export type PreparedPatch = { review: PatchReview; files: PreparedPatchFile[] };
export type PatchApplyResult = { id: string; workspace: string; backup: string; changed: string[]; appliedAt: string };

const sha256 = (input: Buffer | string): string => createHash('sha256').update(input).digest('hex');
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function normalizePatchPath(input: unknown): string {
  if (typeof input !== 'string' || !input || input.length > PATCH_LIMITS.maxPathChars) {
    throw new Error('Patch path is missing or too long.');
  }
  if (input.includes('\\') || input.startsWith('/') || input.startsWith('\\\\') || /^[a-z]:/i.test(input) || /[\u0000-\u001f\u007f]/.test(input)) {
    throw new Error(`Unsafe patch path: ${input}`);
  }
  const parts = input.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*]/.test(part) || /[. ]$/.test(part))) {
    throw new Error(`Unsafe patch path: ${input}`);
  }
  if (parts.some(part => /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(part))) {
    throw new Error(`Windows-reserved path is not patchable: ${input}`);
  }
  const lowerParts = parts.map(part => part.toLowerCase());
  if (lowerParts.some(part => DENIED_SEGMENTS.has(part) || DENIED_NAMES.test(part))) {
    throw new Error(`Protected path is not patchable: ${input}`);
  }
  if (DENIED_EXTENSIONS.has(path.posix.extname(input).toLowerCase())) {
    throw new Error(`Credential or certificate files cannot be patched: ${input}`);
  }
  if (PATCH_DENIED_FILES.has(parts[parts.length - 1].toLowerCase())) {
    throw new Error(`Dependency manifests and package-manager configuration are protected: ${input}`);
  }
  if (!PATCH_EXTENSIONS.has(path.posix.extname(input).toLowerCase())) {
    throw new Error(`Unsupported file type: ${input}`);
  }
  if (isPatchEnginePath(input)) {
    throw new Error(`Patch engine files are protected from ordinary patches: ${input}`);
  }
  return input;
}

export async function resolveForgeWorkspace(input: string): Promise<string> {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Select a FORGE source folder first.');
  const root = await fs.realpath(input).catch(() => { throw new Error('The selected source folder does not exist.'); });
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('The selected workspace must be a normal directory, not a link.');
  let rootPackage: Record<string, unknown>;
  try { rootPackage = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>; }
  catch { throw new Error('This is not a valid FORGE workspace: root package.json is missing or invalid. Select the folder containing package.json.'); }
  if (!isObject(rootPackage) || typeof rootPackage.name !== 'string' || !rootPackage.name.toLowerCase().includes('forge')) {
    throw new Error('This folder does not identify itself as a FORGE project. Select the correct project root.');
  }
  for (const marker of FORGE_MARKERS.slice(0, 2)) {
    const file = path.join(root, ...marker.split('/'));
    const stat = await fs.lstat(file).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error(`This folder is missing the FORGE project file: ${marker}`);
  }
  const hostPackage = path.join(root, 'apps', 'host', 'package.json');
  const hostStat = await fs.lstat(hostPackage).catch(() => null);
  if (!hostStat?.isFile() || hostStat.isSymbolicLink()) throw new Error('This folder is missing apps/host/package.json; select the FORGE project root.');
  return root;
}

async function assertSafeExistingFile(root: string, relInput: unknown): Promise<{ relative: string; absolute: string; stat: Awaited<ReturnType<typeof fs.lstat>> }> {
  const relative = normalizePatchPath(relInput);
  const rootReal = await fs.realpath(root);
  const absolute = path.resolve(rootReal, ...relative.split('/'));
  const relativeFromRoot = path.relative(rootReal, absolute);
  if (!relativeFromRoot || relativeFromRoot === '..' || relativeFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFromRoot)) {
    throw new Error(`Patch path escapes the selected workspace: ${relative}`);
  }
  let current = rootReal;
  const parts = relative.split('/');
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    const stat = await fs.lstat(current).catch(() => null);
    if (!stat) throw new Error(`Patch target does not exist: ${relative}`);
    if (stat.isSymbolicLink()) throw new Error(`Reparse points and symbolic links cannot be patched: ${relative}`);
    if (index < parts.length - 1 && !stat.isDirectory()) throw new Error(`A parent path is not a directory: ${relative}`);
    if (index === parts.length - 1 && !stat.isFile()) throw new Error(`Patch target is not a regular file: ${relative}`);
  }
  return { relative, absolute, stat: await fs.lstat(absolute) };
}

function decodeUtf8Strict(buffer: Buffer, rel: string): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new Error(`The source file is not valid UTF-8 text and cannot be patched: ${rel}`); }
}

function secretReason(text: string): string | null {
  if (PRIVATE_KEY_RE.test(text)) return 'contains private-key material';
  if (SECRET_PATTERNS.some(pattern => pattern.test(text))) return 'may contain credentials or API secrets';
  return null;
}

async function walkWorkspace(root: string, skipped: ContextSkipped[]): Promise<string[]> {
  const files: string[] = [];
  const pending = [''];
  let visited = 0;
  while (pending.length) {
    const relativeDir = pending.pop() as string;
    const directory = relativeDir ? path.join(root, ...relativeDir.split('/')) : root;
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
      skipped.push({ path: relativeDir || '.', reason: `could not read directory: ${(error as Error).message}` });
      return [];
    });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      visited++;
      if (visited > PATCH_LIMITS.maxScannedFiles) {
        skipped.push({ path: relative, reason: `scan stopped at ${PATCH_LIMITS.maxScannedFiles.toLocaleString()} entries` });
        return files;
      }
      if (entry.isSymbolicLink()) { skipped.push({ path: relative, reason: 'symbolic link or reparse point' }); continue; }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase()) || DENIED_SEGMENTS.has(entry.name.toLowerCase())) continue;
        pending.push(relative);
        continue;
      }
      if (!entry.isFile()) continue;
      if (DENIED_NAMES.test(entry.name) || DENIED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        skipped.push({ path: relative, reason: 'protected credential or certificate file' });
        continue;
      }
      if (SKIP_FILES.has(entry.name.toLowerCase())) { skipped.push({ path: relative, reason: 'lockfile' }); continue; }
      if (!CONTEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) { skipped.push({ path: relative, reason: 'binary or unsupported file type' }); continue; }
      files.push(relative);
    }
  }
  return files.sort((a, b) => a.localeCompare(b, 'en'));
}

export async function buildForgeContext(inputRoot: string): Promise<ContextBundle> {
  const root = await resolveForgeWorkspace(inputRoot);
  const skipped: ContextSkipped[] = [];
  const candidates = await walkWorkspace(root, skipped);
  const included: Array<{ path: string; bytes: Buffer; text: string; hash: string }> = [];
  let totalBytes = 0;
  let truncated = skipped.some(item => item.reason.includes('scan stopped at'));
  for (const relative of candidates) {
    if (included.length >= PATCH_LIMITS.maxIncludedFiles) {
      truncated = true;
      skipped.push({ path: relative, reason: `included-file limit of ${PATCH_LIMITS.maxIncludedFiles} reached` });
      continue;
    }
    const absolute = path.join(root, ...relative.split('/'));
    const stat = await fs.lstat(absolute).catch(() => null);
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
      skipped.push({ path: relative, reason: 'file changed during scan or is not a regular file' });
      continue;
    }
    if (stat.size > PATCH_LIMITS.maxContextFileBytes) {
      skipped.push({ path: relative, reason: `larger than ${PATCH_LIMITS.maxContextFileBytes / 1024} KB` });
      continue;
    }
    if (totalBytes + stat.size > PATCH_LIMITS.maxContextBytes) {
      truncated = true;
      skipped.push({ path: relative, reason: 'context byte limit reached' });
      continue;
    }
    const bytes = await fs.readFile(absolute);
    if (bytes.length > PATCH_LIMITS.maxContextFileBytes) {
      skipped.push({ path: relative, reason: 'file grew beyond the per-file limit during scanning' });
      continue;
    }
    if (bytes.includes(0)) { skipped.push({ path: relative, reason: 'binary data detected' }); continue; }
    const text = decodeUtf8Strict(bytes, relative);
    const reason = secretReason(text);
    if (reason) { skipped.push({ path: relative, reason }); continue; }
    included.push({ path: relative, bytes, text, hash: sha256(bytes) });
    totalBytes += bytes.length;
  }

  const lines: string[] = [
    `=== ${PATCH_CONTEXT_HEADER} ===`,
    `generated: ${new Date().toISOString()}`,
    `includedFiles: ${included.length}`,
    `includedBytes: ${totalBytes}`,
    'Use the complete baseSha256 (64 hex characters) exactly. Do not patch skipped files.',
    '--- INDEX ---',
  ];
  for (const file of included) lines.push(`${file.path}  ${file.bytes.length} bytes  baseSha256=${file.hash}`);
  if (skipped.length) {
    lines.push('--- SKIPPED (not available to patch) ---');
    for (const item of skipped) lines.push(`${item.path}  (${item.reason})`);
  }
  lines.push('--- FILES ---');
  for (const file of included) {
    lines.push(`<<<FILE path=${file.path} baseSha256=${file.hash} bytes=${file.bytes.length}>>>`);
    lines.push(file.text.replace(/\r\n/g, '\n').replace(/\n$/, ''));
    lines.push(PATCH_FILE_END);
  }
  lines.push(`=== END ${PATCH_CONTEXT_HEADER} ===`);
  return { text: `${lines.join('\n')}\n`, fileCount: included.length, bytes: totalBytes, skipped, truncated, workspace: root };
}

function extractJsonObject(source: string): string {
  let start = -1;
  let inString = false;
  let escaped = false;
  let depth = 0;
  for (let index = 0; index < source.length; index++) {
    const ch = source[index];
    if (start < 0) {
      if (ch === '{') { start = index; depth = 1; }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error('Patch JSON is incomplete. Ask the engineer to resend the complete patch.');
}

function parseLegacyV1(source: string): PatchDocument {
  const lines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let header = false;
  let description = 'Imported legacy FORGE patch';
  let current: { path: string; baseSha256: string; summary: string; body: string[] } | null = null;
  const files: PatchDocumentFile[] = [];
  const paths = new Set<string>();
  const attrPattern = /([A-Za-z]+)=(?:"([^"]*)"|([^\s"]+))/g;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (current) {
      if (raw.trimEnd() === PATCH_FILE_END) {
        let next = i + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        const nextLine = lines[next]?.trim() || '';
        if (!nextLine || nextLine.startsWith('<<<FILE ') || nextLine.startsWith('```')) {
          files.push({ path: current.path, baseSha256: current.baseSha256, summary: current.summary, content: current.body.join('\n') });
          current = null;
        } else current.body.push(raw);
      } else current.body.push(raw);
      continue;
    }
    const line = raw.trim();
    if (line === LEGACY_PATCH_TEXT_HEADER) { header = true; continue; }
    if (!header) continue;
    if (line.startsWith('DESCRIPTION:')) { description = line.slice(12).trim().slice(0, 400); continue; }
    const match = /^<<<FILE\s+(.*?)>>>$/.exec(line);
    if (!match) continue;
    const attrs: Record<string, string> = {};
    for (const part of match[1].matchAll(attrPattern)) attrs[part[1].toLowerCase()] = part[2] ?? part[3];
    if (!attrs.path || !attrs.base || !/^[0-9a-f]{16,64}$/i.test(attrs.base)) throw new Error('Legacy patch file blocks require path= and a valid base= hash.');
    if (paths.has(attrs.path.toLowerCase())) throw new Error(`Duplicate path in patch: ${attrs.path}`);
    paths.add(attrs.path.toLowerCase());
    current = { path: attrs.path, baseSha256: attrs.base.toLowerCase(), summary: (attrs.summary || 'Updated source').slice(0, 300), body: [] };
  }
  if (!header || current || !files.length) throw new Error('The legacy patch block is incomplete or contains no files.');
  if (files.length > PATCH_LIMITS.maxPatchFiles) throw new Error(`Patch contains more than ${PATCH_LIMITS.maxPatchFiles} files.`);
  return { format: 'forge-patch-v2', description, files, legacy: true };
}

export function parseForgePatch(input: unknown): PatchDocument {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Paste or import a patch first.');
  if (input.length > PATCH_LIMITS.maxPatchTextChars) throw new Error('Patch text exceeds the size limit.');
  const v2At = input.indexOf(PATCH_TEXT_HEADER);
  if (v2At >= 0) {
    const jsonText = extractJsonObject(input.slice(v2At + PATCH_TEXT_HEADER.length));
    let raw: unknown;
    try { raw = JSON.parse(jsonText); }
    catch { throw new Error('The patch JSON is invalid. Ask the engineer to resend valid JSON.'); }
    if (!isObject(raw) || raw.format !== 'forge-patch-v2' || !Array.isArray(raw.files)) throw new Error('Unsupported FORGE Patch v2 document.');
    if (!raw.files.length || raw.files.length > PATCH_LIMITS.maxPatchFiles) throw new Error(`Patch must contain between 1 and ${PATCH_LIMITS.maxPatchFiles} files.`);
    const paths = new Set<string>();
    const files = raw.files.map((value, index) => {
      if (!isObject(value)) throw new Error(`Patch file ${index + 1} is invalid.`);
      const relative = normalizePatchPath(value.path);
      const lower = relative.toLowerCase();
      if (paths.has(lower)) throw new Error(`Duplicate or case-colliding path: ${relative}`);
      paths.add(lower);
      if (typeof value.baseSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(value.baseSha256)) throw new Error(`Patch file ${relative} requires a full SHA-256 baseSha256.`);
      if (typeof value.content !== 'string') throw new Error(`Patch file ${relative} is missing complete replacement contents.`);
      if (value.content.length === 0 || !value.content.trim()) throw new Error(`Empty replacement contents are not allowed: ${relative}`);
      return {
        path: relative,
        baseSha256: value.baseSha256.toLowerCase(),
        content: value.content,
        summary: typeof value.summary === 'string' ? value.summary.slice(0, 300) : 'Updated source file',
      };
    });
    return {
      format: 'forge-patch-v2',
      description: typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim().slice(0, 400) : 'Imported FORGE patch',
      files,
    };
  }
  if (input.includes(LEGACY_PATCH_TEXT_HEADER)) return parseLegacyV1(input);
  throw new Error(`No ${PATCH_TEXT_HEADER} patch header found.`);
}

function preserveTextFormat(original: Buffer, replacement: string): Buffer {
  const originalText = original.toString('utf8');
  const bom = originalText.charCodeAt(0) === 0xfeff;
  const crlf = /\r\n/.test(originalText);
  const trailingNewline = /(?:\r\n|\n|\r)$/.test(originalText);
  let text = replacement.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
  if (trailingNewline) text += '\n';
  if (crlf) text = text.replace(/\n/g, '\r\n');
  if (bom) text = `\uFEFF${text}`;
  return Buffer.from(text, 'utf8');
}

export async function prepareForgePatch(inputRoot: string, patchInput: unknown): Promise<PreparedPatch> {
  const root = await resolveForgeWorkspace(inputRoot);
  const patch = typeof patchInput === 'string' ? parseForgePatch(patchInput) : patchInput as PatchDocument;
  if (!isObject(patch) || patch.format !== 'forge-patch-v2' || !Array.isArray(patch.files)) throw new Error('Invalid prepared patch document.');
  if (!patch.files.length || patch.files.length > PATCH_LIMITS.maxPatchFiles) throw new Error(`Patch must contain 1–${PATCH_LIMITS.maxPatchFiles} existing files.`);
  const prepared: PreparedPatchFile[] = [];
  const lowerPaths = new Set<string>();
  let total = 0;
  for (const file of patch.files) {
    const rel = normalizePatchPath(file.path);
    const lower = rel.toLowerCase();
    if (lowerPaths.has(lower)) throw new Error(`Duplicate or case-colliding file: ${rel}`);
    lowerPaths.add(lower);
    const minimumHashLength = patch.legacy === true ? 16 : 64;
    if (typeof file.baseSha256 !== 'string' || !new RegExp(`^[0-9a-f]{${minimumHashLength},64}$`, 'i').test(file.baseSha256)) {
      throw new Error(`A ${minimumHashLength === 64 ? 'full 64-character' : 'valid'} original SHA-256 is required for ${rel}.`);
    }
    if (typeof file.content !== 'string' || !file.content.trim()) throw new Error(`Replacement content is empty: ${rel}`);
    const target = await assertSafeExistingFile(root, rel);
    if (target.stat.size > PATCH_LIMITS.maxPatchFileBytes) throw new Error(`Existing file exceeds the ${PATCH_LIMITS.maxPatchFileBytes / 1024 / 1024} MB patch limit: ${rel}`);
    const original = await fs.readFile(target.absolute);
    const originalHash = sha256(original);
    if (!originalHash.startsWith(file.baseSha256.toLowerCase())) throw new Error(`The source file changed since this patch was created: ${rel}. Export fresh context and regenerate the patch.`);
    if (original.includes(0)) throw new Error(`Binary files cannot be patched: ${rel}`);
    decodeUtf8Strict(original, rel);
    const replacement = preserveTextFormat(original, file.content);
    if (replacement.length > PATCH_LIMITS.maxPatchFileBytes) throw new Error(`Replacement exceeds the ${PATCH_LIMITS.maxPatchFileBytes / 1024 / 1024} MB limit: ${rel}`);
    if (replacement.includes(0)) throw new Error(`Binary replacement content is not allowed: ${rel}`);
    const replacementText = decodeUtf8Strict(replacement, rel);
    const secret = secretReason(replacementText);
    if (secret) throw new Error(`Replacement for ${rel} ${secret}. Remove credentials before patching.`);
    const newHash = sha256(replacement);
    if (newHash === originalHash) throw new Error(`Patch does not change ${rel}.`);
    total += replacement.length;
    if (total > PATCH_LIMITS.maxPatchTotalBytes) throw new Error(`Patch exceeds the ${PATCH_LIMITS.maxPatchTotalBytes / 1024 / 1024} MB total limit.`);
    prepared.push({
      path: rel,
      summary: typeof file.summary === 'string' && file.summary.trim() ? file.summary.slice(0, 300) : 'Updated source file',
      originalHash,
      newHash,
      oldBytes: original.length,
      newBytes: replacement.length,
      mode: Number(target.stat.mode) & 0o777,
      contents: replacement,
    });
  }
  const id = randomUUID();
  const review: PatchReview = {
    id,
    description: typeof patch.description === 'string' && patch.description.trim() ? patch.description.slice(0, 400) : 'FORGE source patch',
    workspace: root,
    createdAt: new Date().toISOString(),
    files: prepared.map(({ contents, ...entry }) => entry),
  };
  return { review, files: prepared };
}

async function atomicWrite(target: string, data: Buffer, mode?: number): Promise<void> {
  const directory = path.dirname(target);
  const temp = path.join(directory, `.${path.basename(target)}.${randomUUID()}.forge-tmp`);
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(temp, 'wx', mode ?? 0o600);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.rename(temp, target);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await atomicWrite(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'), 0o600);
}

export async function applyPreparedPatch(
  inputRoot: string,
  prepared: PreparedPatch,
  backupRoot: string,
  onProgress?: (state: string, completed: number, total: number) => void,
): Promise<PatchApplyResult> {
  const root = await resolveForgeWorkspace(inputRoot);
  if (root !== prepared.review.workspace) throw new Error('The selected workspace changed after patch review.');
  const lockPath = path.join(backupRoot, '.patch-apply.lock');
  await fs.mkdir(backupRoot, { recursive: true });
  let lock: Awaited<ReturnType<typeof fs.open>>;
  try { lock = await fs.open(lockPath, 'wx', 0o600); }
  catch { throw new Error('Another patch transaction is already running, or a previous transaction left a lock. Close FORGE and inspect the recovery folder before retrying.'); }

  let backupReal: string;
  try { backupReal = await fs.realpath(backupRoot); }
  catch (error) {
    await lock.close().catch(() => undefined);
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
    throw error;
  }
  const backupRelative = path.relative(root, backupReal);
  if (!backupRelative || (backupRelative !== '..' && !backupRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(backupRelative))) {
    await lock.close().catch(() => undefined);
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
    throw new Error('Patch backups must be stored outside the selected source workspace.');
  }
  const backup = path.join(backupReal, `${new Date().toISOString().replace(/[:.]/g, '-')}-${prepared.review.id}`);
  const journalPath = path.join(backup, 'transaction.json');
  const entries = prepared.files.map(file => ({ path: file.path, beforeSha256: file.originalHash, afterSha256: file.newHash, mode: file.mode, state: 'pending' }));
  const journal = { format: 'forge-patch-transaction-v2', id: prepared.review.id, workspace: root, createdAt: new Date().toISOString(), state: 'preparing', files: entries };
  const written: number[] = [];
  try {
    await fs.mkdir(backup, { recursive: false });
    // Preflight and copy every original before changing the first source file.
    for (let i = 0; i < prepared.files.length; i++) {
      const file = prepared.files[i];
      const target = await assertSafeExistingFile(root, file.path);
      const current = await fs.readFile(target.absolute);
      if (sha256(current) !== file.originalHash) throw new Error(`Source changed after review: ${file.path}`);
      const backupFile = path.join(backup, 'originals', ...file.path.split('/'));
      await fs.mkdir(path.dirname(backupFile), { recursive: true });
      await fs.writeFile(backupFile, current, { flag: 'wx', mode: file.mode });
      if (sha256(await fs.readFile(backupFile)) !== file.originalHash) throw new Error(`Backup verification failed: ${file.path}`);
    }
    journal.state = 'applying';
    await writeJsonAtomic(journalPath, journal);
    onProgress?.('applying', 0, prepared.files.length);

    for (let i = 0; i < prepared.files.length; i++) {
      const file = prepared.files[i];
      const target = await assertSafeExistingFile(root, file.path);
      const current = await fs.readFile(target.absolute);
      if (sha256(current) !== file.originalHash) throw new Error(`File changed during patch application: ${file.path}`);
      // Mark before the atomic replace: if the replace succeeds but verification
      // fails, this file must still be included in automatic recovery.
      written.push(i);
      await atomicWrite(target.absolute, file.contents, file.mode);
      const actual = await fs.readFile(target.absolute);
      if (sha256(actual) !== file.newHash) throw new Error(`Write verification failed: ${file.path}`);
      entries[i].state = 'applied';
      await writeJsonAtomic(journalPath, journal);
      onProgress?.('applying', i + 1, prepared.files.length);
    }
    journal.state = 'applied-awaiting-approval';
    await writeJsonAtomic(journalPath, journal);
    return { id: prepared.review.id, workspace: root, backup, changed: prepared.files.map(file => file.path), appliedAt: new Date().toISOString() };
  } catch (error) {
    journal.state = 'rolling-back';
    await writeJsonAtomic(journalPath, journal).catch(() => undefined);
    const rollbackErrors: string[] = [];
    for (let i = written.length - 1; i >= 0; i--) {
      const file = prepared.files[written[i]];
      try {
        const backupFile = path.join(backup, 'originals', ...file.path.split('/'));
        const original = await fs.readFile(backupFile);
        if (sha256(original) !== file.originalHash) throw new Error('backup hash mismatch');
        const target = await assertSafeExistingFile(root, file.path);
        const currentHash = sha256(await fs.readFile(target.absolute));
        if (currentHash === file.originalHash) {
          entries[written[i]].state = 'restored';
          continue;
        }
        if (currentHash !== file.newHash) {
          throw new Error('source file changed after the patch write; refusing to overwrite an external edit');
        }
        await atomicWrite(target.absolute, original, Number(target.stat.mode) & 0o777);
        if (sha256(await fs.readFile(target.absolute)) !== file.originalHash) throw new Error('restored file hash mismatch');
        entries[written[i]].state = 'restored';
      } catch (restoreError) {
        rollbackErrors.push(`${file.path}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
      }
    }
    journal.state = rollbackErrors.length ? 'manual-recovery-required' : 'rolled-back';
    await writeJsonAtomic(journalPath, journal).catch(() => undefined);
    const base = error instanceof Error ? error.message : String(error);
    if (rollbackErrors.length) throw new Error(`Patch failed: ${base}. Automatic rollback was incomplete: ${rollbackErrors.join('; ')}. Backup retained at ${backup}.`);
    throw new Error(`Patch failed and all changed files were restored: ${base}. Backup: ${backup}`);
  } finally {
    await lock.close().catch(() => undefined);
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
  }
}

export async function rollbackPreparedPatch(
  inputRoot: string,
  backup: string,
  files: Array<{ path: string; beforeSha256: string; afterSha256: string; mode?: number }>,
  expectedTransactionId?: string,
  onProgress?: (state: string, completed: number, total: number) => void,
): Promise<string[]> {
  const root = await resolveForgeWorkspace(inputRoot);
  if (!Array.isArray(files) || !files.length || files.length > PATCH_LIMITS.maxPatchFiles) throw new Error('Rollback file list is invalid.');
  const backupReal = await fs.realpath(backup).catch(() => { throw new Error('Patch backup folder is missing.'); });
  const backupRelative = path.relative(root, backupReal);
  if (!backupRelative || (backupRelative !== '..' && !backupRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(backupRelative))) {
    throw new Error('The verified backup must be outside the selected source workspace.');
  }
  const backupRoot = path.dirname(backupReal);
  const lockPath = path.join(backupRoot, '.patch-apply.lock');
  let lock: Awaited<ReturnType<typeof fs.open>>;
  try { lock = await fs.open(lockPath, 'wx', 0o600); }
  catch { throw new Error('Another patch or rollback transaction is already running. Close FORGE and retry.'); }

  const journalPath = path.join(backupReal, 'transaction.json');
  const recoveryRoot = path.join(backupReal, `rollback-recovery-${randomUUID()}`);
  const prepared: Array<{ target: string; original: Buffer; current: Buffer; path: string; mode: number; before: string; after: string }> = [];
  const restored: string[] = [];
  const restoreAttempted: string[] = [];
  let journal: Record<string, any> | null = null;
  try {
    const rawJournal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as unknown;
    if (!isObject(rawJournal) || rawJournal.format !== 'forge-patch-transaction-v2' || rawJournal.workspace !== root || !Array.isArray(rawJournal.files)) {
      throw new Error('Patch backup journal is invalid or belongs to another workspace.');
    }
    if (expectedTransactionId && rawJournal.id !== expectedTransactionId) throw new Error('Patch backup journal transaction ID does not match the approved patch.');
    if (!['applied-awaiting-approval', 'kept', 'rollback-failed-recovered'].includes(String(rawJournal.state))) {
      throw new Error(`Patch backup journal is not eligible for rollback (state: ${String(rawJournal.state)}).`);
    }
    if (rawJournal.files.length !== files.length) throw new Error('Rollback file list does not match the complete backup journal.');
    journal = rawJournal;
    const seen = new Set<string>();
    const journalPaths = new Set<string>();
    for (const journalFile of journal.files) {
      const journalPath = normalizePatchPath(journalFile?.path);
      const foldedJournalPath = journalPath.toLowerCase();
      if (journalPaths.has(foldedJournalPath)) throw new Error(`Backup journal contains duplicate paths: ${journalPath}`);
      journalPaths.add(foldedJournalPath);
    }
    for (const entry of files) {
      const relative = normalizePatchPath(entry.path);
      const folded = relative.toLowerCase();
      if (seen.has(folded)) throw new Error(`Rollback contains duplicate paths: ${relative}`);
      seen.add(folded);
      if (!journalPaths.has(folded)) throw new Error(`Rollback contains a file not present in its backup journal: ${relative}`);
      if (!/^[0-9a-f]{64}$/i.test(entry.beforeSha256) || !/^[0-9a-f]{64}$/i.test(entry.afterSha256)) {
        throw new Error(`Rollback hashes are invalid for ${relative}.`);
      }
      const journalEntry = journal.files.find((candidate: any) => candidate && String(candidate.path).toLowerCase() === folded);
      if (!journalEntry || journalEntry.beforeSha256 !== entry.beforeSha256 || journalEntry.afterSha256 !== entry.afterSha256) {
        throw new Error(`Rollback record does not match its verified backup journal: ${relative}`);
      }
      const target = await assertSafeExistingFile(root, relative);
      const current = await fs.readFile(target.absolute);
      const currentHash = sha256(current);
      if (currentHash !== entry.afterSha256) throw new Error(`Rollback stopped: ${relative} has changed since the patch. No files were restored.`);
      const backupFile = path.join(backupReal, 'originals', ...relative.split('/'));
      const backupParent = path.relative(backupReal, backupFile);
      if (!backupParent || backupParent === '..' || backupParent.startsWith(`..${path.sep}`) || path.isAbsolute(backupParent)) {
        throw new Error(`Backup path is invalid: ${relative}`);
      }
      let cursor = backupReal;
      for (const part of ['originals', ...relative.split('/')]) {
        cursor = path.join(cursor, part);
        const stat = await fs.lstat(cursor).catch(() => null);
        if (!stat || stat.isSymbolicLink()) throw new Error(`Backup file is missing or linked: ${relative}`);
        if (cursor !== backupFile && !stat.isDirectory()) throw new Error(`Backup parent is invalid: ${relative}`);
      }
      const original = await fs.readFile(backupFile);
      if (sha256(original) !== entry.beforeSha256) throw new Error(`Rollback stopped: backup verification failed for ${relative}.`);
      prepared.push({ target: target.absolute, original, current, path: relative, mode: entry.mode ?? Number(target.stat.mode) & 0o777, before: entry.beforeSha256, after: entry.afterSha256 });
    }

    // Save the currently applied versions so a failed rollback can return to the
    // known applied state rather than leave a half-restored workspace.
    await fs.mkdir(recoveryRoot, { recursive: false });
    for (const item of prepared) {
      const recoveryFile = path.join(recoveryRoot, ...item.path.split('/'));
      await fs.mkdir(path.dirname(recoveryFile), { recursive: true });
      await fs.writeFile(recoveryFile, item.current, { flag: 'wx', mode: item.mode });
      if (sha256(await fs.readFile(recoveryFile)) !== item.after) throw new Error(`Rollback recovery snapshot failed: ${item.path}`);
    }

    journal.state = 'rolling-back';
    journal.rollbackStartedAt = new Date().toISOString();
    await writeJsonAtomic(journalPath, journal);
    for (let index = 0; index < prepared.length; index++) {
      const item = prepared[index];
      restoreAttempted.push(item.path);
      await atomicWrite(item.target, item.original, item.mode);
      if (sha256(await fs.readFile(item.target)) !== item.before) throw new Error(`Rollback verification failed after writing ${item.path}.`);
      restored.push(item.path);
      const journalEntry = journal.files.find((candidate: any) => candidate && String(candidate.path).toLowerCase() === item.path.toLowerCase());
      if (journalEntry) journalEntry.state = 'restored';
      await writeJsonAtomic(journalPath, journal);
      onProgress?.('rolling-back', index + 1, prepared.length);
    }
    journal.state = 'rolled-back';
    journal.rolledBackAt = new Date().toISOString();
    await writeJsonAtomic(journalPath, journal);
    // Recovery snapshots are disposable after the verified terminal state. A
    // cleanup failure must never turn a completed rollback into a re-apply.
    await fs.rm(recoveryRoot, { recursive: true, force: true }).catch(() => undefined);
    return restored;
  } catch (error) {
    const recoveryErrors: string[] = [];
    if (restoreAttempted.length && prepared.length) {
      for (const item of prepared) {
        try {
          const recoveryFile = path.join(recoveryRoot, ...item.path.split('/'));
          const patched = await fs.readFile(recoveryFile);
          if (sha256(patched) !== item.after) throw new Error('rollback recovery hash mismatch');
          const target = await assertSafeExistingFile(root, item.path);
          const currentHash = sha256(await fs.readFile(target.absolute));
          if (currentHash !== item.after) {
            if (currentHash !== item.before) throw new Error('source file changed during rollback; refusing to overwrite the external edit');
            await atomicWrite(target.absolute, patched, item.mode);
            if (sha256(await fs.readFile(target.absolute)) !== item.after) throw new Error('re-applied file hash mismatch');
          }
          const journalEntry = journal?.files?.find((candidate: any) => candidate && String(candidate.path).toLowerCase() === item.path.toLowerCase());
          if (journalEntry) journalEntry.state = 'applied';
        } catch (restoreError) {
          recoveryErrors.push(`${item.path}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
        }
      }
    }
    if (!restoreAttempted.length) await fs.rm(recoveryRoot, { recursive: true, force: true }).catch(() => undefined);
    if (journal) {
      journal.state = recoveryErrors.length ? 'manual-recovery-required' : restoreAttempted.length ? 'rollback-failed-recovered' : 'applied-awaiting-approval';
      journal.rollbackError = error instanceof Error ? error.message : String(error);
      journal.recoveryErrors = recoveryErrors;
      journal.recoveryFolder = recoveryRoot;
      await writeJsonAtomic(journalPath, journal).catch(() => undefined);
    }
    const reason = error instanceof Error ? error.message : String(error);
    if (recoveryErrors.length) throw new Error(`Rollback failed: ${reason}. Restoring the applied version also failed: ${recoveryErrors.join('; ')}. Recovery data retained at ${recoveryRoot}.`);
    if (restoreAttempted.length) {
      if (!recoveryErrors.length) await fs.rm(recoveryRoot, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(`Rollback did not complete: ${reason}. The previously applied files were restored and verified; you can retry rollback. Recovery data: ${recoveryRoot}.`);
    }
    throw error;
  } finally {
    await lock.close().catch(() => undefined);
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
  }
}

export function lineStats(before: Buffer, after: Buffer): { added: number; removed: number } {
  const oldLines = before.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  const newLines = after.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  const counts = new Map<string, number>();
  for (const line of oldLines) counts.set(line, (counts.get(line) || 0) + 1);
  let added = 0;
  for (const line of newLines) {
    const count = counts.get(line) || 0;
    if (count > 0) counts.set(line, count - 1);
    else added++;
  }
  let removed = 0;
  for (const count of counts.values()) removed += count;
  return { added, removed };
}

export function sha256Hex(input: Buffer | string): string { return sha256(input); }
