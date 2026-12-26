#!/usr/bin/env bash
# Reproducible build for public/prism/prism_wasm.wasm (Epsilon-Prism 4P v2 & 3P v3 WASM SIMD128)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATE_DIR="$ROOT_DIR/crates/prism-wasm"
OUT_DIR="$ROOT_DIR/public/prism"

echo "[prism-wasm] Building Rust WASM SIMD128 release binary..."
mkdir -p "$OUT_DIR"

(
  cd "$CRATE_DIR"
  RUSTFLAGS="-C target-feature=+simd128" \
    cargo build --locked --target wasm32-unknown-unknown --release
)

cp "$CRATE_DIR/target/wasm32-unknown-unknown/release/prism_wasm.wasm" \
   "$OUT_DIR/prism_wasm.wasm"

ls -lh "$OUT_DIR/prism_wasm.wasm"
echo "[prism-wasm] Done -> $OUT_DIR/prism_wasm.wasm"
