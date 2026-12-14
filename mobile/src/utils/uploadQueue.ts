import AsyncStorage from '@react-native-async-storage/async-storage';
import { Route } from '../types';
import { saveRoute } from '../firebase/routes';
import { storageOperation, readPointData, readPointMeta, writePointData, removePointData } from './pointStorage';

const LEGACY_KEY = 'pending_routes';
const INDEX_KEY = 'pending_routes_v2';
type PendingRoute = Omit<Route, 'id'> & { _qid?: string; _attempts?: number; _revision?: string };
export type { PendingRoute };
const routeKey = (id: string) => INDEX_KEY + '/' + id;
const routeId = (route: Omit<Route, 'id'>) => route.userId + '_' + route.startTime;
const revision = () => Date.now() + '-' + Math.random().toString(36).slice(2);
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

// 旧形式キューが読めない（2MB超など）場合は移行せずに元データを残し、新しい記録の保存・送信は止めない。
// （以前は読めないと全保存が失敗し、記録を止めるたびにエラーになっていた）
let legacyQueueUnreadable = false;
export const isLegacyQueueUnreadable = () => legacyQueueUnreadable;

async function readLegacyQueue(): Promise<PendingRoute[] | null> {
  try {
    const legacyRaw = await AsyncStorage.getItem(LEGACY_KEY);
    if (!legacyRaw) return null;
    const legacy = JSON.parse(legacyRaw);
    if (!Array.isArray(legacy)) throw new Error('invalid legacy queue');
    legacyQueueUnreadable = false;
    return legacy;
  } catch {
    legacyQueueUnreadable = true;
    return null;
  }
}

const isNewer = (a: Omit<Route, 'id'>, b: Omit<Route, 'id'>) =>
  a.endTime > b.endTime || (a.endTime === b.endTime && a.points.length > b.points.length);

// Called under storageOperation. Failed reads must never become an empty queue.
async function readIndex(): Promise<string[]> {
  const raw = await AsyncStorage.getItem(INDEX_KEY);
  const ids: string[] = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('未送信一覧を読み込めません');
  const legacy = await readLegacyQueue();
  if (legacy) {
    // 旧キューのIDは startTime_endTime_点数 だったため、同じ記録の短い版と長い版が並存し得る。長い方を残す
    const byId = new Map<string, PendingRoute>();
    for (const route of legacy) {
      const id = routeId(route);
      const seen = byId.get(id);
      if (!seen || isNewer(route, seen)) byId.set(id, route);
    }
    for (const [id, route] of byId) {
      if (ids.includes(id)) continue;
      await writePointData(routeKey(id), { ...route, _qid: id, _revision: revision() });
      ids.push(id);
    }
    await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(ids));
    await AsyncStorage.removeItem(LEGACY_KEY);
  }
  return ids;
}

export async function getPendingRoutes(): Promise<PendingRoute[]> {
  return serialize(() => storageOperation(async () => {
    const routes: PendingRoute[] = [];
    for (const id of await readIndex()) {
      const route = await readPointData<PendingRoute>(routeKey(id));
      if (!route) throw new Error('未送信記録を読み込めません。データは削除していません。');
      routes.push(route);
    }
    return routes;
  }));
}

export async function getPendingRouteCount(): Promise<number> {
  return serialize(() => storageOperation(async () => (await readIndex()).length));
}

// 地図の初走行判定に、未送信の過去ルートを取りこぼさない。点列自体は展開しない。
export async function hasEarlierPendingRoute(userId: string, before: number): Promise<boolean> {
  return serialize(() => storageOperation(async () => {
    const prefix = userId + '_';
    const ids = await readIndex();
    return legacyQueueUnreadable || ids.some(id =>
      id.startsWith(prefix) && Number(id.slice(prefix.length)) < before);
  }));
}

export async function enqueuePendingRoute(route: Omit<Route, 'id'>): Promise<void> {
  await serialize(() => storageOperation(async () => {
    const ids = await readIndex();
    const id = routeId(route);
    const exists = ids.includes(id);
    if (exists) {
      // 同じ記録の既存エントリが壊れて読めない場合は、手元の完全な記録で置き換える
      // （読めないまま例外にすると、記録を止めるたびに保存が失敗し続ける）
      const saved = await readPointData<PendingRoute>(routeKey(id)).catch(() => null);
      // A recovery may coexist with its queued snapshot after an interrupted stop.
      // Keep the resumed extension, but never replace it with an older backup.
      if (saved && !isNewer(route, saved)) return;
    }
    await writePointData(routeKey(id), { ...route, _qid: id, _revision: revision() });
    if (!exists) await AsyncStorage.setItem(INDEX_KEY, JSON.stringify([...ids, id]));
  }));
}

export async function hasPendingRoute(userId: string, startTime: number): Promise<boolean> {
  return serialize(() => storageOperation(async () => (await readIndex()).includes(userId + '_' + startTime)));
}

export type FlushResult = { uploaded: number; remaining: number; dropped: number; unreadable: number };
let inFlight: Promise<FlushResult> | null = null;
export function flushPendingRoutes(): Promise<FlushResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const ids = await serialize(() => storageOperation(readIndex));
    let uploaded = 0, unreadable = 0;
    for (const id of ids) {
      // 1件が読めなくても残りの送信は続ける（その1件は削除せず残す）
      const item = await serialize(() => storageOperation(() => readPointData<PendingRoute>(routeKey(id)))).catch(() => null);
      if (!item) { unreadable++; continue; }
      const { _qid, _attempts, _revision, ...route } = item;
      try {
        await saveRoute(route);
      } catch {
        // Keep the durable copy regardless of failure count or cause.
        continue;
      }
      await serialize(() => storageOperation(async () => {
        // 世代の比較だけなので点列は読まない（巨大ルートで全ファイルを読み直さない）
        const current = await readPointMeta<PendingRoute>(routeKey(id)).catch(() => null);
        // An older upload must not delete a newer snapshot enqueued while it waited.
        if (!current || current._revision !== _revision) return;
        const next = (await readIndex()).filter(value => value !== id);
        await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(next));
        await removePointData(routeKey(id)).catch(() => {});
      })).catch(() => { /* 送信済み・削除は次回に再試行 */ });
      uploaded++;
    }
    const remaining = await serialize(() => storageOperation(readIndex));
    return { uploaded, remaining: remaining.length, dropped: 0, unreadable };
  })().finally(() => { inFlight = null; });
  return inFlight;
}
