# live-rhwp

A local web server that shows the `.hwp` / `.hwpx` files in a directory and re-renders the open one whenever it changes on disk. Parsing, layout and rendering use [rhwp](https://github.com/edwardkim/rhwp)'s WASM build (`@rhwp/core`) in a Web Worker; the server lists files, serves their bytes and fonts, and pushes change events.

## Use

Needs Node 23.6 or newer (runs the TypeScript sources directly).

```bash
npm install
npm start -- path/to/docs                      # or: node src/cli.ts path/to/docs --port 7800 --host 127.0.0.1
npm start -- path/to/docs --fonts ~/my-fonts   # extra font folder, searched first
```

Open the printed URL (default `http://127.0.0.1:7800/`). The sidebar lists every `.hwp` / `.hwpx` under the directory, skipping hidden entries, `node_modules` and `~$` lock files. The open file is kept in the URL hash.

- **Live reload**: when the open file is saved, its pages are re-rendered in place and the view stays on the same spot. A save caught half-written keeps the previous pages up until the next change event.
- **Zoom**: −/+ buttons, the zoom menu (Fit width, Fit page, 50–400%), ⌘/Ctrl +, −, 0, and pinch or ⌘/Ctrl + scroll, which zooms around the pointer.
- **Scrolling**: only pages near the viewport hold their SVG; rhwp renders off the main thread, so scrolling stays smooth on long documents.

## Fonts

Documents name fonts such as 맑은 고딕, 휴먼명조, 함초롬바탕 or 돋움체 that macOS does not have. The server finds the real font files and the viewer hands them to both the browser (for drawing) and rhwp (for layout), the way rhwp Studio does with host fonts. Folders searched, first match wins:

1. `--fonts` folders
2. Hancom Office's bundled fonts (`/Applications/Hancom Office HWP.app/…/Hnc/Shared/TTF`): what Hancom itself draws with
3. `/Library/Fonts`, `~/Library/Fonts`
4. Microsoft Office's bundled fonts (`/Applications/Microsoft */Contents/Resources/DFonts`)

Fonts are served to the local browser only and never copied into this repository. Before serving a face, the server splits it out of a `.ttc` collection, drops embedded bitmap strikes, and repairs data Chrome rejects or misdraws in older Korean fonts: `cmap` entries pointing past the last glyph, and composite-glyph bounding boxes stored 145 units off (Hancom's bundled 한컴바탕/한컴돋움/돋움체/굴림 lose jamo, e.g. 크 drawn as ㅋ, without this).

Fonts that only exist in Hancom's own `.HFT` format (한양신명조, 한양중고딕, -윤고딕/-윤명조, …) cannot be loaded by a browser; rhwp substitutes them and the status bar lists them as missing.

## Comparing against Hancom

`tools/compare.ts` scores the viewer against a PDF printed by Hancom Office, page by page:

```bash
node tools/compare.ts doc.hwpx doc-hancom.pdf --out compare-out [--pages 1-5] [--dpi 144] [--no-fonts]
```

Make the reference PDF in Hancom Office with 파일 → 인쇄 → PDF → PDF로 저장 (the 인쇄 path leaves memos out; 파일 → PDF로 저장하기 prints them in the margin and shrinks the page). The tool rasterizes it with Ghostscript (`gs`), screenshots each viewer page at the same scale, and reports ink F1 per page (1 px tolerance), writing `pNNN-diff.png` images: black where both have ink, red where only Hancom does, blue where only the viewer does.

## How it works

| Piece | File | Role |
| --- | --- | --- |
| CLI | `src/cli.ts` | Parses `[dir] --port --host --fonts`, rejects a missing directory, font folder or bad port. |
| Server | `src/server.ts` | `/api/files`, `/api/file?path=` (confined to the directory), `/api/events` (Server-Sent Events: `change`, `files`), `/api/fonts`, `/api/fonts/:id`, the frontend and the rhwp WASM. |
| Watcher | `src/watch.ts` | Recursive `fs.watch`, debounced 200 ms per path. |
| Font catalog | `src/fonts.ts` | Reads font name tables, serves single repaired faces. |
| Worker | `public/render-worker.js` | Opens the document, loads its fonts, sets rhwp's font environment, renders page SVG on request. |
| Fonts | `public/fonts.js` | Matches the document's font requests to the catalog, in the window and in the worker. |
| Viewer | `public/viewer.js` | Lazy pages, zoom, position keeping; scopes SVG ids per page and keeps fallback glyphs from being stretched. |

## Test

```bash
npx playwright install chromium-headless-shell   # once
npm test
npm run typecheck
```

The tests start the server on temporary directories and drive headless Chromium: live reload (direct overwrite and temp-file rename) keeps position without a page reload, new files appear, `/api/file` refuses paths outside the directory, zoom keeps the point under the pointer, pages render lazily, and repaired Hancom/Office fonts load and draw whole syllables (skipped when those apps are not installed).

The documents in `test/fixtures/` are copied from rhwp's `samples/` (MIT).
