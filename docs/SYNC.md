# Taking over changes from the original

This fork follows [bidhata/untangled](https://github.com/bidhata/untangled). Sync often: ten small merges are easier than one big one.

## Once per computer

```sh
git remote add upstream https://github.com/bidhata/untangled.git   # if it is not there yet
git config rerere.enabled true    # git remembers how you solved a conflict
```

## Every sync

1. See what is new:

   ```sh
   git fetch upstream
   git log --oneline main..upstream/main
   ```

2. Merge on a branch of its own, made from an up-to-date `main`:

   ```sh
   git switch main
   git pull
   git switch -c sync/upstream-YYYY-MM-DD
   git merge upstream/main
   ```

3. Solve the conflicts (see below), then check:

   ```sh
   sh scripts/test/names-check.sh   # old names that came back
   npm ci
   npm run check
   ```

4. Push the branch and open a pull request to `main` of **Thoiss/tl-router-ui**. GitHub proposes the original project as the target, so change that. The tests run by themselves.
5. Use **Create a merge commit**. After a squash or rebase git no longer knows what was taken over, and the next sync brings the same conflicts again.

## Conflicts

| Where | What to do |
|---|---|
| `README.md`, `site/`, `.github/workflows/`, `keys/`, `package.json` name and version | Keep ours. |
| Name in text on the screen | Take their change, write TL Router UI. |
| Package, service, feed and key names | Keep `tl-router-ui`. |
| `src/lib/parental.ts`, `src/lib/upnp.ts` and their screens | Stay removed. Look whether the change is also needed elsewhere. |
| `src/app.css` and the layout of screens | Keep our style, take over what the change does. |
| `openwrt/files/usr/share/rpcd/acl.d/untangled.json` | Combine both. Give no more access than a screen needs. `scripts/acl-probe.sh` checks it. |
| `openwrt/upstream/` | Take theirs. We do not use it. |

A new workflow of the original, or a new file with an old name, comes in without a conflict. Look at `git diff --stat main` before you push.

The tags of the original (`v0.*`) do not start a release here, but do not push them: never use `git push --tags`.
