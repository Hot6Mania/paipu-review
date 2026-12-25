#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${ROOT}/.build-cache/mikiri"

if [[ ! -d "${CACHE}" ]]; then
  mkdir -p "$(dirname "${CACHE}")"
  git clone --depth 1 https://github.com/nanomena/mikiri.git "${CACHE}"
fi

sed -i 's/^emcc /em++ /' "${CACHE}/bindings/web/build_wasm.sh"
sed -i 's/-sINITIAL_MEMORY=67108864/-sSTACK_SIZE=4194304 -sINITIAL_MEMORY=134217728/' "${CACHE}/bindings/web/build_wasm.sh"

docker run --rm -v "${CACHE}:/src" emscripten/emsdk:latest bash /src/bindings/web/build_wasm.sh

mkdir -p "${ROOT}/public/mikiri/wgsl"
cp "${CACHE}/bindings/web/dist/mikiri.mjs" \
   "${CACHE}/bindings/web/dist/mikiri.wasm" \
   "${CACHE}/bindings/web/dist/mikiri.json" \
   "${ROOT}/public/mikiri/"
cp "${CACHE}/bindings/web/wgsl/"*.wgsl "${ROOT}/public/mikiri/wgsl/"
echo "Updated ${ROOT}/public/mikiri/"
