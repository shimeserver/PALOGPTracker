export const RELEASES = 'https://github.com/shimeserver/PALOGPTracker/releases';
export const RELEASES_API = 'https://api.github.com/repos/shimeserver/PALOGPTracker/releases?per_page=20';

export type AppRelease = { version: string; size: number; hash: string };

const stable = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;

export function newer(version: string, installed: string): boolean {
  if (!stable.test(version) || !stable.test(installed)) return false;
  const a = version.split('.').map(Number);
  const b = installed.split('.').map(Number);
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

export function validRelease(release: AppRelease | null | undefined): release is AppRelease {
  return !!release && typeof release.version === 'string' && stable.test(release.version) &&
    typeof release.hash === 'string' && /^[a-f0-9]{64}$/.test(release.hash) &&
    Number.isSafeInteger(release.size) && release.size > 0 && release.size <= 256 * 1024 * 1024;
}

// Releases may include web builds, drafts and beta tags. Only accept the exact asset
// produced by build-release.yml. Do not use an API-provided URL as a download target.
export function androidRelease(data: unknown): AppRelease {
  if (!Array.isArray(data)) throw Error('Unexpected release data');
  let result: AppRelease | undefined;
  for (const row of data) {
    if (row?.draft !== false || row.prerelease !== false || typeof row.tag_name !== 'string' ||
      !row.tag_name.startsWith('v') || !Array.isArray(row.assets)) continue;
    const version = row.tag_name.slice(1);
    if (!stable.test(version) || (result && !newer(version, result.version))) continue;
    const name = `PALOGPTracker-v${version}.apk`;
    const apk = row.assets.find((asset: { name?: string } | null) => asset?.name === name);
    if (!apk) continue;
    const candidate = {
      version, size: apk.size,
      hash: typeof apk.digest === 'string' && apk.digest.startsWith('sha256:') ? apk.digest.slice(7) : '',
    };
    if (apk.state !== 'uploaded' || apk.browser_download_url !== `${RELEASES}/download/v${version}/${name}` ||
        !validRelease(candidate)) throw Error('Invalid APK metadata');
    result = candidate;
  }
  if (!result) throw Error('Android release unavailable');
  return result;
}

export async function fetchAndroidRelease(): Promise<AppRelease> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PALOGPTracker-Android' },
      signal: controller.signal, credentials: 'omit',
    });
    if (!response.ok) throw Error('Release list unavailable');
    return androidRelease(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}
