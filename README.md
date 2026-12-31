<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg"><img src="site/logo.svg" alt="TL Router UI" width="420"></picture>

### A web interface for OpenWrt, my personal fork of UnTangled

![OpenWrt](https://img.shields.io/badge/OpenWrt-25.12-00B5E2)
![Built with Svelte 5](https://img.shields.io/badge/built%20with-Svelte%205-FF3E00)
![License](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)

<img src="docs/screenshots/fork/network-map.png" alt="Network Map in this fork" width="860">

</div>

> [!NOTE]
> **I forked [bidhata/untangled](https://github.com/bidhata/untangled) to modify it for personal use.**
> UnTangled itself is made by [Krish Paul](https://github.com/bidhata). This fork adds the changes I want on my own router. It is not an official version and comes without support.
>
> Looking for the maintained version, also for older OpenWrt versions? Use the **[original project](https://github.com/bidhata/untangled)**.

## What is TL Router UI?

A friendly web interface for OpenWrt that runs next to LuCI, at `/tl-router-ui/`. It uses what OpenWrt already has (UCI, ubus, rpcd and uhttpd) and sends no telemetry. The [original README](https://github.com/bidhata/untangled#readme) describes all features.

## What I changed

**Look**
- UniFi-like style on every screen, in light and dark.
- The menu is grouped by task: Overview, Wi-Fi, Network, Security and System.

**Devices**
- Search, and sorting on every column.
- A fixed IP that is already in use is refused, with a message that says who has it.
- A primary and secondary DNS server per device. The router hands it out and also redirects devices that have their own DNS server built in.
- Blocking internet also ends the connections a device already has open.
- See when a device was first seen.
- Devices can be removed from the network.

**Traffic**
- Bandwidth limits per device or per network, without extra packages.
- Live traffic per device and interface: choose one next to the graph, and sort the lists by any column. And a throughput history of up to 24 hours.

**Guest Network**
- Choose the bands, security, hidden SSID and channel.
- Same layout as Wireless, and next to it in the menu.
- Wireless can turn off your main network and leave the guest network on.

**Deco**
- See which device is on which unit of a TP-Link Deco mesh, with the channels and the state of every unit. The Network Map shows the units too, with their devices under them, and Devices shows the unit under Last network. Only looks, changes nothing. Needs an extra package: see [TP-Link Deco](#tp-link-deco-optional).

**Internet (WAN)**
- Set a primary and secondary DNS server for the router itself.

**LAN**
- Choose which network each port belongs to.
- Add, change and remove networks next to your main one, for example for a TV box. Choose per network if it has internet and if it can reach your own devices.

**DHCP**
- Address range, lease time, DNS servers, gateway and other DHCP options per network, also for the guest network.
- See which addresses are handed out, and make one fixed.

**Static Routes**
- See, add, change and turn off IPv4 and IPv6 routes, under Network.

**Firmware**
- Search for a newer OpenWrt and install it with your packages, settings and TL Router UI itself (attended sysupgrade, as in LuCI).
- Installing an image file works again.

**Software**
- Update now uses this fork's own signed feed, and also takes over a copy that was installed by hand.

**Removed**
- The UPnP and Parental Controls screens.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/fork/devices.png" alt="Devices"><br><b>Devices.</b> Fixed IP and DNS server per device.</td>
    <td width="50%"><img src="docs/screenshots/fork/bandwidth-limits.png" alt="QoS and Bandwidth"><br><b>QoS &amp; Bandwidth.</b> Limits per device or network.</td>
  </tr>
</table>

<sub>All screenshots use made-up demo data.</sub>

## Good to know

- **Encrypted DNS** (DoH, DoT) on a device gets past its DNS setting. Turn it off on the device itself.
- **Bandwidth limits need flow offloading to be off.** The page warns you when it is on.
- **A single LAN port or Wi-Fi name** can only be limited when it has its own network, such as a guest network.
- **Testing** was done in OpenWrt containers, not on a range of physical routers. The IPv6 rules load, but were not tested with real IPv6 traffic.

## First install

You need OpenWrt 25.12 on the router, SSH access and about 8 MB of free flash. The commands work in Windows PowerShell and in any other terminal. Use your router's address in place of `192.168.1.1`.

**1. Download** `tl-router-ui.tar.gz` from the [latest release](https://github.com/Thoiss/tl-router-ui/releases/latest) and open a terminal in that folder:

```powershell
cd ~/Downloads
```

**2. Copy it to the router**

```powershell
scp -O tl-router-ui.tar.gz root@192.168.1.1:/tmp/
```

If `scp` does not know the option `-O`, leave it out: older versions need nothing special.

**3. Unpack and start**

```powershell
ssh root@192.168.1.1 "apk del untangled untangled-full untangled-mesh >/dev/null 2>&1; rm -rf /www/tl-router-ui/assets /www/untangled/assets && tar -xzf /tmp/tl-router-ui.tar.gz -C / && sh /etc/uci-defaults/90-tl-router-ui && /etc/init.d/tl-router-ui-devices enable && /etc/init.d/tl-router-ui-devices restart"
```

**4. Open** `http://192.168.1.1/tl-router-ui/` and sign in with your router account. The old address `/untangled/` sends you there too.

**5. Press Update now once** under System → Software. This installs TL Router UI as a package, so the router keeps track of it from then on.

**Coming from version 2026.12.1, an older copy or the original project?** Do these same steps once. Update now in the old version cannot do it, because the package had another name then. The steps remove the old package, service and feed. Your settings stay as they are.

Some internal names, such as `/etc/untangled-devices.json`, are still those of the original project. That keeps your settings, and makes it easier to take over changes from the original.

## Update

System → Software → **Check for updates** → **Update now**. The page reloads when it is done, and your settings are not changed.

- Updates come from [this fork's own feed](https://thoiss.github.io/tl-router-ui/), and the router checks their signature.
- The package has its own name, so an update of the original project cannot replace this version. Do not install the two side by side: they share files.
- After a firmware upgrade TL Router UI may say "copied by hand" again. Press Update now once more.

**Going back.** Remove TL Router UI first, then do the first install with the file of an [older release](https://github.com/Thoiss/tl-router-ui/releases). Version 2026.12.1 has other file names and the address `/untangled/`: follow [its own README](https://github.com/Thoiss/tl-router-ui/tree/v2026.12.1#first-install). Do not press Update now then: it brings back the newest version. Your settings stay.

```powershell
ssh root@192.168.1.1 "/etc/init.d/tl-router-ui-devices stop; apk del tl-router-ui tl-router-ui-full tl-router-ui-mesh tl-router-ui-deco; rm -f /etc/apk/repositories.d/tl-router-ui.list /etc/apk/keys/tl-router-ui.pem"
```

## TP-Link Deco (optional)

The Deco screen comes with TL Router UI, but the part that reads your Decos is a package of its own. Update now never adds packages, so install it once. It needs TL Router UI installed as a package (step 5 above) and about 35 MB of free flash, most of it for Python.

**1. Install the package**

```powershell
ssh root@192.168.1.1 "apk update && apk add tl-router-ui-deco"
```

**2. Sign out of TL Router UI and sign in again.** Only then does your session have the rights for the Deco.

**3. Connect.** Open **Deco**, fill in the address of the main Deco and the owner password of your TP-Link account in the Deco app, and press **Connect**.

- The router reads the Decos every five minutes and changes nothing on them. Update now keeps this package up to date too.
- A Deco allows one owner at a time, so a reading can sign you out of the Deco app. A separate manager account for the app prevents that.
- The password is stored on the router in a file that only root can read. A backup of the router holds it too.

**Removing it.** Press **Connection** and then **Disconnect** on the Deco screen, which also deletes the password. Then remove the package:

```powershell
ssh root@192.168.1.1 "apk del tl-router-ui-deco"
```

## Make a release

1. Merge your changes into `main`. The workflow **Tests** has to pass.
2. Tag that commit with year.month.number, higher than the last one:

```powershell
git tag v2026.12.2
```

```powershell
git push origin v2026.12.2
```

The workflow **Release** runs all tests again, signs the packages and publishes the feed. Then it installs the published version on a clean OpenWrt as a last check. It stops when a test fails, or when the secret `APK_KEY` is missing or does not match [`keys/tl-router-ui.pem`](keys/tl-router-ui.pem). About the key: [`keys/README.md`](keys/README.md).

## Develop

```sh
npm run dev                      # http://localhost:5173
ROUTER=192.168.1.1 npm run dev   # use live data from a router
npm run check                    # type check
npm run build:demo               # demo with made-up data, in dist-demo/
```

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how it works and where each screen gets its data
- [`docs/SECURITY.md`](docs/SECURITY.md): what a signed-in session can do on the router
- [`docs/SYNC.md`](docs/SYNC.md): taking over changes from the original project
- [`docs/PLUGINS.md`](docs/PLUGINS.md): writing a plugin
- [`scripts/test/README.md`](scripts/test/README.md): tests against a real OpenWrt image

## Credits

- **[UnTangled](https://github.com/bidhata/untangled)** by Krish Paul: the original project that this fork is built on, with thanks to [everyone credited there](https://github.com/bidhata/untangled#credits).
- **[openwrt-ap-ui](https://github.com/matuszelenak/openwrt-ap-ui)** by Matus Zelenak (GPL-2.0-or-later): the base for the UniFi-like style.
- The changes in this fork were made with the help of AI (Claude Code).

UniFi is a trademark of Ubiquiti. This project is not connected to Ubiquiti or OpenWrt.

## License

GPL-2.0-or-later, the same as the original. See [`COPYRIGHT`](COPYRIGHT) and [`LICENSE`](LICENSE).
