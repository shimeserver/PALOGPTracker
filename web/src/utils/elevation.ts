// 標高の記録（最高地点・1日で一番登った日）。
// GPS の標高は数m〜数十mぶれ、1点だけ大きく外れることもあるので、中央値でならしてから計算する。
// （スマホのGPSは楕円体高のため、海抜より30〜40mほど高く出ることがある）
import type { Route } from '../firebase/data';
import { dayKey } from './yearReview';

const WINDOW = 7;          // 中央値フィルタの幅（点）
const DEADBAND_M = 5;      // ±この範囲の上下はぶれとみなして獲得標高に数えない
const ALT_MIN = -100, ALT_MAX = 4000; // 日本で起こりえない値は捨てる（富士山 3,776m）

// 標高のある点だけを、中央値でならした値にする。標高データが少ないルートは null
export function smoothedAltitudes(route: Route): { idx: number; alt: number }[] | null {
  const raw: { idx: number; alt: number }[] = [];
  route.points?.forEach((p, idx) => {
    if (p.alt != null && Number.isFinite(p.alt) && p.alt > ALT_MIN && p.alt < ALT_MAX) raw.push({ idx, alt: p.alt });
  });
  if (raw.length < WINDOW) return null;
  const half = Math.floor(WINDOW / 2);
  return raw.map((r, i) => {
    const win = raw.slice(Math.max(0, i - half), Math.min(raw.length, i + half + 1)).map(x => x.alt).sort((a, b) => a - b);
    return { idx: r.idx, alt: win[Math.floor(win.length / 2)] };
  });
}

// 獲得標高: ±DEADBAND_M の不感帯でならした値が上がった分だけ数える（細かい上下のぶれは数えない）。
// 折り返しごとに不感帯の分だけ少なめに出るが、ぶれで大きく増えるよりよい
export function climbGain(alts: number[]): number {
  if (alts.length === 0) return 0;
  // 最初の1点のぶれで基準がずれないよう、出だし数点の平均から始める
  const head = alts.slice(0, 5);
  let gain = 0, f = head.reduce((a, b) => a + b, 0) / head.length;
  for (const v of alts) {
    if (v > f + DEADBAND_M) { gain += v - DEADBAND_M - f; f = v - DEADBAND_M; }
    else if (v < f - DEADBAND_M) f = v + DEADBAND_M;
  }
  return gain;
}

export interface HighestPoint { route: Route; alt: number; idx: number; at: number; }
export interface ClimbDay { day: string; gain: number; routes: Route[]; }
export interface ElevationRecords { highest: HighestPoint | null; climbDay: ClimbDay | null; routesWithAlt: number; }

export function elevationRecords(routes: Route[]): ElevationRecords {
  let highest: HighestPoint | null = null;
  const byDay = new Map<string, ClimbDay>();
  let routesWithAlt = 0;
  for (const r of routes) {
    const s = smoothedAltitudes(r);
    if (!s) continue;
    routesWithAlt++;
    for (const x of s) {
      if (!highest || x.alt > highest.alt) highest = { route: r, alt: x.alt, idx: x.idx, at: r.points[x.idx].timestamp };
    }
    const k = dayKey(r.startTime);
    const d = byDay.get(k) ?? { day: k, gain: 0, routes: [] };
    d.gain += climbGain(s.map(x => x.alt));
    d.routes.push(r);
    byDay.set(k, d);
  }
  let climbDay: ClimbDay | null = null;
  for (const d of byDay.values()) if (!climbDay || d.gain > climbDay.gain) climbDay = d;
  return { highest, climbDay: climbDay && climbDay.gain > 0 ? climbDay : null, routesWithAlt };
}
