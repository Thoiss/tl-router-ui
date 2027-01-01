// usage: node update-check.cjs <workdir> <container> <port> <S> <A> <B>   (update-check.sh does this)
// Serves the test feed and presses the buttons of System -> Software in a browser.
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const [, , W, C, PORT, S, A, B] = process.argv;

const sh = (cmd) => {
  try { return execFileSync('docker', ['exec', C, 'sh', '-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim(); }
  catch (e) { return `${e.stdout}${e.stderr}`.trim(); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (name, pass, info = '') => {
  if (!pass) failed++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${info && !pass ? `\n        ${String(info).replace(/\n/g, '\n        ')}` : ''}`);
};

// ---- the feed: https://thoiss.github.io/tl-router-ui/25.12/
let serving = 'A';
const feed = https.createServer({ key: fs.readFileSync(`${W}/tls.key`), cert: fs.readFileSync(`${W}/tls.crt`) }, (req, res) => {
  const m = req.url.match(/^\/tl-router-ui\/25\.12\/([\w.-]+)$/);
  const file = m && path.join(W, `feed-${serving}`, m[1]);
  if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'access-control-allow-origin': '*', 'content-length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});

// ---- the router
const LIST = '/etc/apk/repositories.d/tl-router-ui.list';
const OURS = 'https://thoiss.github.io/tl-router-ui/25.12/packages.adb';
const THEIRS = 'https://bidhata.github.io/untangled/snapshot/packages.adb';
const setFeed = (...lines) => sh(`printf '%s\\n' ${lines.map((l) => `'${l}'`).join(' ')} > ${LIST}`);
const installed = () => sh("apk list --installed 2>/dev/null | sed -n 's/^\\(tl-router-ui[a-z-]*-[0-9][^ ]*\\) .*/\\1/p'");
const pid = () => sh('pgrep -f "ucode.*tl-router-ui-devices" | head -1');
const settings = () => sh('cd /etc/config && for c in *; do uci -q show "$c"; done | sort | sha256sum; cat /etc/passwd /etc/shadow | sha256sum');
const stateOfFiles = () => sh('sha256sum /etc/init.d/tl-router-ui-devices /usr/sbin/tl-router-ui-devices /www/tl-router-ui/index.html');

function filesMatch(version) {
  const root = `${W}/tree-${version}`, wrong = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const files = walk(root).map((f) => f.slice(root.length));
  const have = Object.fromEntries(sh(`sha256sum ${files.join(' ')}`).split('\n').map((l) => l.split(/\s+/).reverse()));
  for (const f of files) if (have[f] !== crypto.createHash('sha256').update(fs.readFileSync(root + f)).digest('hex')) wrong.push(f);
  return { count: files.length, wrong };
}

(async () => {
  // Any free port: 443 can be taken on this machine. The browser and the router
  // still ask for https://thoiss.github.io and are led to that port.
  await new Promise((done, fail) => feed.once('error', fail).listen(0, '0.0.0.0', done));
  const feedPort = feed.address().port;
  const nat = sh(`ip=$(sed -n 's/ thoiss.github.io$//p' /etc/hosts) && nft "add table ip testfeed; add chain ip testfeed out { type nat hook output priority -100; }; add rule ip testfeed out ip daddr $ip tcp dport 443 dnat to $ip:${feedPort}" && echo done`);
  if (nat !== 'done') throw new Error(`the router cannot be led to the test feed: ${nat}`);
  const browser = await chromium.launch({ channel: process.env.BROWSER || undefined, args: [`--host-resolver-rules=MAP thoiss.github.io 127.0.0.1:${feedPort}`] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true })).newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const panel = page.locator('.panel:has(h2:text-is("TL Router UI updates"))');
  const shot = (n) => page.screenshot({ path: `${W}/${n}.png` });

  // The old address, as in a bookmark or on the page of an older version.
  await page.goto(`http://127.0.0.1:${PORT}/untangled/?updated=1#software`);
  await page.waitForURL((u) => u.pathname === '/tl-router-ui/');
  ok('the old address refers to the new one, query and screen included', page.url().endsWith('/tl-router-ui/?updated=1#software'), page.url());
  await page.fill('input[autocomplete="username"]', 'ut');
  await page.fill('input[type="password"]', 'test1234');
  await page.press('input[type="password"]', 'Enter');
  await page.waitForSelector('.sidebar');

  const check = async (name) => {
    await page.evaluate(() => { location.hash = '#map'; });
    await page.waitForTimeout(300);
    await page.evaluate(() => { location.hash = '#software'; });
    await panel.locator('button:text-is("Check for updates")').click();
    await panel.locator('button:text-is("Check again"), button:text-is("Update now")').first().waitFor({ timeout: 90000 });
    await shot(name);
    return (await panel.innerText()).replace(/\s+/g, ' ');
  };
  const refuses = async (title, name, want) => {
    const before = [installed(), stateOfFiles()].join('\n');
    const txt = await check(name);
    ok(`${title}: says why`, want.test(txt), txt);
    ok(`${title}: no Update now button, nothing changed`, !/Update now/.test(txt) && [installed(), stateOfFiles()].join('\n') === before, txt);
  };
  const update = async (version, name, want) => {
    const before = settings(), oldPid = pid(), url = page.url();
    const txt = await check(name);
    ok(`offers version ${version}`, txt.includes(`Version ${version} is available`) && want.test(txt), txt);
    await panel.locator('button:text-is("Update now")').click();
    try { await page.waitForURL((u) => /[?&]updated=\d+/.test(u.search) && u.search !== new URL(url).search, { timeout: 120000 }); }
    catch { await shot(`${name}-failed`); ok('the update finishes', false, await panel.innerText()); return; }
    await page.waitForSelector('.nav-foot', { timeout: 30000 });
    await wait(3000);
    await shot(`${name}-after`);
    ok(`apk has version ${version}`, installed() === `tl-router-ui-${version}-r1`, installed());
    const f = filesMatch(version);
    ok(`all ${f.count} files are those of ${version}, the init script too`, !f.wrong.length, f.wrong.join('\n'));
    const left = sh("find /etc /lib /usr /www -name '*.apk-new' -o -name '.apk.*' | grep -v '^/lib/apk'");
    ok('no .apk-new files left behind', !left, left);
    ok('one set of page files', sh("ls /www/tl-router-ui/assets | sed 's/.*[.]//' | sort | xargs") === 'css js svg', sh('ls /www/tl-router-ui/assets'));
    ok('only the reference is left at the old address', sh('find /www/untangled -type f') === '/www/untangled/index.html', sh('find /www/untangled'));
    ok('the page runs the new version, still signed in', (await page.innerText('.nav-foot')).includes(version), await page.innerText('.nav-foot'));
    // The names of the plugin files never change, so their address has to.
    const loaded = () => performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /\/plugins\/.*\.js(\?|$)/.test(u));
    await page.waitForFunction(`(${loaded})().length > 2`, null, { timeout: 15000 }).catch(() => {});
    const plugins = await page.evaluate(loaded);
    ok('the plugin files are those of the new version, not from the cache', plugins.length > 2 && plugins.every((u) => u.endsWith(`?v=${version}`)), plugins.join('\n'));
    ok('the device service was restarted and answers', !!pid() && pid() !== oldPid && /"now"/.test(sh('ubus call untangled.devices list')), `pid ${oldPid} -> ${pid()}`);
    ok('the service starts at boot', !!sh('ls /etc/rc.d/S*tl-router-ui-devices'));
    ok('remembered devices are still there', /02:11:22:33:44:55/.test(sh('ubus call untangled.devices list')));
    ok('settings are unchanged', settings() === before, 'uci or accounts differ');
    ok('feed and key are unchanged', sh(`cat ${LIST}`) === OURS && sh('cat /etc/apk/keys/tl-router-ui.pem') === fs.readFileSync(`${W}/good.pem`, 'utf8').trim());
  };

  // A setting and a remembered device that have to survive.
  sh(`uci add dhcp host >/dev/null; uci set dhcp.@host[-1].name=keepme; uci set dhcp.@host[-1].mac=02:11:22:33:44:55; uci set dhcp.@host[-1].ip=192.168.1.77; uci commit dhcp
    /etc/init.d/tl-router-ui-devices stop; sleep 1; rm -f /tmp/untangled-devices.json
    echo '{"seen":{"02:11:22:33:44:55":{"first":1700000000,"last":1700000001,"net":"","band":"wired","port":"lan1","ip":"192.168.1.77","name":"keepme"}}}' > /etc/untangled-devices.json
    /etc/init.d/tl-router-ui-devices start; sleep 1`);

  console.log(`version ${S}, copied by hand`);
  ok('apk does not know TL Router UI, its files are there', !installed() && /"now"/.test(sh('ubus call untangled.devices list')), installed());
  ok('the service, feed and key with the old name are gone', !sh('ls /etc/init.d/untangled-devices /usr/sbin/untangled-devices /etc/rc.d/*untangled-devices /etc/apk/repositories.d/untangled.list /etc/apk/keys/untangled.pem 2>/dev/null'));
  ok('one device service runs', sh('pgrep -f "ucode.*[-]devices" | wc -l') === '1', sh('ps w | grep devices'));
  ok('our feed and key came along', sh(`cat ${LIST}`) === OURS && sh('cat /etc/apk/keys/tl-router-ui.pem') === fs.readFileSync(`${W}/good.pem`, 'utf8').trim());
  setFeed(THEIRS); await refuses("only the original project's feed", 'hand-theirs', /another feed/);
  setFeed(OURS, THEIRS); await refuses('both feeds', 'hand-both', /another feed/);
  sh(`rm ${LIST}`); await refuses('no feed', 'hand-none', /not set up/);
  setFeed(OURS);
  serving = 'badA'; await refuses('wrong signature', 'hand-badsig', /not signed with the key/);
  const forced = sh('apk add --upgrade tl-router-ui; echo "exit $?"');
  ok('wrong signature: apk itself refuses as well', !/exit 0$/.test(forced) && !installed(), forced);

  console.log(`from ${S} to ${A}`);
  serving = 'A'; await update(A, 'to-A', /copied by hand/);

  console.log(`version ${A}, installed as a package`);
  ok('up to date, nothing offered', /up to date/.test(await check('A-current')));
  setFeed(THEIRS); await refuses("only the original project's feed", 'A-theirs', /another feed/);
  setFeed(OURS);
  serving = 'badB'; await refuses('wrong signature', 'A-badsig', /not signed with the key/);
  sh('apk add --upgrade tl-router-ui');
  ok('wrong signature: apk itself stays on the old version', installed() === `tl-router-ui-${A}-r1`, installed());

  console.log(`from ${A} to ${B}`);
  serving = 'B'; await update(B, 'to-B', new RegExp(`tl-router-ui ${A}-r1 → ${B}-r1`));

  ok('no errors in the page', !errors.length, errors.join('\n'));
  await browser.close();
  console.log(failed ? `=== ${failed} FAILED ===` : '=== ALL PASSED ===');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
