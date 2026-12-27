#!/bin/sh
# usage: scripts/test/feed-check.sh [version]
# After a release: does what someone with a new router does. Puts the released
# file on a clean OpenWrt 25.12 with the command from the README, then lets apk
# install from the published feed with the real public key. Without a version it
# checks the latest release. Needs: linux, docker, curl, openssl.
#   KEY=keys/tl-router-ui.pem   the public key the feed must be signed with
# To try this script on a copy of the site: SITE_IP, SITE_CRT and FILE (a path).
set -e
cd "$(dirname "$0")/../.."
VER=$1
KEY=${KEY:-keys/tl-router-ui.pem}
IMG=${IMG:-openwrt/rootfs:x86_64-25.12.7}
SITE=https://thoiss.github.io/tl-router-ui
N=tl-feed-check
W=$(mktemp -d)
get() { curl -sSf --max-time 60 ${SITE_IP:+--resolve "thoiss.github.io:443:$SITE_IP" --cacert "$SITE_CRT"} "$@"; }
inside() { docker exec $N sh -c "$1"; }
say() { echo "PASS  $1"; }
stop() { echo "FAIL  $1" >&2; exit 1; }

# The site can show the previous version for a few minutes after a release.
for i in $(seq 1 ${TRIES:-40}); do
  LIVE=$(get "$SITE/25.12/version.json" | sed -n 's/.*"tl-router-ui":"\([^"]*\)-r1".*/\1/p') || LIVE=
  [ -n "$LIVE" ] && [ "${VER:-$LIVE}" = "$LIVE" ] && break
  [ "$i" = "${TRIES:-40}" ] && stop "the site has version '${LIVE:-none}', expected ${VER:-any}"
  sleep 15
done
say "the site has version $LIVE"
get -D "$W/head" -o /dev/null "$SITE/25.12/version.json"
grep -qi '^access-control-allow-origin: \*' "$W/head" || stop "a router page may not read version.json (CORS)"
get "$SITE/keys/tl-router-ui.pem" | cmp - "$KEY" || stop "the site has another key"
say "the page may read the version, and the key is ours"

[ -n "$FILE" ] && cp "$FILE" "$W/tl-router-ui.tar.gz" ||
  curl -sSfL --retry 5 --retry-all-errors -o "$W/tl-router-ui.tar.gz" "https://github.com/Thoiss/tl-router-ui/releases/download/v$LIVE/tl-router-ui.tar.gz"
docker run -d --name $N --privileged -e CMD_ENV=/sbin/init "$IMG" >/dev/null
trap 'docker rm -f $N >/dev/null' EXIT
sleep 12
IP=$(docker inspect $N --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
GW=$(docker inspect $N --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')
docker cp scripts/test/router-prep.sh $N:/root/ >/dev/null
inside 'uci -q delete network.wan6; uci commit network'
docker exec $N sh /root/router-prep.sh "$IP" "$GW"
if [ -n "$SITE_IP" ]; then
  docker cp "$SITE_CRT" $N:/etc/ssl/certs/site-copy.crt >/dev/null
  inside "echo '$GW thoiss.github.io' >> /etc/hosts"
fi
docker cp "$W/tl-router-ui.tar.gz" $N:/root/ >/dev/null
CMD=$(sed -n 's/^ssh root@192\.168\.1\.1 "\(.*\)"$/\1/p' README.md | grep 'tl-router-ui.tar.gz')
[ -n "$CMD" ] || stop "the install command is not in the README"
inside "cp /root/tl-router-ui.tar.gz /tmp/ && $CMD" >/dev/null || stop "the first install failed"
docker exec $N cat /etc/apk/keys/tl-router-ui.pem | cmp - "$KEY" || stop "the release brings another key"
say "first install as in the README"

inside 'apk update && apk add tl-router-ui' > "$W/apk.log" 2>&1 || { cat "$W/apk.log"; stop "apk could not install from the feed"; }
inside 'apk list --installed' 2>/dev/null | grep -q "^tl-router-ui-$LIVE-r1 " || stop "version $LIVE is not installed"
sleep 3
inside 'ubus list untangled.devices' >/dev/null || stop "the device service does not run"
[ -z "$(inside 'find /etc -name "*.apk-new"')" ] || stop "apk left .apk-new files in /etc"
inside 'test -s /www/tl-router-ui/LICENSE.txt' || stop "the license is not in the package"
say "installed from the feed, and the service runs"

openssl ecparam -name prime256v1 -genkey -noout | openssl ec -pubout -out "$W/other.pem" 2>/dev/null
docker cp "$W/other.pem" $N:/etc/apk/keys/tl-router-ui.pem >/dev/null
inside 'find /var/cache/apk /lib/apk/db /etc/apk/cache -name "APKINDEX*" -delete 2>/dev/null; apk update --force-refresh 2>&1 || true' > "$W/refuse.log"
grep tl-router-ui "$W/refuse.log" | grep -q UNTRUSTED || { cat "$W/refuse.log"; stop "with another key the feed was not refused"; }
say "with another key the feed is refused"
echo "=== FEED OK: $LIVE ==="
