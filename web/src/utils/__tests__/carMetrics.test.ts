import { describe, it, expect, vi } from 'vitest';

// data.ts は Firebase を初期化するので、ラベルだけ差し替える
vi.mock('../../firebase/data', () => ({
  MAINTENANCE_LABELS: { oil: 'オイル交換', tire: 'タイヤ', brake: 'ブレーキ', battery: 'バッテリー', inspection: '車検', other: 'その他' },
}));

import {
  latestMaintLogIds, maintDueStatus, maintenanceDueItems, priceAt, carForRoute,
  estimateFuelCost, buildFuelProfiles, enrichFuelLogs, averageEfficiency,
} from '../carMetrics';
import type { Car, FuelLog, MaintenanceLog, Route, TagDef } from '../../firebase/data';

const DAY = 86400000;
const NOW = new Date(2026, 10, 30, 12).getTime();

const tags: TagDef[] = [{ id: 't1', userId: 'u', name: 'GR86', color: '#f00' }];
const car: Car = { id: 'c1', userId: 'u', nickname: 'ハチロク', tagId: 't1', createdAt: 0 };

function route(p: Partial<Route>): Route {
  return {
    id: 'r', userId: 'u', name: '', tags: ['t1'], startTime: 0, endTime: 0, totalDistance: 0,
    avgSpeed: 0, maxSpeed: 0, points: [], source: 'recorded', createdAt: 0, ...p,
  };
}

function maint(p: Partial<MaintenanceLog>): MaintenanceLog {
  return { id: Math.random().toString(36).slice(2), carId: 'c1', type: 'oil', timestamp: 0, ...p };
}

describe('整備時期', () => {
  it('同じ整備は最新の記録だけを判定対象にする（交換済みの古い記録で警告し続けない）', () => {
    const old = maint({ id: 'old', timestamp: NOW - 400 * DAY, nextDueMonths: 6 });
    const cur = maint({ id: 'cur', timestamp: NOW - 10 * DAY, nextDueMonths: 6 });
    const tire = maint({ id: 'tire', type: 'tire', timestamp: NOW - 500 * DAY });
    const ids = latestMaintLogIds([old, cur, tire]);
    expect([...ids].sort()).toEqual(['cur', 'tire']);
    expect(maintenanceDueItems([car], { c1: [old, cur, tire] }, [], tags, NOW)).toEqual([]);
  });

  it('「その他」は名前ごとに別の整備として扱う', () => {
    const a = maint({ id: 'a', type: 'other', customLabel: 'ワイパー', timestamp: 1 });
    const b = maint({ id: 'b', type: 'other', customLabel: 'エアフィルタ', timestamp: 2 });
    expect([...latestMaintLogIds([a, b])].sort()).toEqual(['a', 'b']);
  });

  it('距離: 残り300km以内は「そろそろ」、超えたら超過', () => {
    const log = maint({ nextDueKm: 5000 });
    expect(maintDueStatus(log, 4600, NOW)).toBeNull();
    expect(maintDueStatus(log, 4800, NOW)).toEqual({ overdue: false, detail: 'あと200km' });
    expect(maintDueStatus(log, 5250, NOW)).toEqual({ overdue: true, detail: '250km超過' });
  });

  it('期間: 30日前から「そろそろ」、過ぎたら超過（月はカレンダーで数える）', () => {
    const t = new Date(2026, 5, 15).getTime(); // 6/15 + 6ヶ月 = 12/15
    const log = maint({ timestamp: t, nextDueMonths: 6 });
    expect(maintDueStatus(log, 0, new Date(2026, 10, 1).getTime())).toBeNull();
    expect(maintDueStatus(log, 0, new Date(2026, 11, 5).getTime())).toEqual({ overdue: false, detail: '期限まであと10日' });
    expect(maintDueStatus(log, 0, new Date(2026, 11, 20).getTime())).toEqual({ overdue: true, detail: '期限を5日超過' });
  });

  it('オドメーター未記録なら整備後のルート距離で数える', () => {
    const log = maint({ id: 'x', timestamp: NOW - 30 * DAY, nextDueKm: 3000 });
    const routes = [
      route({ id: 'a', startTime: NOW - 20 * DAY, totalDistance: 1500 }),
      route({ id: 'b', startTime: NOW - 5 * DAY, totalDistance: 1400 }),
      route({ id: 'before', startTime: NOW - 40 * DAY, totalDistance: 9999 }),
    ];
    const items = maintenanceDueItems([car], { c1: [log] }, routes, tags, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ carName: 'ハチロク', label: 'オイル交換', overdue: false, detail: 'あと100km' });
  });
});

describe('ガソリン代の目安', () => {
  const fuel = (p: Partial<FuelLog>): FuelLog => ({ carId: 'c1', timestamp: 0, liters: 0, isFull: true, ...p });

  it('単価はルート日時以前で最新の給油、無ければ以降で最古。合計÷量でも求める', () => {
    const logs = [
      fuel({ timestamp: 100, liters: 40, pricePerLiter: 170 }),
      fuel({ timestamp: 300, liters: 20, totalCost: 3600 }), // 180円/L
      fuel({ timestamp: 500, liters: 30 }),                  // 単価なし
    ];
    expect(priceAt(logs, 350)).toEqual({ price: 180, at: 300 });
    expect(priceAt(logs, 200)).toEqual({ price: 170, at: 100 });
    expect(priceAt(logs, 50)).toEqual({ price: 170, at: 100 });
    expect(priceAt([fuel({ timestamp: 1, liters: 10 })], 5)).toBeNull();
  });

  it('車タグで車を決める。タグが無ければ車が1台のときだけその車', () => {
    const bike: Car = { id: 'b1', userId: 'u', nickname: 'ロード', vehicleType: 'bicycle', createdAt: 0 };
    expect(carForRoute(route({}), [car, bike], tags)).toEqual({ car, assumed: false });
    expect(carForRoute(route({ tags: [] }), [car, bike], tags)).toEqual({ car, assumed: true });
    expect(carForRoute(route({ tags: [], mode: 'walk' }), [car], tags)).toBeNull();
    const car2: Car = { ...car, id: 'c2', tagId: 't2' };
    expect(carForRoute(route({ tags: [] }), [car, car2], tags)).toBeNull();
  });

  it('距離 ÷ 平均燃費 × 単価', () => {
    // 満タン→満タン: 間の車ルート 300km、給油 20L → 15km/L
    const logs = [
      fuel({ timestamp: 1000, liters: 35, pricePerLiter: 170 }),
      fuel({ timestamp: 5000, liters: 20, pricePerLiter: 180 }),
    ];
    const routes = [route({ id: 'a', startTime: 2000, endTime: 3000, totalDistance: 300 })];
    const profiles = buildFuelProfiles([car], { c1: logs }, routes, tags);
    expect(profiles.c1.kmPerL).toBeCloseTo(15);
    const e = estimateFuelCost(route({ startTime: 6000, totalDistance: 45 }), [car], tags, profiles)!;
    expect(e.liters).toBeCloseTo(3);
    expect(e.yen).toBeCloseTo(540); // 3L × 180円
    expect(e.assumedCar).toBe(false);
  });

  it('燃費が出ない（満タン1回だけ）なら目安も出さない', () => {
    const profiles = buildFuelProfiles([car], { c1: [fuel({ timestamp: 1, liters: 30, pricePerLiter: 170 })] }, [], tags);
    expect(estimateFuelCost(route({ totalDistance: 50 }), [car], tags, profiles)).toBeNull();
  });

  it('fast（窓に丸ごと入るルートは totalDistance）でも点列計算と同じ燃費になる', () => {
    const pts = Array.from({ length: 11 }, (_, i) => ({ lat: 35 + i * 0.01, lng: 139.7, timestamp: 2000 + i * 100, speed: 0 }));
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += 6371 * (0.01 * Math.PI / 180);
    const routes = [route({ id: 'a', startTime: 2000, endTime: 3000, totalDistance: d, points: pts })];
    const logs = [fuel({ timestamp: 1000, liters: 30 }), fuel({ timestamp: 5000, liters: 1 })];
    const slow = averageEfficiency(enrichFuelLogs(logs, routes, tags, 't1'))!.kmPerL;
    const fast = averageEfficiency(enrichFuelLogs(logs, routes, tags, 't1', true))!.kmPerL;
    expect(fast).toBeCloseTo(slow, 3);
  });
});
