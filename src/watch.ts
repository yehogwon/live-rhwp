import { watch, readdirSync, statSync } from 'node:fs';
import { join, relative, sep, extname } from 'node:path';

export const DOC_EXTENSIONS = new Set(['.hwp', '.hwpx']);
const DEBOUNCE_MS = 200;

// Hidden entries, node_modules and Office lock files ("~$doc.hwp") are never documents.
function isSkipped(name: string): boolean {
  return name.startsWith('.') || name.startsWith('~$') || name === 'node_modules';
}

export function isDocument(relPath: string): boolean {
  const parts = relPath.split(sep);
  return DOC_EXTENSIONS.has(extname(relPath).toLowerCase()) && !parts.some(isSkipped);
}

/** Document paths under root, relative and with "/" separators, sorted. */
export function listDocuments(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (isSkipped(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isDocument(entry.name)) out.push(relative(root, full).split(sep).join('/'));
    }
  };
  walk(root);
  return out.sort((a, b) => a.localeCompare(b));
}

export interface WatchHandlers {
  onChange(path: string): void;
  onList(files: string[]): void;
}

/** Watches root recursively; editors save in several writes, so events are debounced per path. */
export function watchDocuments(root: string, handlers: WatchHandlers): () => void {
  let files = listDocuments(root);
  const timers = new Map<string, NodeJS.Timeout>();

  const settle = (relPath: string) => {
    timers.delete(relPath);
    const next = listDocuments(root);
    if (next.join('\n') !== files.join('\n')) {
      files = next;
      handlers.onList(files);
    }
    let exists = false;
    try { exists = statSync(join(root, relPath)).isFile(); } catch {}
    if (exists) handlers.onChange(relPath.split(sep).join('/'));
  };

  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    if (!filename || !isDocument(filename)) return;
    clearTimeout(timers.get(filename));
    timers.set(filename, setTimeout(settle, DEBOUNCE_MS, filename));
  });

  return () => {
    watcher.close();
    for (const t of timers.values()) clearTimeout(t);
  };
}
