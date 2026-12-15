import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../src/server.ts';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

test('open document re-renders in place when its file changes on disk', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'live-rhwp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyFile(join(FIXTURES, 'biz_plan.hwp'), join(root, 'doc.hwp'));
  await mkdir(join(root, 'sub'));
  await copyFile(join(FIXTURES, 'header-footer-paper-frame.hwpx'), join(root, 'sub', 'other.hwpx'));

  const server = await startServer({ root, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));

  await page.goto(server.url + '#/doc.hwp');
  await page.waitForSelector('body[data-revision="1"]');
  assert.deepEqual(await page.locator('#files a').allTextContents(), ['doc.hwp', 'sub/other.hwpx']);
  const before = await page.locator('.page svg').first().evaluate((el) => el.outerHTML);
  const pagesBefore = await page.locator('.page').count();
  assert.ok(pagesBefore > 1, 'fixture should have several pages so scrolling means something');

  // Every id is unique in the document and every url(#id) / href="#id" resolves inside its own page.
  const badRefs = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    const bad: string[] = [];
    for (const pageEl of document.querySelectorAll('.page')) {
      for (const m of pageEl.innerHTML.matchAll(/(?:url\(#|href="#)([^)"]+)/g)) {
        if (!pageEl.querySelector('#' + CSS.escape(m[1]))) bad.push(m[1]);
      }
    }
    return { dupes, bad };
  });
  assert.deepEqual(badRefs, { dupes: [], bad: [] });

  // No glyph is drawn wider than its own font makes it (fallback fonts must not be stretched).
  const stretched = await page.evaluate(() => {
    const forced = [...document.querySelectorAll<SVGTextElement>('.page text[textLength]')];
    return {
      forced: forced.length,
      stretched: forced.filter((t) => {
        const want = Number(t.getAttribute('textLength'));
        const tl = t.getAttribute('textLength')!;
        t.removeAttribute('textLength');
        const natural = t.getComputedTextLength();
        t.setAttribute('textLength', tl);
        return natural < want - 0.01;
      }).length,
      adjusted: document.querySelectorAll('.page text[lengthAdjust]:not([textLength])').length,
    };
  });
  assert.equal(stretched.stretched, 0);
  assert.ok(stretched.adjusted > 0, 'fixture should contain glyphs rhwp asked to stretch');

  // A marker on window survives an in-place re-render but not a full page reload.
  await page.evaluate(() => { (window as any).__marker = 1; });
  await page.locator('#scroller').evaluate((el) => { el.scrollTop = 500; });

  // Wait on content, not on the revision count: macOS can deliver a late event for the initial copy.
  const firstSvgIs = (svg: string, equal: boolean) => page.waitForFunction(
    ([s, eq]) => (document.querySelector('.page svg')?.outerHTML === s) === eq, [svg, equal] as const, { timeout: 10_000 });
  await copyFile(join(FIXTURES, 'footnote-01.hwp'), join(root, 'doc.hwp'));
  await firstSvgIs(before, false);
  assert.equal(await page.evaluate(() => (window as any).__marker), 1);
  const { scrollTop, maxScroll } = await page.locator('#scroller').evaluate((el) => ({
    scrollTop: el.scrollTop, maxScroll: el.scrollHeight - el.clientHeight,
  }));
  assert.ok(Math.abs(scrollTop - Math.min(500, maxScroll)) <= 1, `scrollTop ${scrollTop}`);

  // Editors often save by writing a temp file and renaming it over the original.
  await copyFile(join(FIXTURES, 'biz_plan.hwp'), join(root, '.doc.hwp.tmp'));
  await rename(join(root, '.doc.hwp.tmp'), join(root, 'doc.hwp'));
  await firstSvgIs(before, true);
  assert.equal(await page.locator('.page').count(), pagesBefore);

  // New files appear in the sidebar without a reload.
  await copyFile(join(FIXTURES, '2010-01-06.hwp'), join(root, 'added.hwp'));
  await page.waitForFunction(() => document.querySelectorAll('#files a').length === 3, null, { timeout: 10_000 });
  assert.deepEqual(await page.locator('#files a').allTextContents(), ['added.hwp', 'doc.hwp', 'sub/other.hwpx']);

  // Clicking a file in a subdirectory opens it.
  const revision = Number(await page.evaluate(() => document.body.dataset.revision));
  await page.locator('#files a', { hasText: 'sub/other.hwpx' }).click();
  await page.waitForFunction((r) => Number(document.body.dataset.revision) > r && location.hash === '#/sub/other.hwpx', revision);
  assert.ok(await page.locator('.page').count() >= 1);

  assert.deepEqual(pageErrors, []);
});

test('document requests cannot leave the served directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'live-rhwp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await startServer({ root, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  for (const path of ['../etc/passwd', '/etc/hosts', 'package.json', '../x.hwp']) {
    const res = await fetch(server.url + 'api/file?path=' + encodeURIComponent(path));
    assert.equal(res.status, 400, path);
  }
});
