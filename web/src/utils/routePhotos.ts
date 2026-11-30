// ルートに写真を表示（ドライブ日記）: そのドライブ中に撮った写真を、撮った場所に並べる。
// 場所は写真の位置情報（あれば）→ 撮影時刻のルート上の位置 → スポットの位置 の順で決める。
// スマホ版 mobile/src/utils/routePhotos.ts と同じ内容（Web はアルバムの写真だけを使う）。

export const PHOTO_WINDOW_MS = 15 * 60 * 1000; // 出発前・到着後もこの時間までは「このドライブの写真」

export interface RoutePhoto {
  key: string;
  url: string;       // 拡大表示用
  thumb: string;     // 一覧・マーカー用
  takenAt: number;
  lat: number;
  lng: number;
  source: 'album' | 'device';
  spotName?: string;
  sourceId?: string; // 端末の写真ID（アルバムに取り込んだ写真と端末の写真が同じかの判定）
}

interface PointLike { lat: number; lng: number; timestamp: number }

// 撮影時刻のルート上の位置（出発前・到着後は端の点）。時間の範囲外なら null
export function positionAt(points: PointLike[], t: number): { lat: number; lng: number } | null {
  if (points.length === 0) return null;
  const first = points[0], last = points[points.length - 1];
  if (t < first.timestamp - PHOTO_WINDOW_MS || t > last.timestamp + PHOTO_WINDOW_MS) return null;
  if (t <= first.timestamp) return { lat: first.lat, lng: first.lng };
  if (t >= last.timestamp) return { lat: last.lat, lng: last.lng };
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timestamp <= t) lo = mid; else hi = mid;
  }
  const a = points[lo], b = points[hi];
  const f = b.timestamp > a.timestamp ? (t - a.timestamp) / (b.timestamp - a.timestamp) : 0;
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

interface SpotLike {
  name: string;
  lat: number;
  lng: number;
  photos?: { url: string; thumbUrl?: string; storagePath?: string; takenAt: number; sourceId?: string }[];
}

// スポットのアルバムの写真のうち、このドライブ中に撮ったもの
export function albumPhotosForRoute(points: PointLike[], spots: SpotLike[]): RoutePhoto[] {
  if (points.length === 0) return [];
  const from = points[0].timestamp - PHOTO_WINDOW_MS;
  const to = points[points.length - 1].timestamp + PHOTO_WINDOW_MS;
  const out: RoutePhoto[] = [];
  for (const spot of spots) {
    for (const p of spot.photos ?? []) {
      if (!(p.takenAt >= from && p.takenAt <= to)) continue;
      // スポットで撮った写真はスポットの位置（ルート上の位置より正確）
      out.push({
        key: `a:${p.storagePath || p.url}`, url: p.url, thumb: p.thumbUrl || p.url, takenAt: p.takenAt,
        lat: spot.lat, lng: spot.lng, source: 'album', spotName: spot.name, sourceId: p.sourceId,
      });
    }
  }
  return out;
}

// アルバムと端末の写真をまとめる（同じ写真は端末側を使う＝通信なしで高画質）。撮影順
export function mergeRoutePhotos(album: RoutePhoto[], device: RoutePhoto[]): RoutePhoto[] {
  const deviceIds = new Set(device.map(d => d.sourceId).filter(Boolean));
  const spotOf = new Map(album.filter(a => a.sourceId).map(a => [a.sourceId!, a.spotName]));
  const merged = [
    ...album.filter(a => !a.sourceId || !deviceIds.has(a.sourceId)),
    ...device.map(d => (d.sourceId && spotOf.has(d.sourceId) ? { ...d, spotName: spotOf.get(d.sourceId) } : d)),
  ];
  return merged.sort((a, b) => a.takenAt - b.takenAt);
}
