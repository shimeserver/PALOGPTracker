import { describe, it, expect } from 'vitest';
import { longestDay, monthlyKm, newRoads, yearsWithData, routesInYear } from '../yearReview';
import type { Route, TrackPoint } from '../../firebase/data';

const LAT = 35;
const M_PER_DEG_LNG = 111320 * Math.cos(LAT * Math.PI / 180);

function route(p: Partial<Route>): Route {
  return {
    id: Math.random().toString(36).slice(2), userId: 'u', name: '', tags: [], startTime: 0, endTime: 0,
    totalDistance: 0, avgSpeed: 0, maxSpeed: 0, points: [], source: 'recorded', createdAt: 0, ...p,
  };
}

// 東西の道: x0〜x1[m] を 50m 間隔で（lat を変えれば別の道）
function road(x0: number, x1: number, lat = LAT, t0 = 0): TrackPoint[] {
  const n = Math.round(Math.abs(x1 - x0) / 50);
  return Array.from({ length: n + 1 }, (_, i) => ({
    lat, lng: 139 + (x0 + (x1 - x0) * (i / n)) / M_PER_DEG_LNG, timestamp: t0 + i * 2000, speed: 0,
  }));
}

const T = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h).getTime();

describe('年間ふりかえり', () => {
  it('最長移動日は、その日に出発したルートの合計', () => {
    const rs = [
      route({ startTime: T(2026, 3, 1), totalDistance: 120 }),
      route({ startTime: T(2026, 3, 1, 18), totalDistance: 90 }),  // 同じ日 → 210km
      route({ startTime: T(2026, 5, 5), totalDistance: 180 }),
    ];
    const d = longestDay(rs)!;
    expect(d.day).toBe('2026-03-01');
    expect(d.km).toBe(210);
    expect(d.routes).toHaveLength(2);
    expect(longestDay([])).toBeNull();
  });

  it('月別の距離と、記録のある年', () => {
    const rs = [
      route({ startTime: T(2026, 1, 10), totalDistance: 10 }),
      route({ startTime: T(2026, 12, 31, 23), totalDistance: 5 }),
      route({ startTime: T(2025, 6, 1), totalDistance: 99 }),
    ];
    const m = monthlyKm(rs, 2026);
    expect(m[0]).toBe(10);
    expect(m[11]).toBe(5);
    expect(m.reduce((a, b) => a + b)).toBe(15);
    expect(yearsWithData(rs)).toEqual([2026, 2025]);
    expect(routesInYear(rs, 2025)).toHaveLength(1);
  });

  it('新しく走った道: 前の年までに通った道は数えず、同じ年に2回通っても1回分', () => {
    const old = route({ startTime: T(2025, 8, 1), points: road(0, 5000) });            // 去年: 0〜5km
    const y1 = route({ startTime: T(2026, 4, 1), points: road(0, 8000) });             // 今年: 0〜8km（5〜8kmが新しい）
    const y2 = route({ startTime: T(2026, 6, 1), points: road(0, 8000) });             // もう一度（新しくない）
    const other = route({ startTime: T(2026, 7, 1), points: road(0, 2000, LAT + 0.01) }); // 約1.1km北の別の道 2km
    const r = newRoads([old, y1, y2, other], 2026);
    expect(r.firstYear).toBe(false);
    expect(r.km).toBeGreaterThan(2.5 + 1.8);
    expect(r.km).toBeLessThan(3.3 + 2.1);
    expect(r.paths.length).toBe(2);
  });

  it('記録を始めた年は全部が新しい道', () => {
    const r = newRoads([route({ startTime: T(2026, 4, 1), points: road(0, 3000) })], 2026);
    expect(r.firstYear).toBe(true);
    expect(r.km).toBeCloseTo(3, 1);
  });

  it('1回の走行で往復しても、帰り道は新しい道に数えない', () => {
    const pts = [...road(0, 3000), ...road(3000, 0, LAT, 200000)];
    const r = newRoads([route({ startTime: T(2026, 4, 1), points: pts })], 2026);
    // 折り返し地点の近く（数百m）だけは続きとみなされる
    expect(r.km).toBeGreaterThan(3);
    expect(r.km).toBeLessThan(3.7);
  });

  it('GPSの飛び（2km超の点の間）は数えない', () => {
    const pts = [...road(0, 1000), ...road(20000, 21000, LAT, 100000)];
    const r = newRoads([route({ startTime: T(2026, 4, 1), points: pts })], 2026);
    expect(r.km).toBeCloseTo(2, 1);
  });
});
