// 愛車まわりの計算（燃費・ガソリン代の目安・整備時期）。
// 移動手段タブ・ルート詳細・記録画面のバナーで同じ計算を使うためにまとめている。
// （Web版 web/src/utils/carMetrics.ts と同じ考え方。モバイルはルートのGPS点を持たないので距離は時間比例で按分）
import { Car, FuelLog, MaintenanceLog, MAINTENANCE_LABELS } from '../types';
import type { TagDef } from '../firebase/cars';
import type { RouteMetadata } from '../firebase/routes';

type RouteLike = Pick<RouteMetadata, 'tags' | 'mode' | 'startTime' | 'endTime' | 'totalDistance'>;

// 車のタグ（同名タグを含む）のID集合を返す
export function carTagIdSet(userTags: TagDef[], carTagId?: string): Set<string> {
  if (!carTagId) return new Set();
  const t = userTags.find(x => x.id === carTagId);
  if (!t) return new Set([carTagId]);
  return new Set(userTags.filter(x => x.name === t.name).map(x => x.id!).filter(Boolean));
}

function onCar(r: RouteLike, tagIds: Set<string>): boolean {
  return (r.tags ?? []).some(t => tagIds.has(t));
}

export type FuelLogEnriched = FuelLog & { distanceSince?: number; litersSince?: number; efficiency?: number };

// 満タン法: 満タン給油ごとに「前回満タンからの走行距離 ÷ その区間の全給油量」で燃費を算出。
// 途中の継ぎ足し（非満タン）給油量も分母に含めるのが正しい満タン法。
// ルートはメタデータのみ（GPS点なし）のため時間比例で距離を按分する。
export function enrichFuelLogs(logs: FuelLog[], routes: RouteLike[], tagIds: Set<string>): FuelLogEnriched[] {
  const asc = [...logs].sort((a, b) => a.timestamp - b.timestamp);
  return asc.map((log, i) => {
    if (i === 0 || !log.isFull || tagIds.size === 0) return log;
    let prevFullIdx = -1;
    for (let j = i - 1; j >= 0; j--) { if (asc[j].isFull) { prevFullIdx = j; break; } }
    if (prevFullIdx < 0) return log;
    const prevFull = asc[prevFullIdx];
    // 車ルートのみ・時間窓内の距離を時間比例で合算
    const distanceSince = routes
      .filter(r => (r.mode ?? 'car') === 'car' && onCar(r, tagIds) && r.endTime > prevFull.timestamp && r.startTime < log.timestamp)
      .reduce((s, r) => {
        const effStart = Math.max(r.startTime, prevFull.timestamp);
        const effEnd = Math.min(r.endTime, log.timestamp);
        const dur = r.endTime - r.startTime;
        if (dur <= 0 || effEnd <= effStart) return s;
        return s + r.totalDistance * ((effEnd - effStart) / dur);
      }, 0);
    // 前回満タンの次〜今回満タンまでの全給油量（継ぎ足し含む）
    const litersSince = asc.slice(prevFullIdx + 1, i + 1).reduce((s, l) => s + l.liters, 0);
    const efficiency = distanceSince > 0 && litersSince > 0 ? distanceSince / litersSince : undefined;
    return { ...log, distanceSince, litersSince, efficiency };
  }).reverse();
}

// 距離加重平均の燃費: Σ距離 / Σ給油量（単純平均より正確）。計算できる区間がなければ null
export function averageEfficiency(enriched: FuelLogEnriched[]): { kmPerL: number; intervals: number } | null {
  const eff = enriched.filter(l => l.efficiency != null);
  const sumDist = eff.reduce((s, l) => s + (l.distanceSince ?? 0), 0);
  const sumLit = eff.reduce((s, l) => s + (l.litersSince ?? 0), 0);
  return sumLit > 0 && sumDist > 0 ? { kmPerL: sumDist / sumLit, intervals: eff.length } : null;
}

// 給油記録1件の単価（円/L）。単価が無ければ合計÷給油量
export function logPricePerLiter(log: FuelLog): number | null {
  if (log.pricePerLiter != null && log.pricePerLiter > 0) return log.pricePerLiter;
  if (log.totalCost != null && log.totalCost > 0 && log.liters > 0) return log.totalCost / log.liters;
  return null;
}

// その時点の単価: ts以前で最も新しい給油の単価。それより前に記録が無ければ、ts以降で最も古いもの
export function priceAt(logs: FuelLog[], ts: number): { price: number; at: number } | null {
  let before: { price: number; at: number } | null = null;
  let after: { price: number; at: number } | null = null;
  for (const log of logs) {
    const price = logPricePerLiter(log);
    if (price == null) continue;
    if (log.timestamp <= ts) {
      if (!before || log.timestamp > before.at) before = { price, at: log.timestamp };
    } else if (!after || log.timestamp < after.at) {
      after = { price, at: log.timestamp };
    }
  }
  return before ?? after;
}

// ルートの車: 車タグで判定。タグが無い車ルートは、車（自転車以外）が1台だけならその車とみなす
export function carForRoute(route: RouteLike, cars: Car[], userTags: TagDef[]): { car: Car; assumed: boolean } | null {
  if (route.mode === 'walk' || route.mode === 'bicycle') return null;
  const tagged = cars.find(c => c.tagId && onCar(route, carTagIdSet(userTags, c.tagId)));
  if (tagged) return tagged.vehicleType === 'bicycle' ? null : { car: tagged, assumed: false };
  const motor = cars.filter(c => c.vehicleType !== 'bicycle');
  return motor.length === 1 ? { car: motor[0], assumed: true } : null;
}

export interface FuelCostEstimate {
  yen: number;
  liters: number;
  kmPerL: number;
  pricePerLiter: number;
  priceAt: number;     // 単価を取った給油の日時
  carName: string;
  assumedCar: boolean; // 車タグが無く、1台しかない車で計算した
}

// ガソリン代の目安 = 距離 ÷ その車の平均燃費 × ルート当時の単価
export function estimateFuelCost(
  route: RouteLike, car: Car, assumedCar: boolean, fuelLogs: FuelLog[], allRoutes: RouteLike[], userTags: TagDef[],
): FuelCostEstimate | null {
  if (!(route.totalDistance > 0)) return null;
  const avg = averageEfficiency(enrichFuelLogs(fuelLogs, allRoutes, carTagIdSet(userTags, car.tagId)));
  if (!avg) return null;
  const price = priceAt(fuelLogs, route.startTime);
  if (!price) return null;
  const liters = route.totalDistance / avg.kmPerL;
  return {
    yen: liters * price.price, liters, kmPerL: avg.kmPerL,
    pricePerLiter: price.price, priceAt: price.at, carName: car.nickname, assumedCar,
  };
}

export function formatYen(yen: number): string {
  // 目安なので10円単位に丸める
  return `${(Math.round(yen / 10) * 10).toLocaleString('ja-JP')}円`;
}

// ── 整備時期 ──────────────────────────────────────────

const DAY_MS = 86400000;
const SOON_KM = 300;   // 残りこの距離を切ったら「そろそろ」
const SOON_DAYS = 30;  // 期限のこの日数前から「そろそろ」

// オドメーター現在値: 手動ベース + 入力後のルート合計（入力なければその車のルート合計）
export function carOdometer(car: Car, routes: RouteLike[], userTags: TagDef[]): number {
  const ids = carTagIdSet(userTags, car.tagId);
  const carRoutes = ids.size > 0 ? routes.filter(r => onCar(r, ids)) : [];
  if (car.odometerKm != null) {
    const after = car.odometerSetAt != null
      ? carRoutes.filter(r => r.startTime >= car.odometerSetAt!).reduce((s, r) => s + r.totalDistance, 0)
      : 0;
    return car.odometerKm + after;
  }
  return carRoutes.reduce((s, r) => s + r.totalDistance, 0);
}

// 整備からの経過距離: 整備時オドメーター＋現在値が揃えばその差、なければ整備後のルート集計
export function kmSinceMaint(log: MaintenanceLog, odometer: number, car: Car, routes: RouteLike[], userTags: TagDef[]): number {
  if (log.odometerKm != null && odometer > 0) return Math.max(0, odometer - log.odometerKm);
  const ids = carTagIdSet(userTags, car.tagId);
  if (ids.size === 0) return 0;
  return routes.filter(r => onCar(r, ids) && r.startTime >= log.timestamp).reduce((s, r) => s + r.totalDistance, 0);
}

export function maintLabel(log: MaintenanceLog): string {
  return log.type === 'other' ? (log.customLabel || 'その他') : MAINTENANCE_LABELS[log.type];
}

// 同じ整備（種類＋「その他」は名前）の中で最新の記録だけが期限判定の対象。
// 古い記録の期限を見ると、交換済みでも永遠に警告が出てしまう
function maintKey(log: MaintenanceLog): string {
  return log.type === 'other' ? `other:${(log.customLabel || '').trim()}` : log.type;
}

export function latestMaintLogIds(logs: MaintenanceLog[]): Set<string> {
  const latest = new Map<string, MaintenanceLog>();
  for (const log of logs) {
    const k = maintKey(log);
    const cur = latest.get(k);
    if (!cur || log.timestamp > cur.timestamp) latest.set(k, log);
  }
  return new Set([...latest.values()].map(l => l.id!).filter(Boolean));
}

function addMonths(ts: number, months: number): number {
  const d = new Date(ts);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return d.getTime();
}

export interface MaintDueItem {
  carId: string;
  carName: string;
  logId: string;
  label: string;
  overdue: boolean;  // 期限超過（false は「そろそろ」）
  detail: string;    // 例: あと120km / 2ヶ月超過
}

// 1件の整備記録の期限状態。期限が設定されていない・まだ先なら null
export function maintDueStatus(log: MaintenanceLog, kmSince: number, now = Date.now()): { overdue: boolean; detail: string } | null {
  const parts: { overdue: boolean; text: string; urgency: number }[] = [];
  if (log.nextDueKm != null && log.nextDueKm > 0) {
    const remain = log.nextDueKm - kmSince;
    if (remain <= 0) parts.push({ overdue: true, text: `${Math.round(-remain).toLocaleString()}km超過`, urgency: 2 });
    else if (remain <= SOON_KM) parts.push({ overdue: false, text: `あと${Math.round(remain)}km`, urgency: 1 });
  }
  if (log.nextDueMonths != null && log.nextDueMonths > 0) {
    const days = Math.ceil((addMonths(log.timestamp, log.nextDueMonths) - now) / DAY_MS);
    if (days <= 0) {
      const over = -days;
      parts.push({ overdue: true, text: over >= 60 ? `期限を${Math.floor(over / 30)}ヶ月超過` : `期限を${over}日超過`, urgency: 2 });
    } else if (days <= SOON_DAYS) {
      parts.push({ overdue: false, text: `期限まであと${days}日`, urgency: 1 });
    }
  }
  if (parts.length === 0) return null;
  parts.sort((a, b) => b.urgency - a.urgency);
  return { overdue: parts[0].overdue, detail: parts.map(p => p.text).join(' / ') };
}

// 全車の「整備の時期」一覧（超過→そろそろの順）
export function maintenanceDueItems(
  cars: Car[], logsByCar: Record<string, MaintenanceLog[]>, routes: RouteLike[], userTags: TagDef[], now = Date.now(),
): MaintDueItem[] {
  const items: MaintDueItem[] = [];
  for (const car of cars) {
    const logs = logsByCar[car.id] ?? [];
    if (logs.length === 0) continue;
    const latest = latestMaintLogIds(logs);
    const odo = carOdometer(car, routes, userTags);
    for (const log of logs) {
      if (!log.id || !latest.has(log.id)) continue;
      const st = maintDueStatus(log, kmSinceMaint(log, odo, car, routes, userTags), now);
      if (!st) continue;
      items.push({ carId: car.id, carName: car.nickname, logId: log.id, label: maintLabel(log), ...st });
    }
  }
  return items.sort((a, b) => Number(b.overdue) - Number(a.overdue));
}
