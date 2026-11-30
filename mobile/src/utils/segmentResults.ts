// 1本のルートが、登録した区間を何分で走ったか（記録の保存時・ルート詳細で表示）。
// 過去の全ルートの点列はスマホに無いので、ベストは区間に保存された値（Web が全ルートから計算して書く）と比べる。
import { TrackPoint } from '../types';
import { findSegmentAttempts, formatLap, SegmentGate } from './segmentTimes';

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
}

export interface SegmentResult {
  segment: SegmentDef;
  reverse: boolean;
  label: string;     // 例: 家 → 大黒PA
  ms: number;
  startTime: number;
  prevBest?: SegmentBest;
  isNewBest: boolean; // 保存されていたベストより速い（ベストが未計算なら false）
}

export function segmentLabel(seg: SegmentDef, reverse: boolean): string {
  if (!reverse) return seg.name;
  return `${seg.end.label ?? 'ゴール'} → ${seg.start.label ?? 'スタート'}`;
}

// ルートの中で一番速かった通過を、区間ごと・方向ごとに1件ずつ
export function computeSegmentResults(points: TrackPoint[], segments: SegmentDef[]): SegmentResult[] {
  const out: SegmentResult[] = [];
  for (const seg of segments) {
    for (const reverse of [false, true]) {
      const [a, b] = reverse ? [seg.end, seg.start] : [seg.start, seg.end];
      const attempts = findSegmentAttempts(points, a, b, { stopAtEnd: !!seg.stopAtEnd });
      if (attempts.length === 0) continue;
      const fastest = attempts.reduce((m, x) => (x.durationMs < m.durationMs ? x : m));
      const prevBest = reverse ? seg.bestRev : seg.best;
      out.push({
        segment: seg, reverse, label: segmentLabel(seg, reverse),
        ms: fastest.durationMs, startTime: fastest.startTime, prevBest,
        isNewBest: prevBest != null && fastest.durationMs < prevBest.ms,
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
  if (r.isNewBest) return `${r.label} ${time} 🏆 自己ベスト！（前 ${formatLap(r.prevBest!.ms)}）`;
  if (isSameAsBest(r)) return `${r.label} ${time} 🏆 ベスト`;
  if (r.prevBest) return `${r.label} ${time}（ベスト ${formatLap(r.prevBest.ms)} ＋${formatLap(r.ms - r.prevBest.ms)}）`;
  return `${r.label} ${time}`;
}
