#!/bin/sh
# usage: scripts/test/names-check.sh
# A merge from the original project can bring its names back without a conflict.
# This finds them. Names that stay on purpose are listed in CLAUDE.md.
cd "$(dirname "$0")/../.." || exit 1
bad=0
look() { # <what> <pattern> <lines that are fine> <paths...>
  what=$1 pat=$2 fine=$3; shift 3
  hits=$(git grep -nIE "$pat" -- "$@" | grep -vE "$fine")
  [ -z "$hits" ] && { echo "PASS  $what"; return; }
  echo "FAIL  $what"; echo "$hits" | cut -c1-200 | sed 's/^/      /'; bad=1
}
look "the interface says TL Router UI" 'UnTangled' \
  "^src/components/Sidebar\.svelte:.*Fork of|^src/lib/usb\.ts:.*SHARE_NAME = " src public index.html
look "package, service, feed and key have our name" \
  '(apk (add|del|upgrade)|opkg (install|upgrade|remove))[a-z -]* untangled|DEPENDS:=\+untangled|Package/untangled|PKG_NAME:=untangled|init\.d/untangled|sbin/untangled|9[0-2]-untangled(-https|-mesh)?([^-a-z]|$)|(keys|repositories\.d)/untangled\.' \
  '^(openwrt/Makefile|openwrt/files/etc/uci-defaults/90-tl-router-ui|README\.md|scripts/test/(update-check\.(sh|cjs)|names-check\.sh)):|^docs/egm/' \
  . ':!openwrt/upstream'
look "updates and links go to this fork" 'bidhata\.github\.io|github\.com/bidhata/untangled/releases' '^$' src openwrt/files openwrt/files-full openwrt/files-mesh openwrt/files-deco openwrt/tl-router-ui.list public
for f in openwrt/files/etc/init.d/untangled-devices openwrt/files/usr/sbin/untangled-devices openwrt/files/etc/uci-defaults/90-untangled \
  src/screens/ParentalControls.svelte src/screens/Upnp.svelte; do
  [ -e "$f" ] && { echo "FAIL  $f is back"; bad=1; }
done
[ $bad = 0 ] && echo "=== NAMES OK ==="
exit $bad
