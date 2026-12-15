// Runs rhwp off the main thread: parse, font setup, layout and SVG rendering.
import init, { HwpDocument } from '/rhwp/rhwp.js';
import { applyFontEnvironment, failed, loadFonts, missingSourceFonts, requestedNames } from '/fonts.js';

const ctx = new OffscreenCanvas(1, 1).getContext('2d');
// rhwp measures text it has no built-in metrics for with the browser's fonts.
self.measureTextWidth = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
const ready = init({ module_or_path: '/rhwp/rhwp_bg.wasm' });

let doc = null;
let docSeq = -1;

async function open(seq, path) {
  await ready;
  const res = await fetch('/api/file?path=' + encodeURIComponent(path));
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let next = new HwpDocument(bytes);
  const { names } = requestedNames(next);
  // Layout measured before the real fonts were loaded; open again so it measures with them.
  if (await loadFonts(names)) { next.free(); next = new HwpDocument(bytes); }
  const programs = await applyFontEnvironment(next);
  const missing = await missingSourceFonts(next);
  doc?.free();
  doc = next;
  docSeq = seq;
  const pages = Array.from({ length: doc.pageCount() }, (_, i) => {
    const info = JSON.parse(doc.getPageInfo(i));
    return { width: info.width, height: info.height };
  });
  return { pages, programs, fontNames: names, missingFonts: missing, fontFailures: [...failed] };
}

self.onmessage = async ({ data }) => {
  const { type, seq } = data;
  try {
    if (type === 'open') postMessage({ type: 'opened', seq, ...(await open(seq, data.path)) });
    else if (type === 'render') {
      if (seq !== docSeq) return postMessage({ type: 'stale', seq, page: data.page });
      postMessage({ type: 'page', seq, page: data.page, svg: doc.renderPageSvg(data.page) });
    }
  } catch (err) {
    postMessage({ type: 'error', seq, page: data.page, message: String(err?.message ?? err) });
  }
};
