import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { defaultFontDirs, readFaceBytes, readHancomSubstitution, scanFonts } from '../src/fonts.ts';
import { startServer } from '../src/server.ts';

const HANCOM_FONTS = '/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/TTF/Install';
const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;
const noHancom = !existsSync(HANCOM_FONTS) && 'Hancom Office not installed';

test('Hancom-bundled 한컴바탕 draws whole syllables in Chromium after repair', { skip: noHancom }, async (t) => {
  const faces = await scanFonts([HANCOM_FONTS]);
  const face = faces.find((f) => f.families.includes('한컴바탕'));
  assert.ok(face, '한컴바탕 not found');
  const bytes = await readFaceBytes(face);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const extents = await page.evaluate(async (b64) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const font = new FontFace('repaired', data);
    await font.load();
    document.fonts.add(font);
    // Rasterize and find the ink rows, since a clipped glyph keeps its metrics but loses pixels.
    const ink = (ch: string) => {
      const c = new OffscreenCanvas(200, 200).getContext('2d')!;
      c.font = '100px repaired';
      c.fillText(ch, 50, 130);
      const d = c.getImageData(0, 0, 200, 200).data;
      let top = 200, bottom = -1;
      for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) if (d[(y * 200 + x) * 4 + 3] > 64) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
      return { top, bottom };
    };
    return { to: ink('토'), keu: ink('크'), gyu: ink('규') };
  }, bytes.toString('base64'));
  // 토, 크 and 규 all end in a horizontal stroke near the same depth below the baseline.
  assert.ok(Math.abs(extents.keu.bottom - extents.to.bottom) <= 6, JSON.stringify(extents));
  assert.ok(Math.abs(extents.gyu.top - extents.to.top) <= 12, JSON.stringify(extents));
});

test('collection faces are served standalone and load in Chromium', { skip: !existsSync('/Applications/Microsoft Word.app') && 'Microsoft Office not installed' }, async (t) => {
  const faces = await scanFonts(['/Applications/Microsoft Word.app/Contents/Resources/DFonts']);
  const dotum = faces.find((f) => f.file.endsWith('gulim.ttc') && f.families.includes('돋움'));
  assert.ok(dotum && dotum.index > 0, 'expected 돋움 inside gulim.ttc');
  const bytes = await readFaceBytes(dotum);
  assert.equal(bytes.readUInt32BE(0), 0x00010000);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const ok = await page.evaluate(async (b64) => {
    const font = new FontFace('d', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    await font.load();
    return font.status;
  }, bytes.toString('base64'));
  assert.equal(ok, 'loaded');
});

test("Hancom's substitution table resolves HFT-only fonts to installed ones", { skip: noHancom }, async (t) => {
  const table = await readHancomSubstitution();
  assert.deepEqual(table.subst['한양신명조']?.[0], { name: 'HY신명조', kind: 'T' });
  assert.equal(table.defaults[0], '함초롬돋움');
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: defaultFontDirs() });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + 'api/files');
  const resolved = await page.evaluate(async () => {
    const fontsModule = '/fonts.js'; // a browser URL, resolved by the page
    const { hancomSubstitute } = await import(fontsModule);
    return Object.fromEntries(await Promise.all(['한양신명조', '한양견고딕', '신명 신문명조', '-윤고딕120'].map(async (n) => [n, await hancomSubstitute(n)])));
  });
  // 한양신명조 -> HY신명조 (not installed) -> 함초롬바탕; unknown fonts take Hancom's first installed default.
  assert.deepEqual(resolved, { '한양신명조': '함초롬바탕', '한양견고딕': 'HY견고딕', '신명 신문명조': '휴먼명조', '-윤고딕120': '함초롬돋움' });
});

test('font responses revalidate with an ETag', { skip: noHancom }, async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [HANCOM_FONTS] });
  t.after(() => server.close());
  const first = await fetch(server.url + 'api/fonts/0');
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  const etag = first.headers.get('etag');
  assert.ok(etag);
  await first.arrayBuffer();
  const again = await fetch(server.url + 'api/fonts/0', { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
});

test('HFT fonts name their official TrueType twin', { skip: noHancom }, async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: defaultFontDirs() });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + 'api/files');
  const twins = await page.evaluate(async () => {
    const fontsModule = '/fonts.js';
    const { officialTwin } = await import(fontsModule);
    return Object.fromEntries(await Promise.all(['한양신명조', '한양중고딕', '한양견고딕', '-윤고딕120'].map(async (n) => [n, await officialTwin(n)])));
  });
  assert.deepEqual(twins, { '한양신명조': 'HY신명조', '한양중고딕': 'HY중고딕', '한양견고딕': 'HY견고딕', '-윤고딕120': null });
});

const OFFICE_FONTS = '/Applications/Microsoft Word.app/Contents/Resources/DFonts';
test('fonts added to a --fonts folder show up on rescan without a restart', { skip: !existsSync(join(OFFICE_FONTS, 'pala.ttf')) && 'no sample font file' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'live-rhwp-fonts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [dir] });
  t.after(() => server.close());
  const names = async (url: string) => (await (await fetch(server.url + url)).json() as { families: string[] }[]).flatMap((f) => f.families);
  assert.ok(!(await names('api/fonts')).includes('Palatino Linotype'));
  await copyFile(join(OFFICE_FONTS, 'pala.ttf'), join(dir, 'pala.ttf'));
  await new Promise((r) => setTimeout(r, 2100)); // rescans are rate-limited to one per 2 s
  assert.ok((await names('api/fonts?rescan')).includes('Palatino Linotype'));
});
