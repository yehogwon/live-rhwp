// rhwp's SVG draws each character as its own <text>; the browser would copy them one per line.
// Rebuild the selected text from glyph positions instead.

function glyphBox(t) {
  const x = Number(t.getAttribute('x')), y = Number(t.getAttribute('y'));
  const size = Number(t.getAttribute('font-size')) || 12;
  const width = Number(t.getAttribute('textLength')) || t.getComputedTextLength();
  return { x, y, size, right: x + width };
}

/** Text of the <text> glyphs that sel covers, in document order, with spaces and line breaks from their geometry. */
export function selectedPageText(sel, root) {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const glyphs = [...root.querySelectorAll('.sheet text')].filter((t) => range.intersectsNode(t) && t.textContent);
  if (!glyphs.length) return null;
  let out = '', prev = null, prevSheet = null;
  for (const t of glyphs) {
    const box = glyphBox(t);
    const sheet = t.closest('.sheet');
    if (prev) {
      const newLine = sheet !== prevSheet || Math.abs(box.y - prev.y) > prev.size * 0.5 || box.x < prev.x - 0.5;
      if (newLine) out += '\n';
      else if (box.x - prev.right > Math.min(box.size, prev.size) * 0.3) out += ' ';
    }
    let text = t.textContent;
    // The first and last glyph can be partly selected when they hold several characters.
    if (t.contains(range.startContainer) && range.startContainer.nodeType === Node.TEXT_NODE) text = text.slice(range.startOffset);
    if (t.contains(range.endContainer) && range.endContainer.nodeType === Node.TEXT_NODE) {
      text = (t.contains(range.startContainer) ? t.textContent.slice(range.startOffset, range.endOffset) : t.textContent.slice(0, range.endOffset));
    }
    out += text;
    prev = box; prevSheet = sheet;
  }
  return out;
}

export function installCopy(root) {
  root.addEventListener('copy', (e) => {
    const text = selectedPageText(document.getSelection(), root);
    if (text === null) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  });
}
