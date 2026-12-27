#!/bin/bash
# Runs INSIDE the OpenWrt SDK container (started by build-apk.sh): builds the
# feed mounted at /feed into /out. The signing key comes in on stdin.
set -eo pipefail
cd /builder
(umask 077; tr -d '\r' > private-key.pem)
[ -s private-key.pem ] || { echo "no signing key on stdin" >&2; exit 1; }
staging_dir/host/bin/openssl ec -in private-key.pem -pubout -out public-key.pem 2>/dev/null
cmp public-key.pem /feed/verify.pem || { echo "the signing key does not belong to the public key" >&2; exit 1; }

quiet() { "$@" > /tmp/build.log 2>&1 || { tail -60 /tmp/build.log; exit 1; }; }
mkdir /tmp/feed && cp -r /feed/tl-router-ui /tmp/feed/
# The SDK does not accept a dash in the name of a feed.
echo "src-link tl_router_ui /tmp/feed" > feeds.conf
quiet ./scripts/feeds update tl_router_ui
quiet ./scripts/feeds install -p tl_router_ui -a
echo "CONFIG_SIGNED_PACKAGES=y" >> .config
quiet make defconfig
quiet make package/tl-router-ui/compile V=s
quiet make package/index V=s

cd bin/packages/*/tl_router_ui
ls tl-router-ui-[0-9]*.apk packages.adb > /dev/null
mkdir /tmp/trusted && cp /feed/verify.pem /tmp/trusted/tl-router-ui.pem
# The index is what carries the signature; it lists the hash of every package.
/builder/staging_dir/host/bin/apk verify --keys-dir /tmp/trusted packages.adb
cp tl-router-ui*.apk packages.adb index.json /out/
