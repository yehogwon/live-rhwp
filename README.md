# live-rhwp

Local viewer for `.hwp` / `.hwpx` files that re-renders the open file when it changes on disk. Rendering is [rhwp](https://github.com/edwardkim/rhwp) (WASM) in a Web Worker.

```bash
npm install
npm start -- path/to/docs [--port 7800] [--host 127.0.0.1] [--fonts dir]... [--rhwp pkg-dir]
```

Or without a clone: `npx github:yehogwon/live-rhwp path/to/docs`.

Zoom with the toolbar, ⌘/Ctrl +/−/0, or pinch / ⌘-scroll. Memos float beside the page; the 메모 button hides them. The 로그 button lists each load, the fonts substituted, and errors. `--rhwp` loads another rhwp build (a `wasm-pack --target web` `pkg/`, e.g. from rhwp's `devel` branch) instead of the npm `@rhwp/core`. Needs Node ≥ 23.6.

**Fonts.** The document's fonts are served from `--fonts` folders, Hancom Office's bundle, `/Library/Fonts`, `~/Library/Fonts` and Microsoft Office's bundle, in that order, and repaired where Chrome misdraws them (e.g. Hancom's 한컴바탕 drawing 크 as ㅋ). Hancom's `.HFT` fonts can't be loaded by a browser. They're drawn with the font Hancom's own `fontinfo.dat` pairs them with: first their official TrueType/OpenType twin (한양신명조 → HY신명조, 한양중고딕 → HY중고딕, …), else Hancom's substitute (함초롬바탕, …). The 로그 panel lists each one and the twin to add for exact shapes; twins ship with Hancom Office and Korean Microsoft Office for Windows (`C:\Windows\Fonts`). Copy them into a `--fonts` folder; it's re-scanned on reload.

**Open fallback fonts.** At startup the server downloads, in the background and only when some are missing, rhwp's freely licensed Korean fonts (Nanum, Noto KR, Pretendard, Gowun, …, 30 MB, OFL) with their licences to `~/.local/share/live-rhwp/fonts`, checked against rhwp's checksums. They're searched last and fill in only where no installed font matches, which helps most on machines without Hancom or Microsoft Office.

**Closer layout (optional).** `npm run build:rhwp` builds rhwp's `devel` branch at a pinned commit plus `rhwp/patches/` into `rhwp/pkg` (Rust toolchain, ~4 GB checkout, ~15 min the first time); the server then uses it instead of the npm release. The patches fix layout differences from Hancom found in real documents.

**Compare with Hancom.** Print the document in Hancom Office (파일 → 인쇄 → PDF → PDF로 저장), then:

```bash
npm run compare -- doc.hwpx doc.pdf --out compare-out [--pages 1-5] [--dpi 144] [--no-fonts] [--rhwp pkg-dir]
```

Prints ink F1 per page and writes diff images (red: only Hancom, blue: only viewer). Needs Ghostscript.

**Test.** `npx playwright install chromium-headless-shell` once, then `npm test` and `npm run typecheck`.

**Commits** follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, types `feat fix docs test refactor perf chore`, scopes `server viewer fonts tools`.

Fixtures in `test/fixtures/` are from rhwp's `samples/` (MIT), except `gowun-dodum-subset.woff2`, a few glyphs of Gowun Dodum (OFL, licence alongside).
