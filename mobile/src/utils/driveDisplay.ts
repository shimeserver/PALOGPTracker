import type { TrackPoint } from '../types';

export const tones = [
  ['ライム', '#b9fa55', '#4b7100'],
  ['アクア', '#48e6de', '#007572'],
  ['ブルー', '#63adff', '#1456e7'],
  ['バイオレット', '#bc9cff', '#713cd4'],
  ['ローズ', '#ff8db2', '#bf235d'],
  ['オレンジ', '#ffaf57', '#b54a09'],
] as const;

export type DrivePreferences = {
  day: boolean;
  metersLeft: boolean;
  nightTone: number;
  dayTone: number;
  nightHue: number;
  dayHue: number;
};

export const defaults: DrivePreferences = {
  day: false, metersLeft: true, nightTone: tones.length, dayTone: 2, nightHue: 152, dayHue: 196,
};

export function readPreferences(raw: string | null): DrivePreferences {
  const prefs = { ...defaults };
  if (!raw) return prefs;
  try {
    const data = JSON.parse(raw);
    for (const key of ['day', 'metersLeft'] as const) {
      if (typeof data?.[key] === 'boolean') prefs[key] = data[key];
    }
    for (const key of ['nightTone', 'dayTone', 'nightHue', 'dayHue'] as const) {
      const v = data?.[key];
      if (Number.isInteger(v) && v >= 0 && v <= (key.endsWith('Hue') ? 359 : tones.length)) prefs[key] = v;
    }
  } catch { /* Keep defaults for unreadable settings. */ }
  return prefs;
}

// Adjust lightness for legibility on the active background, keeping the chosen hue.
export function customColor(day: boolean, hue: number): string {
  function rgb(lightness: number) {
    const a = 0.87 * Math.min(lightness, 1 - lightness);
    return [0, 8, 4].map(n => {
      const k = (n + hue / 30) % 12;
      return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    });
  }
  for (let i = 0; i <= 96; i++) {
    const values = rgb(day ? 0.48 - i * 0.005 : Math.min(1, 0.62 + i * 0.005));
    const [r, g, b] = values.map(v => v / 255).map(v => v < 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const luminance = r * 0.2126 + g * 0.7152 + b * 0.0722;
    if (day ? luminance <= 0.168 : luminance >= 0.42) {
      return '#' + values.map(v => v.toString(16).padStart(2, '0')).join('');
    }
  }
  return day ? '#000000' : '#ffffff';
}

export function driveTheme(p: DrivePreferences) {
  const { day } = p;
  const tone = day ? p.dayTone : p.nightTone;
  const hue = day ? p.dayHue : p.nightHue;
  const accent = tones[tone]?.[day ? 2 : 1] ?? customColor(day, hue);
  return {
    day, tone, hue, accent,
    bg: day ? '#ffffff' : '#0e1012',
    fg: day ? '#121c2a' : '#f7f8f8',
    sub: day ? '#56647a' : '#a6b2c2',
    edge: day ? '#dce2eb' : '#30353b',
    box: day ? '#eef2f7' : '#1c2024',
    onAccent: day ? '#ffffff' : '#0e1012',
  };
}
export type DriveTheme = ReturnType<typeof driveTheme>;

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
