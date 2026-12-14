import type { Landmark, TrackPoint } from '../types';
import { detectStops, haversineKm, matchStopsToLandmarks, STOP_RADIUS_KM, StopCluster } from './visitDetection';

type Coord = [number, number];
export interface RoadFootprint {
  cells: number[];
  stops: Coord[];
}

export interface Discoveries {
  km: number;
  paths: Coord[][];
  previousStops: Coord[];
}

// Web版の年間ふりかえりと同じ約250mの区画。車線差や測位の揺れは区別しない。
const cell = (lat: number, lng: number) =>
  Math.floor(lat / 0.0025) * 200000 + Math.floor((lng + 180) / 0.003);

function walk(points: readonly TrackPoint[], visit: (
  lat: number, lng: number, endLat: number, endLng: number, km: number,
) => void, onGap?: () => void) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const km = haversineKm(a.lat, a.lng, b.lat, b.lng);
    if (!Number.isFinite(km) || km > 2) { onGap?.(); continue; }
    if (km === 0) continue;
    // 粗い記録でも線分全体を中点の1マスに計上しない。
    const n = Math.ceil(km / 0.025);
    const dy = (b.lat - a.lat) / n, dx = (b.lng - a.lng) / n;
    for (let j = 0; j < n; j++) {
      const y = a.lat + j * dy, x = a.lng + j * dx;
      visit(y, x, y + dy, x + dx, km / n);
    }
  }
}

export function footprint(points: TrackPoint[]): RoadFootprint {
  const cells = new Set<number>();
  walk(points, (lat, lng, y, x) => {
    cells.add(cell(lat, lng));
    cells.add(cell((lat + y) / 2, (lng + x) / 2));
    cells.add(cell(y, x));
  });
  return { cells: [...cells], stops: detectStops(points).map(s => [s.lat, s.lng]) };
}

export function discover(points: TrackPoint[], prior: RoadFootprint[]): Discoveries {
  const seen = new Set<number>();
  const previousStops: Coord[] = [];
  for (const route of prior) {
    for (const id of route.cells) seen.add(id);
    for (const stop of route.stops) previousStops.push(stop);
  }
  const paths: Coord[][] = [];
  let path: Coord[] | null = null;
  let km = 0;
  // 同じドライブの往復には約25mの小区画を使い、折り返し地点の二重計上を抑える。
  const crossed = new Set<number>();
  let active: number | undefined;
  walk(points, (lat, lng, y, x, distance) => {
    const midLat = (lat + y) / 2, midLng = (lng + x) / 2;
    const key = Math.floor(midLat / 0.00025) * 2000000 + Math.floor((midLng + 180) / 0.0003);
    if (key !== active) {
      if (active !== undefined) crossed.add(active);
      active = key;
    }
    if (seen.has(cell(midLat, midLng)) || crossed.has(key)) { path = null; return; }
    km += distance;
    if (!path) {
      path = [[lat, lng], [y, x]];
      paths.push(path);
    } else {
      // 描画用だけ約25mごとに間引き、端点は必ず残す。
      const anchor = path[path.length - 2];
      if (Math.abs(anchor[0] - lat) + Math.abs(anchor[1] - lng) > 0.00025) path.push([y, x]);
      else path[path.length - 1] = [y, x];
    }
  }, () => { path = null; });
  return { km, paths, previousStops };
}

export interface VisitedSpots {
  known: { name: string; first: boolean; id: string; visitedAt: number }[];
  candidates: StopCluster[];
}

export function visitedSpots(stops: StopCluster[], landmarks: Landmark[], start: number, end: number): VisitedSpots {
  const { matches, unmatchedStops } = matchStopsToLandmarks(stops, landmarks);
  const known = matches.map(({ landmark: lm, stop }) => {
    const first = lm.firstVisit != null
      ? lm.firstVisit >= start && lm.firstVisit <= end
      : lm.visitCount === 0;
    return { name: lm.name, id: lm.id!, first, visitedAt: stop.startTime };
  });
  const candidates: StopCluster[] = [];
  for (const stop of unmatchedStops) {
    if (!candidates.some(s => haversineKm(s.lat, s.lng, stop.lat, stop.lng) < STOP_RADIUS_KM)) candidates.push(stop);
  }
  return { known, candidates };
}

export function newCandidates(spots: VisitedSpots, discoveries: Discoveries) {
  return spots.candidates.filter(s => !discoveries.previousStops.some(
    ([lat, lng]) => haversineKm(s.lat, s.lng, lat, lng) < STOP_RADIUS_KM,
  ));
}
