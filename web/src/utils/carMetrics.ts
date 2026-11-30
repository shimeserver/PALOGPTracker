// 愛車まわりの計算（燃費・ガソリン代の目安・整備時期）。
// CarsPanel・ルート表示・メイン画面のバナーで同じ計算を使うためにまとめている。
import type { Car, FuelLog, MaintenanceLog, Route, TagDef } from '../firebase/data';
import { MAINTENANCE_LABELS } from '../firebase/data';

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// GPS点列の時間窓内の実走距離を計算（窓をまたぐ最初と最後の区間は時間比例で補間）
export function distanceInWindow(pts: { lat: number; lng: number; timestamp: number }[], t0: number, t1: number): number {
  if (pts.length < 2) return 0;
  let dist = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b.timestamp <= t0 || a.timestamp >= t1) continue;
    const segDist = haversineKm(a, b);
    const segDur = b.timestamp - a.timestamp;
    if (segDur <= 0) { dist += segDist; continue; }
    const effStart = Math.max(a.timestamp, t0);
    const effEnd = Math.min(b.timestamp, t1);
    dist += segDist * (effEnd - effStart) / segDur;
  }
  return dist;
}

// ルートのタグがcarTagIdと「同名」かどうかを判定（ID直接一致 + 名前一致の両方）
export function routeMatchesCarTag(routeTags: string[], allTags: TagDef[], carTagId: string): boolean {
  const carTagName = allTags.find(t => t.id === carTagId)?.name;
  return routeTags.some(id => {
    if (id === carTagId) return true; // 削除済みtagIdがルートに残っている場合も対応
    if (!carTagName) return false;
    return allTags.find(t => t.id === id)?.name === carTagName; // 同名タグ対応
  });
}

export type FuelLogEnriched = FuelLog & { distanceSince?: number; litersSince?: number; efficiency?: number };

/**
 * 満タン法: 満タン給油ごとに「前回満タンからの走行距離 ÷ その区間の全給油量」で燃費を算出。
 * fast=true のときは窓に丸ごと入るルートを totalDistance で数え、窓をまたぐルートだけ点列で計算する
 * （全ルートの点列を毎回なめないので、ルート読み込み中に何度も再計算されても軽い）。
 */
export function enrichFuelLogs(logs: FuelLog[], routes: Route[], allTags: TagDef[], carTagId?: string, fast = false): FuelLogEnriched[] {
  const asc = [...logs].sort((a, b) => a.timestamp - b.timestamp);
  return asc.map((log, i) => {
    if (i === 0 || !log.isFull || !carTagId) return log;
    let prevFullIdx = -1;
    for (let j = i - 1; j >= 0; j--) { if (asc[j].isFull) { prevFullIdx = j; break; } }
    if (prevFullIdx < 0) return log;
    const prevFull = asc[prevFullIdx];
    // GPS点の実座標で時間窓内の距離を計算（時間比例の誤差を排除）。車ルートのみ。
    const distanceSince = routes
      .filter(r => (r.mode ?? 'car') === 'car'
        && routeMatchesCarTag(r.tags, allTags, carTagId)
        && r.endTime > prevFull.timestamp
        && r.startTime < log.timestamp)
      .reduce((s, r) => {
        if (fast && r.startTime >= prevFull.timestamp && r.endTime <= log.timestamp) {
          return s + r.totalDistance;
        }
        if (r.points?.length >= 2) {
          return s + distanceInWindow(r.points, prevFull.timestamp, log.timestamp);
        }
        // pointsがない場合のフォールバック（時間比例）
        const effStart = Math.max(r.startTime, prevFull.timestamp);
        const effEnd = Math.min(r.endTime, log.timestamp);
        const dur = r.endTime - r.startTime;
        if (dur <= 0 || effEnd <= effStart) return s;
        return s + r.totalDistance * ((effEnd - effStart) / dur);
      }, 0);
    // 前回満タンの次〜今回満タンまでの全給油量（継ぎ足し含む）が正しい分母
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

export interface FuelProfile {
  car: Car;
  kmPerL: number | null;
  logs: FuelLog[];
}

// 車ごとの燃費プロファイル（ガソリン代の目安用）
export function buildFuelProfiles(cars: Car[], logsByCar: Record<string, FuelLog[]>, routes: Route[], tags: TagDef[]): Record<string, FuelProfile> {
  const out: Record<string, FuelProfile> = {};
  for (const car of cars) {
    if (car.vehicleType === 'bicycle') continue;
    const logs = logsByCar[car.id] ?? [];
    const avg = averageEfficiency(enrichFuelLogs(logs, routes, tags, car.tagId, true));
    out[car.id] = { car, kmPerL: avg?.kmPerL ?? null, logs };
  }
  return out;
}

// ルートの車: 車タグで判定。タグが無い車ルートは、車（自転車以外）が1台だけならその車とみなす
export function carForRoute(route: Route, cars: Car[], tags: TagDef[]): { car: Car; assumed: boolean } | null {
  if (route.mode === 'walk' || route.mode === 'bicycle') return null;
  const tagged = cars.find(c => c.tagId && routeMatchesCarTag(route.tags, tags, c.tagId));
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

export function estimateFuelCost(route: Route, cars: Car[], tags: TagDef[], profiles: Record<string, FuelProfile>): FuelCostEstimate | null {
  if (!(route.totalDistance > 0)) return null;
  const hit = carForRoute(route, cars, tags);
  if (!hit) return null;
  const profile = profiles[hit.car.id];
  if (!profile?.kmPerL) return null;
  const price = priceAt(profile.logs, route.startTime);
  if (!price) return null;
  const liters = route.totalDistance / profile.kmPerL;
  return {
    yen: liters * price.price,
    liters,
    kmPerL: profile.kmPerL,
    pricePerLiter: price.price,
    priceAt: price.at,
    carName: hit.car.nickname,
    assumedCar: hit.assumed,
  };
}

export function formatYen(yen: number): string {
  // 目安なので10円単位に丸める
  return `${(Math.round(yen / 10) * 10).toLocaleString('ja-JP')}円`;
}

export function fuelCostTitle(e: FuelCostEstimate): string {
  const d = new Date(e.priceAt);
  return `${e.carName}${e.assumedCar ? '（車タグ未設定のため唯一の車で計算）' : ''}の平均燃費 ${e.kmPerL.toFixed(1)}km/L`
    + ` × ${Math.round(e.pricePerLiter)}円/L（${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}の給油）`
    + ` → 約${e.liters.toFixed(1)}L`;
}

// ── 整備時期 ──────────────────────────────────────────

const DAY_MS = 86400000;
const SOON_KM = 300;   // 残りこの距離を切ったら「そろそろ」
const SOON_DAYS = 30;  // 期限のこの日数前から「そろそろ」

function distanceSince(ts: number, routes: Route[], allTags: TagDef[], carTagId?: string) {
  if (!carTagId) return 0;
  return routes
    .filter(r => routeMatchesCarTag(r.tags, allTags, carTagId) && r.startTime >= ts)
    .reduce((s, r) => s + r.totalDistance, 0);
}

// 整備記録からの経過距離: 整備時オドメーター+現在総走行距離が揃えばその差、なければルート集計
export function kmSinceMaint(logOdometerKm: number | undefined, displayOdometer: number, ts: number, routes: Route[], allTags: TagDef[], carTagId?: string) {
  if (logOdometerKm != null && displayOdometer > 0) {
    return Math.max(0, displayOdometer - logOdometerKm);
  }
  return distanceSince(ts, routes, allTags, carTagId);
}

// オドメーター表示値: 手動ベース + 入力後のルート合計（入力なければその車のルート合計）
export function carOdometer(car: Car, routes: Route[], tags: TagDef[]): number {
  if (!car.tagId) return car.odometerKm ?? 0;
  const carRoutes = routes.filter(r => routeMatchesCarTag(r.tags, tags, car.tagId!));
  if (car.odometerKm != null) {
    const after = car.odometerSetAt != null
      ? carRoutes.filter(r => r.startTime >= car.odometerSetAt!).reduce((s, r) => s + r.totalDistance, 0)
      : 0;
    return car.odometerKm + after;
  }
  return carRoutes.reduce((s, r) => s + r.totalDistance, 0);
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
export function maintenanceDueItems(cars: Car[], logsByCar: Record<string, MaintenanceLog[]>, routes: Route[], tags: TagDef[], now = Date.now()): MaintDueItem[] {
  const items: MaintDueItem[] = [];
  for (const car of cars) {
    const logs = logsByCar[car.id] ?? [];
    if (logs.length === 0) continue;
    const latest = latestMaintLogIds(logs);
    const odo = carOdometer(car, routes, tags);
    for (const log of logs) {
      if (!log.id || !latest.has(log.id)) continue;
      const km = kmSinceMaint(log.odometerKm, odo, log.timestamp, routes, tags, car.tagId);
      const st = maintDueStatus(log, km, now);
      if (!st) continue;
      items.push({ carId: car.id, carName: car.nickname, logId: log.id, label: maintLabel(log), ...st });
    }
  }
  return items.sort((a, b) => Number(b.overdue) - Number(a.overdue));
}
