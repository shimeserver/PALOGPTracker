import { describe, it, expect } from 'vitest';
import { findSegmentAttempts, attemptPath, formatLap, gateDistanceM, longestStopMs, isRunExcluded, runKey, attemptTimeline, positionOnTimeline } from '../segmentTimes';
import type { TrackPoint } from '../../firebase/data';

// 東西に一直線の道（緯度35度）。lng 139.00 → 139.10 は約 9.13km
const LAT = 35;
const M_PER_DEG_LNG = 111320 * Math.cos(LAT * Math.PI / 180);
const HOME = { lat: LAT, lng: 139.0, radiusM: 100 };
const PA = { lat: LAT, lng: 139.1, radiusM: 100 };

// x[m]（HOMEから東向き）の列を、1秒ごとの点にする
function track(xs: number[], t0 = 0, dt = 1000): TrackPoint[] {
  return xs.map((x, i) => ({ lat: LAT, lng: 139.0 + x / M_PER_DEG_LNG, timestamp: t0 + i * dt, speed: 0 }));
}
function drive(from: number, to: number, mps: number): number[] {
  const n = Math.round(Math.abs(to - from) / mps);
  return Array.from({ length: n + 1 }, (_, i) => from + (to - from) * (i / n));
}

describe('区間タイム', () => {
  const D = 0.1 * M_PER_DEG_LNG; // HOME〜PA の距離(m)

  it('円の境界の通過時刻を補間して、出発〜到着の時間を出す', () => {
    const pts = track(drive(0, D, 20)); // 20m/s 一定
    const [a, ...rest] = findSegmentAttempts(pts, HOME, PA);
    expect(rest).toHaveLength(0);
    // 円の外周どうしの距離 (D - 200m) を 20m/s で走る
    expect(a.durationMs / 1000).toBeCloseTo((D - 200) / 20, 0);
    expect(a.distanceKm).toBeCloseTo((D - 200) / 1000, 1);
    expect(a.avgKmh).toBeCloseTo(72, 0);
  });

  it('家の前での暖機（スタート円の中で止まっている時間）は含めない', () => {
    const idle = Array(600).fill(0); // 10分停車
    const pts = track([...idle, ...drive(0, D, 20)]);
    const [a] = findSegmentAttempts(pts, HOME, PA);
    expect(a.durationMs / 1000).toBeCloseTo((D - 200) / 20, 0);
  });

  it('点が飛んで円の中に1点も無くても、線分が円を横切れば通過とみなす', () => {
    // -1000m → +1000m を1ステップ（HOMEの円をまたぐ）→ その後PAの円もまたいで通り過ぎる
    const pts = track([-1000, 1000, D - 1000, D + 1000], 0, 100000);
    const res = findSegmentAttempts(pts, HOME, PA);
    expect(res).toHaveLength(1);
    // 出発は +100m 地点（2000m中1100m＝0.55）、到着は D-100m 地点
    expect(res[0].startTime).toBeCloseTo(55000, -1);
    expect(res[0].endTime).toBeCloseTo(200000 + 45000, -1);
  });

  it('往復すればその回数、逆方向（PA→家）は数えない', () => {
    const pts = track([...drive(0, D, 25), ...drive(D, 0, 25), ...drive(0, D, 25)]);
    expect(findSegmentAttempts(pts, HOME, PA)).toHaveLength(2);
    expect(findSegmentAttempts(pts, PA, HOME)).toHaveLength(1);
  });

  it('途中で家に戻ったら、最後に家を出た時から数える', () => {
    const pts = track([...drive(0, 2000, 20), ...drive(2000, 0, 20), ...drive(0, D, 20)]);
    const res = findSegmentAttempts(pts, HOME, PA);
    expect(res).toHaveLength(1);
    expect(res[0].durationMs / 1000).toBeCloseTo((D - 200) / 20, 0);
  });

  it('ゴールに着かないルート・近くを通らないルートは記録なし', () => {
    expect(findSegmentAttempts(track(drive(0, D / 2, 20)), HOME, PA)).toHaveLength(0);
    const far = track(drive(0, D, 20)).map(p => ({ ...p, lat: p.lat + 0.05 }));
    expect(findSegmentAttempts(far, HOME, PA)).toHaveLength(0);
  });

  it('「ゴールで停車した記録だけ」: PAの横を素通りした記録は数えず、出発はそのまま待つ', () => {
    const passBy = track(drive(0, D + 3000, 20)); // PAの円を通り抜けて先へ
    expect(findSegmentAttempts(passBy, HOME, PA)).toHaveLength(1);
    expect(findSegmentAttempts(passBy, HOME, PA, { stopAtEnd: true })).toHaveLength(0);

    const stop = track([...drive(0, D, 20), ...Array(120).fill(D), ...drive(D, D + 3000, 20)]); // PAで2分停車
    expect(findSegmentAttempts(stop, HOME, PA, { stopAtEnd: true })).toHaveLength(1);

    const endsAtPa = track(drive(0, D, 20)); // PAで記録終了
    expect(findSegmentAttempts(endsAtPa, HOME, PA, { stopAtEnd: true })).toHaveLength(1);

    // 一度素通りして、Uターンして戻ってきてPAで停車 → 家を出てから2回目に入るまで
    const back = track([...drive(0, D + 2000, 20), ...drive(D + 2000, D, 20), ...Array(120).fill(D)]);
    const [a, ...rest] = findSegmentAttempts(back, HOME, PA, { stopAtEnd: true });
    expect(rest).toHaveLength(0);
    // 折り返し地点は2回記録される（drive の端点の重複）ので +1秒
    expect(a.durationMs / 1000).toBeCloseTo((D - 100 + 2000 + 1900) / 20 + 1, 0);
  });

  it('ハイライト用の点列は円の境界から境界まで', () => {
    const pts = track(drive(0, D, 20));
    const [a] = findSegmentAttempts(pts, HOME, PA);
    const path = attemptPath(pts, a);
    expect(gateDistanceM(HOME, path[0])).toBeCloseTo(100, 0);
    expect(gateDistanceM(PA, path[path.length - 1])).toBeCloseTo(100, 0);
  });

  it('途中停車: 途中で止まっていた一番長い時間（信号待ち程度は短く出る）', () => {
    const half = D / 2;
    const withShop = track([...drive(0, half, 20), ...Array(360).fill(half), ...drive(half, D, 20)]); // 途中で6分
    const [a] = findSegmentAttempts(withShop, HOME, PA);
    expect(longestStopMs(withShop, a) / 1000).toBeGreaterThan(350);
    expect(longestStopMs(withShop, a) / 1000).toBeLessThan(370);
    const withSignal = track([...drive(0, half, 20), ...Array(60).fill(half), ...drive(half, D, 20)]); // 信号1分
    const [b] = findSegmentAttempts(withSignal, HOME, PA);
    expect(longestStopMs(withSignal, b) / 1000).toBeLessThan(70);
    const nonstop = track(drive(0, D, 20));
    const [n] = findSegmentAttempts(nonstop, HOME, PA);
    expect(longestStopMs(nonstop, n)).toBeLessThan(5000);
  });

  it('除外の判定: 手動の指定が優先、なければ途中停車の長さ（既定5分）', () => {
    const k = runKey('r1', 1_700_000_000_123);
    expect(k).toBe('r1@1700000000');
    expect(isRunExcluded(6 * 60000, k, undefined)).toBe(true);           // 既定5分
    expect(isRunExcluded(4 * 60000, k, undefined)).toBe(false);
    expect(isRunExcluded(4 * 60000, k, 3)).toBe(true);
    expect(isRunExcluded(60 * 60000, k, 0)).toBe(false);                 // 除外しない設定
    expect(isRunExcluded(6 * 60000, k, 5, { [k]: 'in' })).toBe(false);   // 手動で含める
    expect(isRunExcluded(0, k, 5, { [k]: 'out' })).toBe(true);           // 手動で除外
  });

  it('ゴースト用の経過時間つき点列', () => {
    const pts = track(drive(0, D, 20));
    const [a] = findSegmentAttempts(pts, HOME, PA);
    const tl = attemptTimeline(pts, a);
    expect(tl[0].t).toBe(0);
    expect(tl[tl.length - 1].t).toBe(a.durationMs);
    const mid = positionOnTimeline(tl, a.durationMs / 2);
    expect(gateDistanceM(HOME, mid)).toBeCloseTo(D / 2, -2); // 等速なので半分の時間で半分の距離
    expect(positionOnTimeline(tl, a.durationMs * 2)).toEqual(tl[tl.length - 1]);
  });

  it('タイム表示', () => {
    expect(formatLap(65_000)).toBe('1:05');
    expect(formatLap(3_725_000)).toBe('1:02:05');
  });
});
