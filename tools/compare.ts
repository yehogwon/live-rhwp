#!/usr/bin/env node
// Scores the viewer against a reference PDF printed by Hancom, page by page.
// usage: node tools/compare.ts <doc.hwp|hwpx> <reference.pdf> [--out dir] [--pages 1-5,9] [--dpi 144] [--no-fonts] [--rhwp pkg-dir]
import { parseArgs } from 'node:util';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { startServer } from '../src/server.ts';
import { defaultFontDirs } from '../src/fonts.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'compare-out' },
    pages: { type: 'string' },
    dpi: { type: 'string', default: '144' },
    'no-fonts': { type: 'boolean', default: false },
    gs: { type: 'string', default: 'gs' },
    rhwp: { type: 'string' },
  },
});
if (positionals.length !== 2) {
  console.error('usage: node tools/compare.ts <doc.hwp|hwpx> <reference.pdf> [--out dir] [--pages 1-5,9] [--dpi 144] [--no-fonts] [--rhwp pkg-dir]');
  process.exit(2);
}
const [docPath, pdfPath] = positionals.map((p) => resolve(p));
const dpi = Number(values.dpi);
if (!(dpi >= 48 && dpi <= 600)) throw new Error(`bad --dpi ${values.dpi}`);
const out = resolve(values.out);
await mkdir(join(out, 'ref'), { recursive: true });

function parsePages(spec: string | undefined, count: number): number[] {
  if (!spec) return Array.from({ length: count }, (_, i) => i + 1);
  return spec.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    if (!Number.isInteger(a) || (b !== undefined && !Number.isInteger(b))) throw new Error(`bad --pages ${spec}`);
    return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i);
  });
}

execFileSync(values.gs, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', `-r${dpi}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
  `-sOutputFile=${join(out, 'ref', 'p%03d.png')}`, pdfPath]);
const refCount = (await readdir(join(out, 'ref'))).filter((f) => f.endsWith('.png')).length;

const server = await startServer({ root: dirname(docPath), port: 0, host: '127.0.0.1', fontDirs: values['no-fonts'] ? [] : defaultFontDirs(), rhwpDir: values.rhwp ? resolve(values.rhwp) : undefined });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  await page.goto(server.url + '#/' + encodeURI(basename(docPath)));
  await page.waitForSelector('body[data-revision="1"]', { timeout: 300_000 });
  const sizes = await page.evaluate(() => (window as any).viewer.pages.map((p: { width: number; height: number }) => [p.width, p.height]));
  const zoom = dpi / 96;
  // The whole page must fit in the window, or the screenshot is cut off.
  await page.setViewportSize({ width: Math.ceil(Math.max(...sizes.map((s: number[]) => s[0])) * zoom) + 400, height: Math.ceil(Math.max(...sizes.map((s: number[]) => s[1])) * zoom) + 200 });
  // Hancom's printed reference has no memo pane.
  await page.evaluate((z) => { const v = (window as any).viewer; v.setShowMemos(false); v.zoomTo(z); }, zoom);
  const viewCount = sizes.length;
  if (viewCount !== refCount) console.log(`page count differs: viewer ${viewCount}, reference ${refCount}`);
  const scores: { page: number; f1: number; precision: number; recall: number }[] = [];
  for (const n of parsePages(values.pages, Math.min(viewCount, refCount))) {
    await page.evaluate((i) => { const v = (window as any).viewer; v.scroller.scrollTop = v.pages[i].el.offsetTop; }, n - 1);
    const el = page.locator(`.page[data-page="${n - 1}"][data-rendered]`);
    await el.waitFor({ timeout: 60_000 });
    await page.evaluate(() => document.fonts.ready);
    const ours = await el.screenshot();
    const ref = await readFile(join(out, 'ref', `p${String(n).padStart(3, '0')}.png`));
    const result = await page.evaluate(async ([a, b]) => {
      const load = async (b64: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode(); return img; };
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const w = Math.min(ia.width, ib.width), h = Math.min(ia.height, ib.height);
      const pixels = (img: HTMLImageElement) => {
        const c = new OffscreenCanvas(w, h).getContext('2d')!;
        c.drawImage(img, 0, 0);
        const d = c.getImageData(0, 0, w, h).data;
        const ink = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) ink[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2] < 160 ? 1 : 0;
        return ink;
      };
      const dilate = (m: Uint8Array) => {
        const o = new Uint8Array(m.length);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (!m[y * w + x]) continue;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy >= 0 && yy < h && xx >= 0 && xx < w) o[yy * w + xx] = 1;
          }
        }
        return o;
      };
      const mine = pixels(ia), theirs = pixels(ib);
      const mineD = dilate(mine), theirsD = dilate(theirs);
      let mineN = 0, theirsN = 0, mineHit = 0, theirsHit = 0;
      const diff = new OffscreenCanvas(w, h);
      const dc = diff.getContext('2d')!;
      const img = dc.createImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        mineN += mine[i]; theirsN += theirs[i];
        if (mine[i] && theirsD[i]) mineHit++;
        if (theirs[i] && mineD[i]) theirsHit++;
        // black: both, blue: only ours, red: only Hancom's
        const [r, g, bl] = mine[i] && theirs[i] ? [0, 0, 0] : mine[i] ? (theirsD[i] ? [120, 120, 120] : [30, 90, 255]) : theirs[i] ? (mineD[i] ? [120, 120, 120] : [230, 40, 40]) : [255, 255, 255];
        img.data.set([r, g, bl, 255], i * 4);
      }
      dc.putImageData(img, 0, 0);
      const blob = await diff.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const precision = mineN ? mineHit / mineN : 1, recall = theirsN ? theirsHit / theirsN : 1;
      return { precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0, diff: btoa(s) };
    }, [ours.toString('base64'), ref.toString('base64')]);
    const name = `p${String(n).padStart(3, '0')}`;
    await writeFile(join(out, `${name}-ours.png`), ours);
    await writeFile(join(out, `${name}-diff.png`), Buffer.from(result.diff, 'base64'));
    scores.push({ page: n, f1: result.f1, precision: result.precision, recall: result.recall });
    console.log(`page ${n}\tF1 ${result.f1.toFixed(3)}\tprecision ${result.precision.toFixed(3)}\trecall ${result.recall.toFixed(3)}`);
  }
  const mean = scores.reduce((s, x) => s + x.f1, 0) / scores.length;
  console.log(`mean F1 ${mean.toFixed(4)} over ${scores.length} pages`);
  await writeFile(join(out, 'scores.json'), JSON.stringify({ mean, scores }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
