// Supplies the document's real font files to the browser and to rhwp's layout, as rhwp Studio does for host fonts.

let catalog = null; // name (lowercased) -> faces, in the server's search order
let substitution = null; // Hancom's own table: { subst: {name: [{name, kind}]}, defaults: [names] }
const faceBytes = new Map(); // face id -> Promise<ArrayBuffer>
const registered = new Set(); // "name|faceId" already added to document.fonts
/** Faces the browser refused to load; the document falls back to other fonts for them. */
export const failed = [];

/** Forgets the catalog after the server rescanned its font folders: face ids are catalog positions. */
export function resetFontCatalog() {
  catalog = null;
  faceBytes.clear();
  registered.clear();
}

async function loadCatalog() {
  if (catalog) return catalog;
  const faces = await (await fetch('/api/fonts')).json();
  catalog = new Map();
  for (const face of faces) {
    for (const name of face.families) {
      const key = name.toLowerCase();
      if (!catalog.has(key)) catalog.set(key, []);
      const list = catalog.get(key);
      // The same font often ships in several apps; keep the first copy of each style.
      if (!list.some((f) => f.weight === face.weight && f.italic === face.italic)) list.push(face);
    }
  }
  return catalog;
}

async function loadSubstitution() {
  substitution ??= await (await fetch('/api/font-substitution')).json();
  return substitution;
}

/**
 * The installed family Hancom draws in place of a font it does not have: its substitution chain
 * first, then its default fonts. null when nothing applies.
 */
export async function hancomSubstitute(name) {
  const [cat, { subst, defaults }] = await Promise.all([loadCatalog(), loadSubstitution()]);
  const seen = new Set();
  const walk = (n) => {
    if (seen.has(n)) return null;
    seen.add(n);
    for (const { name: next } of subst[n] ?? []) {
      if (cat.has(next.toLowerCase())) return next;
      const deeper = walk(next);
      if (deeper) return deeper;
    }
    return null;
  };
  return walk(name) ?? defaults.find((d) => cat.has(d.toLowerCase())) ?? null;
}

function bytesOf(face) {
  if (!faceBytes.has(face.id)) faceBytes.set(face.id, fetch(`/api/fonts/${face.id}?v=${face.version}`).then((r) => r.arrayBuffer()));
  return faceBytes.get(face.id);
}

const regular = (faces) => faces.find((f) => f.weight === 400 && !f.italic)
  ?? [...faces].sort((a, b) => Math.abs(a.weight - 400) - Math.abs(b.weight - 400))[0];

async function sha256Hex(bytes) {
  const identity = new Uint8Array(bytes.byteLength + 4); // face bytes + big-endian face index (0), as Studio hashes
  identity.set(new Uint8Array(bytes));
  const hash = await crypto.subtle.digest('SHA-256', identity);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Every font name the document may ask for: source faces, their primary names and substitutes. */
export function requestedNames(doc) {
  const plan = JSON.parse(doc.getDocumentFontSelectionPlan());
  const names = new Set(JSON.parse(doc.getDocumentInfo()).fontsUsed ?? []);
  for (const r of plan.requests) for (const n of [r.source, ...r.primary, ...r.substitute, ...(r.displayAliases ?? [])]) names.add(n);
  return { plan, names: [...names] };
}

/** The official TrueType/OpenType font Hancom pairs with an .HFT font (its table's first T entry), if any. */
export async function officialTwin(name) {
  const { subst } = await loadSubstitution();
  return (subst[name] ?? []).find((s) => s.kind === 'T')?.name ?? null;
}

/**
 * The document's own font faces (not aliases) that no searched font directory has, with the font
 * Hancom substitutes and the official twin that would give the exact shapes once installed.
 */
export async function unavailableSourceFonts(doc) {
  const cat = await loadCatalog();
  const { plan } = requestedNames(doc);
  const sources = [...new Set(plan.requests.filter((r) => ![r.source, ...r.primary].some((n) => cat.has(n.toLowerCase()))).map((r) => r.source))];
  return Promise.all(sources.map(async (source) => {
    const twin = await officialTwin(source);
    const substitute = await hancomSubstitute(source);
    return { source, substitute, twin, twinUsed: twin !== null && substitute === twin };
  }));
}

/**
 * Registers every catalog face matching names under those names, in this realm (window or worker).
 * Resolves true when a font was added that was not there before.
 */
export async function loadFonts(names, substitutes = []) {
  const cat = await loadCatalog();
  let added = false;
  // A font that is not installed is drawn with Hancom's substitute, registered under its own name.
  const pairs = [
    ...names.flatMap((name) => (cat.get(name.toLowerCase()) ?? []).map((face) => [name, face])),
    ...substitutes.filter((s) => s.substitute).flatMap(({ source, substitute }) => (cat.get(substitute.toLowerCase()) ?? []).map((face) => [source, face])),
  ];
  await Promise.all(pairs.map(async ([name, face]) => {
    const key = name + '|' + face.id;
    if (registered.has(key)) return;
    registered.add(key);
    const font = new FontFace(name, await bytesOf(face), { weight: String(face.weight), style: face.italic ? 'italic' : 'normal' });
    try {
      await font.load();
    } catch (err) {
      failed.push(`${name} (font ${face.id}): ${err?.message ?? err}`);
      return;
    }
    (globalThis.document?.fonts ?? self.fonts).add(font);
    added = true;
  }));
  return added;
}

/**
 * Makes the downloaded open fonts available to the page under their own names, for the fallback
 * fonts rhwp lists after each document font (Nanum Myeongjo, Noto Sans KR, Pretendard, …). The
 * browser fetches a face only when a glyph on screen falls through to it. A family another font
 * folder also has is left to that copy.
 */
export async function registerOpenFallbacks() {
  const cat = await loadCatalog();
  for (const [key, faces] of cat) {
    if (faces.some((f) => !f.open)) continue;
    for (const face of faces) {
      const name = face.families.find((n) => n.toLowerCase() === key);
      const id = name + '|' + face.id;
      if (registered.has(id)) continue;
      registered.add(id);
      document.fonts.add(new FontFace(name, `url(/api/fonts/${face.id}?v=${face.version})`, { weight: String(face.weight), style: face.italic ? 'italic' : 'normal' }));
    }
  }
}

/** Tells rhwp which real font program stands behind each requested name, so layout and paint agree with it. */
export async function applyFontEnvironment(doc) {
  const cat = await loadCatalog();
  const { plan } = requestedNames(doc);
  const queries = [...new Set(plan.requests.flatMap((r) => [...r.primary, ...r.substitute]))];
  const programs = [];
  for (const query of queries) {
    const faces = cat.get(query.toLowerCase());
    if (!faces?.length) continue;
    const face = regular(faces);
    const bytes = await bytesOf(face);
    const signature = new DataView(bytes).getUint32(0);
    const trueType = signature === 0x00010000 || signature === 0x74727565;
    const openTypeCff = signature === 0x4f54544f;
    if (!trueType && !openTypeCff) continue;
    doc.registerTextFontGlyphCoverage?.(query, new Uint8Array(bytes), 0);
    programs.push({ query, family: query, trueType, openTypeCff, programId: await sha256Hex(bytes) });
  }
  const environment = doc.buildFontEnvironmentFromAvailablePrograms(JSON.stringify({ programs, publicFallbackBlockedSources: [] }));
  if (environment !== 'null') doc.setFontEnvironment(environment);
  return programs.map((p) => p.query);
}
