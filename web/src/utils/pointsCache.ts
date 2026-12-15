import type { TrackPoint, Route } from '../firebase/data';
import { completePoints } from '../../../shared/src/routePoints';

// ルート点列の IndexedDB キャッシュ。
// Webパネルは開くたびに全ルートの点列チャンクをFirestoreから読み直していたため、
// 起動が遅く読み取り課金も毎回発生していた。点列は「修復・区間修正した時」しか
// 変わらないので、フィンガープリント（点数・終了時刻・総距離）が一致する限り
// ローカルキャッシュを使い、変わったルートだけ再フェッチする。

const DB_NAME = 'palogp-cache';
const STORE = 'routePts';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  // 失敗したPromiseを保持し続けると全セッションでキャッシュ不能になるため、次回は再試行する
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

// メタデータから点列の同一性を判定するキー。
// 同じ点数・距離・終了時刻でも修正がありうるため、編集済みならバックアップの更新時刻も含める。
export function routeFingerprint(r: Pick<Route, 'endTime' | 'totalDistance' | 'backupAt'> & { pointCount?: number; points?: TrackPoint[] }): string {
  const count = r.pointCount ?? r.points?.length ?? 0;
  const key = `${count}|${r.endTime}|${Math.round(r.totalDistance * 1000)}`;
  return r.backupAt ? `${key}|${r.backupAt}` : key;
}

interface CacheEntry { fp: string; points: TrackPoint[]; }

export async function getCachedPoints(route: Route): Promise<TrackPoint[] | null> {
  if (!route.id) return null;
  const routeId = route.id;
  const fp = routeFingerprint(route);
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(routeId);
      req.onsuccess = () => {
        const entry = req.result as CacheEntry | undefined;
        resolve(entry && entry.fp === fp && completePoints(entry.points, route.pointCount) ? entry.points : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedPoints(route: Route, points: TrackPoint[]): Promise<void> {
  if (!route.id || !completePoints(points, route.pointCount)) return;
  const routeId = route.id;
  const fp = routeFingerprint(route);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ fp, points } satisfies CacheEntry, routeId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* キャッシュ失敗は無害 */ }
}

export async function deleteCachedPoints(routeId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(routeId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* noop */ }
}

export async function clearPointsCache(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* noop */ }
}
