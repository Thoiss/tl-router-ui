# OpenWRT packages for TL Router UI. Build the SPA first (npm run build), copy
# dist/ into ./files/www/tl-router-ui/, then build in an OpenWRT buildroot/SDK.
#
# Three packages from one source:
#   untangled       - minimal core: serve the UI + ubus/auth (HTTP). Tiny.
#   untangled-full  - core + Wi-Fi scan, firmware/backup, WoL, HTTPS by default.
#   untangled-mesh  - mesh backend (rpcd helper + dawn/umdns); payload in files-mesh/.
# Payload dirs: files/ (core), files-full/ (uci-defaults for -full), files-mesh/.
include $(TOPDIR)/rules.mk

PKG_NAME:=untangled
PKG_VERSION:=2026.12.1
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later
# Fork of UnTangled by Krish Paul, https://github.com/bidhata/untangled
PKG_MAINTAINER:=Thoiss <https://github.com/Thoiss/tl-router-ui>

include $(INCLUDE_DIR)/package.mk

define Package/untangled
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=TL Router UI web interface (core)
  URL:=https://github.com/Thoiss/tl-router-ui
  # Minimal: serve static files + /ubus, with session auth and file ops.
  DEPENDS:=+uhttpd +uhttpd-mod-ubus +rpcd +rpcd-mod-file +rpcd-mod-luci \
	+ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci +ucode-mod-uloop
  PKGARCH:=all
endef

define Package/untangled/description
  A modern, offline, dual-audience web UI for OpenWRT (an alternative to LuCI).
  Prebuilt static SPA served by uhttpd over ubus/rpcd. HTTP-only minimal install;
  add 'untangled-full' (or the individual packages) for HTTPS, Wi-Fi scan and
  firmware/backup.
endef

define Package/untangled-full
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=TL Router UI web interface (full feature set)
  URL:=https://github.com/Thoiss/tl-router-ui
  # Pulls the optional capabilities. HTTPS needs a TLS stack + self-signed cert
  # generator. `px5g` is a real virtual name (every px5g-* variant PROVIDES it).
  # The TLS library has NO such name: libustream-{mbedtls,openssl,wolfssl} only
  # provide their own names, so `+libustream-ssl` (tried in 0.1.14) made this
  # package uninstallable everywhere ("cannot find dependency libustream-ssl"),
  # and hard-depending on -mbedtls clashes on openssl/wolfssl images such as
  # FriendlyWrt (issue #2: both own /lib/libustream-ssl.so). So no TLS-library
  # dependency at all: stock images already carry one, and 91-untangled-https
  # only turns the HTTPS redirect on when /lib/libustream-ssl.so exists.
  DEPENDS:=+untangled +rpcd-mod-iwinfo +rpcd-mod-rpcsys +rpcd-mod-luci +px5g +cgi-io +etherwake
  PKGARCH:=all
endef

define Package/untangled-full/description
  Meta-package (pulls in the core UI plus the extras below; the small package
  size is expected). TL Router UI core plus Wi-Fi scan/association info, firmware
  upgrade (rpc-sys + cgi-io), Wake-on-LAN (etherwake), and HTTPS by default
  (self-signed cert via px5g; plain HTTP redirects to HTTPS).

  Optional feature screens install their backing package on demand (each
  degrades to an "install X" prompt when absent): QoS -> sqm-scripts,
  Dynamic DNS -> ddns-scripts, Dual WAN -> mwan3,
  USB file sharing -> ksmbd (or samba4), media server -> minidlna,
  ad/threat blocking -> adblock/banip, usage history -> vnstat + nlbwmon.
  Mesh Wi-Fi -> the separate 'untangled-mesh' package.
endef

define Package/untangled-mesh
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=TL Router UI Mesh Wi-Fi (backend)
  URL:=https://github.com/Thoiss/tl-router-ui
  # Device-side helper for the Mesh Wi-Fi screen (which ships in the core UI and
  # degrades gracefully until this is installed). dawn = seamless 802.11r/k/v
  # roaming; umdns = mesh node discovery. For a WIRELESS 802.11s backhaul also
  # install a mesh-capable wpad (e.g. wpad-mesh-mbedtls); wired backhaul needs
  # nothing extra.
  # ucode + its fs module do the join code's base64 (no `base64` applet on
  # stock images); both are already installed wherever firewall4 is.
  DEPENDS:=+untangled +dawn +umdns +ucode +ucode-mod-fs
  PKGARCH:=all
endef

define Package/untangled-mesh/description
  Backend for TL Router UI Mesh Wi-Fi: an rpcd helper (untangled.mesh) plus the
  roaming (dawn) and discovery (umdns) daemons. The mesh UI is part of the core
  package and appears as soon as this helper is present.
endef

# The SPA is prebuilt with Vite; nothing to compile in the buildroot.
define Build/Compile
endef

# Runs before the files are unpacked, on installs and upgrades. apk never
# overwrites a file in /etc that it does not own: it puts the new one next to it
# as *.apk-new. So files that were copied by hand go first. The service stops
# too, or procd would keep the old program running. Settings are not touched.
# Up to 2026.12.1 the page itself was in /www/untangled, which now only refers to
# /www/tl-router-ui: apk removes its own old files, hand copies are removed here.
define Package/untangled/preinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ -x /etc/init.d/untangled-devices ] && /etc/init.d/untangled-devices stop 2>/dev/null
rm -f /etc/init.d/untangled-devices /etc/uci-defaults/90-untangled
rm -f /etc/init.d/untangled-devices.apk-new /etc/uci-defaults/90-untangled.apk-new
[ "$${PKG_UPGRADE}" = 1 ] && exit 0
rm -rf /www/tl-router-ui/assets /www/untangled/assets /www/untangled/plugins/mesh /www/untangled/plugins/ping
rm -f /www/untangled/plugins/index.json
rmdir /www/untangled/plugins 2>/dev/null
exit 0
endef

define Package/untangled/install
	$(INSTALL_DIR) $(1)/www/tl-router-ui $(1)/www/untangled
	$(CP) ./files/www/tl-router-ui/. $(1)/www/tl-router-ui/
	# The old address, refers to the new one.
	$(INSTALL_DATA) ./files/www/untangled/index.html $(1)/www/untangled/index.html
	# Opt-in "default page": Administration can put this first in uhttpd's
	# index_page list so http://router/ opens TL Router UI (LuCI untouched).
	$(INSTALL_DATA) ./files/www/untangled-home.html $(1)/www/untangled-home.html
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/untangled.json $(1)/usr/share/rpcd/acl.d/untangled.json
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/90-untangled $(1)/etc/uci-defaults/90-untangled
	# Service behind Devices, the throughput history and per-device traffic.
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./files/usr/sbin/untangled-devices $(1)/usr/sbin/untangled-devices
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/untangled-devices $(1)/etc/init.d/untangled-devices
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/untangled $(1)/lib/upgrade/keep.d/untangled
endef

# Meta-package: no files, just dependencies.
define Package/untangled-full/install
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files-full/etc/uci-defaults/91-untangled-https $(1)/etc/uci-defaults/91-untangled-https
endef

# Mesh backend: rpcd helper + first-boot defaults. (ACL methods are granted in
# the core untangled.json, so no extra ACL file here.)
define Package/untangled-mesh/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files-mesh/usr/libexec/rpcd/untangled.mesh $(1)/usr/libexec/rpcd/untangled.mesh
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files-mesh/etc/uci-defaults/92-untangled-mesh $(1)/etc/uci-defaults/92-untangled-mesh
endef

$(eval $(call BuildPackage,untangled))
$(eval $(call BuildPackage,untangled-full))
$(eval $(call BuildPackage,untangled-mesh))
