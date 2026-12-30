#!/bin/sh
# usage: scripts/build-apk.sh <version> <outdir> < private-key.pem
# Builds the signed apk feed (four packages + packages.adb) with the OpenWrt
# 25.12 SDK. Used by the release workflow and by the update test, so what is
# tested is built the same way as what is released. Needs docker.
#   DIST=dist          the built web interface
#   OPENWRT=openwrt    Makefile and payload folders
#   VERIFY=<pem>       public key the result must verify against
# The private key comes in on stdin and is never written on this machine.
set -e
VER=${1:?version, for example 2026.12.1}
OUT=${2:?output directory}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
DIST=${DIST:-$ROOT/dist}
OPENWRT=${OPENWRT:-$ROOT/openwrt}
VERIFY=${VERIFY:-$ROOT/keys/tl-router-ui.pem}
SDK=${SDK:-ghcr.io/openwrt/sdk:x86_64-25.12.7}
[ -f "$DIST/index.html" ] || { echo "$DIST is missing: run 'npm run build' first" >&2; exit 1; }

FEED=$(mktemp -d)
trap 'rm -rf "$FEED"' EXIT
F="$FEED/tl-router-ui"
mkdir -p "$F" "$OUT"
cp "$OPENWRT/Makefile" "$F/"
cp -r "$OPENWRT/files" "$OPENWRT/files-full" "$OPENWRT/files-mesh" "$OPENWRT/files-deco" "$F/"
mkdir -p "$F/files/www/tl-router-ui"
cp -r "$DIST/." "$F/files/www/tl-router-ui/"
cat "$ROOT/COPYRIGHT" "$ROOT/LICENSE" > "$F/files/www/tl-router-ui/LICENSE.txt"
sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=$VER/" "$F/Makefile"
cp "$VERIFY" "$FEED/verify.pem"
chmod -R a+rX "$FEED"
chmod a+rwx "$OUT"
OUT=$(cd "$OUT" && pwd)

docker run --rm -i -v "$FEED:/feed:ro" -v "$OUT:/out" -v "$HERE/build-apk-inner.sh:/inner.sh:ro" "$SDK" bash /inner.sh
echo "{\"tl-router-ui\":\"$VER-r1\"}" > "$OUT/version.json"
ls -l "$OUT"
