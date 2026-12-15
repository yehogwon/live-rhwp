import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';
import { chromium } from 'playwright';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

test('a dropped file opens, is listed, and reloads when its handle reports a change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'live-rhwp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await startServer({ root, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.waitForSelector('#files .empty');
  const [a, b] = await Promise.all(['biz_plan.hwp', 'footnote-01.hwp'].map((f) => readFile(join(FIXTURES, f))));

  // A drop carrying a file handle, as Chrome gives for files dragged from Finder.
  await page.evaluate(([aB64, bB64]) => {
    const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    let current = new File([bytes(aB64)], 'outside.hwp', { lastModified: 1 });
    (window as any).__swap = () => { current = new File([bytes(bB64)], 'outside.hwp', { lastModified: 2 }); };
    const handle = { kind: 'file', getFile: async () => current };
    (DataTransferItem.prototype as any).getAsFileSystemHandle = async function () { return handle; };
    const dt = new DataTransfer();
    dt.items.add(current);
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [a.toString('base64'), b.toString('base64')]);

  await page.waitForSelector('body[data-revision="1"]');
  assert.deepEqual(await page.locator('#dropped a').allTextContents(), ['outside.hwp']);
  assert.equal(await page.locator('#current').textContent(), 'outside.hwp');
  const before = await page.locator('.page svg').first().evaluate((el) => el.outerHTML);

  await page.evaluate(() => (window as any).__swap());
  await page.waitForSelector('body[data-revision="2"]', { timeout: 5000 });
  const after = await page.locator('.page svg').first().evaluate((el) => el.outerHTML);
  assert.notEqual(after, before);
});

test('non-document drops are ignored', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForSelector('body[data-revision="1"]');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['hello'], 'notes.txt'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#dropped a').count(), 0);
  assert.equal(await page.evaluate(() => location.hash), '#/biz_plan.hwp');
});
