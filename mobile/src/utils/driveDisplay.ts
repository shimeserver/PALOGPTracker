import type { TrackPoint } from '../types';

export * from '../../../shared/src/driveTheme';

// Last valid observation in each second. Leave missing seconds empty (GPS loss / pause).
export function speedSeries(points: readonly TrackPoint[], now: number) {
  const values = Array<number | null>(60).fill(null);
  const last = Math.floor(now / 1000);
  for (let i = points.length - 1; i >= 0; i--) {
    const { timestamp, speed } = points[i];
    const index = 59 - (last - Math.floor(timestamp / 1000));
    if (index < 0) break;
    if (index <= 59 && Number.isFinite(speed) && speed >= 0 && values[index] === null) values[index] = speed;
  }
  const max = Math.max(40, ...values.map(v => v ?? 0));
  return { values, ceiling: Math.ceil(max / 20) * 20 };
}

export function formatDuration(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(v => String(v).padStart(2, '0')).join(':');
}

export function speedReading(speed: number, lastFix: number | undefined, now: number, moving: boolean) {
  if (!moving || lastFix == null || now - lastFix >= 10000 || !Number.isFinite(speed)) return '0.0';
  return Math.max(0, speed).toFixed(1);
}
