# live-rhwp

Local viewer for `.hwp` / `.hwpx` files that re-renders the open file when it changes on disk. Rendering is [rhwp](https://github.com/edwardkim/rhwp) (WASM) in a Web Worker.

```bash
npm install
npm start -- path/to/docs [--port 7800] [--host 127.0.0.1] [--fonts dir]... [--rhwp pkg-dir]
```

Zoom with the toolbar, ⌘/Ctrl +/−/0, or pinch / ⌘-scroll. Memos show in a pane beside the page, as in Hancom; the 메모 button hides them. `--rhwp` loads another rhwp build (a `wasm-pack --target web` `pkg/`, e.g. from rhwp's `devel` branch) instead of the npm `@rhwp/core`. Needs Node ≥ 23.6.

**Fonts.** The document's fonts are served from `--fonts` folders, Hancom Office's bundle, `/Library/Fonts`, `~/Library/Fonts` and Microsoft Office's bundle, in that order, and repaired where Chrome misdraws them (e.g. Hancom's 한컴바탕 drawing 크 as ㅋ). Fonts that exist only as Hancom `.HFT` are substituted by rhwp and listed in the status bar.

**Compare with Hancom.** Print the document in Hancom Office (파일 → 인쇄 → PDF → PDF로 저장), then:

```bash
npm run compare -- doc.hwpx doc.pdf --out compare-out [--pages 1-5] [--dpi 144] [--no-fonts] [--rhwp pkg-dir]
```

Prints ink F1 per page and writes diff images (red: only Hancom, blue: only viewer). Needs Ghostscript.

**Test.** `npx playwright install chromium-headless-shell` once, then `npm test` and `npm run typecheck`.

**Commits** follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, types `feat fix docs test refactor perf chore`, scopes `server viewer fonts tools`.

Fixtures in `test/fixtures/` are from rhwp's `samples/` (MIT).
