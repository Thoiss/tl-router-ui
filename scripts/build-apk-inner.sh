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
mkdir /tmp/feed && cp -r /feed/untangled /tmp/feed/
echo "src-link untangled /tmp/feed" > feeds.conf
quiet ./scripts/feeds update untangled
quiet ./scripts/feeds install -p untangled -a
echo "CONFIG_SIGNED_PACKAGES=y" >> .config
quiet make defconfig
quiet make package/untangled/compile V=s
quiet make package/index V=s

cd bin/packages/*/untangled
ls untangled-[0-9]*.apk packages.adb > /dev/null
mkdir /tmp/trusted && cp /feed/verify.pem /tmp/trusted/untangled.pem
# The index is what carries the signature; it lists the hash of every package.
/builder/staging_dir/host/bin/apk verify --keys-dir /tmp/trusted packages.adb
cp untangled*.apk packages.adb index.json /out/
