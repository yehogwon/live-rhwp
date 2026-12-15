#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_RHWP_DIR, startServer } from './server.ts';
import { OPEN_FONTS_DIR, defaultFontDirs } from './fonts.ts';
import { OPEN_FONTS_SOURCE, installOpenFonts } from './open-fonts.ts';

const USAGE = `usage: live-rhwp [dir] [--port 7800] [--host 127.0.0.1] [--fonts <dir>]... [--rhwp <wasm-pack pkg dir>]
       live-rhwp --install-fonts    download rhwp's openly licensed fallback fonts to ${OPEN_FONTS_DIR}`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', default: '7800' },
    host: { type: 'string', default: '127.0.0.1' },
    fonts: { type: 'string', multiple: true, default: [] },
    rhwp: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    'install-fonts': { type: 'boolean' },
  },
});
if (values.help) { console.log(USAGE); process.exit(0); }
if (values['install-fonts']) {
  console.log(`live-rhwp: downloading from ${OPEN_FONTS_SOURCE}`);
  const { downloaded, kept } = await installOpenFonts({
    onProgress: ({ done, total, file }) => { if (file) process.stdout.write(`  [${done + 1}/${total}] ${file}\n`); },
  });
  console.log(`live-rhwp: ${downloaded.length} fonts downloaded, ${kept.length} already up to date, in ${OPEN_FONTS_DIR}`);
  process.exit(0);
}
if (positionals.length > 1) { console.error(USAGE); process.exit(2); }

const root = resolve(positionals[0] ?? '.');
if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`live-rhwp: not a directory: ${root}`);
  process.exit(2);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`live-rhwp: bad port: ${values.port}`);
  process.exit(2);
}

const extraFontDirs = values.fonts.map((d) => resolve(d));
for (const d of extraFontDirs) {
  if (!statSync(d, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`live-rhwp: not a font directory: ${d}`);
    process.exit(2);
  }
}
const rhwpDir = values.rhwp ? resolve(values.rhwp) : DEFAULT_RHWP_DIR;
if (!['rhwp.js', 'rhwp_bg.wasm'].every((f) => existsSync(join(rhwpDir, f)))) {
  console.error(`live-rhwp: no rhwp.js / rhwp_bg.wasm in ${rhwpDir}`);
  process.exit(2);
}
const server = await startServer({ root, port, host: values.host, fontDirs: defaultFontDirs(extraFontDirs), rhwpDir });
console.log(`live-rhwp: watching ${root}`);
console.log(`live-rhwp: rhwp from ${rhwpDir}`);
console.log(`live-rhwp: open ${server.url}`);
