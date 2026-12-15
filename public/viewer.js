// Page view: lazily rendered SVG pages, zoom, and position keeping across reloads.
import { installCopy } from '/copy.js';

const ZOOM_MIN = 0.25, ZOOM_MAX = 5;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const PAGE_GAP = 16; // screen px between pages, independent of zoom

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

const HWPUNIT_PER_PX = 75; // 7200 HWPUNIT per inch, 96 px per inch
const MEMO_GAP = 6;
const MEMO_OFFSET = 14; // gap between the paper edge and the balloons

/** "2026-12-07T16:41:14Z" -> "2026/12/07 16:41", the digits as stored, as Hancom shows them. */
function memoDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso ?? '');
  return m ? `${m[1]}/${m[2]}/${m[3]} ${m[4]}:${m[5]}` : '';
}

/** Hancom's memo view: a box around each anchored range, a guide line, and a balloon in the right pane. */
function renderMemos(layer, memos, pageWidth) {
  const svgNs = 'http://www.w3.org/2000/svg';
  const lines = document.createElementNS(svgNs, 'svg');
  lines.classList.add('memo-lines');
  layer.replaceChildren(lines);
  const balloons = memos.map((m) => {
    const el = document.createElement('div');
    el.className = 'memo';
    el.style.borderColor = m.shape.lineColor;
    el.style.background = m.shape.fillColor;
    const head = document.createElement('div');
    head.className = 'memo-head';
    head.append(Object.assign(document.createElement('span'), { textContent: m.author ?? '' }),
      Object.assign(document.createElement('span'), { textContent: memoDate(m.date) }));
    el.append(head, Object.assign(document.createElement('div'), { className: 'memo-text', textContent: m.text ?? '' }));
    el.style.left = pageWidth + MEMO_OFFSET + 'px';
    layer.append(el);
    return el;
  });
  let bottom = 0;
  memos.forEach((m, i) => {
    const anchor = m.rects[0];
    const top = Math.max(anchor ? anchor.y - MEMO_GAP : 0, bottom + MEMO_GAP);
    balloons[i].style.top = top + 'px';
    bottom = top + balloons[i].offsetHeight;
    if (!anchor) return;
    for (const r of m.rects) {
      const box = document.createElementNS(svgNs, 'rect');
      for (const [k, v] of Object.entries({ x: r.x, y: r.y, width: r.width, height: r.height, stroke: m.shape.lineColor })) box.setAttribute(k, v);
      lines.append(box);
    }
    const last = m.rects[m.rects.length - 1];
    const y = last.y + last.height / 2;
    const guide = document.createElementNS(svgNs, 'polyline');
    guide.setAttribute('points', `${last.x + last.width},${y} ${pageWidth},${y} ${pageWidth + MEMO_OFFSET},${top + 10}`);
    guide.setAttribute('stroke', m.shape.lineColor);
    lines.append(guide);
  });
}

export class Viewer {
  /** renderPage(index) resolves the page's SVG string for the current document. */
  constructor(scroller, { renderPage, onPageChange, onZoomChange }) {
    this.scroller = scroller;
    this.container = document.createElement('div');
    this.container.className = 'pages';
    scroller.replaceChildren(this.container);
    this.renderPage = renderPage;
    this.onPageChange = onPageChange;
    this.onZoomChange = onZoomChange;
    this.pages = []; // { el, sheet, width, height, rendered: revision | -1 }
    this.memos = []; // per page index: memos anchored there
    this.memoWidth = 0; // memo pane width in px at zoom 1; 0 when the document has no memos
    this.showMemos = true;
    this.revision = 0;
    this.zoom = 1;
    this.fit = 'width'; // 'width' | 'page' | null (explicit zoom)
    this.queue = new Set();
    this.rendering = false;
    this.near = new IntersectionObserver((entries) => this.onNear(entries), { root: scroller, rootMargin: '100% 0px' });
    this.far = new IntersectionObserver((entries) => this.onFar(entries), { root: scroller, rootMargin: '400% 0px' });
    this.visible = new Set();
    scroller.addEventListener('scroll', () => this.reportPage(), { passive: true });
    new ResizeObserver(() => { if (this.fit) this.applyFit(); }).observe(scroller);
    this.installZoomGestures();
    installCopy(scroller);
  }

  /** Shows a new revision of the document. keepPosition: stay on the same spot (live reload). */
  setDocument(sizes, { keepPosition, memos = [] }) {
    const anchor = keepPosition ? this.anchorAt(this.scroller.clientHeight / 2) : null;
    this.revision++;
    this.queue.clear();
    while (this.pages.length > sizes.length) {
      const p = this.pages.pop();
      this.near.unobserve(p.el); this.far.unobserve(p.el); p.el.remove();
    }
    sizes.forEach((size, i) => {
      let p = this.pages[i];
      if (!p) {
        const el = document.createElement('div');
        el.className = 'page';
        el.dataset.page = String(i);
        const sheet = document.createElement('div');
        sheet.className = 'sheet';
        el.append(sheet);
        this.container.append(el);
        p = this.pages[i] = { el, sheet, rendered: -1 };
        this.near.observe(el); this.far.observe(el);
      }
      p.width = size.width; p.height = size.height;
      // Old content stays visible until the new SVG for this page arrives, so a reload does not flash.
      p.el.style.setProperty('--w', String(size.width));
      p.el.style.setProperty('--h', String(size.height));
    });
    this.memos = sizes.map(() => []);
    for (const m of memos) {
      const page = m.rects[0]?.pageIndex ?? (m.parentId !== null ? memos.find((p) => p.id === m.parentId)?.rects[0]?.pageIndex : undefined);
      if (page !== undefined && this.memos[page]) this.memos[page].push(m);
    }
    for (const list of this.memos) list.sort((a, b) => (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));
    this.memoWidth = memos.length ? Math.max(...memos.map((m) => m.shape.width)) / HWPUNIT_PER_PX : 0;
    this.applyMemoPane();
    if (this.fit) this.applyFit(false); else this.applyZoom(this.zoom);
    if (anchor) this.restoreAnchor(anchor, this.scroller.clientHeight / 2);
    else this.scroller.scrollTop = 0;
    for (const i of this.visible) this.queue.add(i);
    this.pump();
    this.reportPage();
  }

  clear() {
    this.setDocument([], { keepPosition: false });
  }

  onNear(entries) {
    for (const e of entries) {
      const i = Number(e.target.dataset.page);
      if (e.isIntersecting) { this.visible.add(i); this.queue.add(i); } else this.visible.delete(i);
    }
    this.pump();
  }

  onFar(entries) {
    for (const e of entries) {
      if (e.isIntersecting) continue;
      const p = this.pages[Number(e.target.dataset.page)];
      if (p && p.rendered !== -1) { p.sheet.replaceChildren(); p.layer?.remove(); p.layer = null; p.rendered = -1; } // keep the DOM small
    }
  }

  /** Renders queued pages one at a time, nearest to the viewport center first. */
  async pump() {
    if (this.rendering) return;
    this.rendering = true;
    try {
      while (this.queue.size) {
        const center = this.scroller.scrollTop + this.scroller.clientHeight / 2;
        let best = -1, bestDist = Infinity;
        for (const i of this.queue) {
          const p = this.pages[i];
          if (!p || p.rendered === this.revision || !this.visible.has(i)) { this.queue.delete(i); continue; }
          const d = Math.abs(p.el.offsetTop + p.el.offsetHeight / 2 - center);
          if (d < bestDist) { best = i; bestDist = d; }
        }
        if (best < 0) break;
        this.queue.delete(best);
        const revision = this.revision;
        const svg = await this.renderPage(best).catch(() => null);
        if (svg === null || revision !== this.revision) continue;
        const p = this.pages[best];
        p.sheet.innerHTML = scopeSvgIds(svg, `p${best}-`);
        unstretchGlyphs(p.sheet);
        this.renderMemoLayer(best);
        p.rendered = revision;
        p.el.dataset.rendered = String(revision);
        await new Promise(requestAnimationFrame); // let the frame paint between pages
      }
    } finally {
      this.rendering = false;
    }
  }

  // --- memos ---

  /** Reserves room beside every page for the memo balloons while memos are shown. */
  applyMemoPane() {
    const width = this.showMemos ? this.memoWidth : 0;
    this.container.style.setProperty('--mw', String(width));
    for (const [i, p] of this.pages.entries()) if (p.rendered !== -1) this.renderMemoLayer(i);
  }

  renderMemoLayer(i) {
    const p = this.pages[i];
    p.layer?.remove();
    p.layer = null;
    if (!this.showMemos || !this.memoWidth) return;
    p.layer = document.createElement('div');
    p.layer.className = 'memo-layer';
    p.el.append(p.layer);
    renderMemos(p.layer, this.memos[i] ?? [], p.width);
  }

  setShowMemos(show) {
    const anchor = this.anchorAt(this.scroller.clientHeight / 2);
    this.showMemos = show;
    this.applyMemoPane();
    if (this.fit) this.applyFit(false);
    if (anchor) this.restoreAnchor(anchor, this.scroller.clientHeight / 2);
  }

  // --- position ---

  /** The document point at viewport offset y: page index plus fractions within that page. */
  anchorAt(y, x = this.scroller.clientWidth / 2) {
    const top = this.scroller.scrollTop + y, left = this.scroller.scrollLeft + x;
    for (const [i, p] of this.pages.entries()) {
      const el = p.el;
      if (top < el.offsetTop + el.offsetHeight + PAGE_GAP || i === this.pages.length - 1) {
        return { page: i, fy: (top - el.offsetTop) / el.offsetHeight, fx: (left - el.offsetLeft) / el.offsetWidth };
      }
    }
    return null;
  }

  restoreAnchor(anchor, y, x = this.scroller.clientWidth / 2) {
    const p = this.pages[Math.min(anchor.page, this.pages.length - 1)];
    if (!p) return;
    this.scroller.scrollTop = p.el.offsetTop + anchor.fy * p.el.offsetHeight - y;
    this.scroller.scrollLeft = p.el.offsetLeft + anchor.fx * p.el.offsetWidth - x;
  }

  currentPage() {
    return this.anchorAt(this.scroller.clientHeight / 3)?.page ?? 0;
  }

  goToPage(i) {
    const p = this.pages[Math.max(0, Math.min(i, this.pages.length - 1))];
    if (p) this.scroller.scrollTo({ top: p.el.offsetTop - PAGE_GAP, behavior: 'smooth' });
  }

  reportPage() {
    if (this.reportPending) return;
    this.reportPending = true;
    requestAnimationFrame(() => { this.reportPending = false; this.onPageChange?.(this.currentPage(), this.pages.length); });
  }

  // --- zoom ---

  applyZoom(zoom) {
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    this.container.style.setProperty('--zoom', String(this.zoom));
    this.onZoomChange?.(this.zoom, this.fit);
  }

  applyFit(keep = true) {
    if (!this.pages.length) return;
    const anchor = keep ? this.anchorAt(0) : null;
    const maxW = Math.max(...this.pages.map((p) => p.width)) + (this.showMemos ? this.memoWidth : 0);
    const maxH = Math.max(...this.pages.map((p) => p.height));
    const availW = this.scroller.clientWidth - 2 * PAGE_GAP;
    const availH = this.scroller.clientHeight - 2 * PAGE_GAP;
    this.applyZoom(this.fit === 'page' ? Math.min(availW / maxW, availH / maxH) : availW / maxW);
    if (anchor) this.restoreAnchor(anchor, 0);
  }

  /** Zooms keeping the document point under (x, y) (viewport coordinates) fixed. */
  zoomTo(zoom, x = this.scroller.clientWidth / 2, y = this.scroller.clientHeight / 2) {
    const anchor = this.anchorAt(y, x);
    this.fit = null;
    this.applyZoom(zoom);
    if (anchor) this.restoreAnchor(anchor, y, x);
  }

  setFit(fit) {
    this.fit = fit;
    this.applyFit();
  }

  zoomStep(direction) {
    const next = direction > 0 ? ZOOM_STEPS.find((z) => z > this.zoom + 1e-3) : [...ZOOM_STEPS].reverse().find((z) => z < this.zoom - 1e-3);
    if (next) this.zoomTo(next);
  }

  installZoomGestures() {
    // Trackpad pinch and Ctrl/Cmd + wheel both arrive as wheel events with ctrlKey/metaKey.
    this.scroller.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = this.scroller.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      this.zoomTo(this.zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); this.zoomStep(1); }
      else if (e.key === '-') { e.preventDefault(); this.zoomStep(-1); }
      else if (e.key === '0') { e.preventDefault(); this.zoomTo(1); }
    });
  }
}
