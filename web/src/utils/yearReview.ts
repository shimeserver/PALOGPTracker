// 年間ふりかえりの集計（画面とは分けてテストできるように純粋関数で）
import type { Route, TrackPoint } from '../firebase/data';

export function yearRange(year: number): [number, number] {
  return [new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()];
}

export function routesInYear(routes: Route[], year: number): Route[] {
  const [from, to] = yearRange(year);
  return routes.filter(r => r.startTime >= from && r.startTime < to);
}

// 記録があった年（新しい順）
export function yearsWithData(routes: Route[]): number[] {
  return [...new Set(routes.map(r => new Date(r.startTime).getFullYear()))].sort((a, b) => b - a);
}

export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 一番長く移動した日（その日に出発したルートの距離の合計。日をまたぐルートは出発日に数える）
export function longestDay(routes: Route[]): { day: string; km: number; routes: Route[] } | null {
  const byDay = new Map<string, Route[]>();
  for (const r of routes) {
    const k = dayKey(r.startTime);
    const list = byDay.get(k);
    if (list) list.push(r); else byDay.set(k, [r]);
  }
  let best: { day: string; km: number; routes: Route[] } | null = null;
  for (const [day, rs] of byDay) {
    const km = rs.reduce((s, r) => s + r.totalDistance, 0);
    if (!best || km > best.km) best = { day, km, routes: [...rs].sort((a, b) => a.startTime - b.startTime) };
  }
  return best;
}

export function monthlyKm(routes: Route[], year: number): number[] {
  const out = new Array(12).fill(0);
  for (const r of routes) {
    const d = new Date(r.startTime);
    if (d.getFullYear() === year) out[d.getMonth()] += r.totalDistance;
  }
  return out;
}

// ── 新しく走った道 ──
// 日本全体を約250m四方のマスに分け、その年より前に一度も通っていないマスを走った距離を数える。
// （同じ道の反対車線やGPSのぶれを「新しい道」と数えないための粗さ）

const CELL_LAT = 0.0025; // 約278m
const CELL_LNG = 0.003;  // 緯度35度で約273m
const MAX_SEG_KM = 2;    // これより長い点の間（GPSの飛び・フェリー等）は数えない
const FILL_STEP_KM = 0.1;
const CONTINUE_KM = 0.6; // この距離以内に通ったマスは「同じ道の続き」

function cellOf(lat: number, lng: number): number {
  return Math.floor(lat / CELL_LAT) * 200000 + Math.floor((lng + 180) / CELL_LNG);
}

function segKm(a: TrackPoint, b: TrackPoint): number {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// 線分が通るマスに印をつける（点の間隔が広くても途中のマスを取りこぼさない）
function markSegment(seen: Set<number>, a: TrackPoint, b: TrackPoint, km: number) {
  const n = Math.max(1, Math.ceil(km / FILL_STEP_KM));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    seen.add(cellOf(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t));
  }
}

export interface NewRoads {
  km: number;
  paths: { lat: number; lng: number }[][];
  firstYear: boolean; // その年より前の記録が無い（すべて新しい道になる）
}

export function newRoads(allRoutes: Route[], year: number): NewRoads {
  const [from, to] = yearRange(year);
  const seen = new Set<number>();
  let before = 0;
  for (const r of allRoutes) {
    if (r.startTime >= from || !r.points || r.points.length < 2) continue;
    before++;
    const pts = r.points;
    for (let i = 1; i < pts.length; i++) {
      const km = segKm(pts[i - 1], pts[i]);
      if (km <= MAX_SEG_KM) markSegment(seen, pts[i - 1], pts[i], km);
    }
  }

  const yearRoutes = allRoutes
    .filter(r => r.startTime >= from && r.startTime < to && r.points && r.points.length >= 2)
    .sort((a, b) => a.startTime - b.startTime);
  // その年に初めて通ったマスには「通った時点の累積走行距離」を記録する。
  // 直近 CONTINUE_KM 以内に通ったマスなら同じ道の続き（マスの中を進んでいる・境目をなぞっている）として数え、
  // しばらく走ってから戻ってきた場合（同じ年の別の日・往復の帰り道）は数えない
  const touched = new Map<number, number>();
  let cum = 0;
  let total = 0;
  const paths: { lat: number; lng: number }[][] = [];
  for (const r of yearRoutes) {
    const pts = r.points;
    let cur: { lat: number; lng: number }[] | null = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const km = segKm(a, b);
      if (km > MAX_SEG_KM) { cur = null; continue; }
      cum += km;
      const mid = cellOf((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
      const last = touched.get(mid);
      const isNew = !seen.has(mid) && (last === undefined || cum - last <= CONTINUE_KM);
      if (!isNew) { cur = null; continue; }
      total += km;
      const n = Math.max(1, Math.ceil(km / FILL_STEP_KM));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const c = cellOf(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
        if (!seen.has(c)) touched.set(c, cum);
      }
      if (!cur) {
        cur = [{ lat: a.lat, lng: a.lng }];
        paths.push(cur);
      }
      // 表示用は25m以上離れた点だけ残す（地図に載せる点数を減らす）
      const tail = cur[cur.length - 1];
      if (Math.abs(tail.lat - b.lat) + Math.abs(tail.lng - b.lng) > 0.00025) cur.push({ lat: b.lat, lng: b.lng });
    }
  }
  return { km: total, paths: paths.filter(p => p.length >= 2), firstYear: before === 0 };
}
