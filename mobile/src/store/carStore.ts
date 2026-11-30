import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Car, MaintenanceLog } from '../types';
import { getUserCars, getUserTags, getMaintenanceLogs } from '../firebase/cars';
import { getUserRoutesMetadata } from '../firebase/routes';
import { loadCachedRoutes, saveRoutesCache } from '../utils/routeCache';
import { maintenanceDueItems, MaintDueItem } from '../utils/carMetrics';

const STORAGE_KEY = 'active_car';

interface CarStore {
  activeCar: Car | null;
  setActiveCar: (car: Car | null) => void;
  loadActiveCar: () => Promise<void>;
  // 整備の時期（同じ整備の最新記録だけで判定）。タブのバッジと記録画面のバナーに使う
  maintenanceDue: MaintDueItem[];
  setMaintenanceDue: (items: MaintDueItem[]) => void;
  // 移動手段タブを開かなくても判定できるよう、起動時・復帰時に読み込んで計算する
  refreshMaintenanceDue: (userId: string) => Promise<void>;
}

let refreshing: Promise<void> | null = null;

export const useCarStore = create<CarStore>((set) => ({
  activeCar: null,
  maintenanceDue: [],
  setMaintenanceDue: (items) => set({ maintenanceDue: items }),

  refreshMaintenanceDue: (userId) => {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const [cars, tags] = await Promise.all([getUserCars(userId), getUserTags(userId)]);
        if (cars.length === 0) { set({ maintenanceDue: [] }); return; }
        const logsByCar: Record<string, MaintenanceLog[]> = {};
        await Promise.all(cars.map(async c => {
          logsByCar[c.id] = await getMaintenanceLogs(c.id).catch(() => []);
        }));
        // 期限のある整備が無ければルートの読み込みは不要
        const hasDue = Object.values(logsByCar).some(ls => ls.some(l => l.nextDueKm || l.nextDueMonths));
        if (!hasDue) { set({ maintenanceDue: [] }); return; }
        let routes = (await loadCachedRoutes(userId))?.routes;
        if (!routes) {
          routes = await getUserRoutesMetadata(userId);
          saveRoutesCache(userId, routes, Date.now()).catch(() => {});
        }
        set({ maintenanceDue: maintenanceDueItems(cars, logsByCar, routes, tags) });
      } catch {
        // オフライン等: 前回の結果を残す
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  },

  setActiveCar: (car) => {
    set({ activeCar: car });
    if (car) {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(car));
    } else {
      AsyncStorage.removeItem(STORAGE_KEY);
    }
  },

  loadActiveCar: async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) set({ activeCar: JSON.parse(raw) as Car });
    } catch {
      // 読み込み失敗時は無視
    }
  },
}));
