// ホーム画面ウィジェット（記録の開始・停止）の表示用の状態。
// ウィジェットはアプリが動いていない時にも描き直されるので、必要な値を端末内に保存しておく。
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface RecordWidgetState {
  tracking: boolean;
  startTime: number | null;
  distanceKm: number;
  mode: 'car' | 'walk' | 'bicycle';
  monthKm: number | null; // 記録していない時に出す「今月の距離」
  updatedAt: number;
}

const KEY = 'record_widget_state_v1';

const DEFAULT: RecordWidgetState = { tracking: false, startTime: null, distanceKm: 0, mode: 'car', monthKm: null, updatedAt: 0 };

export async function loadWidgetState(): Promise<RecordWidgetState> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? { ...DEFAULT, ...(JSON.parse(raw) as Partial<RecordWidgetState>) } : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export async function saveWidgetState(patch: Partial<RecordWidgetState>): Promise<RecordWidgetState> {
  const next = { ...(await loadWidgetState()), ...patch, updatedAt: Date.now() };
  await AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => {});
  return next;
}

export const WIDGET_NAME = 'RecordWidget';

// ウィジェットのボタンが開くリンク（記録画面が受け取って開始/停止する）。
// n は毎回変わる値: 同じリンクを2回押しても2回目を無視しないため
export function widgetLink(action: 'start' | 'stop'): string {
  return `palogptracker://track?widget=${action}&n=${Date.now()}`;
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
