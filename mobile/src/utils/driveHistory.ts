import * as FileSystem from 'expo-file-system/legacy';
import { getRoute, getUserRoutesMetadata, RouteMetadata } from '../firebase/routes';
import type { Route } from '../types';
import { discover, Discoveries, footprint, RoadFootprint } from './driveResult';
import { hasEarlierPendingRoute } from './uploadQueue';
import { escapeName } from './pointStorage';

type Entry = RoadFootprint & { revision: string };
export type HistoryState =
  | { status: 'loading'; done: number; total: number }
  | { status: 'confirm'; total: number }
  | { status: 'pending' | 'failed' }
  | { status: 'ready'; discoveries: Discoveries; first: boolean };

// 使い捨ての索引。元のGPS点列は保持せず、Firestoreの更新・削除は次回の一覧照合で反映する。
async function readCache(file: string | null): Promise<Map<string, Entry>> {
  if (!file) return new Map();
  try {
    const records = JSON.parse(await FileSystem.readAsStringAsync(file));
    return new Map(records);
  } catch { return new Map(); }
}

function valid(entry: Entry | undefined, meta: RouteMetadata): entry is Entry {
  return !!entry && !!meta.updateTime && entry.revision === meta.updateTime
    && Array.isArray(entry.cells) && entry.cells.every(Number.isSafeInteger)
    && Array.isArray(entry.stops) && entry.stops.every(p =>
      Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
}

export async function compareHistory(
  trip: Route, confirmed: boolean, active: () => boolean, publish: (s: HistoryState) => void,
) {
  try {
    if (!trip.id || await hasEarlierPendingRoute(trip.userId, trip.startTime)) {
      if (active()) publish({ status: 'pending' });
      return;
    }
    if (!active()) return;
    const file = FileSystem.cacheDirectory
      ? FileSystem.cacheDirectory + 'drive-history-v1-' + escapeName(trip.userId) + '.json' : null;
    const [metadata, cached] = await Promise.all([getUserRoutesMetadata(trip.userId), readCache(file)]);
    if (!active()) return;
    const prior: Entry[] = [];
    const missing: RouteMetadata[] = [];
    const next = new Map<string, Entry>();
    const checkpoint = async () => {
      if (file) await FileSystem.writeAsStringAsync(file, JSON.stringify([...next])).catch(() => {});
    };
    for (const meta of metadata) {
      if (!meta.id || meta.userId !== trip.userId || !Number.isFinite(meta.startTime)) throw Error('Incomplete metadata');
      const entry = cached.get(meta.id);
      if (meta.id === trip.id) {
        if (valid(entry, meta)) next.set(meta.id, entry);
        else if (meta.updateTime && meta.pointCount === trip.points.length) {
          next.set(meta.id, { revision: meta.updateTime, ...footprint(trip.points) });
        }
        continue;
      }
      if (valid(entry, meta)) {
        next.set(meta.id, entry);
        if (meta.startTime < trip.startTime) prior.push(entry);
      } else if (meta.startTime < trip.startTime) missing.push(meta);
    }
    // 長時間のRaceBox記録がある場合、初回の大量通信は明示操作にする。
    if (!confirmed && (missing.length > 10 || missing.reduce((n, m) => n + (m.pointCount ?? 25001), 0) > 25000)) {
      await checkpoint();
      if (active()) publish({ status: 'confirm', total: missing.length });
      return;
    }
    for (let i = 0; i < missing.length; i++) {
      if (!active()) return;
      publish({ status: 'loading', done: i, total: missing.length });
      const meta = missing[i];
      // 旧形式・分割形式とも1件ずつ読み、履歴全件の点列をメモリに載せない。
      const route = await getRoute(meta.id!);
      if (!active()) return;
      if (!route || route.userId !== trip.userId || route.startTime !== meta.startTime ||
          route.points.length < 2 || (meta.pointCount != null && meta.pointCount !== route.points.length)) {
        throw Error('Incomplete history');
      }
      const entry = { revision: meta.updateTime ?? '', ...footprint(route.points) };
      next.set(meta.id!, entry);
      prior.push(entry);
      if ((i + 1) % 10 === 0) await checkpoint();
    }
    await checkpoint();
    if (active()) publish({ status: 'ready', discoveries: discover(trip.points, prior), first: prior.length === 0 });
  } catch {
    if (active()) publish({ status: 'failed' });
  }
}
