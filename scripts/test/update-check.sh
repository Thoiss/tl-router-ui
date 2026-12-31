#!/bin/sh
# usage: scripts/test/update-check.sh [workdir]
# Proves the "Update now" button on a real OpenWrt 25.12 (apk) in docker. The
# "Tests" workflow runs it on every pull request and before every release.
#
#   version S  copied to the router by hand, as the README says
#   version A  installed over it with the button
#   version B  ordinary update from A with the button
#
# Every version has different contents in every file, so a file that was not
# replaced shows. The feed is a copy of the real site on this machine: same
# address (https://thoiss.github.io), own certificate and throwaway signing keys.
# Needs: linux, docker, node, npm ci, playwright-core with chromium.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
W=${1:-$(mktemp -d)}
N=untangled-update
IMG=${IMG:-openwrt/rootfs:x86_64-25.12.7}
S=2026.1.0 A=2026.1.1 B=2026.1.2
mkdir -p "$W" && cd "$ROOT"

echo "== keys and certificate"
for k in good bad; do
  openssl ecparam -name prime256v1 -genkey -noout -out "$W/$k.key"
  openssl ec -in "$W/$k.key" -pubout -out "$W/$k.pem" 2>/dev/null
done
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -keyout "$W/tls.key" -out "$W/tls.crt" \
  -subj "/CN=thoiss.github.io" -addext "subjectAltName=DNS:thoiss.github.io" 2>/dev/null

echo "== three versions"
for v in $S $A $B; do
  APP_VERSION=$v npx vite build --outDir "$W/dist-$v" --emptyOutDir > /dev/null
  cp -r openwrt "$W/openwrt-$v"
  F="$W/openwrt-$v/files"
  echo "# test $v" | tee -a "$F/etc/init.d/tl-router-ui-devices" "$F/etc/uci-defaults/90-tl-router-ui" >/dev/null
  echo "// test $v" | tee -a "$F/usr/sbin/tl-router-ui-devices" "$W/dist-$v/plugins/mesh/mesh.js" "$W/dist-$v/plugins/ping/ping.js" >/dev/null
  echo "<!-- test $v -->" | tee -a "$F/www/untangled-home.html" "$F/www/untangled/index.html" "$W/dist-$v/index.html" >/dev/null
  echo "/etc/none-$v" >> "$F/lib/upgrade/keep.d/untangled"
  sed -i "0,/\"description\": \"/s//\"description\": \"$v /" "$F/usr/share/rpcd/acl.d/untangled.json"
done
DIST="$W/dist-$S" OPENWRT="$W/openwrt-$S" KEY="$W/good.pem" sh scripts/build-scp.sh "$W/scp.tar.gz"
# The list of what must be on the router after each version (without our feed
# files, which the package does not bring).
for v in $A $B; do
  DIST="$W/dist-$v" OPENWRT="$W/openwrt-$v" KEY="$W/good.pem" sh scripts/build-scp.sh "$W/tree-$v.tar.gz"
  mkdir -p "$W/tree-$v" && tar -xzf "$W/tree-$v.tar.gz" -C "$W/tree-$v" && rm -rf "$W/tree-$v/etc/apk" "$W/tree-$v/etc/uci-defaults"
done

echo "== signed packages"
pack() { # version key name
  DIST="$W/dist-$1" OPENWRT="$W/openwrt-$1" VERIFY="$W/$2.pem" sh scripts/build-apk.sh "$1" "$W/feed-$3" < "$W/$2.key" > "$W/feed-$3.log" 2>&1 ||
    { cat "$W/feed-$3.log"; return 1; }
}
pack $A good A & a=$!; pack $A bad badA & b=$!; pack $B good B & c=$!; pack $B bad badB & d=$!
wait $a; wait $b; wait $c; wait $d

echo "== router"
docker rm -f $N >/dev/null 2>&1 || true
IMG=$(sh "$HERE/router-image.sh" "$IMG")
docker run -d --name $N --privileged -e CMD_ENV=/sbin/init -p 127.0.0.1:18081:80 "$IMG" >/dev/null
sleep 12
IP=$(docker inspect $N --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
GW=$(docker inspect $N --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')
docker cp "$HERE/router-prep.sh" $N:/root/
# No IPv6 in the container; netifd would keep retrying wan6 and never settle.
docker exec $N sh -c 'uci -q delete network.wan6; uci commit network'
docker exec $N sh /root/router-prep.sh "$IP" "$GW"
# Only our own feed: a slow downloads.openwrt.org would fail these checks. All
# packages TL Router UI depends on are in the image already.
docker exec $N sh -c ': > /etc/apk/repositories.d/distfeeds.list'
docker cp "$W/tls.crt" $N:/etc/ssl/certs/untangled-test.crt
docker exec $N sh -c "echo '$GW thoiss.github.io' >> /etc/hosts"
docker exec $N sh -c '
  printf "test1234\ntest1234\n" | passwd root >/dev/null 2>&1
  uci -q batch <<EOT
set rpcd.ut=login
set rpcd.ut.username=ut
set rpcd.ut.password="\$p\$root"
add_list rpcd.ut.read=untangled
add_list rpcd.ut.write=untangled
EOT
  uci commit rpcd'
# The feed and key of 2026.12.1, under the old name. This key must not be trusted any more.
docker exec $N sh -c "echo https://thoiss.github.io/tl-router-ui/25.12/packages.adb > /etc/apk/repositories.d/untangled.list"
docker cp "$W/bad.pem" $N:/etc/apk/keys/untangled.pem
docker cp "$W/scp.tar.gz" $N:/root/tl-router-ui.tar.gz
# What a hand copy of 2026.12.1 left behind, when the page was in /www/untangled.
docker exec $N sh -c 'mkdir -p /www/untangled/assets /www/untangled/plugins/mesh /www/untangled/plugins/ping
  cd /www/untangled && echo old | tee index.html assets/old.js plugins/index.json plugins/mesh/mesh.js plugins/ping/ping.js >/dev/null'
docker cp openwrt/files/usr/sbin/tl-router-ui-devices $N:/usr/sbin/untangled-devices
docker cp openwrt/files/etc/init.d/tl-router-ui-devices $N:/etc/init.d/untangled-devices
docker exec $N sh -c 'sed -i s/tl-router-ui-devices/untangled-devices/ /etc/init.d/untangled-devices
  chmod +x /usr/sbin/untangled-devices /etc/init.d/untangled-devices
  /etc/init.d/untangled-devices enable; /etc/init.d/untangled-devices start'
# The command from the README ("First install"), word for word.
CMD=$(sed -n 's/^ssh root@192\.168\.1\.1 "\(.*\)"$/\1/p' README.md | grep 'tl-router-ui.tar.gz')
[ -n "$CMD" ] || { echo "the install command is not in the README" >&2; exit 1; }
docker exec $N sh -c "cp /root/tl-router-ui.tar.gz /tmp/ && $CMD"

echo "== button"
rc=0
node "$HERE/update-check.cjs" "$W" $N 18081 $S $A $B || rc=1
docker exec $N logread > "$W/router.log" 2>&1 || true
[ -n "$KEEP" ] || docker rm -f $N >/dev/null
exit $rc
