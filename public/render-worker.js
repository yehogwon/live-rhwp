// Runs rhwp off the main thread: parse, font setup, layout and SVG rendering.
import init, { HwpDocument } from '/rhwp/rhwp.js';
import { applyFontEnvironment, failed, loadFonts, requestedNames, resetFontCatalog, unavailableSourceFonts } from '/fonts.js';

const ctx = new OffscreenCanvas(1, 1).getContext('2d');
// rhwp measures text it has no built-in metrics for with the browser's fonts.
self.measureTextWidth = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
const ready = init({ module_or_path: '/rhwp/rhwp_bg.wasm' });

let doc = null;
let docSeq = -1;

/** Memos with the per-line rectangles of the text they are attached to (page px). */
function memosOf(doc) {
  const shapes = new Map();
  const shapeOf = (section) => {
    if (!shapes.has(section)) shapes.set(section, JSON.parse(doc.getMemoShape(section)));
    return shapes.get(section);
  };
  const memos = [];
  for (const m of JSON.parse(doc.getMemoList())) {
    let rects = [];
    try {
      if (m.place === 'body') {
        rects = JSON.parse(doc.getSelectionRects(m.sectionIndex, m.paraIndex, m.startCharIdx, m.paraIndex, m.endCharIdx));
      } else if (m.place === 'tableCell' && m.path?.length) {
        const path = m.path.map((p) => ({ controlIndex: p.controlIndex, cellIndex: p.cellIndex, cellParaIndex: p.paraIndex }));
        const cellPara = m.path[m.path.length - 1].paraIndex;
        rects = JSON.parse(doc.getSelectionRectsInCellByPath(m.sectionIndex, m.paraIndex, JSON.stringify(path), cellPara, m.startCharIdx, cellPara, m.endCharIdx));
      }
    } catch {
      // range rhwp cannot locate; the memo is shown without its anchor box
    }
    memos.push({ id: m.id, parentId: m.parentId, author: m.author, date: m.date, text: m.text, rects, shape: shapeOf(m.sectionIndex) });
  }
  return memos;
}

/** source: { path } of a file in the served directory, or { bytes } of a dropped file. */
async function open(seq, source) {
  await ready;
  let bytes;
  if (source.bytes) bytes = new Uint8Array(source.bytes);
  else {
    const res = await fetch('/api/file?path=' + encodeURIComponent(source.path));
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  }
  let next = new HwpDocument(bytes);
  const { names } = requestedNames(next);
  const unavailable = await unavailableSourceFonts(next);
  // Layout measured before the real fonts were loaded; open again so it measures with them.
  if (await loadFonts(names, unavailable)) { next.free(); next = new HwpDocument(bytes); }
  const programs = await applyFontEnvironment(next);
  doc?.free();
  doc = next;
  docSeq = seq;
  const pages = Array.from({ length: doc.pageCount() }, (_, i) => {
    const info = JSON.parse(doc.getPageInfo(i));
    return { width: info.width, height: info.height };
  });
  return { pages, memos: memosOf(doc), programs, fontNames: names, unavailableFonts: unavailable, fontFailures: [...failed] };
}

self.onmessage = async ({ data }) => {
  const { type, seq } = data;
  try {
    if (type === 'reset-fonts') return resetFontCatalog();
    if (type === 'open') postMessage({ type: 'opened', seq, ...(await open(seq, data.bytes ? { bytes: data.bytes } : { path: data.path })) });
    else if (type === 'render') {
      if (seq !== docSeq) return postMessage({ type: 'stale', seq, page: data.page });
      postMessage({ type: 'page', seq, page: data.page, svg: doc.renderPageSvg(data.page) });
    }
  } catch (err) {
    postMessage({ type: 'error', seq, page: data.page, message: String(err?.message ?? err) });
  }
};
