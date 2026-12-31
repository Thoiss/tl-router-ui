# Tests against a real OpenWRT image

These scripts check TL Router UI against a real OpenWRT root filesystem running in
docker (procd, ubusd, rpcd, uhttpd, fw4 — the real services, not a mock). GitHub
runs them on every pull request and before every release (workflow **Tests**).

## One-time setup

```sh
docker pull ghcr.io/openwrt/rootfs:x86_64-23.05.5
npm i --no-save playwright-core && npx playwright-core install chromium
```

## Run everything

```sh
scripts/test/run.sh                 # container "untangled-test" on port 18080
scripts/test/run.sh mybox 18090     # or pick a name and port
docker rm -f untangled-test         # when done

# the same checks on the apk-based 25.12 line
scripts/test/run.sh box25 18082 ghcr.io/openwrt/rootfs:x86_64-25.12.6
```

A package that the OpenWrt feed does not have is named in a warning, and the rest
is still installed. Without `samba4-server` (25.12.7 has none) the SMB checks show
`SKIP`.

`run.sh` builds the app, boots a fresh router, and runs three suites. It exits
non-zero if any check fails and leaves the container running so you can look
(`http://127.0.0.1:18080/tl-router-ui/`, login `ut` / `test1234`).

| Suite | What it does |
|---|---|
| `lib-checks.cjs` | Calls the app's own library code (`src/lib`, bundled for Node via `lib-entry.ts`) against the router's `/ubus`, then reads the result back with `uci`, `fw4`, `mwan3`. Covers Extend Wi-Fi config + rollback, WireGuard client, Dual WAN, IPv6 relay, LAN DNS, fixed-IP conflicts, device block, SMB sharing, input validators. |
| `ui-validation.cjs` | Drives the real UI in headless Chromium: LAN, WAN and port-forward forms refuse bad input; the Extend Wi-Fi screen reports a failed scan cleanly. |
| `ui-checks.cjs` | UI regressions: session restore, scheduled reboot file, time zone, config backup download, failed-save isolation, USB sharing guard, DDNS provider, Network Doctor, logout. Runs last: it removes `dhcp.lan` to force a failed save and restarts rpcd. |

## The Update now check

```sh
scripts/test/update-check.sh
```

Copies version S to a fresh OpenWrt 25.12 with the command from the README, then
presses **Check for updates → Update now** in a browser: S → A → B. It also
checks that every file was replaced, no `.apk-new` files stay behind, settings
survive, and that a wrong signature or the feed of the original project is
refused. The feed is a copy of the real site inside the machine, with throwaway
keys.

## The Deco check

```sh
scripts/test/deco-check.sh                # container "deco-test" on port 18081
docker rm -f deco-test deco-test-fake     # when done
```

Boots a clean OpenWrt 25.12 with the files of `tl-router-ui-deco` and a pretend Deco
(`fake-deco.py`, made-up devices, password `test1234`), and checks the reading, a wrong
password, the grants, and that the Deco gets nothing but reads. A real Deco is not needed.
`node scripts/test/deco-map.mjs` checks which devices the Network Map and Devices put behind
a Deco, and that those on the router's own Wi-Fi stay there.

## Other scripts

- `router-image.sh <image> [python]` — prepares the image of the test routers: a log
  service that cannot hang on the kernel log of this machine and, for the Deco check,
  Python.
- `router-boot.sh <name> <port> [image]` — just boot and seed a router with the
  current `dist/` (what `run.sh` uses). Handy for poking at a screen by hand.
- `router-prep.sh`, `router-seed.sh` — run inside the container by
  `router-boot.sh`: networking so the host can reach it, then packages and
  synthetic state (two fake radios, a second WAN, an IPv6 WAN, a tmpfs "drive").
- `../build-apk.sh <version> <outdir> < private-key.pem` — build the signed feed
  with the OpenWrt SDK, as the release does.
- `names-check.sh` — finds names of the original project that a merge brought back.
- `feed-check.sh [version]` — installs the published release on a clean router, as
  the README says, and checks the real feed and key. The release runs it last.
- `feed-install-apk.sh` — run inside a 25.12 router after a release to prove the
  published feed installs without copying files first.
- `../acl-probe.sh <name>` — the rpcd ACL allow/deny suite. It logs in with an
  empty root password, so run it on a router whose root password is unset
  (`docker exec <name> passwd -d root`).

## What this cannot cover

The container has no Wi-Fi hardware and one real uplink. Scanning and joining a
network, roaming, mesh between two routers, mwan3 failover between two live
connections, and IPv6 relay with a real ISP prefix still need a physical router
(`ROUTER=<ip> npm run dev`).

Things worth knowing when adding checks:

- netifd bridges the container's `eth0` into `br-lan` on first boot and drops
  docker's address; `router-prep.sh` turns `eth0` into a static `wan` instead.
- `docker cp` into the container's `/tmp` is lost (tmpfs); copy into `/root`.
- A DMZ rule sends all inbound WAN traffic elsewhere, which here includes your
  own connection to the test router. Remove it with `docker exec`.
- An install script that reloads rpcd (`tl-router-ui`, `tl-router-ui-mesh`) makes
  uhttpd drop or hang the reply to the call that started it; judge the result
  by reading state back, never by waiting on that call.
- All packaged files carry the SDK's fixed build date and opkg overwrites in
  place, so `index.html` keeps the same ETag across versions unless the
  install script touches it (it does, since 0.1.17).
- `apk upgrade <name>` does nothing for a package installed from a local
  `.apk` file (pinned in `/etc/apk/world`); `apk add --upgrade <name>` works.
- `grep -c` exits 1 on a zero count; the suites append `; true` to every command.
