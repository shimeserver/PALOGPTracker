// Web・Android 共通。GPS点の速度はkm/h、時刻はミリ秒。
type Track = { mode?: string; points: { lat: number; lng: number; speed: number; timestamp: number }[] };
type Tag = { id?: string; name: string };
type Vehicle = { tagId?: string; vehicleType?: string };
type TaggedRoute = { mode?: string; tags?: string[] };
type HighwayGeom = { samples: [number, number][] };
type SapaGeom = { pts: [number, number][] };

import prefData from '../../web/src/assets/japan_prefs.json';

export interface Pref { n: string; p: [number, number][][] }
export const PREFS = prefData as Pref[];

// 各県のbbox（初回に計算）
export const BBOXES = PREFS.map(pref => {
  let minX = 180, maxX = 0, minY = 90, maxY = 0;
  for (const poly of pref.p) for (const [x, y] of poly) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
});

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function prefsForRoute(route: Pick<Track, 'points'>): string[] {
  const found = new Set<string>();
  const pts = route.points ?? [];
  const step = Math.max(1, Math.floor(pts.length / 150)); // 1ルート最大~150点サンプル
  for (let i = 0; i < pts.length; i += step) {
    const { lat, lng } = pts[i];
    for (let k = 0; k < PREFS.length; k++) {
      if (found.has(PREFS[k].n)) continue;
      const bb = BBOXES[k];
      if (lng < bb.minX || lng > bb.maxX || lat < bb.minY || lat > bb.maxY) continue;
      if (PREFS[k].p.some(poly => pointInPoly(lng, lat, poly))) { found.add(PREFS[k].n); break; }
    }
  }
  return [...found];
}

// 日本全体のSVGパス（正距円筒: lngはcos(38°)≈0.79で縮尺）
export function prefecturePaths() {
  const KX = 0.79;
  let minX = 999, maxX = -999, minY = 999, maxY = -999;
  for (const bb of BBOXES) {
    minX = Math.min(minX, bb.minX * KX); maxX = Math.max(maxX, bb.maxX * KX);
    minY = Math.min(minY, -bb.maxY); maxY = Math.max(maxY, -bb.minY);
  }
  const paths = PREFS.map(pref => ({
    name: pref.n,
    d: pref.p.map(poly =>
      poly.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(x * KX).toFixed(2)},${(-y).toFixed(2)}`).join('') + 'Z'
    ).join(''),
  }));
  const pad = 0.3;
  return { paths, viewBox: `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(maxX - minX + pad * 2).toFixed(2)} ${(maxY - minY + pad * 2).toFixed(2)}` };
}

// ---- 走破率: 走行軌跡を約250mグリッドに落とし、路線サンプル点の近傍ヒットで判定 ----
const GRID = 0.0025; // ≈250m
const gridKey = (lat: number, lng: number) =>
  (Math.round(lat / GRID) + 400000) * 3000000 + (Math.round(lng / GRID) + 800000);

export function buildDrivenGrid(routes: Track[]): Set<number> {
  const s = new Set<number>();
  for (const r of routes) {
    if (r.mode && r.mode !== 'car') continue; // 高速走破は車の記録のみ対象
    for (const p of r.points) s.add(gridKey(p.lat, p.lng));
  }
  return s;
}

// ---- SA/PA踏破: 「敷地外周の近く（約90〜180m）に低速の走行点がある」= 立ち寄ったと判定 ----
// 低速条件(<15km/h)で本線を高速通過しただけの誤判定を防ぎ、
// 外周サンプル点（データ側で約50m間隔）で海老名級の大型施設の端の駐車も拾う
const SAPA_GRID = 0.0009;
const SAPA_SLOW_KMH = 15;
const sapaKey = (lat: number, lng: number) =>
  (Math.round(lat / SAPA_GRID) + 1200000) * 8000000 + (Math.round(lng / SAPA_GRID) + 2400000);

export function buildSapaGrid(routes: Track[]): Set<number> {
  const s = new Set<number>();
  for (const r of routes) {
    if (r.mode && r.mode !== 'car') continue;
    const pts = r.points;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      // 低速点のみ登録。speed=0（補間点など）の場合は前後点から実効速度を推定。
      // 速度が「判定不能」な点（タイムスタンプが潰れた統合インポート等でdt=0）は
      // 低速扱いにしない — 全点が低速扱いになり通過した全SA/PAが誤踏破になるため
      let kmh = p.speed;
      let known = kmh > 0;
      if (!known && i > 0) {
        const q = pts[i - 1];
        const dtH = (p.timestamp - q.timestamp) / 3600000;
        if (dtH > 0) {
          const R = 6371, dLat = (p.lat - q.lat) * Math.PI / 180, dLng = (p.lng - q.lng) * Math.PI / 180;
          const x = Math.sin(dLat / 2) ** 2 + Math.cos(q.lat * Math.PI / 180) * Math.cos(p.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
          kmh = (R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x))) / dtH;
          known = true;
        }
      }
      if (known && kmh <= SAPA_SLOW_KMH) s.add(sapaKey(p.lat, p.lng));
    }
  }
  return s;
}

export function sapaVisited(sapa: SapaGeom, slowGrid: Set<number>): boolean {
  for (const [lng, lat] of sapa.pts) {
    const ci = Math.round(lat / SAPA_GRID) + 1200000;
    const cj = Math.round(lng / SAPA_GRID) + 2400000;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        if (slowGrid.has((ci + di) * 8000000 + (cj + dj))) return true;
      }
    }
  }
  return false;
}

export function coverageOf(hw: HighwayGeom, driven: Set<number>): number {
  if (hw.samples.length === 0) return 0;
  let hit = 0;
  for (const [lng, lat] of hw.samples) {
    const ci = Math.round(lat / GRID) + 400000;
    const cj = Math.round(lng / GRID) + 800000;
    let found = false;
    for (let di = -1; di <= 1 && !found; di++) {
      for (let dj = -1; dj <= 1 && !found; dj++) {
        if (driven.has((ci + di) * 3000000 + (cj + dj))) found = true;
      }
    }
    if (found) hit++;
  }
  return hit / hw.samples.length;
}

// ---- 集計ユーティリティ ----
export function routeMatchesCarTag(routeTags: string[], allTags: Tag[], carTagId?: string): boolean {
  if (!carTagId) return false;
  const carTagName = allTags.find(t => t.id === carTagId)?.name;
  return routeTags.some(id => {
    if (id === carTagId) return true;
    if (!carTagName) return false;
    return allTags.find(t => t.id === id)?.name === carTagName;
  });
}

export function forVehicle(route: TaggedRoute, vehicle: Vehicle, tags: Tag[]) {
  return (route.mode ?? 'car') === (vehicle.vehicleType ?? 'car') &&
    routeMatchesCarTag(route.tags ?? [], tags, vehicle.tagId);
}

export function territory(records: { prefs: string[]; route: TaggedRoute }[], vehicle: Vehicle | undefined, tags: Tag[]) {
  const all = new Set<string>(), visited = new Set<string>();
  for (const { prefs, route } of records) {
    const matches = !vehicle || forVehicle(route, vehicle, tags);
    for (const name of prefs) {
      all.add(name);
      if (matches) visited.add(name);
    }
  }
  const elsewhere = PREFS.filter(p => all.has(p.n) && !visited.has(p.n)).map(p => p.n);
  return { visited, elsewhere, all };
}
