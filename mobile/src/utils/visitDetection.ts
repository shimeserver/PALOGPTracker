import { TrackPoint, Landmark } from '../types';

export interface StopCluster {
  lat: number;
  lng: number;
  startTime: number;
  endTime: number;
  durationMs: number;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const STOP_RADIUS_KM = 0.1;  // 100m
const MIN_DURATION_MS = 3 * 60 * 1000; // 3分（コンビニ等の短い立ち寄りも拾う）

// GPSポイント列から「3分以上100m圏内に滞在した」クラスタを抽出
export function detectStops(points: TrackPoint[]): StopCluster[] {
  if (points.length < 2) return [];
  const stops: StopCluster[] = [];
  let i = 0;

  while (i < points.length) {
    let j = i + 1;
    // iから見て100m以内のポイントを前に進める
    while (j < points.length &&
      haversineKm(points[i].lat, points[i].lng, points[j].lat, points[j].lng) < STOP_RADIUS_KM) {
      j++;
    }
    const duration = points[j - 1].timestamp - points[i].timestamp;
    if (duration >= MIN_DURATION_MS) {
      // 重心を計算
      const slice = points.slice(i, j);
      const lat = slice.reduce((s, p) => s + p.lat, 0) / slice.length;
      const lng = slice.reduce((s, p) => s + p.lng, 0) / slice.length;
      stops.push({ lat, lng, startTime: points[i].timestamp, endTime: points[j - 1].timestamp, durationMs: duration });
    }
    i = j;
  }
  return stops;
}

export interface VisitDetectionResult {
  matches: { landmark: Landmark; stop: StopCluster }[];
  unmatchedStops: StopCluster[];  // 未登録の立ち寄りポイント
}

// 停車クラスタと既存ランドマークを照合
export function matchStopsToLandmarks(
  stops: StopCluster[],
  landmarks: Landmark[],
): VisitDetectionResult {
  const matches: VisitDetectionResult['matches'] = [];
  const unmatchedStops: StopCluster[] = [];

  for (const stop of stops) {
    const matched = landmarks.find(lm =>
      haversineKm(stop.lat, stop.lng, lm.lat, lm.lng) < STOP_RADIUS_KM
    );
    if (matched?.id) {
      if (!matches.some(m => m.landmark.id === matched.id)) {
        matches.push({ landmark: matched, stop });
      }
    } else {
      unmatchedStops.push(stop);
    }
  }

  return { matches, unmatchedStops };
}
