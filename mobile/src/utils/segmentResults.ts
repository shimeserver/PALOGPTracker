// 1本のルートが、登録した区間を何分で走ったか（記録の保存時・ルート詳細で表示）。
// 過去の全ルートの点列はスマホに無いので、ベストは区間に保存された値（Web が全ルートから計算して書く）と比べる。
import { TrackPoint } from '../types';
import { findSegmentAttempts, formatLap, SegmentGate, longestStopMs, isRunExcluded, runKey, RunOverride } from './segmentTimes';

export interface SegmentBest {
  ms: number;
  at: number;        // その記録の出発時刻
  routeId?: string;
}

export interface SegmentDef {
  id: string;
  userId: string;
  name: string;
  start: SegmentGate;
  end: SegmentGate;
  stopAtEnd?: boolean;
  best?: SegmentBest;     // 順方向（スタート→ゴール）のベスト
  bestRev?: SegmentBest;  // 逆方向のベスト
  stopFilterMin?: number; // 途中でこの分数以上止まった記録はベストにしない（未設定=5分、0=制限なし）
  runOverrides?: Record<string, RunOverride>;
}

export interface SegmentResult {
  segment: SegmentDef;
  reverse: boolean;
  label: string;     // 例: 家 → 大黒PA
  ms: number;
  startTime: number;
  prevBest?: SegmentBest;
  isNewBest: boolean; // 保存されていたベストより速い（ベストが未計算なら false）
  stopMs: number;     // 途中で一番長く止まっていた時間
  excluded: boolean;  // 途中停車が長い等でベストの対象外
}

export function segmentLabel(seg: SegmentDef, reverse: boolean): string {
  if (!reverse) return seg.name;
  return `${seg.end.label ?? 'ゴール'} → ${seg.start.label ?? 'スタート'}`;
}

// ルートの中で一番速かった通過を、区間ごと・方向ごとに1件ずつ。
// 途中で長く止まった通過（コンビニに寄った等）はベストの対象外（Web の区間タブと同じ判定）
export function computeSegmentResults(points: TrackPoint[], segments: SegmentDef[], routeId?: string): SegmentResult[] {
  const out: SegmentResult[] = [];
  for (const seg of segments) {
    for (const reverse of [false, true]) {
      const [a, b] = reverse ? [seg.end, seg.start] : [seg.start, seg.end];
      const attempts = findSegmentAttempts(points, a, b, { stopAtEnd: !!seg.stopAtEnd });
      if (attempts.length === 0) continue;
      const judged = attempts.map(x => {
        const stopMs = longestStopMs(points, x);
        return { x, stopMs, excluded: isRunExcluded(stopMs, runKey(routeId, x.startTime), seg.stopFilterMin, seg.runOverrides) };
      });
      const pool = judged.some(j => !j.excluded) ? judged.filter(j => !j.excluded) : judged;
      const fastest = pool.reduce((m, j) => (j.x.durationMs < m.x.durationMs ? j : m));
      const prevBest = reverse ? seg.bestRev : seg.best;
      out.push({
        segment: seg, reverse, label: segmentLabel(seg, reverse),
        ms: fastest.x.durationMs, startTime: fastest.x.startTime, prevBest,
        isNewBest: !fastest.excluded && prevBest != null && fastest.x.durationMs < prevBest.ms,
        stopMs: fastest.stopMs, excluded: fastest.excluded,
      });
    }
  }
  return out;
}

// このルート自身が保存済みのベスト（同じ記録）かどうか
export function isSameAsBest(r: SegmentResult): boolean {
  return r.prevBest != null && Math.abs(r.prevBest.ms - r.ms) < 1000 && Math.abs(r.prevBest.at - r.startTime) < 60000;
}

export function formatSegmentResult(r: SegmentResult): string {
  const time = formatLap(r.ms);
  if (r.excluded) return `${r.label} ${time}（途中${Math.round(r.stopMs / 60000)}分停車のためベスト対象外）`;
  if (r.isNewBest) return `${r.label} ${time} 🏆 自己ベスト！（前 ${formatLap(r.prevBest!.ms)}）`;
  if (isSameAsBest(r)) return `${r.label} ${time} 🏆 ベスト`;
  if (r.prevBest) return `${r.label} ${time}（ベスト ${formatLap(r.prevBest.ms)} ＋${formatLap(r.ms - r.prevBest.ms)}）`;
  return `${r.label} ${time}`;
}
