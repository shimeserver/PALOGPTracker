import { phone, readJournal, onPhoneFix, toLocation, Journal, requestGpsNotifications } from './phoneGps';
import { create } from 'zustand';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { TrackPoint, Route, TrackingMode } from '../types';
import { enqueuePendingRoute, flushPendingRoutes, hasPendingRoute } from '../utils/uploadQueue';
import { bridgeGaps } from '../utils/gapBridge';
import type { RaceBoxFix } from '../utils/raceboxParser';
import { storageOperation, readPointData, writePointData, removePointData, salvagePointData } from '../utils/pointStorage';

const RECOVERY_KEY = 'route_recovery';
const RECOVERY_V2_KEY = 'route_recovery_v2';

export interface RecoveryData {
  points: TrackPoint[];
  startTime: number;
  mode: TrackingMode;
  savedAt: number;
  // 読み込めずに失われた点数（電源断で一部のファイルが壊れていた場合）。保存はしない
  lostPoints?: number;
}

export async function loadRecovery(): Promise<RecoveryData | null> {
  const saved = await loadJsRecovery();
  return mergeJournal(saved, await readJournal());
}

async function loadJsRecovery(): Promise<RecoveryData | null> {
  return storageOperation(async () => {
    let saved: RecoveryData | null;
    try {
      saved = await readPointData<RecoveryData>(RECOVERY_V2_KEY);
    } catch (error) {
      // 一部が壊れていても（電源断でファイルが書ききれていない等）読める分は救出し、
      // 正常な形で書き直す。こうしないと読み込みエラーのまま記録開始も破棄もできなくなる
      const salvaged = await salvagePointData<RecoveryData>(RECOVERY_V2_KEY).catch(() => null);
      const pts = salvaged?.data.points;
      if (!salvaged || !pts || pts.length < 2 || !Number.isFinite(salvaged.data.startTime)) throw error;
      const repaired: RecoveryData = {
        points: pts, startTime: salvaged.data.startTime,
        mode: salvaged.data.mode ?? 'car', savedAt: salvaged.data.savedAt ?? Date.now(),
      };
      await writePointData(RECOVERY_V2_KEY, repaired);
      return { ...repaired, lostPoints: salvaged.lost };
    }
    if (saved) return saved;
    const raw = await AsyncStorage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const legacy = JSON.parse(raw) as RecoveryData;
    if (!Array.isArray(legacy.points)) throw new Error('バックアップを読み込めません');
    await writePointData(RECOVERY_V2_KEY, legacy);
    await AsyncStorage.removeItem(RECOVERY_KEY);
    return legacy;
  });
}

export async function clearRecovery(): Promise<void> {
  return storageOperation(async () => {
    await phone?.clear();
    await AsyncStorage.removeItem(RECOVERY_KEY);
    await removePointData(RECOVERY_V2_KEY);
  });
}

async function saveRecovery(points: TrackPoint[], startTime: number, mode: TrackingMode, append = true) {
  return storageOperation(async () => {
    const data: RecoveryData = { points, startTime, mode, savedAt: Date.now() };
    await writePointData(RECOVERY_V2_KEY, data, append);
    await AsyncStorage.removeItem(RECOVERY_KEY);
  });
}

function backup(points: TrackPoint[], startTime: number, mode: TrackingMode) {
  void saveRecovery(points, startTime, mode).then(() => {
    useTrackingStore.setState({ storageError: null });
  }).catch(() => {
    lastBackupLen = 0;
    useTrackingStore.setState({ storageError: '端末へのバックアップに失敗しました。空き容量を確認してください。' });
  });
}

export const LOCATION_TASK = 'gps-background-tracking';

// 前回リカバリー保存時のポイント数（バッチ受信で30の倍数を跨いでも確実に保存するため）
let lastBackupLen = 0;
// 前回リカバリー保存時刻。小分けの追記でも書き込み頻度は30秒以上あける
let lastBackupAt = 0;
const BACKUP_MIN_INTERVAL_MS = 30000;

// 外部GPS（RaceBox等）の最後の有効測位時刻（GNSS時刻）。
// この時刻+EXTERNAL_PRIORITY_MS までのスマホGPS点は捨てる（外部GPS優先）。
// 外部GPSが途切れれば自動的にスマホGPSの点が採用される。
let lastExternalFixTs = 0;
const EXTERNAL_PRIORITY_MS = 3000;

const LOCATION_OPTIONS: Location.LocationTaskOptions = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: 3000,
  distanceInterval: 5,
  // バックグラウンド時はアプリへの配信を30秒ごとにまとめる（測位自体は3秒間隔のまま）。
  // アプリの起床回数が減り、電池消費・発熱を抑える。フォアグラウンドはリアルタイムのまま。
  deferredUpdatesInterval: 30000,
  deferredUpdatesDistance: 0,
  foregroundService: {
    notificationTitle: 'PALOGPTracker 記録中',
    notificationBody: 'GPSルートを記録しています',
    notificationColor: '#2563eb',
  },
  showsBackgroundLocationIndicator: true,
};

function haversine(p1: TrackPoint, p2: TrackPoint): number {
  const R = 6371;
  const dLat = ((p2.lat - p1.lat) * Math.PI) / 180;
  const dLng = ((p2.lng - p1.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((p1.lat * Math.PI) / 180) *
      Math.cos((p2.lat * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// モード別のジャンプ判定上限（km/h）。これ超の移動を示す点はGPSジャンプとみなして捨てる。
// car はサーキット走行（世界的には300km/h超もあり得る）を巻き込まないよう400に設定。
// walk は公共交通（新幹線=最高320km/h）を含むため高め。
const MODE_MAX_KMH: Record<TrackingMode, number> = { car: 400, walk: 360, bicycle: 120 };

// GPS復帰直後（60秒以上受信が途切れた後）の最初のfixは精度が悪いことが多い。
// その場合は精度30m以下を要求する。ただし連続3点まで＝それ以降は通常基準(50m)に
// 戻して受け入れる（トンネル出口などで精度が回復しない環境でのデータ全損を防ぐ）。
const REENTRY_GAP_MS = 60000;
const REENTRY_MAX_ACC_M = 30;
let reentryRejects = 0;

// 1点遅延スパイク除去: 「特定の地点に飛んで戻る」ワープ点だけを、次の点の到着時に
// 幾何形状（鋭い折り返し）で判定して記録前に破棄する。速度ベースの判定は
// サーキット走行等の速い実走を巻き込むリスクがあるため意図的に使わない。
// 判定条件はWeb修復の removeSpikeVertices と同一（実データでヘアピン誤爆なし検証済み）。
let pendingPt: TrackPoint | null = null;
let bufferedPoints: TrackPoint[] = [];
let publishTimer: ReturnType<typeof setTimeout> | null = null;

function publishPoints() {
  if (publishTimer) clearTimeout(publishTimer);
  publishTimer = null;
  if (!bufferedPoints.length) return;
  const batch = bufferedPoints;
  bufferedPoints = [];
  const state = useTrackingStore.getState();
  let distance = state.currentDistance;
  let previous = state.currentPoints[state.currentPoints.length - 1];
  for (const point of batch) {
    if (previous) distance += haversine(previous, point);
    previous = point;
  }
  const updated = [...state.currentPoints, ...batch];
  useTrackingStore.setState({ currentPoints: updated, currentDistance: distance,
    currentSpeed: (pendingPt ?? batch[batch.length - 1]).speed });
  if (state.startTime && updated.length - lastBackupLen >= 30
    && Date.now() - lastBackupAt >= BACKUP_MIN_INTERVAL_MS) {
    lastBackupLen = updated.length;
    lastBackupAt = Date.now();
    backup(updated, state.startTime, state.trackingMode);
  }
}

function resetBuffer() {
  if (publishTimer) clearTimeout(publishTimer);
  publishTimer = null;
  bufferedPoints = [];
  pendingPt = null;
}

function isSpike(a: TrackPoint, b: TrackPoint, c: TrackPoint): boolean {
  const ax = b.lng - a.lng, ay = b.lat - a.lat;
  const bx = c.lng - b.lng, by = c.lat - b.lat;
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (la === 0 || lb === 0) return false;
  const tc = (ax * bx + ay * by) / (la * lb);
  const arm = Math.min(haversine(a, b), haversine(b, c));
  return (tc < -0.5 && arm > 0.04) || (tc < 0 && arm > 0.1);
}

// Live fixes and the native journal share the accuracy, jump and spike filters.
function filterFixes(locations: Location.LocationObject[], mode: TrackingMode,
  chain: { pending: TrackPoint | null; rejected: number },
  lastCommitted: () => TrackPoint | undefined, newPoints: TrackPoint[]) {
  for (const loc of locations) {
    // 精度が50m超の場合はスキップ（GPSが安定していない）
    if (loc.coords.accuracy != null && loc.coords.accuracy > 50) continue;
    // 直前の採用点 = 保留中の点があればそれ、なければ確定済みの末尾
    const chainPrev = chain.pending ?? lastCommitted();
    // GPS復帰直後の低精度fixを破棄（最大3点まで）
    if (chainPrev && loc.timestamp - chainPrev.timestamp > REENTRY_GAP_MS
      && loc.coords.accuracy != null && loc.coords.accuracy > REENTRY_MAX_ACC_M
      && chain.rejected < 3) {
      chain.rejected++;
      continue;
    }
    const pt: TrackPoint = {
      lat: loc.coords.latitude,
      lng: loc.coords.longitude,
      timestamp: loc.timestamp,
      speed: loc.coords.speed != null && loc.coords.speed >= 0
        ? loc.coords.speed * 3.6
        : 0,
      // 高度(m)。標高プロファイル用。undefinedはFirestoreが拒否するため条件付きで付与
      ...(loc.coords.altitude != null ? { alt: Math.round(loc.coords.altitude * 10) / 10 } : {}),
    };
    // 時刻が戻る/重複する点は捨てる（外部GPS⇔スマホGPS切替時の遅延バッチ対策）
    if (chainPrev && pt.timestamp <= chainPrev.timestamp) continue;
    if (chainPrev) {
      const dtSec = (pt.timestamp - chainPrev.timestamp) / 1000;
      if (dtSec > 0) {
        // モード別の絶対上限のみ（速度ベースの複雑な判定は実走を巻き込むため行わない。
        // 「飛んで戻る」ワープは後段の幾何スパイク判定が受け持つ）
        const impliedKmh = haversine(chainPrev, pt) / (dtSec / 3600);
        if (impliedKmh > MODE_MAX_KMH[mode]) continue;
      }
    }
    chain.rejected = 0; // 採用が確定した点のみカウンタをリセット（ジャンプ棄却点では再武装しない）
    // 1点遅延スパイク判定: (確定末尾, 保留中, 新着) が「飛んで戻る」形なら保留中を破棄
    const anchor = lastCommitted();
    if (chain.pending && anchor && isSpike(anchor, chain.pending, pt)) {
      chain.pending = pt; // スパイクだった保留点を捨て、新着を保留に
      continue;
    }
    if (chain.pending) newPoints.push(chain.pending); // 保留点をスパイクでないと確定
    chain.pending = pt;
  }
}

// Never replace live points (including high-frequency RaceBox data). Only insert missing
// phone samples, checking both neighbours so a recovered fix cannot create a speed spike.
function mergeJournal(saved: RecoveryData | null, log: Journal | null): RecoveryData | null {
  if (!log?.points.length) return saved;
  if (saved && saved.startTime !== log.startTime) throw new Error('未保存のGPS記録の開始時刻が一致しません');
  const samples: TrackPoint[] = [];
  const chain = { pending: null as TrackPoint | null, rejected: 0 };
  filterFixes(log.points.map(toLocation), log.mode, chain, () => samples[samples.length - 1], samples);
  if (chain.pending) samples.push(chain.pending);
  const live = saved?.points ?? [];
  const points: TrackPoint[] = [];
  let i = 0;
  const compatible = (a: TrackPoint, b: TrackPoint) => b.timestamp > a.timestamp &&
    haversine(a, b) * 3600000 <= MODE_MAX_KMH[log.mode] * (b.timestamp - a.timestamp);
  for (const pt of samples) {
    while (i < live.length && live[i].timestamp <= pt.timestamp) points.push(live[i++]);
    const prev = points[points.length - 1];
    const next = live[i];
    // Apply RaceBox priority only against live fixes, never against another recovered
    // phone sample. Android's nominal 3 s interval can vary by a few milliseconds.
    if ((i && pt.timestamp - live[i - 1].timestamp < EXTERNAL_PRIORITY_MS - 250) ||
      (next && next.timestamp - pt.timestamp < EXTERNAL_PRIORITY_MS - 250)) continue;
    if ((!prev || compatible(prev, pt)) && (!next || compatible(pt, next))) points.push(pt);
  }
  while (i < live.length) points.push(live[i++]);
  if (points.length === live.length) return saved;
  return { ...saved, startTime: log.startTime, mode: log.mode, points,
    savedAt: Math.max(saved?.savedAt ?? 0, points[points.length - 1].timestamp) };
}

async function startGps(session: number, mode: TrackingMode) {
  if (phone) {
    if (!await Location.hasServicesEnabledAsync()) throw new Error('スマホの位置情報をオンにしてください');
    // Remove the persisted task left by earlier versions instead of reusing its runtime.
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK);
    }
    await phone.start(session, mode);
  } else {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, LOCATION_OPTIONS);
  }
}

async function stopGps() {
  if (phone) await phone.stop();
  else if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
}

interface TrackingState {
  lastFixAt: number | null;
  gpsError: string | null;
  switchingGps: boolean;
  storageError: string | null;
  isSaving: boolean;
  isTracking: boolean;
  isPaused: boolean;
  currentPoints: TrackPoint[];
  currentSpeed: number;
  currentDistance: number;
  startTime: number | null;
  trackingMode: TrackingMode;
  setTrackingMode: (mode: TrackingMode) => void;
  addPoints: (locations: Location.LocationObject[], source?: 'phone' | 'external') => void;
  startTracking: () => Promise<void>;
  resumeFromRecovery: (data: RecoveryData) => Promise<void>;
  backupNow: () => void;
  pauseTracking: () => Promise<void>;
  resumeTracking: () => Promise<void>;
  // 保存した点列（最終点の確定・ギャップ補間後）をリザルトでも使う。id なしは送信待ち。
  stopTracking: (userId: string, name?: string, tagIds?: string[]) => Promise<Route | null>;
  clearTrack: () => void;
}

export const useTrackingStore = create<TrackingState>((set, get) => ({
  lastFixAt: null, gpsError: null, switchingGps: false,
  storageError: null,
  isSaving: false,
  isTracking: false,
  isPaused: false,
  currentPoints: [],
  currentSpeed: 0,
  currentDistance: 0,
  startTime: null,
  trackingMode: 'car',
  setTrackingMode: (mode) => set({ trackingMode: mode }),

  addPoints: (locations, source = 'phone') => {
    if (!get().isTracking || get().isPaused) return;
    if (source === 'phone' && lastExternalFixTs > 0) {
      // 外部GPSが生きている時間帯のスマホ点は捨てる（バックグラウンドの遅延バッチも時刻で判定）
      locations = locations.filter(l => l.timestamp > lastExternalFixTs + EXTERNAL_PRIORITY_MS);
      if (locations.length === 0) return;
    }
    const existing = get().currentPoints;
    const mode = get().trackingMode;
    const newPoints: TrackPoint[] = []; // 確定した点（pendingPt はまだ含まない）
    const lastCommitted = () => newPoints[newPoints.length - 1] ?? bufferedPoints[bufferedPoints.length - 1] ?? existing[existing.length - 1];
    const previous = pendingPt;
    const chain = { pending: pendingPt, rejected: reentryRejects };
    filterFixes(locations, mode, chain, lastCommitted, newPoints);
    pendingPt = chain.pending;
    reentryRejects = chain.rejected;
    if (pendingPt && pendingPt !== previous) {
      if (pendingPt.timestamp - (get().lastFixAt ?? 0) >= 1000) set({ lastFixAt: pendingPt.timestamp });
      if (source === 'external') lastExternalFixTs = pendingPt.timestamp;
    }
    bufferedPoints.push(...newPoints);
    // Keep all accepted fixes; only publish the UI snapshot once a second.
    if (!publishTimer && bufferedPoints.length) publishTimer = setTimeout(publishPoints, 1000);
  },

  // 任意タイミングの即時バックアップ（アプリのバックグラウンド遷移時などに呼ぶ）
  backupNow: () => {
    flushPendingPoint();
    const { isTracking, currentPoints, startTime, trackingMode } = get();
    if (!isTracking || !startTime || currentPoints.length < 2) return;
    if (currentPoints.length === lastBackupLen) return; // 前回から変化なし
    lastBackupLen = currentPoints.length;
    backup(currentPoints, startTime, trackingMode);
  },

  pauseTracking: async () => {
    if (get().switchingGps || get().isSaving || !get().isTracking || get().isPaused) return;
    set({ switchingGps: true });
    try {
      await stopGps();
      get().backupNow();
      set({ isPaused: true, currentSpeed: 0 });
    } catch {
      set({ gpsError: 'GPSを一時停止できませんでした。再試行してください。' });
    } finally { set({ switchingGps: false }); }
  },
  resumeTracking: async () => {
    const s = get();
    if (s.switchingGps || s.isSaving || !s.isPaused || !s.startTime) return;
    set({ switchingGps: true });
    try {
      await startGps(s.startTime, s.trackingMode);
      lastExternalFixTs = 0;
      set({ isPaused: false, lastFixAt: null, gpsError: null });
    } catch {
      set({ gpsError: 'GPSを再開できません。位置情報を確認して再試行してください。' });
    } finally { set({ switchingGps: false }); }
  },

  startTracking: async () => {
    if (get().isSaving || get().isTracking || get().switchingGps) throw new Error('記録処理中です');
    // Fail closed on an unreadable backup instead of replacing it with a new trip.
    // （記録画面に「破棄」の案内が出るので、ユーザーが判断して先へ進める）
    const previous = await loadRecovery().catch(() => {
      throw new Error('前回の記録のバックアップを読み込めません。記録画面の案内から再試行または破棄してください');
    });
    if (previous && previous.points.length >= 2) throw new Error('前回の記録を保存・再開、または破棄してから開始してください');
    if (get().currentPoints.length >= 2) throw new Error('未保存の記録があります。保存を再試行してください');
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== 'granted') throw new Error('位置情報の許可が必要です');

    const bg = await Location.requestBackgroundPermissionsAsync();
    if (bg.status !== 'granted') throw new Error('バックグラウンド位置情報の許可が必要です（設定から「常に許可」にしてください）');

    await requestGpsNotifications().catch(() => {});
    await clearRecovery(); // 前回の残存データをクリア
    lastBackupLen = 0;
    lastBackupAt = 0;
    lastExternalFixTs = 0;
    reentryRejects = 0;
    resetBuffer();
    const startTime = Date.now();
    await startGps(startTime, get().trackingMode);
    set({ isTracking: true, isPaused: false, currentPoints: [], currentDistance: 0, currentSpeed: 0,
      lastFixAt: null, gpsError: null, storageError: null, startTime });
  },

  // 電源断・強制終了で失われた記録を「続きから」再開する。
  // バックアップ点列を復元して記録状態に戻す（中断区間のギャップは保存時のbridgeGapsが道なりに補間）
  resumeFromRecovery: async (data) => {
    if (get().isSaving || get().isTracking || get().switchingGps) throw new Error('記録処理中です');
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== 'granted') throw new Error('位置情報の許可が必要です');
    const bg = await Location.requestBackgroundPermissionsAsync();
    if (bg.status !== 'granted') throw new Error('バックグラウンド位置情報の許可が必要です');
    resetBuffer();
    lastBackupLen = data.points.length;
    lastBackupAt = 0;
    lastExternalFixTs = 0;
    reentryRejects = 0;
    pendingPt = null;
    // Recovery may have inserted native fixes into the middle of existing JS chunks.
    if (phone) await saveRecovery(data.points, data.startTime, data.mode, false);
    await startGps(data.startTime, data.mode);
    set({
      isTracking: true, isPaused: false, gpsError: null, lastFixAt: null,
      currentPoints: data.points,
      currentDistance: data.points.reduce((sum, point, i) => i ? sum + haversine(data.points[i - 1], point) : sum, 0),
      startTime: data.startTime,
      trackingMode: data.mode,
      currentSpeed: 0,
    });
  },

  stopTracking: async (userId, name, tagIds) => {
    if (get().isSaving || get().switchingGps) throw new Error('記録処理中です');
    set({ isSaving: true });
    try {
      await stopGps();
      flushPendingPoint();
      if (get().isTracking) set({ isPaused: true, currentSpeed: 0 });
      const { currentPoints: live, startTime, trackingMode } = get();
      // Keep the paused state (including the save button) if reading the journal fails.
      const merged = mergeJournal(startTime ? { points: live, startTime, mode: trackingMode, savedAt: Date.now() } : null,
        await readJournal());
      const currentPoints = merged?.points ?? live;
      set({ isTracking: false, isPaused: false, currentPoints, lastFixAt: null, gpsError: null });
      if (currentPoints.length < 2) return null;

      // Persist the final point before any network operation can be interrupted.
      await saveRecovery(currentPoints, startTime!, trackingMode, !phone);

      // トンネル/電波切れのギャップを道なりに補間（車のみ・オンライン時のみ有効、失敗時は直線のまま）
      const points = trackingMode === 'car'
        ? await bridgeGaps(currentPoints).catch(() => currentPoints)
        : currentPoints;

      let totalDist = 0;
      for (let i = 1; i < points.length; i++) {
        totalDist += haversine(points[i - 1], points[i]);
      }
      const speeds = points.map(p => p.speed).filter(s => s > 0);
      const avgSpeed = speeds.length > 0 ? speeds.reduce((a, b) => a + b) / speeds.length : 0;
      const maxSpeed = speeds.length > 0 ? speeds.reduce((m, s) => s > m ? s : m, 0) : 0;
      const endTime = points[points.length - 1].timestamp;
      const route: Omit<Route, 'id'> = {
        userId,
        name: name || `ルート ${new Date(startTime!).toLocaleDateString('ja-JP')}`,
        tags: tagIds ?? [],
        startTime: startTime!,
        endTime,
        totalDistance: totalDist,
        avgSpeed,
        maxSpeed,
        points,
        source: 'recorded',
        mode: trackingMode,
        createdAt: Date.now(),
      };

      // Queue first: a process exit during upload leaves a durable, retriable route.
      await enqueuePendingRoute(route);
      await clearRecovery();
      set({ currentPoints: [], startTime: null, currentSpeed: 0, currentDistance: 0 });
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          flushPendingRoutes().catch(() => {}),
          new Promise<void>(resolve => { waitTimer = setTimeout(resolve, 10000); }),
        ]);
      } finally { if (waitTimer) clearTimeout(waitTimer); }
      return await hasPendingRoute(route.userId, route.startTime)
        ? route : { ...route, id: route.userId + '_' + route.startTime };
    } finally { set({ isSaving: false }); }
  },

  clearTrack: () => {
    resetBuffer();
    set({ currentPoints: [], startTime: null, currentDistance: 0, currentSpeed: 0 });
  },
}));

// 保留中の1点（スパイク判定待ち）を確定して点列へ流す。
// 一時停止・停止・バックアップ等、点列を読む直前に必ず呼ぶ
function flushPendingPoint() {
  if (pendingPt) bufferedPoints.push(pendingPt);
  pendingPt = null;
  publishPoints();
}

// 外部GPS（RaceBox等）の測位を記録に流す。間引きは呼び出し側（externalGpsStore）で済ませる。
// スマホGPSと同じフィルタ（精度・ジャンプ・スパイク）を通す。
export function addExternalFix(fix: RaceBoxFix) {
  if (!fix.validFix || fix.hAcc > 50) return;
  if (!Number.isFinite(fix.timestamp) || Math.abs(fix.timestamp - Date.now()) > 10000) return;
  const loc: Location.LocationObject = {
    timestamp: fix.timestamp,
    coords: {
      latitude: fix.lat,
      longitude: fix.lng,
      altitude: fix.altitude,
      accuracy: fix.hAcc,
      altitudeAccuracy: null,
      heading: fix.heading,
      speed: fix.speed,
    },
  };
  useTrackingStore.getState().addPoints([loc], 'external');
}

// バックグラウンドタスク定義（モジュールのトップレベルで必須）
TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: TaskManager.TaskManagerTaskBody) => {
  if (error) { console.error('[GPS Task]', error); return; }
  if (data && !phone) {
    const { locations } = data as { locations: Location.LocationObject[] };
    useTrackingStore.getState().addPoints(locations);
    publishPoints();
    await storageOperation(async () => {});
  }
});

onPhoneFix(fix => {
  const state = useTrackingStore.getState();
  if (!state.isTracking || state.isPaused || state.startTime !== fix.session) return;
  if (fix.writeError) {
    useTrackingStore.setState({ gpsError: '内蔵GPSの端末保存に失敗しました。空き容量を確認してください。' });
  } else if (fix.heartbeat) {
    useTrackingStore.setState({ lastFixAt: fix.heartbeat });
  } else {
    state.addPoints([toLocation(fix)]);
    publishPoints();
  }
});
