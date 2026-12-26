#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIKIRI_SRC="${ROOT}/.build-cache/mikiri"
MIKIRI_REV="${MIKIRI_REV:-c1d6fb4fe4d76a2f1bffefab60ea44ac331a0d9a}"
NDK_DIR="${ANDROID_NDK_HOME:-${ANDROID_NDK_LATEST_HOME:-}}"

if [[ -z "${NDK_DIR}" ]]; then
  echo "ERROR: ANDROID_NDK_HOME or ANDROID_NDK_LATEST_HOME must be set." >&2
  exit 1
fi

TOOLCHAIN="${NDK_DIR}/build/cmake/android.toolchain.cmake"
if [[ ! -f "${TOOLCHAIN}" ]]; then
  echo "ERROR: Android CMake toolchain not found at ${TOOLCHAIN}" >&2
  exit 1
fi

if [[ ! -d "${MIKIRI_SRC}/src/mikiri/core" ]]; then
  mkdir -p "$(dirname "${MIKIRI_SRC}")"
  git clone --depth 1 https://github.com/nanomena/mikiri.git "${MIKIRI_SRC}"
fi
if [[ "$(git -C "$MIKIRI_SRC" rev-parse HEAD)" != "$MIKIRI_REV" ]]; then
  git -C "$MIKIRI_SRC" fetch --depth 1 origin "$MIKIRI_REV"
  git -C "$MIKIRI_SRC" checkout --detach "$MIKIRI_REV"
fi
test "$(git -C "$MIKIRI_SRC" rev-parse HEAD)" = "$MIKIRI_REV"
git -C "$MIKIRI_SRC" diff --exit-code HEAD -- src

JOBS="$(nproc 2>/dev/null || echo 4)"
OUT_BASE="${ROOT}/android/app/src/main/jniLibs"

for ABI in arm64-v8a armeabi-v7a; do
  BUILD_DIR="${ROOT}/.build-cache/mikiri-android-${ABI}"
  rm -rf "${BUILD_DIR}"
  echo "==> Building libmikiri_jni.so for ${ABI}..."
  cmake -S "${ROOT}/android/native-mikiri" -B "${BUILD_DIR}" \
    -DCMAKE_TOOLCHAIN_FILE="${TOOLCHAIN}" \
    -DANDROID_ABI="${ABI}" \
    -DANDROID_PLATFORM=android-26 \
    -DANDROID_STL=c++_static \
    -DCMAKE_BUILD_TYPE=Release \
    -DMIKIRI_SRC_DIR="${MIKIRI_SRC}"
  cmake --build "${BUILD_DIR}" --target mikiri_jni -j "${JOBS}"
  mkdir -p "${OUT_BASE}/${ABI}"
  cp "${BUILD_DIR}/libmikiri_jni.so" "${OUT_BASE}/${ABI}/libmikiri_jni.so"
  ls -lh "${OUT_BASE}/${ABI}/libmikiri_jni.so"
done
