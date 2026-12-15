import { createServer, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { isDocument, listDocuments, watchDocuments } from './watch.ts';
import { FONT_REPAIR_VERSION, OPEN_FONTS_DIR, fontFileMtime, readFaceBytes, readHancomSubstitution, scanFonts, type FontFaceEntry } from './fonts.ts';
import { OPEN_FONTS_SOURCE, installOpenFonts, openFontsStatus } from './open-fonts.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const NPM_RHWP_DIR = dirname(fileURLToPath(import.meta.resolve('@rhwp/core')));
const BUILT_RHWP_DIR = fileURLToPath(new URL('../rhwp/pkg/', import.meta.url));
/** scripts/build-rhwp.sh output (patched devel) when present, else the @rhwp/core npm package. */
export const DEFAULT_RHWP_DIR = existsSync(join(BUILT_RHWP_DIR, 'rhwp_bg.wasm')) ? BUILT_RHWP_DIR : NPM_RHWP_DIR;
const KEEPALIVE_MS = 15_000;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
};

// URL path -> file on disk; everything the browser may load besides documents.
const STATIC_FILES: Record<string, string> = {
  '/': join(PUBLIC_DIR, 'index.html'),
  '/app.js': join(PUBLIC_DIR, 'app.js'),
  '/fonts.js': join(PUBLIC_DIR, 'fonts.js'),
  '/viewer.js': join(PUBLIC_DIR, 'viewer.js'),
  '/copy.js': join(PUBLIC_DIR, 'copy.js'),
  '/render-worker.js': join(PUBLIC_DIR, 'render-worker.js'),
  '/style.css': join(PUBLIC_DIR, 'style.css'),
};

export interface ServerOptions {
  root: string;
  port: number;
  host: string;
  /** Font directories searched in order; the document's fonts are served from these. */
  fontDirs: string[];
  /** Directory holding rhwp.js and rhwp_bg.wasm (a wasm-pack --target web build). */
  rhwpDir?: string;
  /** Where the viewer's "Get open fonts" button installs to, and the URL it downloads from. */
  openFontsDir?: string;
  openFontsSource?: string;
}

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/** Resolves a client-given relative path inside root, or null if it escapes root or is not a document. */
function resolveDocument(root: string, relPath: string): string | null {
  const full = resolve(root, relPath);
  const rel = relative(root, full);
  if (rel.startsWith('..') || isAbsolute(rel) || !isDocument(rel)) return null;
  return full;
}

function send(res: ServerResponse, status: number, body: string | Uint8Array, type: string) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

/**
 * A request the viewer page itself made: same origin, to a local host name. Keeps other web pages
 * (and DNS-rebinding tricks) from triggering downloads.
 */
function fromViewer(req: import('node:http').IncomingMessage, host: string) {
  const origin = req.headers.origin, hostHeader = req.headers.host;
  if (!origin || !hostHeader || origin !== 'http://' + hostHeader) return false;
  const name = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return ['127.0.0.1', 'localhost', '::1', host].includes(name);
}

export async function startServer({ root, port, host, fontDirs, rhwpDir = DEFAULT_RHWP_DIR, openFontsDir = OPEN_FONTS_DIR, openFontsSource = OPEN_FONTS_SOURCE }: ServerOptions): Promise<RunningServer> {
  const staticFiles: Record<string, string> = {
    ...STATIC_FILES,
    '/rhwp/rhwp.js': join(rhwpDir, 'rhwp.js'),
    '/rhwp/rhwp_bg.wasm': join(rhwpDir, 'rhwp_bg.wasm'),
  };
  // The font folders are scanned again when the viewer loads, so fonts added to them show up without a restart.
  let fonts: FontFaceEntry[] = await scanFonts(fontDirs);
  let fontScan = Date.now();
  // open: one of the downloaded open fonts, which the viewer offers only as a fallback.
  const fontList = () => JSON.stringify(fonts.map(({ id, file, families, weight, italic }) => (
    { id, families, weight, italic, version: FONT_REPAIR_VERSION, open: file.startsWith(openFontsDir + sep) })));
  const substitution = JSON.stringify(await readHancomSubstitution());
  const clients = new Set<ServerResponse>();
  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  let installing: Promise<void> | null = null;
  const installFonts = () => {
    installing ??= installOpenFonts({
      dir: openFontsDir,
      source: openFontsSource,
      onProgress: ({ done, total }) => broadcast('open-fonts', { state: 'installing', done, total }),
    }).then(async ({ downloaded }) => {
      fonts = await scanFonts(fontDirs);
      fontScan = Date.now();
      broadcast('open-fonts', { state: 'installed', downloaded: downloaded.length, ...(await openFontsStatus(openFontsDir)) });
    }, (err) => {
      broadcast('open-fonts', { state: 'failed', message: String(err?.message ?? err) });
    }).finally(() => { installing = null; });
  };
  const stopWatching = watchDocuments(root, {
    onChange: (path) => broadcast('change', { path }),
    onList: (files) => broadcast('files', { files }),
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write('retry: 1000\n\n');
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), KEEPALIVE_MS);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }
      if (url.pathname === '/api/files') {
        return send(res, 200, JSON.stringify({ root, files: listDocuments(root) }), 'application/json');
      }
      if (url.pathname === '/api/fonts') {
        if (url.searchParams.has('rescan') && Date.now() - fontScan > 2000) {
          fonts = await scanFonts(fontDirs);
          fontScan = Date.now();
        }
        return send(res, 200, fontList(), 'application/json');
      }
      if (url.pathname === '/api/font-substitution') return send(res, 200, substitution, 'application/json');
      if (url.pathname === '/api/open-fonts') {
        return send(res, 200, JSON.stringify({ ...(await openFontsStatus(openFontsDir)), installing: installing !== null, includedInSearch: fontDirs.includes(openFontsDir) }), 'application/json');
      }
      if (url.pathname === '/api/open-fonts/install') {
        if (req.method !== 'POST') return send(res, 405, 'POST only', 'text/plain');
        if (!fromViewer(req, host)) return send(res, 403, 'only the viewer page may start an install', 'text/plain');
        installFonts();
        return send(res, 202, 'installing', 'text/plain');
      }
      const fontMatch = /^\/api\/fonts\/(\d+)$/.exec(url.pathname);
      if (fontMatch) {
        const face = fonts[Number(fontMatch[1])];
        if (!face) return send(res, 404, 'no such font', 'text/plain');
        // Ids are catalog positions and repairs change the bytes, so the browser must revalidate.
        const etag = `"${FONT_REPAIR_VERSION}-${Buffer.from(face.file).toString('base64url')}-${face.index}-${Math.round(await fontFileMtime(face))}"`;
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); return res.end(); }
        const bytes = await readFaceBytes(face); // before any header, so a failure can still answer 500
        res.writeHead(200, { 'Content-Type': face.woff2 ? 'font/woff2' : 'font/ttf', 'Cache-Control': 'no-cache', ETag: etag });
        return res.end(bytes);
      }
      if (url.pathname === '/api/file') {
        const full = resolveDocument(root, url.searchParams.get('path') ?? '');
        if (!full) return send(res, 400, 'bad path', 'text/plain');
        return send(res, 200, await readFile(full), 'application/octet-stream');
      }
      const staticFile = staticFiles[url.pathname];
      if (staticFile) return send(res, 200, await readFile(staticFile), CONTENT_TYPES[extname(staticFile)]);
      send(res, 404, 'not found', 'text/plain');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      send(res, code === 'ENOENT' ? 404 : 500, String(err), 'text/plain');
    }
  });

  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, host, ok); });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${addr.port}/`,
    close: () => new Promise<void>((ok) => {
      stopWatching();
      for (const c of clients) c.end();
      server.close(() => ok());
    }),
  };
}
