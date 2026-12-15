# live-rhwp

A local web server that shows the `.hwp` / `.hwpx` files in a directory and re-renders the open one whenever it changes on disk. Parsing and rendering use [rhwp](https://github.com/edwardkim/rhwp)'s WASM build (`@rhwp/core`) in the browser; the server only lists files, serves their bytes and pushes change events.

## Use

Needs Node 23.6 or newer (runs the TypeScript sources directly).

```bash
npm install
npm start -- path/to/docs          # or: node src/cli.ts path/to/docs --port 7800 --host 127.0.0.1
```

Open the printed URL (default `http://127.0.0.1:7800/`). The sidebar lists every `.hwp` / `.hwpx` under the directory, skipping hidden entries, `node_modules` and `~$` lock files. The open file is kept in the URL hash, so a browser refresh reopens it.

When the open file is saved, its pages are re-rendered in place and the scroll position is kept. If a save is caught half-written and fails to parse, the previous render stays up and the next change event retries.

## How it works

| Piece | File | Role |
| --- | --- | --- |
| CLI | `src/cli.ts` | Parses `[dir] --port --host`, rejects a missing directory or bad port. |
| Server | `src/server.ts` | `GET /api/files` (list), `GET /api/file?path=` (bytes, confined to the directory), `GET /api/events` (Server-Sent Events: `change`, `files`), static frontend and the rhwp WASM. |
| Watcher | `src/watch.ts` | Recursive `fs.watch`, debounced 200 ms per path. |
| Viewer | `public/app.js` | Loads `@rhwp/core`, renders each page with `HwpDocument.renderPageSvg`, swaps pages in on change. |

## Test

```bash
npx playwright install chromium-headless-shell   # once
npm test
npm run typecheck
```

`test/reload.test.ts` starts the server on a temp directory, opens it in headless Chromium, overwrites the open file (directly and by temp-file rename) and checks that the pages change without a page reload and the scroll position holds; it also checks that new files show up in the sidebar and that `/api/file` refuses paths outside the directory.

The documents in `test/fixtures/` are copied from rhwp's `samples/` (MIT).
