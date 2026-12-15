# live-rhwp

Local `.hwp` / `.hwpx` viewer that re-renders the open file when it changes on disk, built on [rhwp](https://github.com/edwardkim/rhwp). Needs Node ≥ 23.6.

```bash
npm install
npm start -- path/to/docs        # or: npx github:yehogwon/live-rhwp path/to/docs
```

Options: `--port 7800`, `--host 127.0.0.1`, `--fonts <dir>` (extra font folder, repeatable), `--rhwp <pkg dir>` (another rhwp build).

**Fonts** come from Hancom Office, Microsoft Office and the system font folders. Open fallback fonts are downloaded to `~/.local/share/live-rhwp/fonts` on first start. The 로그 button shows which fonts were substituted.

**Closer layout:** `npm run build:rhwp` builds a patched rhwp into `rhwp/pkg`, which the server then uses (needs Rust).

**Compare with Hancom:** `npm run compare -- doc.hwpx hancom-print.pdf --out compare-out` (needs Ghostscript).

**Test:** `npx playwright install chromium-headless-shell`, then `npm test`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org) (`type(scope): summary`). Test fixtures are from rhwp's `samples/` (MIT), plus a Gowun Dodum subset (OFL).
