// Web版 web/src/utils/segmentTimes.ts と同じ内容（区間タイムの判定）。変更するときは両方そろえること
// 区間タイム: スタート地点の円を出てから、ゴール地点の円に入るまでの時間を全ルートから探す。
//
// - 出発 = ゴールに着く前に最後にスタート円の中にいた瞬間（家の前で暖機していた時間は含まない）
// - 到着 = 出発後、最初にゴール円に入った瞬間
// - 円の境界を通過した時刻は、点と点の間を線形補間して求める（1秒間隔の記録でも±1秒より細かい）
// - 点が飛んでいて円の中に1点も入らない場合（トンネル・GPS喪失）でも、線分が円を横切れば通過とみなす
// - 1つのルートで何度も往復していれば、その回数ぶんの記録になる
// - stopAtEnd: ゴールで停車した記録だけ数える（ゴール円に60秒以上いた、またはそこで記録が終わった）。
//   SA/PA の横を本線で素通りしただけの記録を除くため。素通りでは出発をリセットしない
import type { TrackPoint } from '../types';

export interface SegmentGate {
  lat: number;
  lng: number;
  radiusM: number;
  label?: string;
}

export interface SegmentAttempt {
  // 区間の始まり（スタート円を出た点）と終わり（ゴール円に入った点）。idx は線分の始点、t はその線分上の位置 0〜1
  startIdx: number; startT: number;
  endIdx: number; endT: number;
  startTime: number;
  endTime: number;
  durationMs: number;
  distanceKm: number;
  avgKmh: number;
}

const M_PER_DEG_LAT = 110574;
export const STOP_DWELL_MS = 60_000;

export interface SegmentOptions {
  stopAtEnd?: boolean;
}

// ゲート中心を原点にした平面座標（m）。数km程度の範囲なら十分な精度
function toLocal(g: SegmentGate) {
  const kx = 111320 * Math.cos(g.lat * Math.PI / 180);
  return (p: { lat: number; lng: number }) => ({ x: (p.lng - g.lng) * kx, y: (p.lat - g.lat) * M_PER_DEG_LAT });
}

// 線分 A→B（t∈[0,1]）のうち円の中にある範囲 [t0, t1]。かすりもしなければ null
function insideInterval(ax: number, ay: number, bx: number, by: number, r: number): [number, number] | null {
  const dx = bx - ax, dy = by - ay;
  const a = dx * dx + dy * dy;
  const c = ax * ax + ay * ay - r * r;
  if (a < 1e-9) return c <= 0 ? [0, 1] : null; // 同じ地点に止まっている
  const b = 2 * (ax * dx + ay * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - sq) / (2 * a));
  const t1 = Math.min(1, (-b + sq) / (2 * a));
  return t0 <= t1 ? [t0, t1] : null;
}

function segKm(a: TrackPoint, b: TrackPoint): number {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// ルートがゲートの近くを通りうるか（外接矩形で粗く判定。全ルート走査を軽くする）
const bboxCache = new WeakMap<TrackPoint[], { minLat: number; maxLat: number; minLng: number; maxLng: number }>();
function bbox(points: TrackPoint[]) {
  let b = bboxCache.get(points);
  if (!b) {
    b = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
    for (const p of points) {
      if (p.lat < b.minLat) b.minLat = p.lat;
      if (p.lat > b.maxLat) b.maxLat = p.lat;
      if (p.lng < b.minLng) b.minLng = p.lng;
      if (p.lng > b.maxLng) b.maxLng = p.lng;
    }
    bboxCache.set(points, b);
  }
  return b;
}
function mayReach(points: TrackPoint[], g: SegmentGate): boolean {
  const b = bbox(points);
  const dLat = g.radiusM / M_PER_DEG_LAT;
  const dLng = g.radiusM / (111320 * Math.cos(g.lat * Math.PI / 180));
  return g.lat >= b.minLat - dLat && g.lat <= b.maxLat + dLat && g.lng >= b.minLng - dLng && g.lng <= b.maxLng + dLng;
}

export function findSegmentAttempts(points: TrackPoint[], start: SegmentGate, end: SegmentGate, opts: SegmentOptions = {}): SegmentAttempt[] {
  if (points.length < 2 || !mayReach(points, start) || !mayReach(points, end)) return [];
  const ls = toLocal(start), le = toLocal(end);
  const out: SegmentAttempt[] = [];
  let dep: { idx: number; t: number } | null = null; // 出発（最後にスタート円の中にいた位置）
  let cum = 0; // 点 i までの累積距離
  const cumAt: number[] = new Array(points.length);
  cumAt[0] = 0;

  const timeAt = (idx: number, t: number) => {
    const a = points[idx], b = points[idx + 1];
    return a.timestamp + t * (b.timestamp - a.timestamp);
  };
  const distAt = (idx: number, t: number) => cumAt[idx] + t * segKm(points[idx], points[idx + 1]);
  const endInterval = (k: number) => {
    const ea = le(points[k]), eb = le(points[k + 1]);
    return insideInterval(ea.x, ea.y, eb.x, eb.y, end.radiusM);
  };
  // ゴール円に入った後、60秒以上とどまったか（円の中で記録が終わっていれば停車とみなす）
  const stoppedAtEnd = (idx: number, t: number) => {
    const arrivedAt = timeAt(idx, t);
    for (let k = idx; k < points.length - 1; k++) {
      const iv = endInterval(k);
      if (!iv) return timeAt(k, 0) - arrivedAt >= STOP_DWELL_MS;
      if (iv[1] < 1) return timeAt(k, iv[1]) - arrivedAt >= STOP_DWELL_MS;
    }
    return true;
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    cum += segKm(a, b);
    cumAt[i + 1] = cum;
    const sa = ls(a), sb = ls(b);
    const sIn = insideInterval(sa.x, sa.y, sb.x, sb.y, start.radiusM);
    const ea = le(a), eb = le(b);
    const eIn = insideInterval(ea.x, ea.y, eb.x, eb.y, end.radiusM);

    const arrive = (t: number) => {
      if (!dep) return;
      if (opts.stopAtEnd && !stoppedAtEnd(i, t)) return; // 素通り: 出発はそのまま、次にゴールで止まるまで待つ
      const startTime = timeAt(dep.idx, dep.t);
      const endTime = timeAt(i, t);
      const distanceKm = Math.max(0, distAt(i, t) - distAt(dep.idx, dep.t));
      const durationMs = endTime - startTime;
      if (durationMs > 0) {
        out.push({
          startIdx: dep.idx, startT: dep.t, endIdx: i, endT: t,
          startTime, endTime, durationMs, distanceKm,
          avgKmh: distanceKm / (durationMs / 3600000),
        });
      }
      dep = null;
    };

    // 同じ線分の中で両方の円を通ることもある（点が飛んでいる時）。線分上の順番どおりに処理する
    if (eIn && (!sIn || eIn[0] < sIn[0])) {
      arrive(eIn[0]);
      if (sIn) dep = { idx: i, t: sIn[1] };
    } else {
      if (sIn) dep = { idx: i, t: sIn[1] };
      if (eIn) arrive(eIn[0]);
    }
  }
  return out;
}

// 区間の通過部分の点列（地図のハイライト用）。両端は円の境界の補間点
export function attemptPath(points: TrackPoint[], at: Pick<SegmentAttempt, 'startIdx' | 'startT' | 'endIdx' | 'endT'>): { lat: number; lng: number }[] {
  const lerp = (idx: number, t: number) => {
    const a = points[idx], b = points[idx + 1];
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  };
  const path = [lerp(at.startIdx, at.startT)];
  for (let k = at.startIdx + 1; k <= at.endIdx; k++) path.push({ lat: points[k].lat, lng: points[k].lng });
  path.push(lerp(at.endIdx, at.endT));
  return path;
}

// ── 途中停車の判定（コンビニ等に寄った記録をランキングから外すため） ──

export const STOP_RADIUS_M = 40;           // この範囲にとどまっていたら「止まっていた」
export const DEFAULT_STOP_FILTER_MIN = 5;  // 既定: 途中で5分以上止まった記録は除外（信号待ち・渋滞は数分なので残る）

function distM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const kx = 111320 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot((a.lng - b.lng) * kx, (a.lat - b.lat) * M_PER_DEG_LAT);
}

// 区間の途中（スタート円を出てからゴール円に入るまで）で一番長く止まっていた時間
export function longestStopMs(points: TrackPoint[], at: Pick<SegmentAttempt, 'startIdx' | 'endIdx'>): number {
  const from = at.startIdx + 1, to = at.endIdx; // 円の外にある点だけを見る
  if (to < from) return 0;
  let longest = 0;
  let anchor = points[from], last = anchor;
  for (let k = from + 1; k <= to; k++) {
    const p = points[k];
    if (distM(anchor, p) <= STOP_RADIUS_M) { last = p; continue; }
    longest = Math.max(longest, last.timestamp - anchor.timestamp);
    anchor = p; last = p;
  }
  return Math.max(longest, last.timestamp - anchor.timestamp);
}

// 記録の識別子（手動で除外/含めるの保存用）
export function runKey(routeId: string | undefined, startTime: number): string {
  return `${routeId ?? 'local'}@${Math.round(startTime / 1000)}`;
}

export type RunOverride = 'in' | 'out';

// ランキング・ベストから外すか: 手動の指定が優先、なければ途中停車の長さで判定
export function isRunExcluded(stopMs: number, key: string, stopFilterMin: number | undefined, overrides?: Record<string, RunOverride>): boolean {
  const o = overrides?.[key];
  if (o === 'out') return true;
  if (o === 'in') return false;
  const min = stopFilterMin ?? DEFAULT_STOP_FILTER_MIN;
  return min > 0 && stopMs >= min * 60000;
}

// ── ゴースト対決用 ──

export interface TimelinePoint { t: number; lat: number; lng: number; }

// 区間の通過部分を「出発からの経過時間」つきの点列にする
export function attemptTimeline(points: TrackPoint[], at: SegmentAttempt): TimelinePoint[] {
  const path = attemptPath(points, at);
  const out: TimelinePoint[] = [{ t: 0, ...path[0] }];
  for (let k = at.startIdx + 1; k <= at.endIdx; k++) {
    out.push({ t: Math.max(0, points[k].timestamp - at.startTime), lat: points[k].lat, lng: points[k].lng });
  }
  out.push({ t: at.durationMs, ...path[path.length - 1] });
  return out;
}

// 経過時間 t のときの位置（ゴール後はゴール地点）
export function positionOnTimeline(tl: TimelinePoint[], t: number): { lat: number; lng: number } {
  if (t <= 0) return tl[0];
  const lastP = tl[tl.length - 1];
  if (t >= lastP.t) return lastP;
  let lo = 0, hi = tl.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (tl[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = tl[lo], b = tl[hi];
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

export function gateDistanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const p = toLocal({ ...a, radiusM: 0 })(b);
  return Math.hypot(p.x, p.y);
}

export function formatLap(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
