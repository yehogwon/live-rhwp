import init, { HwpDocument } from '/rhwp/rhwp.js';

const ctx = document.createElement('canvas').getContext('2d');
// rhwp lays out text with the browser's font metrics.
globalThis.measureTextWidth = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
await init({ module_or_path: '/rhwp/rhwp_bg.wasm' });

const $ = (id) => document.getElementById(id);
const pagesEl = $('pages');
let files = [];
let doc = null;
let loadSeq = 0; // a newer load makes an older in-flight one stale
let revision = 0; // successful renders; tests wait on body[data-revision]

/** Page SVGs reuse ids (clip paths); inlined together, url(#id) would hit another page's element. */
function scopeSvgIds(svg, prefix) {
  return svg
    .replace(/\bid="([^"]+)"/g, `id="${prefix}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${prefix}$1)`)
    .replace(/href="#([^"]+)"/g, `href="#${prefix}$1"`);
}

/**
 * rhwp sizes each glyph to the document font's advance (textLength + spacingAndGlyphs). When that
 * font is missing, a narrower fallback glyph gets stretched and looks bold; so only squeeze, never
 * stretch: a glyph that fits drops the forced width and is centered in its slot.
 */
function unstretchGlyphs(root) {
  const texts = [...root.querySelectorAll('text[lengthAdjust="spacingAndGlyphs"][textLength]')];
  const wanted = texts.map((t) => {
    const want = t.getAttribute('textLength');
    t.removeAttribute('textLength');
    return want;
  });
  const natural = texts.map((t) => t.getComputedTextLength()); // one layout for all reads
  texts.forEach((t, i) => {
    const slack = Number(wanted[i]) - natural[i];
    const x = t.getAttribute('x');
    if (slack < 0) t.setAttribute('textLength', wanted[i]);
    else if (x !== null && !/[\s,]/.test(x.trim())) t.setAttribute('x', String(Number(x) + slack / 2));
  });
}

const currentPath = () => decodeURIComponent(location.hash.replace(/^#\/?/, ''));

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

function renderFileList() {
  const open = currentPath();
  $('files').replaceChildren(...(files.length ? files.map((f) => {
    const a = document.createElement('a');
    a.href = '#/' + encodeURI(f);
    a.textContent = f;
    a.title = f;
    if (f === open) a.className = 'open';
    const li = document.createElement('li');
    li.append(a);
    return li;
  }) : [Object.assign(document.createElement('li'), { className: 'empty', textContent: 'no .hwp / .hwpx files' })]));
}

async function refreshFiles() {
  const res = await (await fetch('/api/files')).json();
  $('root').textContent = res.root;
  $('root').title = res.root;
  files = res.files;
  renderFileList();
}

/** Loads path and swaps in its pages; on failure the previous render stays on screen. */
async function load(path, { keepScroll }) {
  const seq = ++loadSeq;
  $('current').textContent = path || 'no file open';
  if (!path) { pagesEl.replaceChildren(); return; }
  setStatus('loading…');
  let next;
  try {
    const res = await fetch('/api/file?path=' + encodeURIComponent(path));
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (seq !== loadSeq) return;
    next = new HwpDocument(bytes);
  } catch (err) {
    // A save caught mid-write fails to parse; the watcher's next event retries.
    if (seq === loadSeq) setStatus('failed: ' + (err?.message ?? err), 'bad');
    return;
  }
  const pages = [];
  for (let i = 0; i < next.pageCount(); i++) {
    const div = document.createElement('div');
    div.className = 'page';
    div.dataset.page = String(i);
    div.innerHTML = scopeSvgIds(next.renderPageSvg(i), `p${i}-`);
    pages.push(div);
  }
  const scrollTop = pagesEl.scrollTop;
  const scrollLeft = pagesEl.scrollLeft;
  pagesEl.replaceChildren(...pages);
  unstretchGlyphs(pagesEl);
  if (keepScroll) { pagesEl.scrollTop = scrollTop; pagesEl.scrollLeft = scrollLeft; }
  else pagesEl.scrollTop = 0;
  doc?.free();
  doc = next;
  revision++;
  document.body.dataset.revision = String(revision);
  setStatus(`${pages.length} pages · updated ${new Date().toLocaleTimeString()}`, 'ok');
}

window.addEventListener('hashchange', () => { renderFileList(); load(currentPath(), { keepScroll: false }); });

const events = new EventSource('/api/events');
events.addEventListener('change', (e) => {
  if (JSON.parse(e.data).path === currentPath()) load(currentPath(), { keepScroll: true });
});
events.addEventListener('files', (e) => {
  files = JSON.parse(e.data).files;
  renderFileList();
  if (currentPath() && !files.includes(currentPath())) setStatus('file removed from disk', 'bad');
});
// After a dropped connection (e.g. server restart) changes may have been missed.
let connectedOnce = false;
events.addEventListener('open', () => {
  if (connectedOnce) { refreshFiles(); load(currentPath(), { keepScroll: true }); }
  connectedOnce = true;
});
events.addEventListener('error', () => setStatus('disconnected, retrying…', 'bad'));

await refreshFiles();
if (!currentPath() && files.length) location.hash = '#/' + encodeURI(files[0]);
else load(currentPath(), { keepScroll: false });
