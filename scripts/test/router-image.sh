#!/bin/sh
# usage: scripts/test/router-image.sh <image> [python]
# Prepares an OpenWrt image for the test routers and prints its name:
# - Its log service does not read the kernel log. A container shares that with the
#   machine it runs on, and a line can be read once: when the machine's own log
#   service is first, logd waits forever and every service that logs (network,
#   firewall) hangs with it.
# - python: with the packages of tl-router-ui-deco, downloaded once for all routers.
set -e
IMG=${1:?image}
TAG=tl-test-router:$(printf '%s' "$IMG $2" | cksum | cut -d' ' -f1)
{
  echo "FROM $IMG"
  cat <<'EOF'
RUN grep -q 'bind /dev/null' /etc/init.d/log || sed -i "1a grep -q ' /proc/kmsg ' /proc/mounts || mount --bind /dev/null /proc/kmsg" /etc/init.d/log
EOF
  # OpenWrt's download servers sometimes cut a file off, and apk then still ends with 0.
  [ "$2" != python ] || cat <<'EOF'
RUN mkdir -p /var/lock /var/run /tmp; for i in 1 2 3 4 5; do \
  apk update; apk add python3-light python3-requests python3-cryptography; apk fix; \
  python3 -c "import requests, ssl; from cryptography.hazmat.primitives.ciphers import Cipher" && exit 0; \
  done; echo "could not install Python"; exit 1
EOF
} | docker build -t "$TAG" - >&2
echo "$TAG"
