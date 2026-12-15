import { open, readdir, stat, readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { homedir } from 'node:os';
import { join, extname } from 'node:path';

/** One face inside a font file (a .ttc holds several). */
export interface FontFaceEntry {
  id: string;
  file: string;
  index: number;
  families: string[]; // every family / full / PostScript name the face declares, in any language
  weight: number;
  italic: boolean;
  /** WOFF2 files are served as they are; the repairs below apply to plain SFNT only. */
  woff2: boolean;
}

const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.woff2']);
/** Where the server downloads rhwp's openly licensed fallback fonts at startup. */
export const OPEN_FONTS_DIR = join(homedir(), '.local/share/live-rhwp/fonts');
const HANCOM_APP = '/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/TTF';
const HANCOM_FONT_INFO = '/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/Fonts/fontinfo.dat';

/** A substitute in Hancom's table; kind T is a TrueType/OpenType font, H a Hancom .HFT font. */
export interface SubstituteFont {
  name: string;
  kind: 'T' | 'H';
}

/** Hancom's own font substitution: what it draws when a document font is not installed. */
export interface FontSubstitution {
  /** source name -> substitutes, in Hancom's order ([Subst Fonts - Hangul]) */
  subst: Record<string, SubstituteFont[]>;
  /** fallback when no substitute is installed ([Default Fonts KOR] Hangul) */
  defaults: string[];
}

/** Reads fontinfo.dat (UTF-16LE ini) from Hancom Office if installed; empty tables otherwise. */
export async function readHancomSubstitution(path = HANCOM_FONT_INFO): Promise<FontSubstitution> {
  let text: string;
  try { text = (await readFile(path)).toString('utf16le'); } catch { return { subst: {}, defaults: [] }; }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte order mark
  const result: FontSubstitution = { subst: {}, defaults: [] };
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[')) { section = line; continue; }
    // Entries are "name,kind=name,kind" with kind H (Hancom HFT) or T (TrueType).
    if (section === '[Subst Fonts - Hangul]') {
      const [from, to] = line.split('=');
      const source = from?.split(',')[0]?.trim();
      const [target, kind] = (to ?? '').split(',').map((s) => s.trim());
      if (source && target) (result.subst[source] ??= []).push({ name: target, kind: kind === 'H' ? 'H' : 'T' });
    } else if (section === '[Default Fonts KOR]' && line.startsWith('Hangul=')) {
      result.defaults = line.slice(7).split(',').filter((_, i) => i % 2 === 0).map((s) => s.trim()).filter(Boolean);
    }
  }
  return result;
}
const OFFICE_APPS = ['Word', 'Excel', 'PowerPoint', 'Outlook', 'OneNote']
  .map((app) => `/Applications/Microsoft ${app}.app/Contents/Resources/DFonts`);

/** Search order; the first file that declares a family wins. Hancom's own fonts come first since they are what Hancom draws with. */
export function defaultFontDirs(extra: string[] = []): string[] {
  return [...extra, HANCOM_APP, '/Library/Fonts', join(homedir(), 'Library/Fonts'), ...OFFICE_APPS, OPEN_FONTS_DIR];
}

async function readAt(fh: import('node:fs/promises').FileHandle, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead < len) throw new Error('truncated font');
  return buf;
}

function decodeName(platform: number, encoding: number, bytes: Buffer): string | null {
  if (platform === 3 || platform === 0) {
    if (bytes.length % 2) return null;
    let s = '';
    for (let i = 0; i < bytes.length; i += 2) s += String.fromCharCode(bytes.readUInt16BE(i));
    return s;
  }
  if (platform === 1 && encoding === 0) return bytes.toString('latin1');
  return null;
}

async function readFace(fh: import('node:fs/promises').FileHandle, offset: number) {
  const head = await readAt(fh, offset, 12);
  const numTables = head.readUInt16BE(4);
  const dir = await readAt(fh, offset + 12, numTables * 16);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    tables.set(dir.toString('latin1', i * 16, i * 16 + 4), { offset: dir.readUInt32BE(i * 16 + 8), length: dir.readUInt32BE(i * 16 + 12) });
  }
  const name = tables.get('name'), os2 = tables.get('OS/2');
  return faceInfo(
    name ? await readAt(fh, name.offset, name.length) : null,
    os2 && os2.length >= 64 ? await readAt(fh, os2.offset, 64) : null,
  );
}

/** Family names, weight and italic from a face's name and OS/2 tables. */
function faceInfo(nameTable: Buffer | null, os2: Buffer | null) {
  const names = new Set<string>();
  if (nameTable) {
    const t = nameTable;
    const count = t.readUInt16BE(2), strings = t.readUInt16BE(4);
    for (let i = 0; i < count; i++) {
      const r = 6 + i * 12;
      const [platform, encoding, , nameId, length, off] = [0, 2, 4, 6, 8, 10].map((o) => t.readUInt16BE(r + o));
      if (![1, 4, 6, 16].includes(nameId)) continue;
      const s = decodeName(platform, encoding, t.subarray(strings + off, strings + off + length))?.trim();
      if (s) names.add(s);
    }
  }
  let weight = 400, italic = false;
  if (os2 && os2.length >= 64) {
    weight = os2.readUInt16BE(4) || 400;
    italic = (os2.readUInt16BE(62) & 1) === 1;
  }
  return { families: [...names], weight, italic };
}

// WOFF2 known-table tags, by index (WOFF2 spec, table 2).
const WOFF2_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ',
  'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC',
  'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat',
  'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

/** Face info of a single-font WOFF2 file: its tables sit unpadded in one Brotli stream after the directory. */
function readWoff2Face(file: Buffer) {
  if (file.toString('latin1', 4, 8) === 'ttcf') return null; // WOFF2 collections are not used here
  const numTables = file.readUInt16BE(12);
  const compressedLength = file.readUInt32BE(20);
  let p = 48;
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = file[p++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error('bad UIntBase128');
  };
  const tables = new Map<string, { offset: number; length: number }>();
  let offset = 0;
  for (let i = 0; i < numTables; i++) {
    const flags = file[p++];
    const tag = (flags & 0x3f) === 0x3f ? file.toString('latin1', p, (p += 4)) : WOFF2_TAGS[flags & 0x3f];
    const version = flags >> 6;
    let length = base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    if (transformed) length = base128();
    tables.set(tag, { offset, length });
    offset += length;
  }
  const data = brotliDecompressSync(file.subarray(p, p + compressedLength));
  const slice = (tag: string, max?: number) => {
    const t = tables.get(tag);
    return t ? data.subarray(t.offset, t.offset + Math.min(t.length, max ?? t.length)) : null;
  };
  const os2 = slice('OS/2', 64);
  return faceInfo(slice('name'), os2 && os2.length >= 64 ? os2 : null);
}

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (FONT_EXTENSIONS.has(extname(e.name).toLowerCase())) yield full;
  }
}

/** Lists every face in dirs. Unreadable or malformed files are skipped. */
export async function scanFonts(dirs: string[]): Promise<FontFaceEntry[]> {
  const faces: FontFaceEntry[] = [];
  for (const dir of dirs) {
    for await (const file of walk(dir)) {
      if (extname(file).toLowerCase() === '.woff2') {
        try {
          const face = readWoff2Face(await readFile(file));
          if (face?.families.length) faces.push({ id: String(faces.length), file, index: 0, woff2: true, ...face });
        } catch {
          // not a usable font
        }
        continue;
      }
      let fh;
      try {
        fh = await open(file, 'r');
        const tag = (await readAt(fh, 0, 12));
        let offsets = [0];
        if (tag.toString('latin1', 0, 4) === 'ttcf') {
          const table = await readAt(fh, 12, tag.readUInt32BE(8) * 4);
          offsets = Array.from({ length: table.length / 4 }, (_, i) => table.readUInt32BE(i * 4));
        }
        for (const [index, offset] of offsets.entries()) {
          const face = await readFace(fh, offset);
          if (face.families.length) faces.push({ id: String(faces.length), file, index, woff2: false, ...face });
        }
      } catch {
        // not a usable font
      } finally {
        await fh?.close();
      }
    }
  }
  return faces;
}

/** Bump when readFaceBytes changes its output, so browsers drop cached copies. */
export const FONT_REPAIR_VERSION = 3;

// Embedded bitmap strikes: browsers' font sanitizers reject the ones in older Korean fonts, and only outlines are drawn anyway.
const DROPPED_TABLES = new Set(['EBDT', 'EBLC', 'EBSC']);

/** A face as a standalone SFNT without bitmap tables; browsers only read the first face of a collection. */
export async function readFaceBytes(face: FontFaceEntry): Promise<Buffer> {
  const buf = await readFile(face.file);
  if (face.woff2) return buf;
  const offset = buf.toString('latin1', 0, 4) === 'ttcf' ? buf.readUInt32BE(12 + face.index * 4) : 0;
  const records = Array.from({ length: buf.readUInt16BE(offset + 4) }, (_, i) => {
    const r = offset + 12 + i * 16;
    return { tag: buf.toString('latin1', r, r + 4), checksum: buf.readUInt32BE(r + 4), offset: buf.readUInt32BE(r + 8), length: buf.readUInt32BE(r + 12) };
  }).filter((r) => !DROPPED_TABLES.has(r.tag));
  const numTables = records.length;
  const headerLen = 12 + numTables * 16;
  const out = Buffer.alloc(headerLen + records.reduce((n, r) => n + ((r.length + 3) & ~3), 0));
  const entrySelector = Math.floor(Math.log2(numTables));
  out.writeUInt32BE(buf.readUInt32BE(offset), 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(16 * 2 ** entrySelector, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(numTables * 16 - 16 * 2 ** entrySelector, 10);
  let pos = headerLen;
  records.forEach((r, i) => {
    const d = 12 + i * 16;
    out.write(r.tag, d, 'latin1');
    out.writeUInt32BE(r.checksum, d + 4);
    out.writeUInt32BE(pos, d + 8);
    out.writeUInt32BE(r.length, d + 12);
    buf.copy(out, pos, r.offset, r.offset + r.length);
    pos += (r.length + 3) & ~3;
  });
  fixCmapGlyphRefs(out);
  repairGlyf(out);
  return out;
}

function tableOffset(font: Buffer, tag: string): number | null {
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const r = 12 + i * 16;
    if (font.toString('latin1', r, r + 4) === tag) return font.readUInt32BE(r + 8);
  }
  return null;
}

/**
 * Recomputes composite glyph bounding boxes and maxp's maximums from the glyph data. Hancom's bundled
 * 한컴바탕/한컴돋움/돋움체/굴림 store syllable boxes 145 units below their jamo, and browsers clip the
 * jamo outside the stored box (크 drew as ㅋ).
 */
function repairGlyf(font: Buffer): void {
  const glyf = tableOffset(font, 'glyf'), loca = tableOffset(font, 'loca'), head = tableOffset(font, 'head'), maxp = tableOffset(font, 'maxp');
  if (glyf === null || loca === null || head === null || maxp === null || font.readUInt32BE(maxp) !== 0x00010000) return;
  const longLoca = font.readInt16BE(head + 50) === 1;
  const numGlyphs = font.readUInt16BE(maxp + 4);
  const glyphAt = (i: number) => longLoca ? font.readUInt32BE(loca + i * 4) : font.readUInt16BE(loca + i * 2) * 2;
  type Box = [number, number, number, number];
  const cache = new Map<number, { points: number; contours: number; depth: number; box: Box | null }>();
  let maxPoints = 0, maxContours = 0, maxCompositePoints = 0, maxCompositeContours = 0, maxComponentElements = 0, maxComponentDepth = 0;
  const readBox = (at: number): Box => [font.readInt16BE(at + 2), font.readInt16BE(at + 4), font.readInt16BE(at + 6), font.readInt16BE(at + 8)];
  const measure = (g: number, seen: Set<number>): { points: number; contours: number; depth: number; box: Box | null } => {
    const known = cache.get(g);
    if (known) return known;
    const empty = { points: 0, contours: 0, depth: 0, box: null };
    if (g >= numGlyphs || seen.has(g) || glyphAt(g + 1) <= glyphAt(g)) return empty;
    const start = glyf + glyphAt(g);
    const n = font.readInt16BE(start);
    let result;
    if (n >= 0) {
      result = { points: n ? font.readUInt16BE(start + 10 + (n - 1) * 2) + 1 : 0, contours: n, depth: 0, box: n ? readBox(start) : null };
    } else {
      seen.add(g);
      result = { points: 0, contours: 0, depth: 0, box: null as Box | null };
      let p = start + 10, elements = 0, offsetsOnly = true;
      for (;;) {
        const flags = font.readUInt16BE(p);
        const child = measure(font.readUInt16BE(p + 2), seen);
        result.points += child.points; result.contours += child.contours;
        result.depth = Math.max(result.depth, child.depth + 1);
        elements++;
        // Boxes are only recomputed for plain offsets; scaled or point-matched components keep the stored box.
        if (!(flags & 0x0002) || flags & 0x00c8) offsetsOnly = false;
        else if (child.box) {
          const [dx, dy] = flags & 0x0001 ? [font.readInt16BE(p + 4), font.readInt16BE(p + 6)] : [font.readInt8(p + 4), font.readInt8(p + 5)];
          const b = child.box, r = result.box;
          result.box = r ? [Math.min(r[0], b[0] + dx), Math.min(r[1], b[1] + dy), Math.max(r[2], b[2] + dx), Math.max(r[3], b[3] + dy)]
            : [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
        }
        p += 4 + (flags & 0x0001 ? 4 : 2) + (flags & 0x0008 ? 2 : flags & 0x0040 ? 4 : flags & 0x0080 ? 8 : 0);
        if (!(flags & 0x0020)) break;
      }
      seen.delete(g);
      maxComponentElements = Math.max(maxComponentElements, elements);
      if (offsetsOnly && result.box) result.box.forEach((v, i) => font.writeInt16BE(v, start + 2 + i * 2));
      else result.box = readBox(start);
    }
    cache.set(g, result);
    return result;
  };
  for (let g = 0; g < numGlyphs; g++) {
    const m = measure(g, new Set());
    if (m.depth === 0) { maxPoints = Math.max(maxPoints, m.points); maxContours = Math.max(maxContours, m.contours); }
    else {
      maxCompositePoints = Math.max(maxCompositePoints, m.points); maxCompositeContours = Math.max(maxCompositeContours, m.contours);
      maxComponentDepth = Math.max(maxComponentDepth, m.depth);
    }
  }
  [maxPoints, maxContours, maxCompositePoints, maxCompositeContours].forEach((v, i) => font.writeUInt16BE(v, maxp + 6 + i * 2));
  font.writeUInt16BE(maxComponentElements, maxp + 28);
  font.writeUInt16BE(maxComponentDepth, maxp + 30);
}

/** Older Korean fonts map unused codes to glyph 0xFFFF, past the glyph count; browsers reject that, so point them at glyph 0. */
function fixCmapGlyphRefs(font: Buffer): void {
  const cmap = tableOffset(font, 'cmap'), maxp = tableOffset(font, 'maxp');
  if (cmap === null || maxp === null) return;
  const numGlyphs = font.readUInt16BE(maxp + 4);
  const subtables = new Set<number>();
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) subtables.add(cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4));
  for (const sub of subtables) {
    if (font.readUInt16BE(sub) !== 4) continue;
    const segX2 = font.readUInt16BE(sub + 6);
    const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    for (let s = 0; s < segX2 / 2; s++) {
      const start = font.readUInt16BE(starts + s * 2), end = font.readUInt16BE(ends + s * 2);
      const delta = font.readUInt16BE(deltas + s * 2), rangeAt = ranges + s * 2, range = font.readUInt16BE(rangeAt);
      if (range === 0) {
        if (start === 0xffff && ((0xffff + delta) & 0xffff) >= numGlyphs) font.writeUInt16BE(1, deltas + s * 2); // end marker must map to glyph 0
        continue;
      }
      if (start > end) continue;
      for (let c = start; c <= end; c++) {
        const at = rangeAt + range + (c - start) * 2;
        if (at + 2 > font.length) break;
        const g = font.readUInt16BE(at);
        if (g !== 0 && ((g + delta) & 0xffff) >= numGlyphs) font.writeUInt16BE(0, at);
      }
    }
  }
}

export async function fontFileMtime(face: FontFaceEntry): Promise<number> {
  return (await stat(face.file)).mtimeMs;
}
