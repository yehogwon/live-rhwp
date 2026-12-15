import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { readFaceBytes, scanFonts } from '../src/fonts.ts';

const HANCOM_FONTS = '/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/TTF/Install';

test('Hancom-bundled 한컴바탕 draws whole syllables in Chromium after repair', { skip: !existsSync(HANCOM_FONTS) && 'Hancom Office not installed' }, async (t) => {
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
