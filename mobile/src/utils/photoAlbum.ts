// スポットの写真アルバム: スマホのギャラリーの写真（位置情報つき）を、撮った場所の近くのスポットに振り分ける。
// ここは純粋な計算だけ（ギャラリーの読み込みは galleryScan.ts）。

export interface GeoPhoto {
  id: string;        // MediaStore のID（同じ端末なら再インストール後も同じ）
  uri: string;       // file:// のローカルパス
  lat: number;
  lng: number;
  takenAt: number;   // 撮影日時 ms
  width: number;
  height: number;
}

export interface SpotLike {
  id?: string;
  name: string;
  category: string;
  lat: number;
  lng: number;
  photos?: { sourceId?: string }[];
}

export interface SpotPhotoGroup<S extends SpotLike = SpotLike> {
  spot: S;
  photos: GeoPhoto[]; // 新しい順
}

// 敷地が広い場所は広めに拾う（SA/PA は駐車場の端で撮っても入るように）
export function spotRadiusM(category: string): number {
  if (category === 'SA/PA') return 400;
  if (category === '観光' || category === '公園') return 300;
  return 200;
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const kx = 111320 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot((a.lng - b.lng) * kx, (a.lat - b.lat) * 110574);
}

// そのスポットに取り込み済みの写真（どの端末から取り込んだかに関わらず sourceId で判定）
export function importedSourceIds(spots: SpotLike[]): Set<string> {
  const ids = new Set<string>();
  for (const s of spots) for (const p of s.photos ?? []) if (p.sourceId) ids.add(p.sourceId);
  return ids;
}

/**
 * 写真をスポットに振り分ける。複数のスポットの範囲に入る写真は「半径に対して一番近い」スポットへ。
 * exclude に入っている写真（取り込み済み・スキップ済み）は除く。写真の多いスポット順に返す。
 */
export function matchPhotosToSpots<S extends SpotLike>(photos: GeoPhoto[], spots: S[], exclude: Set<string> = new Set()): SpotPhotoGroup<S>[] {
  const groups = new Map<S, GeoPhoto[]>();
  for (const photo of photos) {
    if (exclude.has(photo.id)) continue;
    let best: S | null = null;
    let bestRatio = Infinity;
    for (const spot of spots) {
      const r = spotRadiusM(spot.category);
      // 緯度経度の粗い事前判定（全スポット×全写真の距離計算を軽くする）
      if (Math.abs(photo.lat - spot.lat) > r / 110574 * 1.2) continue;
      const ratio = distanceM(photo, spot) / r;
      if (ratio <= 1 && ratio < bestRatio) { best = spot; bestRatio = ratio; }
    }
    if (best) {
      const list = groups.get(best);
      if (list) list.push(photo); else groups.set(best, [photo]);
    }
  }
  return [...groups.entries()]
    .map(([spot, ps]) => ({ spot, photos: ps.sort((a, b) => b.takenAt - a.takenAt) }))
    .sort((a, b) => b.photos.length - a.photos.length);
}

// 長辺がこのサイズを超える写真だけ縮小する（Web 側の登録と同じ 1600px）
export const ALBUM_MAX_EDGE = 1600;
// 一覧・カード用のサムネイル（拡大表示以外はこちらを読むので通信量が1/5〜1/10になる）
export const THUMB_MAX_EDGE = 640;

export function fitTarget(width: number, height: number, maxEdge: number): { width?: number; height?: number } | null {
  if (!(width > 0 && height > 0)) return { width: maxEdge }; // サイズ不明なら幅で縮小
  if (Math.max(width, height) <= maxEdge) return null;
  return width >= height ? { width: maxEdge } : { height: maxEdge };
}

export function resizeTarget(width: number, height: number) {
  return fitTarget(width, height, ALBUM_MAX_EDGE);
}

// 一覧で使う画像（サムネイルがあればそちら）
export function thumbOf(photo: { url: string; thumbUrl?: string }): string {
  return photo.thumbUrl || photo.url;
}
