import { buildDrivenGrid, buildSapaGrid, coverageOf, forVehicle, prefsForRoute, sapaVisited } from '../../../shared/src/exploration';
import { HIGHWAYS } from '../../../web/src/data/highways';
import { SAPAS } from '../../../web/src/data/sapa';
import type { Route, Car } from '../types';
import type { TagDef } from '../firebase/cars';

export function progressIndex(route: Route) {
  return {
    prefs: prefsForRoute(route),
    driven: [...buildDrivenGrid([route])],
    slow: [...buildSapaGrid([route])],
  };
}

export type ProgressIndex = ReturnType<typeof progressIndex>;
type Trip = Pick<Route, 'mode' | 'tags' | 'totalDistance'>;
type RecordSummary = { route: Trip; prefs: string[] };

export function progressFor(trip: Route, history: (ProgressIndex & { route: Trip })[], highways = HIGHWAYS, facilities = SAPAS) {
  const driven = new Set<number>(), slow = new Set<number>(), visited = new Set<string>();
  const records: RecordSummary[] = [];
  for (const entry of history) {
    for (const cell of entry.driven) driven.add(cell);
    for (const cell of entry.slow) slow.add(cell);
    for (const name of entry.prefs) visited.add(name);
    records.push({ route: entry.route, prefs: entry.prefs });
  }
  const now = progressIndex(trip);
  const first = now.prefs.filter(name => !visited.has(name));
  const current = { route: trip, prefs: now.prefs };
  const changes: { name: string; before: number; after: number }[] = [];
  if (now.driven.length) {
    const before = highways.map(hw => Math.round(100 * coverageOf(hw, driven)));
    for (const cell of now.driven) driven.add(cell);
    highways.forEach((hw, i) => {
      const after = Math.round(100 * coverageOf(hw, driven));
      if (after > before[i]) changes.push({ name: hw.name, before: before[i], after });
    });
    changes.sort((a, b) => (b.after - b.before) - (a.after - a.before));
  }
  const stops = new Set(now.slow);
  const sapa = stops.size ? facilities.filter(s => sapaVisited(s, stops) && !sapaVisited(s, slow)).map(s => s.name) : [];
  return { first, current, records, changes, sapa };
}

export type Progress = ReturnType<typeof progressFor>;

export function milestones({ current, records }: Progress, cars: Car[], tags: TagDef[]) {
  return cars.flatMap(car => {
    if (!forVehicle(current.route, car, tags)) return [];
    let km = 0;
    for (const { route } of records) {
      if (forVehicle(route, car, tags)) km += route.totalDistance;
    }
    const target = Math.floor((km + current.route.totalDistance) / 1000) * 1000;
    return target > km ? [{ car, target }] : [];
  });
}
