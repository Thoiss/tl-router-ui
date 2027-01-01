# TL Router UI

Personal fork of [UnTangled](https://github.com/bidhata/untangled): a Svelte 5 web interface for OpenWrt 25.12, served by uhttpd at `/tl-router-ui/`. `origin` is Thoiss/tl-router-ui, `upstream` is the original. Pull requests go to `main` of `origin`, never to the original.

## Keep syncing easy

- Put new features in new files (`src/lib/<name>.ts`, `src/screens/<Name>.svelte`, `src/components/`). In files of the original, change as few lines as possible.
- Do not reformat, reorder or rename code of the original without a reason.
- Taking over changes: follow [docs/SYNC.md](docs/SYNC.md). Always a merge commit, no squash or rebase.

## Names

What people see is **TL Router UI** or `tl-router-ui`: text, web address, download, packages, service (`tl-router-ui-devices`), feed and key.

These internal names stay `untangled`. Renaming them loses settings or access on routers, and gives conflicts:

- ubus objects `untangled.devices`, `untangled.mesh` and `untangled.deco`
- the ACL file and groups `untangled`, `untangled-readonly`
- `/etc/untangled-devices.json`, `/etc/untangled-deco.json`, `keep.d/untangled`, `/www/untangled-home.html`
- names inside uci, nftables, mwan3, crontab and browser storage; the USB share `UnTangled`
- `/www/untangled/`, which refers to the new address
- the credits to UnTangled and Krish Paul, which also have to stay for the license

`scripts/test/names-check.sh` finds old names that came back.

## Add a screen

1. Data and commands in `src/lib/<name>.ts`, the page in `src/screens/<Name>.svelte`.
2. Menu item in `src/lib/nav.ts`, page in `src/components/Shell.svelte`.
3. Every new command, file or uci config needs a grant in `openwrt/files/usr/share/rpcd/acl.d/untangled.json`, as narrow as possible, and a line in `scripts/acl-probe.sh`.
4. Made-up data in `src/lib/mockUbus.ts`, so the demo works.
5. A check in `scripts/test/lib-checks.cjs` that reads the result back from the router.
6. A line in the README under "What I changed".

## Add a plugin

- List it in `public/plugins/index.json`. `src/lib/plugins.ts` then loads it with the version behind its address (`deco.js?v=2027.1.1`), so browsers fetch the new file after an update. Never load a plugin another way without that version.
- A plugin that loads files of its own has to pass the version on. See [docs/PLUGINS.md](docs/PLUGINS.md).

## Tests

- Quick: `sh scripts/test/names-check.sh`, `npm run check`, `npm run build`, `node scripts/test/devices-service.mjs`.
- On a real OpenWrt in docker (linux or WSL): `scripts/test/run.sh`, `scripts/test/update-check.sh`, `scripts/acl-probe.sh`. See [scripts/test/README.md](scripts/test/README.md).
- GitHub runs all of these on a pull request.
- The first install command in the README is run word for word by the tests. Change them together.

## Release

See "Make a release" in the README. The version comes from the tag (year.month.number). Never commit a private key.
