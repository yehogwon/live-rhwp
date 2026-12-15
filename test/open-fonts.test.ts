import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { startServer } from '../src/server.ts';
import { installOpenFonts } from '../src/open-fonts.ts';

const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

/** A stand-in for rhwp's assets/fonts/: one OFL font (a 1 KB Gowun Dodum subset) with its notices. */
async function fakeSource(t: import('node:test').TestContext, { corrupt = false } = {}) {
  const font = await readFile(join(FIXTURES, 'gowun-dodum-subset.woff2'));
  const notices = JSON.stringify({ fonts: [{ file: 'GowunDodum-Regular.woff2', sha256: createHash('sha256').update(font).digest('hex'), license: 'OFL-1.1', licenseFiles: ['GowunDodum-OFL.txt'] }] });
  const files: Record<string, Buffer | string> = {
    '/licenses/font-notices.json': notices,
    '/licenses/README.md': 'licences',
    '/licenses/GowunDodum-OFL.txt': await readFile(join(FIXTURES, 'gowun-dodum-OFL.txt')),
    '/GowunDodum-Regular.woff2': corrupt ? Buffer.concat([font, Buffer.from([0])]) : font,
  };
  const server = createServer((req, res) => {
    const body = files[req.url ?? ''];
    res.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function tempDir(t: import('node:test').TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'live-rhwp-open-fonts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('installOpenFonts saves checked fonts with their licences, and skips them the second time', async (t) => {
  const [source, dir] = [await fakeSource(t), await tempDir(t)];
  assert.deepEqual(await installOpenFonts({ dir, source }), { downloaded: ['GowunDodum-Regular.woff2'], kept: [] });
  assert.deepEqual((await readdir(join(dir, 'licenses'))).sort(), ['GowunDodum-OFL.txt', 'README.md', 'font-notices.json']);
  assert.deepEqual(await installOpenFonts({ dir, source }), { downloaded: [], kept: ['GowunDodum-Regular.woff2'] });
});

test('installOpenFonts rejects a file whose checksum does not match', async (t) => {
  const [source, dir] = [await fakeSource(t, { corrupt: true }), await tempDir(t)];
  await assert.rejects(installOpenFonts({ dir, source }), /checksum mismatch/);
  assert.deepEqual(await readdir(dir), ['licenses']);
});

test('the Get open fonts button installs them and the document reloads with them', async (t) => {
  const [source, dir] = [await fakeSource(t), await tempDir(t)];
  const server = await startServer({ root: FIXTURES, port: 0, host: '127.0.0.1', fontDirs: [dir], openFontsDir: dir, openFontsSource: source });
  t.after(() => server.close());

  // Another site cannot start an install.
  const foreign = await fetch(server.url + 'api/open-fonts/install', { method: 'POST', headers: { Origin: 'https://example.com' } });
  assert.equal(foreign.status, 403);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + '#/biz_plan.hwp');
  await page.waitForFunction(() => document.body.dataset.revision === '1');
  const button = page.locator('#open-fonts');
  await button.waitFor({ state: 'visible' });
  await button.click();
  await page.waitForFunction(() => document.body.dataset.revision === '2');
  assert.match(await page.locator('#status').textContent() ?? '', /1 open fonts installed/);
  assert.ok(await button.isHidden());
  const faces = await (await fetch(server.url + 'api/fonts')).json() as { families: string[] }[];
  assert.ok(faces.some((f) => f.families.includes('Gowun Dodum')));
  const fontRes = await fetch(server.url + 'api/fonts/0');
  assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
});
