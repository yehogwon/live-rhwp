import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.ts';
import { chromium } from 'playwright';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

test('memos show in a pane beside the page, anchored to their text, and can be hidden', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.goto(server.url + '#/memo.hwp');
  await page.waitForSelector('.memo');
  assert.equal(await page.locator('#memos-toggle').isVisible(), true);

  const shown = await page.evaluate(() => {
    const v = (window as any).viewer;
    const memo = document.querySelector('.memo')!;
    const pageEl = memo.closest('.page') as HTMLElement;
    const p = v.pages[Number(pageEl.dataset.page)];
    return {
      text: memo.querySelector('.memo-text')!.textContent,
      author: memo.querySelector('.memo-head span')!.textContent,
      boxes: pageEl.querySelectorAll('.memo-lines rect').length,
      pageWidth: pageEl.offsetWidth, sheetWidth: (pageEl.querySelector('.sheet') as HTMLElement).offsetWidth,
      expected: Math.round((p.width + v.memoWidth) * v.zoom),
    };
  });
  assert.equal(shown.text, '메모 테스트 3');
  assert.equal(shown.author, 'tester');
  assert.ok(shown.boxes >= 1, 'anchored range is boxed');
  assert.ok(Math.abs(shown.pageWidth - shown.expected) <= 1 && shown.pageWidth > shown.sheetWidth, JSON.stringify(shown));

  await page.click('#memos-toggle');
  const hidden = await page.evaluate(() => ({
    memos: document.querySelectorAll('.memo').length,
    widths: [...document.querySelectorAll('.page')].map((el) => (el as HTMLElement).offsetWidth - (el.querySelector('.sheet') as HTMLElement).offsetWidth),
  }));
  assert.equal(hidden.memos, 0);
  assert.ok(hidden.widths.every((w) => Math.abs(w) <= 1), JSON.stringify(hidden));
});

test('documents without memos get no memo pane or toggle', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForSelector('.page[data-rendered]');
  assert.equal(await page.locator('#memos-toggle').isVisible(), false);
  assert.equal(await page.locator('.memo-layer').count(), 0);
});
