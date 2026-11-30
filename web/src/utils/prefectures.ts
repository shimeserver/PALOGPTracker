// 都道府県の判定（都道府県制覇マップ・年間ふりかえりで共用）。
// 境界データは簡略化ポリゴン（誤差~1km）。判定結果はルートごとに localStorage へキャッシュ。
import type { Route } from '../firebase/data';
import prefData from '../assets/japan_prefs.json';

export interface Pref { n: string; p: [number, number][][] }
export const PREFS = prefData as Pref[];

const CACHE_KEY = 'prefVisit_v1';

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

export function prefsForRoute(route: Route): string[] {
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

// ルートID → 通った都道府県。点列が変わったルートだけ計算し直す（キャッシュキーに点数を含める）
export function cachedPrefsByRoute(routes: Route[]): Map<string, string[]> {
  let cache: Record<string, string[]> = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { /* ignore */ }
  const out = new Map<string, string[]>();
  let dirty = false;
  for (const r of routes) {
    if (!r.id) continue;
    const key = `${r.id}_${r.points?.length ?? 0}`;
    let prefs = cache[key];
    if (!prefs) {
      prefs = prefsForRoute(r);
      cache[key] = prefs;
      dirty = true;
    }
    out.set(r.id, prefs);
  }
  if (dirty) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* ignore */ } }
  return out;
}
