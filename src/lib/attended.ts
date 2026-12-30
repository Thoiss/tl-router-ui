// Attended sysupgrade: ask the OpenWrt build server for a firmware image with the
// packages this router has now, then flash it. Same server, request and steps as
// luci-app-attendedsysupgrade. The browser talks to the server, not the router.
import { call } from './ubus';
import { MOCK_ENABLED } from './mockUbus';
import { UPGRADE_KEEP, flashFirmware, setKeepSelf, testFirmware, uploadFirmware, cleanFirmware } from './firmware';

const DEFAULT_SERVER = 'https://sysupgrade.openwrt.org';

export interface UpgradeInfo {
  server: string;
  version: string;
  revision: string;
  target: string;
  profile: string;
  filesystem: string;
  efi: boolean;
  rootfsSize: number;
  packages: string[];
}
export interface Candidate { version: string; revision: string }
export interface Image { version: string; revision: string; name: string; url: string; sha256: string }
export interface Progress { text: string; pct: number }

/** What went wrong, with the build log of the server when there is one. */
export class UpgradeError extends Error {
  constructor(message: string, public details = '') { super(message); }
}

const branchOf = (v: string) => v.replace('-SNAPSHOT', '').split('.').slice(0, 2).join('.');
const revisionCount = (r: string) => parseInt(r.slice(1), 10) || 0;

/** Compare release versions by number; a release candidate comes before its release. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => {
    const [n, rc] = v.split('-rc');
    return [...n.split('.').map(Number), rc ? Number(rc) : Infinity];
  };
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}

/** Newer releases to offer, the one in the router's own series first. */
export function newerReleases(latest: string[], version: string): string[] {
  const own = branchOf(version);
  return latest.filter((v) => compareVersions(v, version) > 0)
    .sort((a, b) => Number(branchOf(b) === own) - Number(branchOf(a) === own) || compareVersions(a, b));
}

// Installed as a dependency of the tl-router-ui packages, so not in the list of
// packages someone chose, while the interface needs them after the upgrade.
const NEEDS = ['cgi-io', 'etherwake', 'dawn', 'umdns', 'rpcd-mod-file', 'rpcd-mod-iwinfo', 'rpcd-mod-luci', 'rpcd-mod-rpcsys',
  'uhttpd-mod-ubus', 'ucode', 'ucode-mod-fs', 'ucode-mod-ubus', 'ucode-mod-uci', 'ucode-mod-uloop',
  'python3-light', 'python3-requests', 'python3-cryptography'];
const OURS = /^tl-router-ui(-full|-mesh|-deco)?$/;

/** The packages to ask for. The server does not know the tl-router-ui ones; their files are kept instead. */
export function packagesToRequest(chosen: string[], all: string[]): string[] {
  const list = chosen.filter((p) => !OURS.test(p));
  if (list.length !== chosen.length) list.push(...NEEDS.filter((p) => all.includes(p)));
  return [...new Set(list)].sort();
}

/** Packages that were renamed or dropped between the two versions. */
export function applyPackageChanges(packages: string[], changes: { source: string; target?: string; revision: number }[], revision: number): string[] {
  const list = [...packages];
  for (const c of changes) {
    const i = list.indexOf(c.source);
    if (i < 0 || c.revision > revision) continue;
    if (c.target) list[i] = c.target; else list.splice(i, 1);
  }
  return [...new Set(list)];
}

export function selectImage(images: any[], info: Pick<UpgradeInfo, 'target' | 'filesystem' | 'efi'>): any | undefined {
  const types = /^(armsr|loongarch|x86)/.test(info.target) ? [info.efi ? 'combined-efi' : 'combined'] : ['sysupgrade', 'combined'];
  return images.find((i) => (!info.filesystem || i.filesystem === info.filesystem) && types.includes(i.type));
}

export async function loadUpgradeInfo(): Promise<UpgradeInfo> {
  if (MOCK_ENABLED) throw new UpgradeError('Not available in the demo.');
  const names = async (all: boolean) => Object.keys((await call<any>('rpc-sys', 'packagelist', { all }))?.packages ?? {});
  const [board, chosen, all, conf, efi] = await Promise.all([
    call<any>('system', 'board'), names(false), names(true),
    call<any>('uci', 'get', { config: 'attendedsysupgrade' }).then((r) => r?.values ?? {}, () => ({})),
    call('file', 'stat', { path: '/sys/firmware/efi' }).then(() => true, () => false)
  ]);
  const server = (Object.values(conf) as any[]).find((s) => s['.type'] === 'server' && s.url);
  const rel = board?.release ?? {};
  if (!board?.board_name || !rel.target || !rel.version || !chosen.length) throw new UpgradeError('The router did not say which device or packages it has, so no image can be requested.');
  return {
    server: String(server?.url ?? DEFAULT_SERVER).replace(/\/+$/, ''),
    version: rel.version, revision: rel.revision ?? '', target: rel.target, profile: board.board_name,
    filesystem: board.rootfs_type ?? '', efi, rootfsSize: Number((conf as any).owut?.rootfs_size) || 0,
    packages: packagesToRequest(chosen, all)
  };
}

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  try {
    const res = await fetch(url, { signal });
    if (res.ok) return await res.json();
  } catch (e) { if (signal?.aborted) throw e; }
  throw new UpgradeError(`Could not reach the upgrade server ${new URL(url).host}. Check that this device is online and try again.`);
}

export async function findUpgrades(info: UpgradeInfo): Promise<Candidate[]> {
  if (info.version.endsWith('SNAPSHOT')) {
    const { revision } = await getJson(`${info.server}/api/v1/revision/${info.version}/${info.target}`);
    return revisionCount(revision) > revisionCount(info.revision) ? [{ version: info.version, revision }] : [];
  }
  const { latest } = await getJson(`${info.server}/api/v1/overview`);
  return newerReleases(latest, info.version).map((version) => ({ version, revision: '' }));
}

const STEPS: Record<string, [number, string]> = {
  init: [0, 'Request received'],
  container_setup: [10, 'Preparing the builder'],
  validate_revision: [20, 'Checking the version'],
  download_imagebuilder: [20, 'Downloading the builder'],
  validate_manifest: [30, 'Checking the packages'],
  calculate_packages_hash: [40, 'Checking the packages'],
  unpack_imagebuilder: [40, 'Preparing the builder'],
  building_image: [50, 'Building the firmware'],
  signing_images: [95, 'Signing the firmware'],
  done: [100, 'Done']
};

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((ok, stop) => {
  signal.addEventListener('abort', () => stop(signal.reason), { once: true });
  setTimeout(ok, ms);
});

/** Have the server build an image for `version`; resolves when it is ready to download. */
export async function buildImage(info: UpgradeInfo, version: string, onStep: (p: Progress) => void, signal: AbortSignal, pollMs = 5000): Promise<Image> {
  onStep({ text: 'Sending the request', pct: 0 });
  const [overview, rev] = await Promise.all([
    getJson(`${info.server}/api/v1/overview`, signal),
    getJson(`${info.server}/api/v1/revision/${version}/${info.target}`, signal)
  ]);
  const body = JSON.stringify({
    client: 'untangled', profile: info.profile, target: info.target, version, diff_packages: true,
    packages: applyPackageChanges(info.packages, overview.branches?.[branchOf(version)]?.package_changes ?? [], revisionCount(rev.revision)),
    ...(info.filesystem ? { filesystem: info.filesystem } : {}),
    ...(info.rootfsSize ? { rootfs_size_mb: info.rootfsSize } : {})
  });

  let hash = '';
  for (let lost = 0; ; await wait(pollMs, signal)) {
    let status = 0, r: any = {};
    try {
      const res = await (hash
        ? fetch(`${info.server}/api/v1/build/${hash}`, { signal })
        : fetch(`${info.server}/api/v1/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal }));
      status = res.status;
      r = await res.json();
      lost = 0;
    } catch (e) {
      if (signal.aborted) throw e;
      if (++lost < 4) continue;   // a build takes minutes: one missed answer is no reason to stop
      throw new UpgradeError('Lost contact with the upgrade server. Try again; it continues where it was.');
    }
    if (status === 202) {
      hash = r.request_hash ?? hash;
      const [pct, text] = STEPS[r.imagebuilder_status] ?? [0, 'Building the firmware'];
      onStep(r.queue_position != null ? { text: `Waiting in line, position ${r.queue_position}`, pct: 0 } : { text, pct });
    } else if (status === 200) {
      const img = selectImage(r.images ?? [], info);
      if (!img) throw new UpgradeError('The server built the firmware, but without an image this router can install.');
      return { version: r.version_number, revision: r.version_code, name: img.name, sha256: img.sha256, url: `${info.server}/store/${r.bin_dir}/${img.name}` };
    } else {
      const detail = typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail ?? `HTTP ${status}`);
      throw new UpgradeError(`The server could not build this firmware: ${detail}`, [r.stdout, r.stderr].filter(Boolean).join('\n'));
    }
  }
}

/** Download the image, put it on the router, check it and start the flash. Nothing is written before every check passed. */
export async function installImage(img: Image, keep: boolean, onStep: (text: string) => void): Promise<void> {
  onStep('Downloading the firmware…');
  let blob: Blob;
  try {
    const res = await fetch(img.url);
    if (!res.ok) throw new Error();
    blob = await res.blob();
  } catch { throw new UpgradeError('Could not download the firmware. Try again.'); }
  try {
    onStep('Copying it to the router…');
    const up = await uploadFirmware(new File([blob], img.name)).catch((e) => {
      throw new UpgradeError(e?.message === 'cgi-io missing' ? 'This needs the "cgi-io" package on the router.' : 'Could not copy the firmware to the router. It may be short on memory.');
    });
    onStep('Checking it…');
    if (!img.sha256 || up.sha256sum !== img.sha256) throw new UpgradeError('The firmware was damaged on the way, so nothing was installed. Try again.');
    const t = await testFirmware();
    if (t.code !== 0) throw new UpgradeError('The router says this firmware does not fit, so nothing was installed.', (t.stderr || t.stdout).trim());
    if (keep) await setKeepSelf(UPGRADE_KEEP);
    onStep('Installing…');
    await flashFirmware(keep);
  } catch (e) {
    await cleanFirmware();
    if (keep) await setKeepSelf('').catch(() => {});
    throw e;
  }
}

/** Wait until the router went down and answers again. */
export async function waitForRouter(signal: AbortSignal): Promise<void> {
  for (let down = false; ; await wait(3000, signal)) {
    const up = await fetch(`${location.pathname}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
    if (up && down) return;
    down ||= !up;
  }
}
