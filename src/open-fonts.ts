// Downloads the openly licensed fonts rhwp curates (OFL, GUST) with their licences, as fallbacks.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OPEN_FONTS_DIR } from './fonts.ts';

const RHWP_REV = '11c085913a0ea4bfbc80569028cd3b232a95c071'; // same commit scripts/build-rhwp.sh pins
export const OPEN_FONTS_SOURCE = `https://raw.githubusercontent.com/edwardkim/rhwp/${RHWP_REV}/assets/fonts/`;
const NOTICES = 'licenses/font-notices.json';

interface Notice {
  file: string;
  sha256: string;
  license: string;
  licenseFiles?: string[];
}

export interface InstallProgress {
  done: number;
  total: number;
  file: string;
}

export interface OpenFontsStatus {
  dir: string;
  installed: number;
  total: number | null; // null until an install has saved the notices
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function fetchBytes(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function writeAtomically(path: string, bytes: Uint8Array) {
  await writeFile(path + '.part', bytes);
  await rename(path + '.part', path);
}

export async function openFontsStatus(dir = OPEN_FONTS_DIR): Promise<OpenFontsStatus> {
  const files = await readdir(dir).catch(() => [] as string[]);
  const notices = await readFile(join(dir, NOTICES), 'utf8').then((t) => JSON.parse(t).fonts as Notice[], () => null);
  return {
    dir,
    installed: files.filter((f) => /\.(woff2|ttf|otf)$/i.test(f)).length,
    total: notices?.length ?? null,
  };
}

/** Downloads every font in rhwp's notices list that is missing or changed, checking each SHA-256. */
export async function installOpenFonts(
  { dir = OPEN_FONTS_DIR, source = OPEN_FONTS_SOURCE, onProgress }: { dir?: string; source?: string; onProgress?: (p: InstallProgress) => void } = {},
): Promise<{ downloaded: string[]; kept: string[] }> {
  await mkdir(join(dir, 'licenses'), { recursive: true });
  const noticesBytes = await fetchBytes(source + NOTICES);
  const notices = (JSON.parse(noticesBytes.toString('utf8')) as { fonts: Notice[] }).fonts;
  const downloaded: string[] = [], kept: string[] = [];
  for (const [i, notice] of notices.entries()) {
    onProgress?.({ done: i, total: notices.length, file: notice.file });
    if (!/^[\w.-]+$/.test(notice.file)) throw new Error(`unexpected font file name ${notice.file}`);
    const target = join(dir, notice.file);
    const existing = await readFile(target).catch(() => null);
    if (existing && sha256(existing) === notice.sha256) { kept.push(notice.file); continue; }
    const bytes = await fetchBytes(source + notice.file);
    if (sha256(bytes) !== notice.sha256) throw new Error(`checksum mismatch for ${notice.file}`);
    await writeAtomically(target, bytes);
    downloaded.push(notice.file);
  }
  const licenceFiles = [...new Set(['README.md', ...notices.flatMap((n) => n.licenseFiles ?? [])])];
  for (const name of licenceFiles) {
    if (!/^[\w.-]+$/.test(name)) throw new Error(`unexpected licence file name ${name}`);
    await writeAtomically(join(dir, 'licenses', name), await fetchBytes(source + 'licenses/' + name));
  }
  // The notices go last: their presence marks a finished install.
  await writeAtomically(join(dir, NOTICES), noticesBytes);
  onProgress?.({ done: notices.length, total: notices.length, file: '' });
  return { downloaded, kept };
}
