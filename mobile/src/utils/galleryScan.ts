// スマホのギャラリーから位置情報つきの写真を集める。
// 写真の位置は EXIF を1枚ずつ読む必要があり遅いので、読んだ結果を端末内にキャッシュして
// 2回目以降は新しい写真だけを読む。
import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import { GeoPhoto } from './photoAlbum';

const CACHE_FILE = 'photo-geo-cache-v1.json';
const STATE_FILE = 'photo-album-state-v1.json';
const PAGE = 200;
const PARALLEL = 6;

// id → [lat, lng, takenAt, width, height, uri] / 位置なしは 0
type CacheEntry = [number, number, number, number, number, string] | 0;
interface GeoCache { items: Record<string, CacheEntry>; }
interface AlbumState { dismissed: string[]; }

function path(name: string): string {
  if (!FileSystem.documentDirectory) throw new Error('端末内の保存先を利用できません');
  return FileSystem.documentDirectory + name;
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    const p = path(name);
    const info = await FileSystem.getInfoAsync(p);
    if (!info.exists) return fallback;
    return JSON.parse(await FileSystem.readAsStringAsync(p)) as T;
  } catch {
    return fallback; // 壊れていたら作り直す（キャッシュなので失っても読み直すだけ）
  }
}

async function writeJson(name: string, data: unknown): Promise<void> {
  await FileSystem.writeAsStringAsync(path(name), JSON.stringify(data));
}

export type MediaAccess = 'all' | 'limited' | 'denied';

// 写真の読み取り＋写真の位置情報（ACCESS_MEDIA_LOCATION）を求める
export async function requestMediaAccess(): Promise<MediaAccess> {
  const res = await MediaLibrary.requestPermissionsAsync(false, ['photo']);
  if (!res.granted) return 'denied';
  return res.accessPrivileges === 'limited' ? 'limited' : 'all';
}

// 取り込まずにスキップした写真（次回から候補に出さない）
export async function loadDismissed(): Promise<Set<string>> {
  const st = await readJson<AlbumState>(STATE_FILE, { dismissed: [] });
  return new Set(st.dismissed);
}

export async function addDismissed(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const cur = await loadDismissed();
  ids.forEach(id => cur.add(id));
  await writeJson(STATE_FILE, { dismissed: [...cur] });
}

export interface ScanProgress { checked: number; total: number; newlyRead: number; }

/**
 * sinceMs 以降に撮った写真のうち、位置情報があるものを返す。
 * onProgress は数十枚ごとに呼ぶ。isCancelled が true を返したら途中まででやめる（読んだ分はキャッシュに残る）。
 */
export async function scanGeotaggedPhotos(
  sinceMs: number,
  onProgress: (p: ScanProgress) => void,
  isCancelled: () => boolean,
): Promise<GeoPhoto[]> {
  const cache = await readJson<GeoCache>(CACHE_FILE, { items: {} });
  const out: GeoPhoto[] = [];
  let after: string | undefined;
  let checked = 0, newlyRead = 0, sinceSave = 0, total = 0;

  const push = (id: string, e: CacheEntry) => {
    if (e === 0) return;
    out.push({ id, lat: e[0], lng: e[1], takenAt: e[2], width: e[3], height: e[4], uri: e[5] });
  };

  for (;;) {
    if (isCancelled()) break;
    const page = await MediaLibrary.getAssetsAsync({
      mediaType: MediaLibrary.MediaType.photo,
      first: PAGE,
      after,
      sortBy: [[MediaLibrary.SortBy.creationTime, false]],
      createdAfter: sinceMs > 0 ? sinceMs : undefined,
    });
    total = page.totalCount;
    const todo = page.assets.filter(a => !(a.id in cache.items));
    page.assets.filter(a => a.id in cache.items).forEach(a => push(a.id, cache.items[a.id]));
    checked += page.assets.length - todo.length;

    // 位置の読み取り（EXIF）は並列で
    for (let i = 0; i < todo.length; i += PARALLEL) {
      if (isCancelled()) break;
      const batch = todo.slice(i, i + PARALLEL);
      await Promise.all(batch.map(async a => {
        let entry: CacheEntry = 0;
        try {
          const info = await MediaLibrary.getAssetInfoAsync(a, { shouldDownloadFromNetwork: false });
          const loc = info.location;
          if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude) && !(loc.latitude === 0 && loc.longitude === 0)) {
            entry = [loc.latitude, loc.longitude, a.creationTime || a.modificationTime, a.width, a.height, info.localUri ?? a.uri];
          }
        } catch {
          // 読めない写真（壊れている等）は位置なし扱い
        }
        cache.items[a.id] = entry;
        push(a.id, entry);
      }));
      checked += batch.length;
      newlyRead += batch.length;
      sinceSave += batch.length;
      if (sinceSave >= 120) {
        sinceSave = 0;
        await writeJson(CACHE_FILE, cache).catch(() => {});
      }
      onProgress({ checked, total, newlyRead });
    }
    onProgress({ checked, total, newlyRead });
    if (!page.hasNextPage) break;
    after = page.endCursor;
  }

  if (newlyRead > 0) await writeJson(CACHE_FILE, cache).catch(() => {});
  return out;
}

// 写真へのアクセスがすでに許可されているか（ダイアログは出さない）
export async function hasMediaAccess(): Promise<boolean> {
  try {
    const p = await MediaLibrary.getPermissionsAsync(false, ['photo']);
    return p.granted;
  } catch {
    return false;
  }
}

export interface DevicePhoto {
  id: string;
  uri: string;
  takenAt: number;
  lat?: number;   // 写真に位置情報があれば
  lng?: number;
}

/**
 * from〜to に撮った端末の写真（ルートに写真を並べる用）。位置は前回のスキャン結果を使い、無ければその場で読む。
 * 許可が無ければ空。1回のドライブなので最大300枚まで。
 */
export async function devicePhotosBetween(from: number, to: number): Promise<DevicePhoto[]> {
  if (!(await hasMediaAccess())) return [];
  const page = await MediaLibrary.getAssetsAsync({
    mediaType: MediaLibrary.MediaType.photo,
    first: 300,
    sortBy: [[MediaLibrary.SortBy.creationTime, true]],
    createdAfter: from,
    createdBefore: to,
  });
  if (page.assets.length === 0) return [];
  const cache = await readJson<GeoCache>(CACHE_FILE, { items: {} });
  let changed = false;
  const out: DevicePhoto[] = [];
  for (let i = 0; i < page.assets.length; i += PARALLEL) {
    await Promise.all(page.assets.slice(i, i + PARALLEL).map(async a => {
      let entry = cache.items[a.id];
      if (entry === undefined) {
        entry = 0;
        try {
          const info = await MediaLibrary.getAssetInfoAsync(a, { shouldDownloadFromNetwork: false });
          const loc = info.location;
          if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude) && !(loc.latitude === 0 && loc.longitude === 0)) {
            entry = [loc.latitude, loc.longitude, a.creationTime || a.modificationTime, a.width, a.height, info.localUri ?? a.uri];
          }
        } catch { /* 位置なし扱い */ }
        cache.items[a.id] = entry;
        changed = true;
      }
      const takenAt = a.creationTime || a.modificationTime;
      out.push(entry === 0
        ? { id: a.id, uri: a.uri, takenAt }
        : { id: a.id, uri: entry[5] || a.uri, takenAt, lat: entry[0], lng: entry[1] });
    }));
  }
  if (changed) await writeJson(CACHE_FILE, cache).catch(() => {});
  return out.sort((x, y) => x.takenAt - y.takenAt);
}
