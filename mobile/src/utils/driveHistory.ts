import { progressIndex, progressFor, ProgressIndex, Progress } from './driveProgress';
import * as FileSystem from 'expo-file-system/legacy';
import { getRoute, getUserRoutesMetadata, RouteMetadata } from '../firebase/routes';
import type { Route } from '../types';
import { discover, Discoveries, footprint, RoadFootprint } from './driveResult';
import { hasEarlierPendingRoute } from './uploadQueue';
import { escapeName } from './pointStorage';

type Entry = RoadFootprint & ProgressIndex & { revision: string };
export type HistoryState =
  | { status: 'loading'; done: number; total: number }
  | { status: 'confirm'; total: number }
  | { status: 'pending' | 'failed' }
  | { status: 'ready'; discoveries: Discoveries; first: boolean; progress: Progress };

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
    && Array.isArray(entry.prefs) && entry.prefs.every(p => typeof p === 'string')
    && Array.isArray(entry.driven) && entry.driven.every(Number.isSafeInteger)
    && Array.isArray(entry.slow) && entry.slow.every(Number.isSafeInteger)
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
    // v3 は走破率と都道府県用の索引を含む。
    const file = FileSystem.cacheDirectory
      ? FileSystem.cacheDirectory + 'drive-history-v3-' + escapeName(trip.userId) + '.json' : null;
    const [metadata, cached] = await Promise.all([getUserRoutesMetadata(trip.userId), readCache(file)]);
    if (!active()) return;
    const prior: (Entry & { route: RouteMetadata })[] = [];
    const missing: RouteMetadata[] = [];
    const next = new Map<string, Entry>();
    const checkpoint = async () => {
      if (file) await FileSystem.writeAsStringAsync(file, JSON.stringify([...next])).catch(() => {});
    };
    for (const meta of metadata) {
      if (!meta.id || meta.userId !== trip.userId || !Number.isFinite(meta.startTime)) throw Error('Incomplete metadata');
      const entry = cached.get(meta.id);
      // 表示中の点列には取得時の更新日時がない。点数が同じでも索引には使わず、
      // 後日、過去ルートとして必要になった時点でサーバーから取得する。
      if (valid(entry, meta)) next.set(meta.id, entry);
      if (meta.id === trip.id || meta.startTime >= trip.startTime) continue;
      const verified = next.get(meta.id);
      if (verified) prior.push({ ...verified, route: meta });
      else missing.push(meta);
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
      const route = await getRoute(meta.id!, { serverOnly: true });
      if (!active()) return;
      if (!route || route.userId !== trip.userId || route.startTime !== meta.startTime ||
          route.points.length < 2 || (meta.pointCount != null && meta.pointCount !== route.points.length)) {
        throw Error('Incomplete history');
      }
      const entry = { revision: meta.updateTime ?? '', ...footprint(route.points), ...progressIndex(route) };
      next.set(meta.id!, entry);
      prior.push({ ...entry, route: meta });
      if ((i + 1) % 10 === 0) await checkpoint();
    }
    await checkpoint();
    if (active()) publish({ status: 'ready', discoveries: discover(trip.points, prior), first: prior.length === 0,
      progress: progressFor(trip, prior) });
  } catch {
    if (active()) publish({ status: 'failed' });
  }
}
