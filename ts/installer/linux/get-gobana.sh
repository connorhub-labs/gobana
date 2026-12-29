#!/bin/sh
# One-line install for Linux (x64 or ARM64, e.g. a Raspberry Pi):
#   curl -fsSL https://github.com/connorhub-labs/gobana/releases/latest/download/get-gobana.sh | sh
# It checks the download against the release's SHA256SUMS before installing.
set -eu
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Gobana has Linux builds for x64 and ARM64; this is $(uname -m)" >&2; exit 1 ;;
esac
BASE="${GOBANA_DOWNLOAD:-https://github.com/connorhub-labs/gobana/releases/latest/download}"
FILE="gobana-linux-$ARCH.tar.gz"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Downloading $BASE/$FILE"
if ! curl -fsSL "$BASE/$FILE" -o "$TMP/c.tar.gz"; then
  echo "Couldn't download $FILE. The newest Gobana release may not have the Linux files yet: see" >&2
  echo "https://github.com/connorhub-labs/gobana/releases and try again later." >&2
  exit 1
fi
if ! curl -fsSL "$BASE/SHA256SUMS" -o "$TMP/SHA256SUMS"; then
  echo "Couldn't download SHA256SUMS to check $FILE; nothing was installed. Try again later." >&2
  exit 1
fi
WANT="$(awk -v f="$FILE" '$2 == f || $2 == "*" f { print $1; exit }' "$TMP/SHA256SUMS")"
if command -v sha256sum >/dev/null 2>&1; then GOT="$(sha256sum "$TMP/c.tar.gz" | cut -d' ' -f1)"
elif command -v shasum >/dev/null 2>&1; then GOT="$(shasum -a 256 "$TMP/c.tar.gz" | cut -d' ' -f1)"
else echo "No sha256sum or shasum here to check the download; nothing was installed." >&2; exit 1
fi
if [ -z "$WANT" ] || [ "$WANT" != "$GOT" ]; then
  echo "$FILE doesn't match the release's SHA256SUMS; nothing was installed. Try again later." >&2
  exit 1
fi
tar -xzf "$TMP/c.tar.gz" -C "$TMP"
sh "$TMP/gobana/install.sh"
