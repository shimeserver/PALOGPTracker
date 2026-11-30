// ウィジェットの描き直しと、記録の状態との同期。
import { Platform } from 'react-native';
import { requestWidgetUpdate, type WidgetTaskHandlerProps } from 'react-native-android-widget';
import * as Location from 'expo-location';
import { RecordWidget } from './RecordWidget';
import { RecordWidgetState, WIDGET_NAME, loadWidgetState, saveWidgetState } from './widgetState';
import { useTrackingStore, LOCATION_TASK } from '../store/trackingStore';
import { useAuthStore } from '../store/authStore';
import { loadCachedRoutes } from '../utils/routeCache';

// ホーム画面のウィジェットを今の状態で描き直す（patch があれば先に保存）
export async function refreshRecordWidget(patch?: Partial<RecordWidgetState>): Promise<void> {
  if (Platform.OS !== 'android') return;
  const state = patch ? await saveWidgetState(patch) : await loadWidgetState();
  await requestWidgetUpdate({
    widgetName: WIDGET_NAME,
    renderWidget: () => <RecordWidget state={state} />,
  }).catch(() => {});
}

// ホーム画面からの依頼（追加・定期更新・サイズ変更）。アプリが動いていなくても呼ばれる
export async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
  if (props.widgetInfo.widgetName !== WIDGET_NAME || props.widgetAction === 'WIDGET_DELETED') return;
  let state = await loadWidgetState();
  // 「記録中」のまま残っていても、実際に記録が動いていなければ止まっている表示にする
  if (state.tracking) {
    const running = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => true);
    if (!running) state = await saveWidgetState({ tracking: false, startTime: null });
  }
  props.renderWidget(<RecordWidget state={state} />);
}

// 今月の距離（記録していない時にウィジェットへ出す）。ルート一覧のキャッシュから
async function monthKm(extra?: { startTime: number; km: number }): Promise<number | null> {
  const uid = useAuthStore.getState().user?.uid;
  if (!uid) return null;
  const cache = await loadCachedRoutes(uid);
  if (!cache) return null;
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  let km = cache.routes.filter(r => r.startTime >= from).reduce((s, r) => s + r.totalDistance, 0);
  // 保存したばかりの記録がまだキャッシュに無ければ足す
  if (extra && extra.startTime >= from && !cache.routes.some(r => Math.abs(r.startTime - extra.startTime) < 60000)) km += extra.km;
  return km;
}

let started = false;
let lastPush = 0;
const PUSH_INTERVAL_MS = 30_000; // 記録中の距離の更新間隔

// 記録の開始・停止で即、記録中は30秒ごとにウィジェットを描き直す
export function initWidgetSync(): void {
  if (started || Platform.OS !== 'android') return;
  started = true;
  const st = useTrackingStore.getState();
  void (async () => {
    await refreshRecordWidget({
      tracking: st.isTracking, startTime: st.isTracking ? st.startTime : null,
      distanceKm: st.currentDistance, mode: st.trackingMode, monthKm: await monthKm(),
    });
  })();
  useTrackingStore.subscribe((s, prev) => {
    if (s.isTracking !== prev.isTracking) {
      lastPush = Date.now();
      if (s.isTracking) {
        void refreshRecordWidget({ tracking: true, startTime: s.startTime, distanceKm: s.currentDistance, mode: s.trackingMode });
      } else {
        const finished = prev.startTime ? { startTime: prev.startTime, km: prev.currentDistance } : undefined;
        void (async () => refreshRecordWidget({ tracking: false, startTime: null, distanceKm: 0, monthKm: await monthKm(finished) }))();
      }
      return;
    }
    if (s.isTracking && s.currentDistance !== prev.currentDistance && Date.now() - lastPush >= PUSH_INTERVAL_MS) {
      lastPush = Date.now();
      void refreshRecordWidget({ distanceKm: s.currentDistance });
    }
  });
}
