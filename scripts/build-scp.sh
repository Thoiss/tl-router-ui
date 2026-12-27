#!/bin/sh
# usage: scripts/build-scp.sh <out.tar.gz>
# One file with everything a router needs, for the first install over scp:
#   tar -xzf <file> -C /     (see the README)
# It also holds our feed and its public key, so Update now works afterwards.
#   DIST=dist  OPENWRT=openwrt  KEY=keys/tl-router-ui.pem
set -e
OUT=${1:?output file}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIST=${DIST:-$ROOT/dist}
OPENWRT=${OPENWRT:-$ROOT/openwrt}
KEY=${KEY:-$ROOT/keys/tl-router-ui.pem}
[ -f "$DIST/index.html" ] || { echo "$DIST is missing: run 'npm run build' first" >&2; exit 1; }

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/www/tl-router-ui" "$T/etc/apk/keys" "$T/etc/apk/repositories.d"
cp -r "$OPENWRT/files/." "$T/"
cp -r "$DIST/." "$T/www/tl-router-ui/"
cat "$ROOT/COPYRIGHT" "$ROOT/LICENSE" > "$T/www/tl-router-ui/LICENSE.txt"
cp "$KEY" "$T/etc/apk/keys/tl-router-ui.pem"
cp "$OPENWRT/tl-router-ui.list" "$T/etc/apk/repositories.d/tl-router-ui.list"
find "$T" -type f -exec chmod 644 {} +
chmod 755 "$T/usr/sbin/tl-router-ui-devices" "$T/etc/init.d/tl-router-ui-devices" "$T/etc/uci-defaults/90-tl-router-ui"
# Files only: a folder in the archive would change the owner and mode of /etc.
(cd "$T" && find . -type f | sort) | tar -C "$T" --owner=0 --group=0 --numeric-owner -czf "$OUT" -T -
