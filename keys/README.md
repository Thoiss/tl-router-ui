# Signing key

`tl-router-ui.pem` is the **public** half of the key that signs the package feed (EC, prime256v1). Routers use it to check that an update really comes from this fork. The feed also serves it at <https://thoiss.github.io/tl-router-ui/keys/tl-router-ui.pem>.

The **private** half is never in this repository. It is in two places:

- the GitHub secret `APK_KEY`, which the Release workflow signs with;
- a file on the maintainer's own computer. Keep a backup of it.

A release stops when `APK_KEY` is missing or does not belong to `tl-router-ui.pem`.

## Lost or leaked key

Make a new pair **outside** the repository:

```sh
openssl ecparam -name prime256v1 -genkey -noout -out apk-private-key.pem
openssl ec -in apk-private-key.pem -pubout -out tl-router-ui.pem
```

Put the private file in the secret, and only `tl-router-ui.pem` in this folder:

```sh
gh secret set APK_KEY --repo Thoiss/tl-router-ui < apk-private-key.pem
```

Routers still trust the old key, so they refuse updates until they get the new one: do the first install from the [README](../README.md#first-install) again.

## One-time GitHub settings

- Settings → Pages → Source: **GitHub Actions**
- Settings → Environments → `github-pages` → allow tags `v20*`
- Settings → Secrets and variables → Actions → `APK_KEY`
