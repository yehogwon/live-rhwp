import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.ts';
import { chromium } from 'playwright';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

test('zoom keeps the point under the cursor and pages render lazily', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForSelector('body[data-revision="1"]');
  await page.waitForSelector('.page[data-rendered]');

  const anchorAfterZoom = (zoom: number, x: number, y: number) => page.evaluate(([zoom, x, y]) => {
    const v = (window as any).viewer;
    const before = v.anchorAt(y, x);
    v.zoomTo(zoom, x, y);
    return { before, after: v.anchorAt(y, x), zoom: v.zoom };
  }, [zoom, x, y]);
  // Start mid-document so the view can scroll both ways and the anchor point is reachable.
  await page.evaluate(() => { const v = (window as any).viewer; v.zoomTo(1.5); v.scroller.scrollTop = v.scroller.scrollHeight / 2; });
  const center = await page.evaluate(() => (window as any).viewer.scroller.clientWidth / 2);
  for (const [zoom, x, y] of [[2.5, 300, 200], [2, center, 400], [3.3, 100, 650]]) {
    const { before, after } = await anchorAfterZoom(zoom, x, y);
    assert.equal(after.page, before.page);
    assert.ok(Math.abs(after.fy - before.fy) < 0.01 && Math.abs(after.fx - before.fx) < 0.01, JSON.stringify({ before, after }));
  }

  // Pinch / Ctrl+wheel zooms the document, not the browser page.
  const z0 = await page.evaluate(() => (window as any).viewer.zoom);
  await page.mouse.move(600, 400);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForFunction((z0) => (window as any).viewer.zoom > z0, z0);

  // Fit width sizes the widest page to the scroller.
  const fit = await page.evaluate(() => {
    const v = (window as any).viewer;
    v.setFit('width');
    const el = v.pages[0].el;
    return { pageWidth: el.offsetWidth, scroller: v.scroller.clientWidth };
  });
  assert.ok(Math.abs(fit.scroller - 32 - fit.pageWidth) <= 1, JSON.stringify(fit));

  // Zoomed in far, only the pages near the viewport hold SVG.
  await page.evaluate(() => { const v = (window as any).viewer; v.zoomTo(4); v.scroller.scrollTop = 0; });
  await page.waitForTimeout(500);
  const counts = await page.evaluate(() => ({ pages: document.querySelectorAll('.page').length, withSvg: document.querySelectorAll('.page svg').length }));
  assert.ok(counts.withSvg < counts.pages, JSON.stringify(counts));
});

test('opening another file empties the panel first; the 로그 panel lists loads', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForSelector('body[data-revision="1"]');
  assert.match(await page.locator('#status').textContent() ?? '', /^latest: \d/);

  // Hold the next file's bytes so the in-between state can be seen.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route('**/api/file?path=footnote-01.hwp', async (route) => { await held; await route.continue(); });
  await page.evaluate(() => { location.hash = '#/footnote-01.hwp'; });
  await page.waitForFunction(() => document.getElementById('status')?.textContent === 'updating…');
  assert.equal(await page.locator('.page').count(), 0);
  release();
  await page.waitForSelector('body[data-revision="2"]');
  assert.ok(await page.locator('.page').count() > 0);

  await page.click('#log-toggle');
  const entries = await page.locator('#log-list > li > div').allTextContents();
  assert.match(entries[0], /footnote-01\.hwp: opened, \d+ pages/);
  assert.match(entries[1], /biz_plan\.hwp: opened, \d+ pages/);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#log-panel').isHidden());
});
