import { describe, it, expect } from 'vitest';
import { smoothedAltitudes, climbGain, elevationRecords } from '../elevation';
import type { Route } from '../../firebase/data';

function route(alts: (number | undefined)[], startTime = new Date(2026, 4, 3, 9).getTime()): Route {
  return {
    id: Math.random().toString(36).slice(2), userId: 'u', name: '', tags: [], startTime, endTime: startTime + 3600000,
    totalDistance: 0, avgSpeed: 0, maxSpeed: 0, source: 'recorded', createdAt: 0,
    points: alts.map((alt, i) => ({ lat: 35 + i * 0.001, lng: 139, timestamp: startTime + i * 1000, speed: 0, alt })),
  };
}

describe('標高の記録', () => {
  it('1点だけの大きな外れ値（GPSの飛び）は最高地点にしない', () => {
    const alts = [100, 101, 102, 103, 2500, 104, 105, 106, 107, 108];
    const s = smoothedAltitudes(route(alts))!;
    expect(Math.max(...s.map(x => x.alt))).toBeLessThan(200);
  });

  it('標高データが少ないルートは使わない', () => {
    expect(smoothedAltitudes(route([100, undefined, undefined, 120]))).toBeNull();
  });

  it('獲得標高は細かい上下のぶれを数えない', () => {
    // 0→100m を登る途中に ±3m のぶれ
    const noisy = Array.from({ length: 101 }, (_, i) => i + (i % 2 ? 3 : -3));
    expect(climbGain(noisy)).toBeGreaterThan(90);
    expect(climbGain(noisy)).toBeLessThan(110);
    // 平地で ±4m ぶれ続けても 0
    expect(climbGain(Array.from({ length: 200 }, (_, i) => (i % 2 ? 4 : -4)))).toBe(0);
    // 登って下って登る: 100 + 100（折り返しごとに不感帯の分だけ少なめ）
    const up = Array.from({ length: 101 }, (_, i) => i);
    const g = climbGain([...up, ...[...up].reverse(), ...up]);
    expect(g).toBeGreaterThan(175);
    expect(g).toBeLessThanOrEqual(200);
  });

  it('最高地点と、1日で一番登った日', () => {
    const day1a = route(Array.from({ length: 50 }, (_, i) => 100 + i * 10), new Date(2026, 4, 3, 9).getTime());  // +490m, 最高 590m
    const day1b = route(Array.from({ length: 50 }, (_, i) => 200 + i * 5), new Date(2026, 4, 3, 15).getTime());  // +245m
    const day2 = route(Array.from({ length: 50 }, (_, i) => 1000 + i * 12), new Date(2026, 7, 10, 9).getTime()); // +588m, 最高 1588m
    const r = elevationRecords([day1a, day1b, day2]);
    expect(r.highest!.route).toBe(day2);
    expect(r.highest!.alt).toBeGreaterThan(1550);
    expect(r.climbDay!.day).toBe('2026-05-03'); // 490+245 > 588
    expect(r.climbDay!.routes).toHaveLength(2);
    expect(r.routesWithAlt).toBe(3);
  });
});
