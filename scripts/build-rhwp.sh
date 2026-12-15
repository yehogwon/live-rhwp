#!/usr/bin/env bash
# Builds rhwp's WASM from a pinned devel commit plus rhwp/patches into rhwp/pkg,
# which the server then uses instead of the npm @rhwp/core.
set -euo pipefail
REPO=https://github.com/edwardkim/rhwp
REV=11c085913a0ea4bfbc80569028cd3b232a95c071
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=${RHWP_SRC:-$ROOT/rhwp/src}

if [ ! -d "$SRC/.git" ]; then
  git clone --filter=blob:none --no-checkout "$REPO" "$SRC"
  git -C "$SRC" sparse-checkout set --no-cone --stdin < "$ROOT/rhwp/sparse-checkout"
fi
git -C "$SRC" fetch --depth 1 origin "$REV"
git -C "$SRC" checkout --quiet --force --detach "$REV"
for patch in "$ROOT"/rhwp/patches/*.patch; do
  git -C "$SRC" apply "$patch"
done

rustup toolchain install 1.93.1 --profile minimal --target wasm32-unknown-unknown
if ! command -v wasm-pack >/dev/null; then
  cargo install wasm-pack@0.15.0 --locked --root "$ROOT/rhwp/tools"
  export PATH="$ROOT/rhwp/tools/bin:$PATH"
fi
(cd "$SRC" && scripts/wasm-pack-locked.sh --target web)
rm -rf "$ROOT/rhwp/pkg"
cp -R "$SRC/pkg" "$ROOT/rhwp/pkg"
echo "built rhwp $REV with $(ls "$ROOT"/rhwp/patches/*.patch | wc -l | tr -d ' ') patches into rhwp/pkg"
