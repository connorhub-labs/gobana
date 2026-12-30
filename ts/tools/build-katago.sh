#!/usr/bin/env bash
# The computer player's engine, KataGo (MIT licence), CPU-only (Eigen), for one target (gobana-reports#52;
# docs/katago.md). Used by .github/workflows/ts-installers.yml.
#
#   bash ts/tools/build-katago.sh <target> <out-dir>
#
#   windows-x64      the official Eigen build from KataGo's release, repacked (checked against its pinned SHA-256)
#   linux-x64        built from source (run on Ubuntu 22.04 x64: glibc 2.35; libstdc++ linked in)
#   linux-arm64      built from source (run on Ubuntu 22.04 arm64)
#   macos-universal  built from source for arm64 + x86_64 in one program, ad-hoc signed (run on macOS)
#   android-arm64    built from source with the NDK ($ANDROID_NDK_HOME); out-dir gets libkatago.so for jniLibs
#
# Desktop targets give <out-dir>/katago-<katago version>-<target>.tar.gz: the program (katago or katago.exe, with
# any DLLs it needs) and KataGo's LICENSE at the top level. The name matches core/src/katago.ts programUrls().
set -euo pipefail

TARGET="${1:?target}"
OUT="$(mkdir -p "${2:?out dir}" && cd "$2" && pwd)"
KATAGO_VERSION="1.18.1"
KATAGO_COMMIT="92ee95c0a4b25fec214da00951ab69e97e207729"          # the v1.18.1 tag
WIN_ZIP="katago-v${KATAGO_VERSION}-eigen-windows-x64.zip"
WIN_ZIP_SHA256="074485cf150c38aa3bb14ac9f54f2952ffefbceb44673709bbb8a83650bf95d6"
EIGEN_TGZ_SHA256="8586084f71f9bde545ee7fa6d00288b264a2b7ac3607b974e54d13e7162c1c72"   # eigen-3.4.0.tar.gz (Android)
WORK="${RUNNER_TEMP:-/tmp}/katago-build-$TARGET"
rm -rf "$WORK" && mkdir -p "$WORK/stage"
NAME="katago-${KATAGO_VERSION}-${TARGET}.tar.gz"

# Read the file on stdin: Git Bash's sha256sum prefixes the hash with a backslash when the path has one.
sha256() { if command -v sha256sum >/dev/null; then sha256sum < "$1" | cut -d' ' -f1; else shasum -a 256 < "$1" | cut -d' ' -f1; fi; }
check() { local got; got="$(sha256 "$1")"; [ "$got" = "$2" ] || { echo "$1: SHA-256 $got, expected $2" >&2; exit 1; }; }

source_tree() {
  git -c advice.detachedHead=false clone -q --depth 1 --branch "v${KATAGO_VERSION}" https://github.com/lightvector/KataGo.git "$WORK/src"
  [ "$(git -C "$WORK/src" rev-parse HEAD)" = "$KATAGO_COMMIT" ] || { echo "v${KATAGO_VERSION} isn't the commit we checked" >&2; exit 1; }
  cp "$WORK/src/LICENSE" "$WORK/stage/LICENSE"
}

# libzip is only for writing training data: forced off, so the program never depends on a libzip on the build machine
COMMON=(-DUSE_BACKEND=EIGEN -DNO_GIT_REVISION=1 -DCMAKE_BUILD_TYPE=Release -DLIBZIP_LIBRARY=OFF)

# "readelf -lW" on stdin: does every part of the program that's loaded start on a 16 KB page? (Android phones with 16 KB
# pages don't start one that has only 4 KB steps)
pages_16k() {
  local a n=0
  while read -r a; do n=$((n + 1)); [ $((a)) -ge 16384 ] || return 1; done < <(awk '$1 == "LOAD" { print $NF }')
  [ "$n" -gt 0 ]
}

pack() {
  (cd "$WORK/stage" && tar -czf "$OUT/$NAME" .)
  echo "built $OUT/$NAME ($(wc -c < "$OUT/$NAME") bytes)"
  tar -tzf "$OUT/$NAME"
}

case "$TARGET" in
  windows-x64)
    curl -fsSL -o "$WORK/$WIN_ZIP" "https://github.com/lightvector/KataGo/releases/download/v${KATAGO_VERSION}/${WIN_ZIP}"
    check "$WORK/$WIN_ZIP" "$WIN_ZIP_SHA256"
    if command -v unzip >/dev/null; then (cd "$WORK/stage" && unzip -q "$WORK/$WIN_ZIP")
    else (cd "$WORK/stage" && { python3 -m zipfile -e "$WORK/$WIN_ZIP" . || python -m zipfile -e "$WORK/$WIN_ZIP" .; }); fi   # (Git Bash)
    # the zip's own example configs aren't used (Gobana writes its own); its LICENSE files are kept
    rm -f "$WORK"/stage/*.cfg
    [ -f "$WORK/stage/katago.exe" ] || { echo "no katago.exe in $WIN_ZIP" >&2; ls -la "$WORK/stage"; exit 1; }
    [ -f "$WORK/stage/LICENSE" ] || curl -fsSL -o "$WORK/stage/LICENSE" "https://raw.githubusercontent.com/lightvector/KataGo/${KATAGO_COMMIT}/LICENSE"
    pack ;;

  linux-x64|linux-arm64)
    source_tree
    cmake -S "$WORK/src/cpp" -B "$WORK/b" "${COMMON[@]}" -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"
    cmake --build "$WORK/b" -j "$(nproc)" --target katago
    strip "$WORK/b/katago" && cp "$WORK/b/katago" "$WORK/stage/katago"
    if ldd "$WORK/stage/katago" | grep -Ei "libzip|libstdc\+\+"; then echo "katago links a library a computer may not have" >&2; exit 1; fi
    "$WORK/stage/katago" version
    pack ;;

  macos-universal)
    source_tree
    cmake -S "$WORK/src/cpp" -B "$WORK/b" "${COMMON[@]}" -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 \
      -DEIGEN3_INCLUDE_DIRS="$(brew --prefix eigen)/include/eigen3"
    cmake --build "$WORK/b" -j "$(sysctl -n hw.ncpu)" --target katago
    strip "$WORK/b/katago" && cp "$WORK/b/katago" "$WORK/stage/katago"
    lipo -info "$WORK/stage/katago" | grep -q "x86_64 arm64\|arm64 x86_64" || { echo "not a universal program" >&2; lipo -info "$WORK/stage/katago"; exit 1; }
    if otool -L "$WORK/stage/katago" | grep -E "/opt/homebrew|/usr/local"; then echo "katago links a Homebrew library" >&2; exit 1; fi
    codesign --force -s - "$WORK/stage/katago"
    "$WORK/stage/katago" version
    pack ;;

  android-arm64)
    NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_LATEST_HOME:-}}"
    [ -d "$NDK" ] || { echo "set ANDROID_NDK_HOME" >&2; exit 1; }
    source_tree
    curl -fsSL -o "$WORK/eigen.tar.gz" https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz
    check "$WORK/eigen.tar.gz" "$EIGEN_TGZ_SHA256"
    tar -xzf "$WORK/eigen.tar.gz" -C "$WORK"
    cmake -S "$WORK/src/cpp" -B "$WORK/b" "${COMMON[@]}" -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
      -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 -DANDROID_STL=c++_static -DCMAKE_CXX_FLAGS="-include sys/endian.h" -DEIGEN3_INCLUDE_DIRS="$WORK/eigen-3.4.0" \
      -DCMAKE_EXE_LINKER_FLAGS="-Wl,-z,max-page-size=16384"
    cmake --build "$WORK/b" -j "$(nproc)" --target katago
    "$NDK"/toolchains/llvm/prebuilt/*/bin/llvm-strip "$WORK/b/katago"
    file "$WORK/b/katago" | tee /dev/stderr | grep -q "ARM aarch64" || { echo "not an arm64 program" >&2; exit 1; }
    "$NDK"/toolchains/llvm/prebuilt/*/bin/llvm-readelf -lW "$WORK/b/katago" > "$WORK/segments.txt"
    pages_16k < "$WORK/segments.txt" || { echo "libkatago.so isn't laid out for 16 KB pages:" >&2; cat "$WORK/segments.txt" >&2; exit 1; }
    # an executable named as a library: the APK installs it into the app's native library folder (docs/katago.md)
    cp "$WORK/b/katago" "$OUT/libkatago.so"
    cp "$WORK/stage/LICENSE" "$OUT/KataGo-LICENSE.txt"
    echo "built $OUT/libkatago.so ($(wc -c < "$OUT/libkatago.so") bytes)" ;;

  *) echo "unknown target $TARGET" >&2; exit 1 ;;
esac
