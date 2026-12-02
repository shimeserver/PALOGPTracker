import { describe, it, expect } from 'vitest';
import { buildSpeedRuns, speedBand, speedColor, nextSpeedBand, runPathUpTo } from '../speedRuns';

const pts = (speeds: number[]) => speeds.map((speed, i) => ({ lat: 35 + i * 0.0001, lng: 139, speed }));

describe('速度カラーの線まとめ', () => {
  it('色の帯は従来の速度色と同じ境目', () => {
    expect(speedColor(0)).toBe('#9ca3af');
    expect(speedColor(20)).toBe('#ef4444');
    expect(speedColor(20.1)).toBe('#f97316');
    expect(speedColor(100)).toBe('#eab308');
    expect(speedColor(150)).toBe('#22c55e');
    expect(speedColor(200)).toBe('#3b82f6');
    expect(speedColor(201)).toBe('#a855f7');
  });

  it('同じ色が続く間は1本の線にまとめ、隣の線と端の点を共有する', () => {
    const runs = buildSpeedRuns(pts([0, 30, 35, 40, 80, 85, 90]));
    expect(runs.map(r => r.color)).toEqual(['#f97316', '#eab308']);
    expect(runs[0]).toMatchObject({ start: 0, end: 3 });
    expect(runs[1]).toMatchObject({ start: 3, end: 6 });
    expect(runs[0].path).toHaveLength(4);
    expect(runs[0].path[3]).toEqual(runs[1].path[0]);
  });

  it('全区間がどれか1本の線に含まれる（点数の多い10Hz記録でも本数は少ない）', () => {
    const speeds = Array.from({ length: 36000 }, (_, i) => 80 + 30 * Math.sin(i / 3000) + (i % 7) * 0.3);
    const runs = buildSpeedRuns(pts(speeds));
    expect(runs.length).toBeLessThan(100);
    expect(runs[0].start).toBe(0);
    expect(runs[runs.length - 1].end).toBe(35999);
    for (let i = 1; i < runs.length; i++) expect(runs[i].start).toBe(runs[i - 1].end);
  });

  it('境目付近の細かい揺れでは色を入れ替えない', () => {
    const speeds = [0, 58, 61, 59, 61.5, 59.5, 61, 58];
    expect(buildSpeedRuns(pts(speeds))).toHaveLength(1);
    // はっきり越えたら切り替える
    expect(buildSpeedRuns(pts([0, 58, 63, 64])).map(r => r.color)).toEqual(['#f97316', '#eab308']);
  });

  it('止まったら揺れ幅に関係なくすぐ灰色にする', () => {
    expect(nextSpeedBand(speedBand(5), 0)).toBe(0);
    expect(buildSpeedRuns(pts([0, 5, 0, 0])).map(r => r.color)).toEqual(['#ef4444', '#9ca3af']);
  });

  it('停止中の小さな速度の揺れ（RaceBox）では灰色のまま、はっきり動き出したら赤', () => {
    expect(buildSpeedRuns(pts([0, 0, 0.3, 0.1, 0.4, 0.2, 0, 0.5, 1.4, 0.6]))).toHaveLength(1);
    const runs = buildSpeedRuns(pts([0, 0.2, 0.4, 2, 5, 10]));
    expect(runs.map(r => r.color)).toEqual(['#9ca3af', '#ef4444']);
    expect(runs[1].start).toBe(3);
  });

  it('再生中は今の点までの部分だけを描く', () => {
    const runs = buildSpeedRuns(pts([0, 30, 35, 40, 80, 85, 90]));
    expect(runPathUpTo(runs[0], 2)).toHaveLength(3);
    expect(runPathUpTo(runs[0], 5)).toBe(runs[0].path);
    expect(runPathUpTo(runs[1], 3)).toBeNull();
    expect(runPathUpTo(runs[1], 4)).toHaveLength(2);
  });

  it('2点未満なら線なし', () => {
    expect(buildSpeedRuns(pts([50]))).toEqual([]);
  });
});
