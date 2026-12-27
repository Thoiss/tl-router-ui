#!/bin/sh
# Runs inside an OpenWrt 25.12 router: install from the published, signed feed
# without copying files first. Use after a release to prove the feed installs.
wget -q -O /etc/apk/keys/tl-router-ui.pem https://thoiss.github.io/tl-router-ui/keys/tl-router-ui.pem
echo 'https://thoiss.github.io/tl-router-ui/25.12/packages.adb' > /etc/apk/repositories.d/tl-router-ui.list
grep -h VERSION= /etc/os-release | head -1
apk update 2>&1 | tail -1
apk add tl-router-ui 2>&1 | grep -E "tl-router-ui|ERROR|WARNING|OK:" | tail -8
apk list --installed 2>/dev/null | grep '^tl-router-ui'
sleep 3
ubus list untangled.devices
