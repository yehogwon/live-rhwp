import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.ts';
import { chromium } from 'playwright';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

test('copying page text joins per-glyph SVG text into words and lines', async (t) => {
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [] });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForSelector('.page[data-page="0"][data-rendered]');
  const result = await page.evaluate(() => {
    const texts = [...document.querySelectorAll('.page[data-page="0"] .sheet text')] as SVGTextElement[];
    const copy = (from: number, to: number) => {
      const range = document.createRange();
      range.setStart(texts[from].firstChild!, 0);
      range.setEnd(texts[to].firstChild!, texts[to].textContent!.length);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const dt = new DataTransfer();
      texts[from].dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return dt.getData('text/plain');
    };
    // Four adjacent glyphs on one baseline, each right after the previous one.
    const word = texts.findIndex((_, k) => k + 3 < texts.length && [1, 2, 3].every((d) => {
      const a = texts[k + d - 1], b = texts[k + d];
      return a.getAttribute('y') === b.getAttribute('y') && Math.abs(Number(b.getAttribute('x')) - Number(a.getAttribute('x')) - a.getComputedTextLength()) < 1 && b.textContent!.trim();
    }) && texts[k].textContent!.trim());
    // Two glyphs on different baselines.
    const lineBreak = texts.findIndex((_, k) => k + 1 < texts.length && Number(texts[k + 1].getAttribute('y')) - Number(texts[k].getAttribute('y')) > 10);
    return {
      word: copy(word, word + 3), expectedWord: texts.slice(word, word + 4).map((t) => t.textContent).join(''),
      twoLines: copy(lineBreak, lineBreak + 1), expectedLines: texts[lineBreak].textContent + '\n' + texts[lineBreak + 1].textContent,
    };
  });
  assert.equal(result.word, result.expectedWord);
  assert.equal(result.twoLines, result.expectedLines);
});
