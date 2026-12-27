<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg"><img src="site/logo.svg" alt="UnTangled" width="420"></picture>

### My personal fork of UnTangled, a web interface for OpenWrt

![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%2B-00B5E2)
![Built with Svelte 5](https://img.shields.io/badge/built%20with-Svelte%205-FF3E00)
![License](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)

<img src="docs/screenshots/fork/network-map.png" alt="Network Map in this fork" width="860">

</div>

> [!NOTE]
> **I forked [bidhata/untangled](https://github.com/bidhata/untangled) to modify it for personal use.**
> UnTangled itself is made by [Krish Paul](https://github.com/bidhata). This fork adds the changes I want on my own router. It is not an official version and comes without support.
>
> Looking for a maintained version with packages and updates? Use the **[original project](https://github.com/bidhata/untangled)**.

## What is UnTangled?

A friendly web interface for OpenWrt that runs next to LuCI, at `/untangled/`. It uses what OpenWrt already has (UCI, ubus, rpcd and uhttpd) and sends no telemetry. The [original README](https://github.com/bidhata/untangled#readme) describes all features.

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
- Live traffic per device, and a throughput history of up to 24 hours.

**Guest Network**
- Choose the bands, security, hidden SSID and channel.
- Same layout as Wireless, and next to it in the menu.
- Wireless can turn off your main network and leave the guest network on.

**Internet (WAN)**
- Set a primary and secondary DNS server for the router itself.

**DHCP**
- Address range, lease time, DNS servers, gateway and other DHCP options per network, also for the guest network.
- See which addresses are handed out, and make one fixed.

**Static Routes**
- See, add, change and turn off IPv4 and IPv6 routes, under Network.

**Firmware**
- Search for a newer OpenWrt and install it with your packages, settings and UnTangled itself (attended sysupgrade, as in LuCI).
- Installing an image file works again.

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

## Install

This fork has no package feed, so you build it yourself. You need [Node.js](https://nodejs.org/), git and SSH access to the router. Tested on OpenWrt 25.12.7.

**Router requirements:** OpenWrt 23.05 or newer and about 8 MB of free flash. The packages it needs are part of a standard 25.12 image. Older versions also need `ucode-mod-uloop`.

On your computer (Linux, macOS or WSL), with your router's address in place of `192.168.1.1`:

**1. Build**

```sh
git clone -b feat/unifi-style https://github.com/Thoiss/untangled.git
cd untangled
npm install
npm run build
```

**2. Put the files together**

```sh
mkdir -p build/www/untangled
cp -r openwrt/files/. build/
cp -r dist/. build/www/untangled/
```

**3. Copy them to the router.** The capital `-O` is needed, because OpenWrt has no SFTP server by default.

```sh
ssh root@192.168.1.1 "rm -rf /www/untangled/assets"
scp -O -r build/* root@192.168.1.1:/
```

**4. Start the service**

```sh
ssh root@192.168.1.1 "chmod +x /usr/sbin/untangled-devices /etc/init.d/untangled-devices && sh /etc/uci-defaults/90-untangled && /etc/init.d/untangled-devices enable && /etc/init.d/untangled-devices restart"
```

Open `http://192.168.1.1/untangled/` and sign in with your router account. A `Command failed … (Not found)` message in step 4 is normal the first time: the service was not running yet.

> [!WARNING]
> If you also use the original package feed, do not press **Update now** under System → Software. It installs the original version over this one.

## Develop

```sh
npm run dev                      # http://localhost:5173
ROUTER=192.168.1.1 npm run dev   # use live data from a router
npm run check                    # type check
npm run build:demo               # demo with made-up data, in dist-demo/
```

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how it works and where each screen gets its data
- [`docs/SECURITY.md`](docs/SECURITY.md): what a signed-in session can do on the router
- [`docs/PLUGINS.md`](docs/PLUGINS.md): writing a plugin
- [`scripts/test/README.md`](scripts/test/README.md): tests against a real OpenWrt image

## Credits

- **[UnTangled](https://github.com/bidhata/untangled)** by Krish Paul: the original project that this fork is built on, with thanks to [everyone credited there](https://github.com/bidhata/untangled#credits).
- **[openwrt-ap-ui](https://github.com/matuszelenak/openwrt-ap-ui)** by Matus Zelenak (GPL-2.0-or-later): the base for the UniFi-like style.
- The changes in this fork were made with the help of AI (Claude Code).

UniFi is a trademark of Ubiquiti. This project is not connected to Ubiquiti or OpenWrt.

## License

GPL-2.0-or-later, the same as the original. See [`LICENSE`](LICENSE).
