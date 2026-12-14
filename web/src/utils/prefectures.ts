// 都道府県の判定（都道府県制覇マップ・年間ふりかえりで共用）。
// 境界データは簡略化ポリゴン（誤差~1km）。判定結果はルートごとに localStorage へキャッシュ。
import { routeFingerprint } from './pointsCache';
import type { Route } from '../firebase/data';
import { prefsForRoute } from '../../../shared/src/exploration';
export { PREFS, BBOXES, prefsForRoute, type Pref } from '../../../shared/src/exploration';

const CACHE_KEY = 'prefVisit_v2';

// ルートID → 通った都道府県。点列が変わったルートだけ計算し直す（キャッシュキーに点数を含める）
export function cachedPrefsByRoute(routes: Route[]): Map<string, string[]> {
  let cache: Record<string, string[]> = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { /* ignore */ }
  const out = new Map<string, string[]>();
  let dirty = false;
  for (const r of routes) {
    if (!r.id) continue;
    const key = `${r.id}_${routeFingerprint(r)}_${r.points?.length ?? 0}`;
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
