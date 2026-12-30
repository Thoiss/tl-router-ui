# Security model

TL Router UI is a browser app that talks to the router's own `rpcd` over
`/ubus` (the same mechanism LuCI uses). What a logged-in session may do is
decided entirely by the rpcd ACL the package installs:
`openwrt/files/usr/share/rpcd/acl.d/untangled.json`.

## What the admin role can do

The admin role (`untangled`) is equivalent to root. Any rpcd login you grant
it can take full control of the router: it can write any UCI config (including
`rpcd` itself), set the root password, edit root's crontab, and restore a
backup over `/etc/config`. The narrow file and exec grants below keep the UI
from being used as a generic shell; they do not make the role a limited
account. Give it only to people you would give the root password.

- **UCI**: read and write any config. This is a router admin UI, so this is
  the same breadth as a full LuCI install.
- **Files and commands**: only an explicit allow-list. Every `file.read`,
  `file.write` and `file.exec` grant names an exact path or command line,
  e.g. `/etc/init.d/sqm restart`,
  `/sbin/sysupgrade -b /tmp/untangled-backup.tar.gz`, `/etc/crontabs/root`,
  `/etc/nftables.d/90-untangled-limits.nft` (bandwidth limits),
  or a narrow glob where the argument is user data: `/etc/openvpn/*.ovpn`,
  `/proc/*/mounts`, `/usr/bin/etherwake -i *`, `/bin/ping -c 3 -w 5 [!-]*`.
  There is no `/bin/sh`, no `file.list`, no `file.remove`, no generic exec.
  rpcd matches the resolved executable and then the full command line, so
  `sh -c`, `../` traversal and flag injection into the ping plugin are all
  rejected with "Access denied".
- **Updating TL Router UI itself**: the Software screen can refresh the package
  lists and upgrade the four TL Router UI packages, and nothing else. The grants
  are the exact command lines `opkg update`, `opkg list-upgradable`,
  `opkg upgrade tl-router-ui` / `tl-router-ui-full` / `tl-router-ui-mesh` / `tl-router-ui-deco` (and the apk
  equivalents, `apk add --upgrade <name>`). A second package name, another
  package, or any option (`--force-…`, `--allow-untrusted`) is rejected. The
  packages still come from the signed feed, which the router verifies as it
  does on the command line. There is no general install or remove.
- **Upgrading OpenWrt**: after a click on Search for upgrade, the browser (not the
  router) contacts the OpenWrt build server, `sysupgrade.openwrt.org` or the one set in
  `/etc/config/attendedsysupgrade`. Build firmware sends it the router's board name,
  target, version and package list. The image must match the server's SHA-256 and pass
  the router's own check before it is installed. `/lib/upgrade/keep.d/untangled-self` is
  written so that TL Router UI's own files survive the upgrade.
- **rpc-sys**: only `packagelist`, `upgrade_test`, `upgrade_start`, `upgrade_clean`
  (firmware flashing). `factory` reset is not granted.
- **cgi-io**: `upload` (firmware image / backup restore to fixed `/tmp`
  paths) and `download` (the backup archive) only.
- **`untangled.devices`**: `remove` and `allow` take a device off the network or let
  it back (Wi-Fi deny list, DHCP, firewall); `cut` ends its open connections. The only input is a MAC address, which
  the service validates. The service runs as root and is part of the core package.
- **Other ubus writes**: `luci setPassword` (router password), `network
  reload/restart`, `network.interface.* up/down`, `network.wireless up/down`,
  `session destroy`, and the `untangled.mesh` helper's methods (which rewrite
  SSID, key and 802.11r on the AP interfaces when you join or lead a mesh;
  the helper ships only with the `tl-router-ui-mesh` package).
- **`untangled.deco`** (only with the `tl-router-ui-deco` package, which brings its own
  ACL file): `configure` stores the address and the owner password of a TP-Link Deco in
  `/etc/untangled-deco.json`, readable by root only and part of a router backup. No method
  returns the password, and a new address needs it again. `refresh` starts a reading,
  `forget` removes everything. The reader refuses to send a Deco anything but reads. It does
  not check the certificate of the Deco, which is self-signed: somebody who can take over
  the address of the Deco on your network could catch the sign-in.

## What the read-only role can do

Dashboards, status, logs, `untangled.devices list/history` and `uci get system`. No file access, no exec, and
no `uci get` of `wireless`, `network` or any other config that holds
credentials (Wi-Fi keys, PPPoE passwords, WireGuard private keys).

## Transport

`tl-router-ui-full` turns on `uhttpd`'s HTTP-to-HTTPS redirect (307) with the
self-signed certificate `px5g` generates on first boot, the same way
`luci-ssl` works. The core package is HTTP-only on purpose (it pulls no TLS
library) and is meant for installs behind an existing HTTPS front-end or on a
trusted LAN. The redirect is only enabled when `uhttpd` already has an HTTPS
listener configured, so it can never lock you out of the HTTP UI.

## Package signing

The feed index (`packages.adb`) is signed with the key of this fork; the index
holds the hash of every package, so `apk` refuses a package that was altered.
The public key is in `keys/` and on the feed site under `/keys/`. Trusting it
grants nothing else. Update now works only when the feed file names this fork's
feed and no other, because the original project uses the same package names.
The version shown for a copy installed by hand comes from `version.json` on the
feed site and is not signed; it is only shown, `apk` decides what is installed.

## Verifying this yourself

The ACL is exercised against real OpenWRT rootfs containers (23.05 and
snapshot) with `scripts/acl-probe.sh`, run by the maintainer before a release
(it is not yet part of the CI workflow): an allow-list probe (every command the UI runs)
and a deny probe (`/bin/sh -c`, `/etc/shadow`, path traversal, non-granted
init scripts, `sysupgrade` with other arguments, `apk add`, `file.list`,
`file.remove`). Issues: https://github.com/Thoiss/tl-router-ui/issues
