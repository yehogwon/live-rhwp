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

  const server = await startServer({ root, port: 0, host: '127.0.0.1' });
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

  // A marker on window survives an in-place re-render but not a full page reload.
  await page.evaluate(() => { (window as any).__marker = 1; });
  await page.locator('#pages').evaluate((el) => { el.scrollTop = 500; });

  await copyFile(join(FIXTURES, 'footnote-01.hwp'), join(root, 'doc.hwp'));
  await page.waitForSelector('body[data-revision="2"]', { timeout: 10_000 });
  const after = await page.locator('.page svg').first().evaluate((el) => el.outerHTML);
  assert.notEqual(after, before);
  assert.equal(await page.evaluate(() => (window as any).__marker), 1);
  const { scrollTop, maxScroll } = await page.locator('#pages').evaluate((el) => ({
    scrollTop: el.scrollTop, maxScroll: el.scrollHeight - el.clientHeight,
  }));
  assert.equal(scrollTop, Math.min(500, maxScroll));

  // Editors often save by writing a temp file and renaming it over the original.
  await copyFile(join(FIXTURES, 'biz_plan.hwp'), join(root, '.doc.hwp.tmp'));
  await rename(join(root, '.doc.hwp.tmp'), join(root, 'doc.hwp'));
  await page.waitForSelector('body[data-revision="3"]', { timeout: 10_000 });
  assert.equal(await page.locator('.page').count(), pagesBefore);

  // New files appear in the sidebar without a reload.
  await copyFile(join(FIXTURES, '2010-01-06.hwp'), join(root, 'added.hwp'));
  await page.waitForFunction(() => document.querySelectorAll('#files a').length === 3, null, { timeout: 10_000 });
  assert.deepEqual(await page.locator('#files a').allTextContents(), ['added.hwp', 'doc.hwp', 'sub/other.hwpx']);

  // Clicking a file in a subdirectory opens it.
  await page.locator('#files a', { hasText: 'sub/other.hwpx' }).click();
  await page.waitForSelector('body[data-revision="4"]');
  assert.ok(await page.locator('.page').count() >= 1);

  assert.deepEqual(pageErrors, []);
});

test('document requests cannot leave the served directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'live-rhwp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await startServer({ root, port: 0, host: '127.0.0.1' });
  t.after(() => server.close());
  for (const path of ['../etc/passwd', '/etc/hosts', 'package.json', '../x.hwp']) {
    const res = await fetch(server.url + 'api/file?path=' + encodeURIComponent(path));
    assert.equal(res.status, 400, path);
  }
});
