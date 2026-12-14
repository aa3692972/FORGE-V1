// Keeps the in-app "Open-source licenses" pages in step with THIRD_PARTY_NOTICES.md.
// Edit THIRD_PARTY_NOTICES.md (the root copy), then run:  node host/scripts/sync-licenses.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BEGIN = '<!--licenses:begin-->';
export const END = '<!--licenses:end-->';

/** Plain text version of the notices for the Settings screens (no markdown tables). */
export function toPlainText(markdown) {
  markdown = markdown.replace(/<!--dev:begin-->[\s\S]*?<!--dev:end-->\n?/g, '');
  const out = [];
  let tableHeader = null;
  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (/^\|\s*-/.test(line)) continue;
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map(c => c.trim());
      if (!tableHeader) { tableHeader = cells; continue; }
      out.push('• ' + cells.filter(Boolean).join(' — '));
      continue;
    }
    tableHeader = null;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) { if (out.length) out.push(''); out.push(heading[1].toUpperCase()); continue; }
    out.push(line.replace(/`/g, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const androidBlock = text => `${BEGIN}<script type="text/plain" id="licenseText">\n${text}</script>${END}`;
export const desktopBlock = text => `${BEGIN}<pre class="license-text" id="licenseText">${escapeHtml(text)}</pre>${END}`;

export function replaceBlock(html, block) {
  const start = html.indexOf(BEGIN), end = html.indexOf(END);
  if (start < 0 || end < start) throw new Error('licenses markers not found');
  return html.slice(0, start) + block + html.slice(end + END.length);
}

export function readBlock(html) {
  const start = html.indexOf(BEGIN), end = html.indexOf(END);
  return start < 0 || end < start ? null : html.slice(start, end + END.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const md = readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const text = toPlainText(md);
  for (const copy of ['host/apps/host/THIRD_PARTY_NOTICES.md', 'android/app/src/main/assets/THIRD_PARTY_NOTICES.md']) writeFileSync(path.join(root, copy), md);
  const targets = [
    ['android/app/src/main/assets/web/index.html', androidBlock],
    ['host/apps/host/src/ui/index.html', desktopBlock]
  ];
  for (const [file, make] of targets) {
    const full = path.join(root, file);
    writeFileSync(full, replaceBlock(readFileSync(full, 'utf8'), make(text)));
  }
  console.log('Licenses synced.');
}
