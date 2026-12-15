import { Viewer } from '/viewer.js';
import { loadFonts, registerOpenFallbacks, resetFontCatalog } from '/fonts.js';

const $ = (id) => document.getElementById(id);
let files = [];
let seq = 0; // one per load; the worker's answers for older loads are dropped
let revision = 0; // successful loads; tests wait on body[data-revision]

// --- rhwp in a worker ---
const worker = new Worker('/render-worker.js', { type: 'module' });
const pending = new Map();
worker.onmessage = ({ data }) => {
  const key = data.type === 'opened' || (data.type === 'error' && data.page === undefined) ? `open:${data.seq}` : `page:${data.seq}:${data.page}`;
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  if (data.type === 'error' || data.type === 'stale') p.reject(new Error(data.message ?? 'stale'));
  else p.resolve(data);
};
function call(key, message, transfer = []) {
  return new Promise((resolve, reject) => { pending.set(key, { resolve, reject }); worker.postMessage(message, transfer); });
}

const viewer = new Viewer($('scroller'), {
  renderPage: (page) => call(`page:${seq}:${page}`, { type: 'render', seq, page }).then((r) => r.svg),
  onPageChange: (page, count) => {
    if (document.activeElement !== $('page-input')) $('page-input').value = count ? String(page + 1) : '';
    $('page-count').textContent = String(count);
  },
  onZoomChange: (zoom, fit) => {
    const select = $('zoom-select');
    const exact = [...select.options].find((o) => Number(o.value) === Math.round(zoom * 100) / 100);
    if (fit) select.value = 'fit-' + fit;
    else if (exact) select.value = exact.value;
    else { select.options.namedItem?.('custom'); const c = select.querySelector('[value="custom"]'); c.textContent = Math.round(zoom * 100) + '%'; select.value = 'custom'; }
  },
});
window.viewer = viewer; // for tests and the comparison tool

$('zoom-in').onclick = () => viewer.zoomStep(1);
$('zoom-out').onclick = () => viewer.zoomStep(-1);
$('zoom-select').onchange = (e) => {
  const v = e.target.value;
  if (v.startsWith('fit-')) viewer.setFit(v.slice(4)); else if (v !== 'custom') viewer.zoomTo(Number(v));
};
$('memos-toggle').onclick = (e) => {
  const show = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', String(show));
  viewer.setShowMemos(show);
};
$('page-input').onchange = (e) => { viewer.goToPage(Number(e.target.value) - 1); e.target.blur(); };

// --- files ---
const currentPath = () => decodeURIComponent(location.hash.replace(/^#\/?/, ''));
const DROPPED = 'dropped/';
/** Files dropped onto the window, by id: { name, file, handle?, lastModified }. A handle lets us re-read the file when it changes. */
const dropped = new Map();
let dropCount = 0;

function setStatus(text, kind = '', title = '') {
  $('status').textContent = text;
  $('status').className = kind;
  $('status').title = title;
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

function renderDroppedList() {
  const open = currentPath();
  $('dropped-section').hidden = dropped.size === 0;
  $('dropped').replaceChildren(...[...dropped].map(([id, d]) => {
    const a = document.createElement('a');
    a.href = '#/' + DROPPED + id;
    a.textContent = d.name;
    a.title = d.handle ? d.name + ' (reloads when the file changes)' : d.name + ' (snapshot: this browser cannot watch dropped files)';
    if (DROPPED + id === open) a.className = 'open';
    const remove = Object.assign(document.createElement('button'), { className: 'remove', textContent: '×', title: 'Remove from list' });
    remove.onclick = (e) => {
      e.preventDefault();
      dropped.delete(id);
      if (currentPath() === DROPPED + id) location.hash = files.length ? '#/' + encodeURI(files[0]) : '';
      renderDroppedList();
    };
    const li = document.createElement('li');
    li.append(a, remove);
    return li;
  }));
}

async function readSource(path) {
  if (!path.startsWith(DROPPED)) return { path };
  const d = dropped.get(path.slice(DROPPED.length));
  if (!d) throw new Error('dropped file is no longer in the list');
  const file = d.handle ? await d.handle.getFile() : d.file;
  d.lastModified = file.lastModified;
  return { bytes: await file.arrayBuffer() };
}

async function refreshFiles() {
  const res = await (await fetch('/api/files')).json();
  $('root').textContent = res.root;
  $('root').title = res.root;
  files = res.files;
  renderFileList();
}

/** Opens path; on failure (e.g. a save caught mid-write) the previous pages stay on screen. */
async function load(path, { keepPosition }) {
  const mySeq = ++seq;
  $('current').textContent = path.startsWith(DROPPED) ? dropped.get(path.slice(DROPPED.length))?.name ?? path : path || 'no file open';
  if (!path) { viewer.clear(); return; }
  setStatus('loading…');
  let opened;
  try {
    const source = await readSource(path);
    opened = await call(`open:${mySeq}`, { type: 'open', seq: mySeq, ...source }, source.bytes ? [source.bytes] : []);
    await loadFonts(opened.fontNames, opened.unavailableFonts); // the same faces for display that the worker measured with
    await registerOpenFallbacks();
  } catch (err) {
    if (mySeq === seq) setStatus('failed: ' + err.message, 'bad');
    return;
  }
  if (mySeq !== seq) return;
  viewer.setDocument(opened.pages, { keepPosition, memos: opened.memos });
  $('memos-toggle').hidden = opened.memos.length === 0;
  revision++;
  document.body.dataset.revision = String(revision);
  const installNote = openFontsNote;
  openFontsNote = '';
  const twins = opened.unavailableFonts.filter((f) => f.twinUsed);
  const substituted = opened.unavailableFonts.filter((f) => f.substitute && !f.twinUsed);
  const missing = opened.unavailableFonts.filter((f) => !f.substitute);
  const notes = [
    installNote,
    substituted.length && `${substituted.length} fonts substituted`,
    missing.length && `${missing.length} fonts missing`,
  ].filter(Boolean);
  setStatus(
    `${opened.pages.length} pages · updated ${new Date().toLocaleTimeString()}${notes.map((n) => ' · ' + n).join('')}`,
    missing.length ? '' : 'ok',
    [
      twins.length && 'Hancom .HFT fonts drawn with their official TrueType twin:\n' + twins.map((f) => `  ${f.source} → ${f.twin}`).join('\n'),
      substituted.length && "Drawn with Hancom's own substitute (the original is a Hancom .HFT font or not installed):\n"
        + substituted.map((f) => `  ${f.source} → ${f.substitute}${f.twin ? `   (exact: add ${f.twin} to a --fonts folder)` : ''}`).join('\n'),
      missing.length && 'No font or substitute found: ' + missing.map((f) => f.source).join(', ')
        + (openFontsButton.hidden ? "\nThese are drawn with rhwp's fallback fonts (the open fonts included where it lists them)." : '\n"Get open fonts" downloads freely licensed fallbacks for them.'),
      substituted.some((f) => f.twin) && 'Official twins ship with Hancom Office and Korean Microsoft Office for Windows (C:\\Windows\\Fonts); fonts added to a --fonts folder are picked up on reload.',
    ].filter(Boolean).join('\n'));
}

window.addEventListener('hashchange', () => { renderFileList(); renderDroppedList(); load(currentPath(), { keepPosition: false }); });

// --- drag and drop ---
const isDocName = (name) => /\.(hwp|hwpx)$/i.test(name);
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dropping'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  // Handles must be requested during the event, before any await.
  const items = [...e.dataTransfer.items].filter((item) => item.kind === 'file').map((item) => ({
    file: item.getAsFile(),
    handle: item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null),
  }));
  let last = null;
  for (const { file, handle } of items) {
    if (!file || !isDocName(file.name)) continue;
    const h = await handle;
    const id = String(++dropCount);
    dropped.set(id, { name: file.name, file, handle: h?.kind === 'file' ? h : null, lastModified: file.lastModified });
    last = id;
  }
  if (!last) { setStatus('drop a .hwp or .hwpx file', 'bad'); return; }
  renderDroppedList();
  location.hash = '#/' + DROPPED + last;
});

// Dropped files with a handle reload when their modification time changes.
setInterval(async () => {
  const path = currentPath();
  if (!path.startsWith(DROPPED)) return;
  const d = dropped.get(path.slice(DROPPED.length));
  if (!d?.handle) return;
  try {
    const file = await d.handle.getFile();
    if (file.lastModified !== d.lastModified) load(path, { keepPosition: true });
  } catch {
    setStatus('dropped file is no longer readable', 'bad');
  }
}, 1000);

const events = new EventSource('/api/events');
events.addEventListener('change', (e) => {
  if (JSON.parse(e.data).path === currentPath()) load(currentPath(), { keepPosition: true });
});
events.addEventListener('files', (e) => {
  files = JSON.parse(e.data).files;
  renderFileList();
  if (currentPath() && !files.includes(currentPath())) setStatus('file removed from disk', 'bad');
});
// After a dropped connection (e.g. server restart) changes may have been missed.
let connectedOnce = false;
events.addEventListener('open', () => {
  if (connectedOnce) { refreshFiles(); load(currentPath(), { keepPosition: true }); }
  connectedOnce = true;
});
events.addEventListener('error', () => setStatus('disconnected, retrying…', 'bad'));

// --- openly licensed fallback fonts (rhwp's set), installed on request ---
const openFontsButton = $('open-fonts');
let openFontsNote = '';
async function refreshOpenFonts() {
  const s = await (await fetch('/api/open-fonts')).json();
  openFontsButton.hidden = !s.includedInSearch || (s.total !== null && s.installed >= s.total);
  openFontsButton.disabled = s.installing;
  openFontsButton.title = `Download rhwp's openly licensed Korean fonts (Nanum, Noto KR, Pretendard, Gowun, …; about 27 MB, OFL) to ${s.dir}.\n`
    + 'They are used only where a document font has no installed match.';
}
openFontsButton.onclick = async () => {
  openFontsButton.disabled = true;
  const res = await fetch('/api/open-fonts/install', { method: 'POST' });
  if (!res.ok) { openFontsButton.disabled = false; setStatus('font install refused: ' + await res.text(), 'bad'); }
};
events.addEventListener('open-fonts', async (e) => {
  const s = JSON.parse(e.data);
  if (s.state === 'installing') {
    openFontsButton.disabled = true;
    setStatus(`downloading open fonts ${s.done}/${s.total}…`);
  } else if (s.state === 'failed') {
    openFontsButton.disabled = false;
    setStatus('font download failed: ' + s.message, 'bad');
  } else if (s.state === 'installed') {
    openFontsNote = `${s.installed} open fonts installed`;
    await refreshOpenFonts();
    worker.postMessage({ type: 'reset-fonts' });
    resetFontCatalog();
    load(currentPath(), { keepPosition: true });
  }
});

// Font folders may have changed since the server started; rescan before the first document asks for fonts.
await fetch('/api/fonts?rescan');
refreshOpenFonts();
await refreshFiles();
if (!currentPath() && files.length) location.hash = '#/' + encodeURI(files[0]);
else load(currentPath(), { keepPosition: false });
