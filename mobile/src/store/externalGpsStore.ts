// 外部GPSレシーバー（RaceBox Mini / Mini S / Micro）の BLE 接続管理。
// 受信した測位を間引いて trackingStore に流す。外部GPSが有効な測位を出している間は
// スマホ内蔵GPSの点は trackingStore 側で捨てられ、途切れたら自動で内蔵GPSに戻る。
// 接続は記録中だけ: 記録開始で探し始め、見つからなければその記録はスマホGPSのみで続け、
// 記録停止で切断する（RaceBox無しで記録する日に Bluetooth を延々と使い続けないため）。
import { create } from 'zustand';
import { PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BleManager as BleManagerType, Device, Subscription } from 'react-native-ble-plx';
import { RaceBoxFix, RaceBoxStreamParser, base64ToBytes } from '../utils/raceboxParser';
import { useTrackingStore, addExternalFix } from './trackingStore';
import { FixSampler } from '../utils/fixSampler';

const SETTINGS_KEY = 'external_gps_settings';

// RaceBox は Nordic UART Service で測位を通知する
const UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const UART_TX_CHAR = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // デバイス→スマホ (notify)

const RECONNECT_MIN_MS = 3000;   // 切断・失敗直後の再接続待ち
const RECONNECT_MAX_MS = 30000;  // 失敗が続いたら間隔を伸ばす（電池対策）
// 記録開始から RaceBox を探す時間。過ぎても一度もつながらなければ、その記録はスマホGPSのみ。
// アプリで記録を始めてから RaceBox の電源を入れることもあるので短すぎない値にする
const SEARCH_WINDOW_MS = 3 * 60 * 1000;
const UI_UPDATE_INTERVAL_MS = 250; // 25Hz全部で再描画しないよう UI 反映は 4Hz に間引く
const SCAN_DURATION_MS = 10000;

export type RecordHz = 1 | 2 | 5 | 10;
// notFound = 記録開始から探す時間内に見つからなかった（手動の「再検索」で探し直せる）
export type ExternalGpsStatus = 'off' | 'scanning' | 'connecting' | 'connected' | 'reconnecting' | 'notFound' | 'error';

export interface ScanResult { id: string; name: string; rssi: number | null }

interface Settings {
  enabled: boolean;
  deviceId: string | null;
  deviceName: string | null;
  recordHz: RecordHz;
}

interface ExternalGpsState extends Settings {
  loaded: boolean;
  status: ExternalGpsStatus;
  error: string | null;
  lastFix: RaceBoxFix | null;
  lastFixAt: number;      // 最後にパケットを受信した端末時刻
  measuredHz: number;     // 実測の受信レート
  scanResults: ScanResult[];
  init: () => Promise<void>;
  startScan: () => Promise<void>;
  stopScan: () => void;
  selectDevice: (d: ScanResult) => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  forgetDevice: () => Promise<void>;
  setEnabled: (v: boolean) => Promise<void>;
  setRecordHz: (hz: RecordHz) => Promise<void>;
}

// ── モジュール内の接続状態（UI に出さないもの） ─────────────────────
let manager: BleManagerType | null = null;
let device: Device | null = null;
let notifySub: Subscription | null = null;
let disconnectSub: Subscription | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
let manualDisconnect = false;
// 接続試行の世代。切断・無効化・端末変更のたびに進め、進行中の古い接続処理を無効にする
// （以前は接続処理の途中で無効化しても止まらず、完了後に受信を始めて記録に混ざった）
let connectGen = 0;
let inFlightGen = 0; // 進行中の接続試行の世代（0=なし）
// 記録セッション（記録中だけ自動で接続・再接続する）
let sessionActive = false;
let searchUntil = 0;            // 一度もつながっていない間、探し続ける期限
let connectedInSession = false; // この記録中に一度でもつながったか（以降は切れても再接続を続ける）
let reconnectDelay = RECONNECT_MIN_MS;
const parser = new RaceBoxStreamParser();
let lastUiUpdate = 0;
const sampler = new FixSampler();
let hzWindowStart = 0;
let hzCount = 0;

function getManager(): BleManagerType {
  if (!manager) {
    // ネイティブモジュールの無いビルドでも他機能が落ちないよう遅延 require
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { BleManager } = require('react-native-ble-plx') as typeof import('react-native-ble-plx');
    manager = new BleManager();
  }
  return manager;
}

async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (Platform.Version >= 31) {
    const res = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ]);
    return Object.values(res).every(v => v === PermissionsAndroid.RESULTS.GRANTED);
  }
  const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
  return res === PermissionsAndroid.RESULTS.GRANTED;
}

async function ensureBluetoothOn(): Promise<void> {
  const state = await getManager().state();
  if (state === 'PoweredOn') return;
  // Unknown/Resetting は起動直後に一瞬出るので少し待つ
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { sub.remove(); reject(new Error('Bluetoothをオンにしてください')); }, 3000);
    const sub = getManager().onStateChange(s => {
      if (s === 'PoweredOn') { clearTimeout(t); sub.remove(); resolve(); }
    }, true);
  });
}

function isRaceBoxName(name: string | null | undefined): boolean {
  return !!name && /racebox/i.test(name);
}

function clearReconnect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}

function teardownLink() {
  notifySub?.remove(); notifySub = null;
  disconnectSub?.remove(); disconnectSub = null;
  device = null;
  parser.reset();
}

function handleFix(fix: RaceBoxFix) {
  const now = Date.now();
  // 受信レート実測（2秒窓）
  hzCount++;
  if (now - hzWindowStart >= 2000) {
    const hz = (hzCount * 1000) / (now - hzWindowStart);
    hzWindowStart = now; hzCount = 0;
    useExternalGpsStore.setState({ measuredHz: Math.round(hz) });
  }
  if (now - lastUiUpdate >= UI_UPDATE_INTERVAL_MS) {
    lastUiUpdate = now;
    useExternalGpsStore.setState({ lastFix: fix, lastFixAt: now });
  }

  if (!fix.validFix || fix.hAcc > 50) return;
  if (!useExternalGpsStore.getState().enabled) return; // 無効化済みの端末の測位は記録に入れない
  const tracking = useTrackingStore.getState();
  if (!tracking.isTracking || tracking.isPaused) { sampler.reset(); return; }
  if (!sampler.accept(fix.timestamp, useExternalGpsStore.getState().recordHz)) return;
  addExternalFix(fix);
}

function scheduleReconnect() {
  clearReconnect();
  const s = useExternalGpsStore.getState();
  if (!s.enabled || !s.deviceId || manualDisconnect) {
    useExternalGpsStore.setState({ status: manualDisconnect ? 'off' : 'error' });
    return;
  }
  // 記録していない間は自動で再接続しない（Bluetoothを使い続けない）
  if (!sessionActive) { useExternalGpsStore.setState({ status: 'off' }); return; }
  // 記録開始から一度もつながらないまま探す時間を過ぎた → この記録はスマホGPSのみで続ける
  if (!connectedInSession && Date.now() >= searchUntil) {
    useExternalGpsStore.setState({ status: 'notFound' });
    return;
  }
  useExternalGpsStore.setState({ status: 'reconnecting' });
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; void connectInternal(); }, delay);
}

// 記録開始: 登録済み・有効なら探し始める（記録自体はスマホGPSで即開始し、つながれば自動で切替）
function startSession() {
  sessionActive = true;
  connectedInSession = device != null; // 手動で接続済みならそのまま使う
  searchUntil = Date.now() + SEARCH_WINDOW_MS;
  reconnectDelay = RECONNECT_MIN_MS;
  const s = useExternalGpsStore.getState();
  if (s.enabled && s.deviceId && !device) void connectInternal();
}

// 記録終了: 切断して探すのもやめる（RaceBox側も省電力に戻れる）
function endSession() {
  sessionActive = false;
  connectedInSession = false;
  const s = useExternalGpsStore.getState();
  if (device || inFlightGen !== 0 || reconnectTimer || s.status !== 'off') void s.disconnect();
}

async function connectInternal(): Promise<void> {
  const s = useExternalGpsStore.getState();
  if (!s.deviceId) return;
  // 最新の接続試行が進行中なら重ねない（切断等で世代が進んでいれば新しく始める）
  if (inFlightGen !== 0 && inFlightGen === connectGen) return;
  const gen = ++connectGen;
  inFlightGen = gen;
  const stale = () => gen !== connectGen;
  manualDisconnect = false;
  clearReconnect();
  if (s.status !== 'reconnecting') useExternalGpsStore.setState({ status: 'connecting', error: null });
  try {
    if (!(await requestBlePermissions())) throw new Error('Bluetoothの許可が必要です');
    await ensureBluetoothOn();
    if (stale()) return;
    const m = getManager();
    teardownLink();
    let d = await m.connectToDevice(s.deviceId, { timeout: 10000 });
    if (stale()) { await m.cancelDeviceConnection(d.id).catch(() => {}); return; }
    // 25Hz × 88byte を1通知で受けられるよう MTU を広げる（失敗しても分割受信で動く）
    d = await d.requestMTU(247).catch(() => d);
    if (Platform.OS === 'android') {
      // 1 = CONNECTION_PRIORITY_HIGH（25Hz 受信の取りこぼし防止）
      await m.requestConnectionPriorityForDevice(d.id, 1 as unknown as import('react-native-ble-plx').ConnectionPriority).catch(() => {});
    }
    await d.discoverAllServicesAndCharacteristics();
    // 接続処理中に切断・無効化・別端末の選択があった場合は、この接続を捨てる
    if (stale()) { await m.cancelDeviceConnection(d.id).catch(() => {}); return; }
    device = d;
    hzWindowStart = Date.now(); hzCount = 0;
    disconnectSub = m.onDeviceDisconnected(d.id, () => {
      teardownLink();
      useExternalGpsStore.setState({ measuredHz: 0 });
      if (manualDisconnect) useExternalGpsStore.setState({ status: 'off' });
      else scheduleReconnect();
    });
    notifySub = d.monitorCharacteristicForService(UART_SERVICE, UART_TX_CHAR, (err, ch) => {
      if (err || !ch?.value) return; // 切断時のエラーは onDeviceDisconnected 側で処理
      for (const fix of parser.push(base64ToBytes(ch.value))) handleFix(fix);
    });
    useExternalGpsStore.setState({ status: 'connected', error: null });
    reconnectDelay = RECONNECT_MIN_MS;
    if (sessionActive) connectedInSession = true;
  } catch (e) {
    if (stale()) return; // 中止された試行のエラー（キャンセル由来）は表示も再試行もしない
    teardownLink();
    // 接続済み・探索失敗の半端な状態を残すと、再試行が「接続済み」エラーで失敗し続けるため切っておく
    if (manager) await manager.cancelDeviceConnection(s.deviceId).catch(() => {});
    const msg = e instanceof Error ? e.message : String(e);
    // 権限・BT OFF は自動再試行しても無駄なのでエラーで止める
    const fatal = /許可|Bluetoothをオン/.test(msg);
    useExternalGpsStore.setState({ error: msg, status: fatal ? 'error' : useExternalGpsStore.getState().status });
    if (!fatal) scheduleReconnect();
  } finally {
    if (inFlightGen === gen) inFlightGen = 0;
  }
}

async function saveSettings() {
  const { enabled, deviceId, deviceName, recordHz } = useExternalGpsStore.getState();
  const data: Settings = { enabled, deviceId, deviceName, recordHz };
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(data)).catch(() => {});
}

export const useExternalGpsStore = create<ExternalGpsState>((set, get) => ({
  enabled: false,
  deviceId: null,
  deviceName: null,
  recordHz: 1,
  loaded: false,
  status: 'off',
  error: null,
  lastFix: null,
  lastFixAt: 0,
  measuredHz: 0,
  scanResults: [],

  // アプリ起動時に1回呼ぶ: 設定を読み込み、記録の開始・終了に合わせて接続するよう購読する
  // （アプリ起動時には接続しない）
  init: async () => {
    if (get().loaded) return;
    try {
      const raw = await AsyncStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const s = JSON.parse(raw) as Partial<Settings>;
        set({
          enabled: !!s.enabled,
          deviceId: s.deviceId ?? null,
          deviceName: s.deviceName ?? null,
          recordHz: s.recordHz === 2 || s.recordHz === 5 || s.recordHz === 10 ? s.recordHz : 1,
        });
      }
    } catch {}
    set({ loaded: true });
    let wasTracking = useTrackingStore.getState().isTracking;
    useTrackingStore.subscribe(state => {
      if (state.isTracking === wasTracking) return;
      wasTracking = state.isTracking;
      if (state.isTracking) startSession(); else endSession();
    });
    if (wasTracking) startSession();
  },

  startScan: async () => {
    if (!(await requestBlePermissions())) {
      set({ status: 'error', error: 'Bluetoothの許可が必要です' });
      return;
    }
    try { await ensureBluetoothOn(); } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
      return;
    }
    const m = getManager();
    m.stopDeviceScan();
    const prevStatus = get().status;
    set({ scanResults: [], error: null, status: prevStatus === 'connected' ? 'connected' : 'scanning' });
    m.startDeviceScan(null, { allowDuplicates: false }, (err, d) => {
      if (err) { set({ status: 'error', error: err.message }); return; }
      if (!d || !isRaceBoxName(d.name ?? d.localName)) return;
      const name = (d.name ?? d.localName)!;
      const list = get().scanResults;
      if (list.some(r => r.id === d.id)) return;
      set({ scanResults: [...list, { id: d.id, name, rssi: d.rssi }] });
    });
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => get().stopScan(), SCAN_DURATION_MS);
  },

  stopScan: () => {
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    manager?.stopDeviceScan();
    if (get().status === 'scanning') set({ status: 'off' });
  },

  selectDevice: async (d) => {
    get().stopScan();
    // 接続処理中（device未確定）でも別端末なら切る。でないと旧端末が繋がったまま新端末名が表示される
    if (get().deviceId && get().deviceId !== d.id) await get().disconnect();
    set({ deviceId: d.id, deviceName: d.name, enabled: true, scanResults: [] });
    await saveSettings();
    await connectInternal();
  },

  // 手動の接続／再検索: 記録中なら探す時間をもう一度とり直す
  connect: async () => {
    if (sessionActive) searchUntil = Date.now() + SEARCH_WINDOW_MS;
    reconnectDelay = RECONNECT_MIN_MS;
    await connectInternal();
  },

  disconnect: async () => {
    manualDisconnect = true;
    connectGen++; // 進行中の接続処理を無効化（完了しても受信を始めない）
    clearReconnect();
    // 接続処理中は device が未確定なので、登録済みIDでも保留中の接続をキャンセルする
    const id = device?.id ?? get().deviceId;
    teardownLink();
    if (id && manager) await manager.cancelDeviceConnection(id).catch(() => {});
    set({ status: 'off', measuredHz: 0, lastFix: null });
  },

  forgetDevice: async () => {
    await get().disconnect();
    set({ deviceId: null, deviceName: null, enabled: false, error: null });
    await saveSettings();
  },

  setEnabled: async (v) => {
    set({ enabled: v });
    await saveSettings();
    // 有効化しても記録中でなければ接続しない（次の記録開始時に探す）
    if (v) { if (get().deviceId && sessionActive) await get().connect(); }
    else await get().disconnect();
  },

  setRecordHz: async (hz) => {
    set({ recordHz: hz });
    await saveSettings();
  },
}));

/** 外部GPSが「今まさに有効な測位を出している」か（UI表示用） */
export function isExternalGpsLive(s: Pick<ExternalGpsState, 'status' | 'lastFix' | 'lastFixAt'>): boolean {
  return s.status === 'connected' && !!s.lastFix?.validFix && s.lastFix.hAcc <= 50 &&
    Math.abs(Date.now() - s.lastFix.timestamp) <= 10000 && Date.now() - s.lastFixAt < 3000;
}
