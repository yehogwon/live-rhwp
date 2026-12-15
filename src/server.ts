import { createServer, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { isDocument, listDocuments, watchDocuments } from './watch.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const RHWP_DIR = dirname(fileURLToPath(import.meta.resolve('@rhwp/core')));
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
  '/style.css': join(PUBLIC_DIR, 'style.css'),
  '/rhwp/rhwp.js': join(RHWP_DIR, 'rhwp.js'),
  '/rhwp/rhwp_bg.wasm': join(RHWP_DIR, 'rhwp_bg.wasm'),
};

export interface ServerOptions {
  root: string;
  port: number;
  host: string;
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

export async function startServer({ root, port, host }: ServerOptions): Promise<RunningServer> {
  const clients = new Set<ServerResponse>();
  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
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
      if (url.pathname === '/api/file') {
        const full = resolveDocument(root, url.searchParams.get('path') ?? '');
        if (!full) return send(res, 400, 'bad path', 'text/plain');
        return send(res, 200, await readFile(full), 'application/octet-stream');
      }
      const staticFile = STATIC_FILES[url.pathname];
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
