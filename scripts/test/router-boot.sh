#!/bin/sh
# usage: scripts/test/router-boot.sh <name> <hostport> [image]
# Boots a real OpenWRT rootfs in docker, makes it reachable from this machine at
# http://127.0.0.1:<hostport>/tl-router-ui/, installs the CURRENT build (dist/ +
# the rpcd ACL from this tree) and seeds it for the checks (see router-seed.sh).
# PACKAGES=no skips the extra packages of router-seed.sh, for checks that do not use them.
# Run `npm run build` first. Remove it afterwards with: docker rm -f <name>
set -e
N=${1:?container name}
P=${2:?host port}
IMG=${3:-ghcr.io/openwrt/rootfs:x86_64-23.05.5}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
[ -f "$ROOT/dist/index.html" ] || { echo "dist/ is missing: run 'npm run build' first" >&2; exit 1; }

IMG=$(sh "$HERE/router-image.sh" "$IMG")
docker run -d --name "$N" --privileged -e CMD_ENV=/sbin/init -p "127.0.0.1:$P:80" "$IMG" >/dev/null
sleep 12   # procd needs a moment to bring up ubusd/rpcd/uhttpd
IP=$(docker inspect "$N" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
GW=$(docker inspect "$N" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')

# /tmp inside the container is a tmpfs mounted after start, so copy into /root.
docker cp "$HERE/router-prep.sh" "$N:/root/router-prep.sh"
docker cp "$HERE/router-seed.sh" "$N:/root/router-seed.sh"
docker exec "$N" sh /root/router-prep.sh "$IP" "$GW"
docker exec "$N" mkdir -p /www/tl-router-ui /www/untangled
docker cp "$ROOT/dist/." "$N:/www/tl-router-ui/"
docker cp "$ROOT/openwrt/files/www/untangled/index.html" "$N:/www/untangled/"
docker cp "$ROOT/openwrt/files/usr/share/rpcd/acl.d/untangled.json" "$N:/usr/share/rpcd/acl.d/"
docker cp "$ROOT/openwrt/files/www/untangled-home.html" "$N:/www/"
docker cp "$ROOT/openwrt/files/usr/sbin/tl-router-ui-devices" "$N:/usr/sbin/"
docker cp "$ROOT/openwrt/files/etc/init.d/tl-router-ui-devices" "$N:/etc/init.d/"
docker exec "$N" sh -c 'chmod +x /usr/sbin/tl-router-ui-devices /etc/init.d/tl-router-ui-devices; /etc/init.d/tl-router-ui-devices start' || true
docker exec -e PACKAGES="$PACKAGES" "$N" sh /root/router-seed.sh >/dev/null

# Boot time varies with host load; poll up to a minute instead of failing hard.
CODE=000
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$P/tl-router-ui/" || true)
  [ "$CODE" = 200 ] && break
  sleep 5
done
echo "$N ($IP) app http $CODE"
[ "$CODE" = 200 ]
