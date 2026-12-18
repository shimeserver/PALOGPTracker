import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { create } from 'zustand';
import { AppRelease, fetchAndroidRelease, newer, validRelease } from '../utils/appRelease';
import { useTrackingStore } from './trackingStore';

interface AndroidUpdater {
  version: string;
  build: number;
  cached(version: string, size: number, hash: string): Promise<boolean>;
  download(version: string, size: number, hash: string): Promise<void>;
  cancel(): void;
  allowed(): Promise<boolean>;
  openSettings(): Promise<void>;
  install(version: string, size: number, hash: string): Promise<void>;
}

const native: AndroidUpdater | undefined = Platform.OS === 'android' ? NativeModules.PaloAppUpdate : undefined;
export const supportsUpdates = !!native;
export const currentVersion = native?.version ?? (require('../../package.json').version as string);
export const currentBuild = native?.build;
const LAST = 'app_update_last_v1';
const AUTO = 'app_update_auto';
const DISMISSED = 'app_update_dismissed';
const INTERVAL = 12 * 60 * 60 * 1000;
const RETRY = 15 * 60 * 1000;

export const updateBlocked = (s: ReturnType<typeof useTrackingStore.getState>) =>
  s.isTracking || s.isSaving || s.switchingGps || s.currentPoints.length >= 2;

function busy() {
  return updateBlocked(useTrackingStore.getState()) || AppState.currentState !== 'active';
}

type Phase = 'idle' | 'checking' | 'downloading' | 'installing';
interface UpdateState {
  automatic: boolean;
  dismissed: string | null;
  checkedAt: number | null;
  release: AppRelease | null;
  phase: Phase;
  progress: number;
  ready: boolean;
  allowed: boolean;
  error: string | null;
  check: (manual?: boolean) => Promise<void>;
  setAutomatic: (value: boolean) => void;
  dismiss: () => void;
  download: () => Promise<void>;
  cancel: () => void;
  install: () => Promise<void>;
}

function save(key: string, value: string) {
  void AsyncStorage.setItem(key, value).catch(() => {});
}

const args = (r: AppRelease): [string, number, string] => [r.version, r.size, r.hash];

export const useAppUpdateStore = create<UpdateState>((set, get) => {
  let initialization: Promise<void> | undefined;
  let lastFailure = 0;

  async function applyRelease(candidate: AppRelease, checkedAt: number) {
    const release = newer(candidate.version, currentVersion) ? candidate : null;
    const ready = release && native ? await native.cached(...args(release)).catch(() => false) : false;
    set({ checkedAt, release, ready, allowed: ready && !!await native?.allowed().catch(() => false) });
  }

  async function init() {
    const [auto, dismissed, cache] = await Promise.all(
      [AUTO, DISMISSED, LAST].map(key => AsyncStorage.getItem(key).catch(() => null))
    );
    set({ automatic: auto !== 'off', dismissed });
    if (!cache) return;
    try {
      const { release, at } = JSON.parse(cache);
      if (validRelease(release) && Number.isSafeInteger(at) && at > 0 && at <= Date.now()) {
        await applyRelease(release, at);
      }
    } catch { /* Ignore invalid local metadata and check the server. */ }
  }

  return {
    automatic: true, dismissed: null, checkedAt: null, release: null,
    phase: 'idle', progress: 0, ready: false, allowed: false, error: null,
    check: async (manual = false) => {
      if (!native) return;
      await (initialization ??= init());
      if (busy() || get().phase !== 'idle') return;
      // Returning from Android's per-app permission screen should never install by itself.
      if (get().ready) set({ allowed: await native.allowed().catch(() => false) });
      const { automatic, checkedAt, phase } = get();
      if (phase !== 'idle' || busy()) return;
      const now = Date.now();
      if (!manual && (!automatic ||
        (checkedAt && now >= checkedAt && now - checkedAt < INTERVAL) ||
        (lastFailure && now >= lastFailure && now - lastFailure < RETRY))) return;
      set({ phase: 'checking', error: null });
      try {
        const release = await fetchAndroidRelease();
        const at = Date.now();
        await applyRelease(release, at);
        save(LAST, JSON.stringify({ at, release }));
        lastFailure = 0;
      } catch {
        lastFailure = Date.now();
        set({ error: '更新情報を取得できません。通信状況を確認し、少し待ってから再試行してください。' });
      } finally { set({ phase: 'idle' }); }
    },
    setAutomatic: value => {
      set({ automatic: value });
      save(AUTO, value ? 'on' : 'off');
      if (value) void get().check();
    },
    dismiss: () => {
      const version = get().release?.version;
      if (version) {
        set({ dismissed: version });
        save(DISMISSED, version);
      }
    },
    download: async () => {
      const { release, phase } = get();
      if (!native || !release || phase !== 'idle' || busy()) return;
      set({ phase: 'downloading', progress: 0, error: null });
      const sub = DeviceEventEmitter.addListener('PaloUpdateProgress', (progress: number) => set({ progress }));
      try {
        await native.download(...args(release));
        set({ ready: true, allowed: await native.allowed().catch(() => false) });
      } catch (e) {
        const code = (e as { code?: string })?.code;
        set({ ready: false, error: code === 'CANCELLED' ? null
          : code === 'INVALID' ? '更新ファイルを検証できません。更新情報を再確認してください。'
          : code === 'SPACE' ? '端末の空き容量が不足しています。'
          : 'ダウンロードできません。通信状況と端末の空き容量を確認してください。' });
      } finally { sub.remove(); set({ phase: 'idle' }); }
    },
    cancel: () => {
      if (get().phase === 'downloading') native?.cancel();
    },
    install: async () => {
      const { release, ready, allowed, phase } = get();
      if (!native || !release || !ready || phase !== 'idle' || busy()) return;
      set({ phase: 'installing', error: null });
      try {
        if (allowed) await native.install(...args(release));
        else await native.openSettings();
      } catch (e) {
        const code = (e as { code?: string })?.code;
        if (code === 'PERMISSION') set({ allowed: false });
        else if (code === 'INVALID') set({ ready: false, error: 'ファイルを確認できません。もう一度ダウンロードしてください。' });
        else set({ error: '更新画面を開けません。記録が終了していることを確認して再試行してください。' });
      } finally { set({ phase: 'idle' }); }
    },
  };
});
