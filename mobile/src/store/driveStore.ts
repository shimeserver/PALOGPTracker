import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { defaults, DrivePreferences, readPreferences } from '../utils/driveDisplay';

const KEY = 'driveAppearance.v2';
interface DriveState {
  prefs: DrivePreferences;
  load: () => Promise<void>;
  change: (patch: Partial<DrivePreferences>) => void;
  showTabs: boolean;
  setShowTabs: (visible: boolean) => void;
}

export const useDriveStore = create<DriveState>((set, get) => ({
  prefs: defaults,
  load: async () => {
    const raw = await AsyncStorage.getItem(KEY).catch(() => null);
    if (get().prefs === defaults) set({ prefs: readPreferences(raw) });
  },
  change: patch => {
    const prefs = { ...get().prefs, ...patch };
    set({ prefs });
    void AsyncStorage.setItem(KEY, JSON.stringify(prefs)).catch(() => console.warn('外観設定を保存できませんでした'));
  },
  showTabs: false,
  setShowTabs: showTabs => set({ showTabs }),
}));
