import { Ionicons } from '@expo/vector-icons';
import { MetricStrip } from '../../src/components/drive/MetricStrip';
import { useScreenStyles, type ScreenColors } from '../../src/components/drive/screenTheme';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useUiStore } from '../../src/store/uiStore';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert,
  TextInput, Modal, Switch,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useAuthStore } from '../../src/store/authStore';
import { useCarStore } from '../../src/store/carStore';
import {
  getUserCars, getUserCarsFromServer, createCar, updateCar, deleteCar, createCarTag,
  getFuelLogs, addFuelLog, deleteFuelLog,
  getMaintenanceLogs, addMaintenanceLog, deleteMaintenanceLog, updateMaintenanceLog,
  uploadCarPhoto, getRouteStatsByTag, RouteStats, getUserTags, TagDef,
} from '../../src/firebase/cars';
import { getUserRoutesMetadata, getUserRoutesMetadataSince, RouteMetadata } from '../../src/firebase/routes';
import { loadCachedRoutes, saveRoutesCache, mergeRoutes } from '../../src/utils/routeCache';
import { Car, FuelLog, MaintenanceLog, MaintenanceType, MAINTENANCE_LABELS } from '../../src/types';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import HelpModal from '../../src/components/HelpModal';
import { carTagIdSet, enrichFuelLogs, latestMaintLogIds, maintDueStatus, maintenanceDueItems, kmSinceMaint } from '../../src/utils/carMetrics';

interface PeriodStats { km: number; calories: number; steps?: number; }
interface ActivityStats {
  today: PeriodStats; month: PeriodStats; year: PeriodStats; total: PeriodStats;
}

function calcActivityStats(routes: RouteMetadata[], mode: 'walk' | 'bicycle', kcalPerKm: number): ActivityStats {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const yearStart  = new Date(now.getFullYear(), 0, 1).getTime();
  const filtered = routes.filter(r => r.mode === mode);
  const make = (arr: RouteMetadata[]): PeriodStats => {
    const km = arr.reduce((s, r) => s + r.totalDistance, 0);
    return {
      km,
      calories: Math.round(km * kcalPerKm),
      steps: mode === 'walk' ? Math.round(km * 1300) : undefined,
    };
  };
  return {
    today: make(filtered.filter(r => r.startTime >= todayStart)),
    month: make(filtered.filter(r => r.startTime >= monthStart)),
    year:  make(filtered.filter(r => r.startTime >= yearStart)),
    total: make(filtered),
  };
}

interface ReportPeriod { km: number; routes: number; fuelCost: number; liters: number; }

function calcReport(routes: RouteMetadata[], fuel: FuelLog[], from: number, to: number): ReportPeriod {
  const rs = routes.filter(r => (r.mode ?? 'car') === 'car' && r.startTime >= from && r.startTime < to);
  const fs = fuel.filter(f => f.timestamp >= from && f.timestamp < to);
  return {
    km: rs.reduce((s, r) => s + r.totalDistance, 0),
    routes: rs.length,
    fuelCost: fs.reduce((s, f) => s + (f.totalCost ?? (f.pricePerLiter ? f.pricePerLiter * f.liters : 0)), 0),
    liters: fs.reduce((s, f) => s + f.liters, 0),
  };
}

const CARS_HELP = [
  { q: '愛車の追加方法は？', a: '「＋ 愛車を追加」ボタンから車名・メーカー・タグカラーなどを入力して登録できます。' },
  { q: 'アクティブ車とは？', a: '現在記録中のルートに紐づく車です。タップで切り替えられます。' },
  { q: 'タグとは？', a: 'ルートと車を紐づけるカラータグです。記録時に自動的に選択中の車タグが付きます。' },
  { q: '燃費はどう記録する？', a: '車のカードを開き「燃料」タブから給油記録を追加できます。' },
  { q: 'メンテナンス管理は？', a: '「整備」タブからオイル交換・タイヤ交換などの記録と次回予定が管理できます。' },
];

const TAG_COLORS = ['#ef4444','#f97316','#f59e0b','#22c55e','#2563eb','#8b5cf6','#ec4899','#06b6d4'];

type DetailTab = 'stats' | 'fuel' | 'maintenance';

function elapsedSince(ts: number): string {
  const days = Math.floor((Date.now() - ts) / 86400000);
  if (days < 30) return `${days}日`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}ヶ月`;
  return `${Math.floor(months / 12)}年${months % 12}ヶ月`;
}

function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (msg: string) => {
    if (timer.current) clearTimeout(timer.current);
    setToast(msg);
    timer.current = setTimeout(() => setToast(null), 2500);
  };
  useEffect(() => {
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);
  return { toast, show };
}

export default function CarsScreen() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const { user } = useAuthStore();
  const { activeCar, setActiveCar, setMaintenanceDue } = useCarStore();
  const { toast, show: showToast } = useToast();
  const [cars, setCars] = useState<Car[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('stats');
  const [fuelLogs, setFuelLogs] = useState<Record<string, FuelLog[]>>({});
  const [maintLogs, setMaintLogs] = useState<Record<string, MaintenanceLog[]>>({});
  const [routeStats, setRouteStats] = useState<Record<string, RouteStats>>({});
  const [statsLoading, setStatsLoading] = useState<Record<string, boolean>>({});

  // アクティビティ統計
  const [allRoutes, setAllRoutes] = useState<RouteMetadata[]>([]);
  const walkStats    = calcActivityStats(allRoutes, 'walk',    60);
  const bicycleStats = calcActivityStats(allRoutes, 'bicycle', 40);
  const [walkExpanded,    setWalkExpanded]    = useState(false);
  const [bicycleExpanded, setBicycleExpanded] = useState(false);
  const [showSummary,     setShowSummary]     = useState(false);

  // マンスリーレポート用に全車の給油ログを読み込む（未取得の車だけ）。
  // 表示は fuelLogs マップから導出するので、追加/削除も即反映される。
  useEffect(() => {
    if (cars.length === 0) return;
    let mounted = true;
    cars.forEach(c => {
      if (fuelLogs[c.id!]) return;
      getFuelLogs(c.id!).then(logs => {
        if (mounted) setFuelLogs(prev => prev[c.id!] ? prev : { ...prev, [c.id!]: logs });
      }).catch(() => {});
    });
    return () => { mounted = false; };
  }, [cars.map(c => c.id).join(',')]);
  const allFuelLogs = Object.values(fuelLogs).flat();

  const now = new Date();
  const todayStart     = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const monthStart     = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const yearStart      = new Date(now.getFullYear(), 0, 1).getTime();

  // 車の累計統計（mode未設定は車とみなす）
  const carRoutes = allRoutes.filter(r => (r.mode ?? 'car') === 'car');
  const carSum = (from: number) => {
    const rs = carRoutes.filter(r => r.startTime >= from);
    return { km: rs.reduce((s, r) => s + r.totalDistance, 0), routes: rs.length };
  };
  const carStats = {
    today: carSum(todayStart),
    month: carSum(monthStart),
    year:  carSum(yearStart),
    total: { km: carRoutes.reduce((s, r) => s + r.totalDistance, 0), routes: carRoutes.length },
  };
  const thisMonth = calcReport(allRoutes, allFuelLogs, monthStart, Date.now());
  const thisYear  = calcReport(allRoutes, allFuelLogs, yearStart, Date.now());
  // 月ごと（直近6ヶ月）
  const monthlyReports = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const start = d.getTime();
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1).getTime();
    return { label: `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`, ...calcReport(allRoutes, allFuelLogs, start, end) };
  });

  // Add car modal
  const [showAddCar, setShowAddCar] = useState(false);
  const [form, setForm] = useState({ nickname: '', make: '', model: '', year: '', color: '', tagColor: TAG_COLORS[4], vehicleType: 'car' as 'car' | 'bicycle' });
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Add fuel modal
  const [showAddFuel, setShowAddFuel] = useState<string | null>(null);
  const [fuelForm, setFuelForm] = useState({ liters: '', pricePerLiter: '', totalCost: '', isFull: true, notes: '' });
  const [savingFuel, setSavingFuel] = useState(false);

  // Add/edit maintenance modal
  const [showAddMaint, setShowAddMaint] = useState<string | null>(null);
  const [editMaintLog, setEditMaintLog] = useState<{ carId: string; log: MaintenanceLog } | null>(null);
  const [maintForm, setMaintForm] = useState<{
    type: MaintenanceType; customLabel: string; itemType: string; odometerKm: string;
    cost: string; notes: string; nextDueMonths: string; nextDueKm: string; timestamp: number;
  }>({ type: 'oil', customLabel: '', itemType: '', odometerKm: '', cost: '', notes: '', nextDueMonths: '', nextDueKm: '', timestamp: Date.now() });
  const [savingMaint, setSavingMaint] = useState(false);

  // Odometer inline edit
  const [editOdometerCarId, setEditOdometerCarId] = useState<string | null>(null);
  const [editOdometerValue, setEditOdometerValue] = useState('');

  // Tag picker
  const [userTags, setUserTags] = useState<TagDef[]>([]);
  const [tagPickerCarId, setTagPickerCarId] = useState<string | null>(null);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'cars';

  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    getUserCars(user.uid)
      .then(c => { if (isMounted) { setCars(c); setLoading(false); } })
      .catch(() => { if (isMounted) { setLoading(false); Alert.alert('エラー', 'データの読み込みに失敗しました'); } });
    getUserTags(user.uid).then(t => { if (isMounted) setUserTags(t); }).catch(() => {});
    // allRoutes: キャッシュ即表示 → 差分フェッチ
    (async () => {
      const cached = await loadCachedRoutes(user.uid);
      if (!isMounted) return;
      if (cached) {
        setAllRoutes(cached.routes);
        // 差分フェッチ
        try {
          const newRoutes = await getUserRoutesMetadataSince(user.uid, cached.lastFetchTime);
          if (!isMounted) return;
          if (newRoutes.length > 0) {
            const merged = mergeRoutes(cached.routes, newRoutes);
            setAllRoutes(merged);
            await saveRoutesCache(user.uid, merged, Date.now());
          }
        } catch { /* ignore */ }
      } else {
        try {
          const r = await getUserRoutesMetadata(user.uid);
          if (!isMounted) return;
          setAllRoutes(r);
          await saveRoutesCache(user.uid, r, Date.now());
        } catch { /* ignore */ }
      }
    })();
    return () => { isMounted = false; };
  }, [user?.uid]);


  // タブフォーカス時にサーバーから強制再フェッチ（30秒クールダウン）: 車 + ルート
  const lastFocusFetchRef = useRef(0);
  useFocusEffect(useCallback(() => {
    if (!user) return;
    const t = Date.now();
    if (t - lastFocusFetchRef.current < 30000) return;
    lastFocusFetchRef.current = t;
    getUserCarsFromServer(user.uid).then(c => setCars(c)).catch(() => {});
    // ルートも最新化（記録直後やインポート・編集を反映）
    getUserRoutesMetadata(user.uid).then(r => {
      setAllRoutes(r);
      saveRoutesCache(user.uid, r, Date.now()).catch(() => {});
    }).catch(() => {});
  }, [user?.uid]));

  // 全車の整備ログを読み込む（バッジ警告は展開前でも正しく出す必要があるため）
  useEffect(() => {
    cars.forEach(c => {
      if (maintLogs[c.id!]) return;
      getMaintenanceLogs(c.id!).then(logs => {
        setMaintLogs(prev => prev[c.id!] ? prev : { ...prev, [c.id!]: logs });
      }).catch(() => {});
    });
  }, [cars.map(c => c.id).join(',')]);

  // 整備の時期をグローバルストアに同期（タブのバッジ・記録画面のバナー用）。
  // 同じ整備の最新記録だけで判定する（交換済みの古い記録で警告し続けないように）
  useEffect(() => {
    if (cars.some(c => !maintLogs[c.id!])) return; // 全車の整備記録が揃ってから（途中で消えないように）
    setMaintenanceDue(maintenanceDueItems(cars, maintLogs, allRoutes, userTags));
  }, [cars, maintLogs, allRoutes, userTags, setMaintenanceDue]);

  const loadFuel = async (carId: string, force = false) => {
    if (fuelLogs[carId] && !force) return;
    const logs = await getFuelLogs(carId);
    setFuelLogs(prev => ({ ...prev, [carId]: logs }));
  };

  const loadMaint = async (carId: string, force = false) => {
    if (maintLogs[carId] && !force) return;
    const logs = await getMaintenanceLogs(carId);
    setMaintLogs(prev => ({ ...prev, [carId]: logs }));
  };

  const loadStats = async (car: Car, force = false) => {
    if (!user || !car.tagId) return;
    if (routeStats[car.id!] && !force) return;
    setStatsLoading(prev => ({ ...prev, [car.id!]: true }));
    try {
      const stats = await getRouteStatsByTag(user.uid, car.tagId);
      // odometerSetAt 以降のルートのみ加算距離として別取得
      const afterStats = car.odometerSetAt != null
        ? await getRouteStatsByTag(user.uid, car.tagId, car.odometerSetAt)
        : null;
      setRouteStats(prev => ({ ...prev, [car.id!]: { ...stats, distanceAfter: afterStats?.totalDistance } as RouteStats & { distanceAfter?: number } }));
    } catch {
      showToast('統計の取得に失敗しました');
    } finally {
      setStatsLoading(prev => ({ ...prev, [car.id!]: false }));
    }
  };

  const handleExpand = (car: Car) => {
    if (expandedId === car.id) { setExpandedId(null); return; }
    setExpandedId(car.id!);
    setDetailTab('stats');
    loadFuel(car.id!);
    loadMaint(car.id!);
    loadStats(car);
  };

  const handlePickPhoto = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') { Alert.alert('エラー', 'カメラロールへのアクセス許可が必要です'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.7, allowsEditing: true, aspect: [1, 1] });
    if (!result.canceled && result.assets[0]) setPhotoUri(result.assets[0].uri);
  };

  const handleUpdateCarPhoto = async (car: Car) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') { Alert.alert('エラー', 'カメラロールへのアクセス許可が必要です'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.7, allowsEditing: true, aspect: [1, 1] });
    if (!result.canceled && result.assets[0] && car.id) {
      try {
        const { url } = await uploadCarPhoto(user!.uid, car.id, result.assets[0].uri);
        await updateCar(car.id, { photoUrl: url });
        setCars(prev => prev.map(c => c.id === car.id ? { ...c, photoUrl: url } : c));
        showToast('写真を更新しました');
      } catch {
        showToast('写真の更新に失敗しました');
      }
    }
  };

  const handleSaveCar = async () => {
    if (!user || !form.nickname.trim()) return;
    setSaving(true);
    try {
      const tagId = await createCarTag(user.uid, form.nickname.trim(), form.tagColor);
      const carData: Parameters<typeof createCar>[0] = {
        userId: user.uid,
        nickname: form.nickname.trim(),
        vehicleType: form.vehicleType,
        tagId,
        createdAt: Date.now(),
      };
      if (form.make.trim()) carData.make = form.make.trim();
      if (form.model.trim()) carData.model = form.model.trim();
      if (form.year) carData.year = parseInt(form.year);
      if (form.color.trim()) carData.color = form.color.trim();
      const car = await createCar(carData);
      if (photoUri && car.id) {
        try {
          const { url } = await uploadCarPhoto(user.uid, car.id, photoUri);
          await updateCar(car.id, { photoUrl: url });
          car.photoUrl = url;
        } catch {
          Alert.alert('警告', 'カーを作成しましたが、写真のアップロードに失敗しました');
        }
      }
      setCars(prev => [...prev, car]);
      setShowAddCar(false);
      setForm({ nickname: '', make: '', model: '', year: '', color: '', tagColor: TAG_COLORS[4], vehicleType: 'car' });
      setPhotoUri(null);
      showToast('愛車を追加しました');
    } finally { setSaving(false); }
  };

  const handleDeleteCar = (car: Car) => {
    Alert.alert('削除確認', `「${car.nickname}」を削除しますか？`, [
      { text: 'キャンセル', style: 'cancel' },
      {
        text: '削除', style: 'destructive',
        onPress: async () => {
          await deleteCar(car.id!);
          if (activeCar?.id === car.id) setActiveCar(null);
          setCars(prev => prev.filter(c => c.id !== car.id));
          if (expandedId === car.id) setExpandedId(null);
          showToast('削除しました');
        },
      },
    ]);
  };

  const handleSaveFuel = async (carId: string) => {
    if (!fuelForm.liters || savingFuel) return;
    setSavingFuel(true);
    try {
      const logData: Parameters<typeof addFuelLog>[1] = {
        timestamp: Date.now(),
        liters: parseFloat(fuelForm.liters),
        isFull: fuelForm.isFull,
      };
      if (fuelForm.pricePerLiter) logData.pricePerLiter = parseFloat(fuelForm.pricePerLiter);
      if (fuelForm.totalCost) logData.totalCost = parseFloat(fuelForm.totalCost);
      if (fuelForm.notes.trim()) logData.notes = fuelForm.notes.trim();
      const log = await addFuelLog(carId, logData);
      setFuelLogs(prev => ({ ...prev, [carId]: [log, ...(prev[carId] || [])] }));
      setShowAddFuel(null);
      setFuelForm({ liters: '', pricePerLiter: '', totalCost: '', isFull: true, notes: '' });
      showToast('給油記録を保存しました');
    } catch {
      showToast('保存に失敗しました');
    } finally { setSavingFuel(false); }
  };

  const handleDeleteFuel = (carId: string, log: FuelLog) => {
    Alert.alert('削除', 'この給油記録を削除しますか？', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '削除', style: 'destructive', onPress: async () => {
        await deleteFuelLog(carId, log.id!);
        setFuelLogs(prev => ({ ...prev, [carId]: (prev[carId] || []).filter(l => l.id !== log.id) }));
        showToast('削除しました');
      }},
    ]);
  };

  const MAINT_FORM_EMPTY = { type: 'oil' as MaintenanceType, customLabel: '', itemType: '', odometerKm: '', cost: '', notes: '', nextDueMonths: '', nextDueKm: '', timestamp: Date.now() };
  const closeMaintModal = () => { setShowAddMaint(null); setEditMaintLog(null); setMaintForm(MAINT_FORM_EMPTY); };

  const handleOpenEditMaint = (carId: string, log: MaintenanceLog) => {
    setEditMaintLog({ carId, log });
    setMaintForm({
      type: log.type,
      customLabel: log.customLabel || '',
      itemType: log.itemType || '',
      odometerKm: log.odometerKm?.toString() || '',
      cost: log.cost?.toString() || '',
      notes: log.notes || '',
      nextDueMonths: log.nextDueMonths?.toString() || '',
      nextDueKm: log.nextDueKm?.toString() || '',
      timestamp: log.timestamp,
    });
    setShowAddMaint(carId);
  };

  const openDatePicker = () => {
    DateTimePickerAndroid.open({
      value: new Date(maintForm.timestamp),
      mode: 'date',
      onChange: (_, date) => {
        if (!date) return;
        // 時刻部分は元の値を維持しつつ日付だけ変更
        const orig = new Date(maintForm.timestamp);
        date.setHours(orig.getHours(), orig.getMinutes(), orig.getSeconds());
        setMaintForm(f => ({ ...f, timestamp: date.getTime() }));
      },
    });
  };

  const handleSaveMaint = async (carId: string) => {
    if (savingMaint) return;
    setSavingMaint(true);
    try {
      const patch: Omit<MaintenanceLog, 'id' | 'carId'> = {
        type: maintForm.type,
        timestamp: maintForm.timestamp,
      };
      if (maintForm.type === 'other' && maintForm.customLabel.trim()) patch.customLabel = maintForm.customLabel.trim();
      if ((maintForm.type === 'oil' || maintForm.type === 'tire') && maintForm.itemType.trim()) patch.itemType = maintForm.itemType.trim();
      if (maintForm.odometerKm) patch.odometerKm = parseFloat(maintForm.odometerKm);
      if (maintForm.cost) patch.cost = parseFloat(maintForm.cost);
      if (maintForm.notes.trim()) patch.notes = maintForm.notes.trim();
      if (maintForm.nextDueMonths) patch.nextDueMonths = parseInt(maintForm.nextDueMonths);
      if (maintForm.nextDueKm) patch.nextDueKm = parseFloat(maintForm.nextDueKm);

      if (editMaintLog) {
        await updateMaintenanceLog(carId, editMaintLog.log.id!, patch);
        setMaintLogs(prev => ({
          ...prev,
          [carId]: (prev[carId] || []).map(l => l.id === editMaintLog.log.id ? { ...l, ...patch } : l),
        }));
        showToast('更新しました');
      } else {
        const log = await addMaintenanceLog(carId, patch);
        setMaintLogs(prev => ({ ...prev, [carId]: [log, ...(prev[carId] || [])] }));
        showToast('整備記録を保存しました');
      }
      closeMaintModal();
    } catch {
      showToast('保存に失敗しました');
    } finally { setSavingMaint(false); }
  };

  const handleDeleteMaint = (carId: string, log: MaintenanceLog) => {
    Alert.alert('削除', 'この整備記録を削除しますか？', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '削除', style: 'destructive', onPress: async () => {
        await deleteMaintenanceLog(carId, log.id!);
        setMaintLogs(prev => ({ ...prev, [carId]: (prev[carId] || []).filter(l => l.id !== log.id) }));
        showToast('削除しました');
      }},
    ]);
  };

  const savingOdometerRef = useRef(false);
  const handleSaveCarOdometer = async (car: Car) => {
    if (savingOdometerRef.current) return; // onBlur と onSubmitEditing の二重発火を防ぐ
    savingOdometerRef.current = true;
    const val = parseFloat(editOdometerValue);
    setEditOdometerCarId(null);
    if (isNaN(val) || val < 0) { savingOdometerRef.current = false; return; }
    const setAt = Date.now();
    await updateCar(car.id!, { odometerKm: val, odometerSetAt: setAt });
    const updatedCar = { ...car, odometerKm: val, odometerSetAt: setAt };
    setCars(prev => prev.map(c => c.id === car.id ? updatedCar : c));
    await loadStats(updatedCar, true); // odometerSetAt変更後に distanceAfter を再計算
    showToast('走行距離を保存しました');
    savingOdometerRef.current = false;
  };

  const handleChangeCarTag = async (car: Car, newTagId: string) => {
    await updateCar(car.id!, { tagId: newTagId });
    setCars(prev => prev.map(c => c.id === car.id ? { ...c, tagId: newTagId } : c));
    setTagPickerCarId(null);
    // 統計を再読み込み
    setRouteStats(prev => { const n = { ...prev }; delete n[car.id!]; return n; });
    showToast('タグを変更しました');
  };

  return (
    <View style={styles.container}>
      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="移動手段の使い方" items={CARS_HELP} />
      <ScrollView style={styles.list}>
        <TouchableOpacity style={styles.summaryStrip} activeOpacity={0.8}
          accessibilityState={{ expanded: showSummary }} onPress={() => setShowSummary(o => !o)}>
          <MetricStrip theme={colors} items={[
            ['今月', carStats.month.km.toFixed(0), 'km'],
            ['今年', carStats.year.km.toFixed(0), 'km'],
            ['累計', carStats.total.km.toFixed(0), 'km'],
          ]} />
          <View style={styles.summaryFooter}>
            <Text style={styles.summaryText}>今月の燃料費　¥{Math.round(thisMonth.fuelCost).toLocaleString()}</Text>
            <Ionicons name={showSummary ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
          </View>
        </TouchableOpacity>

        {/* プルダウン詳細 */}
        {showSummary && (
          <View style={styles.summaryDropdown}>
            <Text style={styles.summarySection}>🚗 車の走行距離</Text>
            {([
              { label: '今日', p: carStats.today },
              { label: '今月', p: carStats.month },
              { label: '今年', p: carStats.year },
              { label: '累計', p: carStats.total },
            ] as const).map(({ label, p }) => (
              <View key={label} style={styles.actDetailRow}>
                <Text style={styles.actDetailPeriod}>{label}</Text>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.km.toFixed(1)}</Text><Text style={styles.actDetailLbl}>km</Text></View>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.routes}</Text><Text style={styles.actDetailLbl}>回</Text></View>
              </View>
            ))}
            <Text style={styles.summarySection}>月ごとの走行・燃料</Text>
            {monthlyReports.map(p => (
              <View key={p.label} style={styles.actDetailRow}>
                <Text style={[styles.actDetailPeriod, { minWidth: 56 }]}>{p.label}</Text>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.km.toFixed(0)}</Text><Text style={styles.actDetailLbl}>km</Text></View>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.routes}</Text><Text style={styles.actDetailLbl}>回</Text></View>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.fuelCost > 0 ? `¥${Math.round(p.fuelCost).toLocaleString()}` : '—'}</Text><Text style={styles.actDetailLbl}>燃料</Text></View>
                <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.liters > 0 ? p.liters.toFixed(1) : '—'}</Text><Text style={styles.actDetailLbl}>L</Text></View>
              </View>
            ))}
            <View style={[styles.actDetailRow, { borderTopWidth: 1, borderTopColor: colors.edge, marginTop: 4, paddingTop: 8 }]}>
              <Text style={[styles.actDetailPeriod, { minWidth: 56, fontWeight: '700' }]}>{now.getFullYear()}年累計</Text>
              <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{thisYear.km.toFixed(0)}</Text><Text style={styles.actDetailLbl}>km</Text></View>
              <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{thisYear.routes}</Text><Text style={styles.actDetailLbl}>回</Text></View>
              <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{thisYear.fuelCost > 0 ? `¥${Math.round(thisYear.fuelCost).toLocaleString()}` : '—'}</Text><Text style={styles.actDetailLbl}>燃料</Text></View>
              <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{thisYear.liters > 0 ? thisYear.liters.toFixed(1) : '—'}</Text><Text style={styles.actDetailLbl}>L</Text></View>
            </View>
          </View>
        )}

        {/* 歩行統計カード */}
        <TouchableOpacity
          style={[styles.actCard, { borderLeftColor: colors.success }]}
          onPress={() => setWalkExpanded(e => !e)}
          activeOpacity={0.85}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: walkExpanded ? 12 : 0 }}>
            <Text style={styles.actCardTitle}>🚶 歩行</Text>
            <Text style={{ marginLeft: 'auto', color: colors.sub, fontSize: 12 }}>{walkExpanded ? '▲' : '▼ 詳細'}</Text>
          </View>
          {!walkExpanded ? (
            <View style={styles.actGrid}>
              <View style={styles.actCell}><Text style={styles.actVal}>{walkStats.today.km.toFixed(2)}</Text><Text style={styles.actLbl}>今日 km</Text></View>
              <View style={styles.actCell}><Text style={styles.actVal}>{walkStats.month.km.toFixed(1)}</Text><Text style={styles.actLbl}>今月 km</Text></View>
              <View style={styles.actCell}><Text style={styles.actVal}>{walkStats.year.km.toFixed(1)}</Text><Text style={styles.actLbl}>今年 km</Text></View>
              <View style={styles.actCell}><Text style={styles.actVal}>{walkStats.total.km.toFixed(1)}</Text><Text style={styles.actLbl}>累計 km</Text></View>
              <View style={styles.actCell}><Text style={styles.actVal}>{walkStats.total.calories.toLocaleString()}</Text><Text style={styles.actLbl}>累計 kcal</Text></View>
              <View style={styles.actCell}><Text style={styles.actVal}>{(walkStats.total.steps ?? 0).toLocaleString()}</Text><Text style={styles.actLbl}>累計 歩</Text></View>
            </View>
          ) : (
            <View>
              {([
                { label: '今日', p: walkStats.today },
                { label: '今月', p: walkStats.month },
                { label: '今年', p: walkStats.year },
                { label: '累計', p: walkStats.total },
              ] as const).map(({ label, p }) => (
                <View key={label} style={styles.actDetailRow}>
                  <Text style={styles.actDetailPeriod}>{label}</Text>
                  <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.km.toFixed(2)}</Text><Text style={styles.actDetailLbl}>km</Text></View>
                  <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.calories.toLocaleString()}</Text><Text style={styles.actDetailLbl}>kcal</Text></View>
                  <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{(p.steps ?? 0).toLocaleString()}</Text><Text style={styles.actDetailLbl}>歩</Text></View>
                </View>
              ))}
            </View>
          )}
        </TouchableOpacity>

        {/* 自転車統計カード */}
        {(cars.some(c => c.vehicleType === 'bicycle') || bicycleStats.total.km > 0) && (
          <TouchableOpacity
            style={[styles.actCard, { borderLeftColor: colors.warning }]}
            onPress={() => setBicycleExpanded(e => !e)}
            activeOpacity={0.85}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: bicycleExpanded ? 12 : 0 }}>
              <Text style={styles.actCardTitle}>🚲 自転車</Text>
              <Text style={{ marginLeft: 'auto', color: colors.sub, fontSize: 12 }}>{bicycleExpanded ? '▲' : '▼ 詳細'}</Text>
            </View>
            {!bicycleExpanded ? (
              <View style={styles.actGrid}>
                <View style={styles.actCell}><Text style={styles.actVal}>{bicycleStats.today.km.toFixed(2)}</Text><Text style={styles.actLbl}>今日 km</Text></View>
                <View style={styles.actCell}><Text style={styles.actVal}>{bicycleStats.month.km.toFixed(1)}</Text><Text style={styles.actLbl}>今月 km</Text></View>
                <View style={styles.actCell}><Text style={styles.actVal}>{bicycleStats.year.km.toFixed(1)}</Text><Text style={styles.actLbl}>今年 km</Text></View>
                <View style={styles.actCell}><Text style={styles.actVal}>{bicycleStats.total.km.toFixed(1)}</Text><Text style={styles.actLbl}>累計 km</Text></View>
                <View style={styles.actCell}><Text style={styles.actVal}>{bicycleStats.total.calories.toLocaleString()}</Text><Text style={styles.actLbl}>累計 kcal</Text></View>
              </View>
            ) : (
              <View>
                {([
                  { label: '今日', p: bicycleStats.today },
                  { label: '今月', p: bicycleStats.month },
                  { label: '今年', p: bicycleStats.year },
                  { label: '累計', p: bicycleStats.total },
                ] as const).map(({ label, p }) => (
                  <View key={label} style={styles.actDetailRow}>
                    <Text style={styles.actDetailPeriod}>{label}</Text>
                    <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.km.toFixed(2)}</Text><Text style={styles.actDetailLbl}>km</Text></View>
                    <View style={styles.actDetailCell}><Text style={styles.actDetailVal}>{p.calories.toLocaleString()}</Text><Text style={styles.actDetailLbl}>kcal</Text></View>
                  </View>
                ))}
              </View>
            )}
          </TouchableOpacity>
        )}

        {loading && <Text style={styles.empty}>読み込み中...</Text>}
        {!loading && cars.length === 0 && (
          <Text style={styles.empty}>愛車が登録されていません{'\n'}下の「追加」から登録してください</Text>
        )}

        {cars.map(car => {
          const isExpanded = expandedId === car.id;
          const isActive = activeCar?.id === car.id;
          const fLogs = fuelLogs[car.id!] || [];
          const mLogs = maintLogs[car.id!] || [];
          const stats = routeStats[car.id!] as (RouteStats & { distanceAfter?: number }) | undefined;
          const distanceAfter = stats?.distanceAfter ?? 0;
          const kmDriven = car.odometerKm != null
            ? car.odometerKm + distanceAfter
            : (stats?.totalDistance ?? 0);

          // 満タン法で給油ごとの燃費を算出し、その平均を表示
          const tagIdSet = carTagIdSet(userTags, car.tagId);
          const enrichedFuel = enrichFuelLogs(fLogs, allRoutes, tagIdSet);
          const effIntervals = enrichedFuel.filter(l => l.efficiency != null);
          // 距離加重平均: Σ距離 / Σ給油量（単純平均より正確）
          const sumDist = effIntervals.reduce((s, l) => s + (l.distanceSince ?? 0), 0);
          const sumLit = effIntervals.reduce((s, l) => s + (l.litersSince ?? 0), 0);
          const avgEff = sumLit > 0 ? sumDist / sumLit : null;

          // 警告チェック: 期限30日前 or 残り300kmから。同じ整備の最新記録だけを見る
          const latestMaint = latestMaintLogIds(mLogs);
          const maintDue = (log: MaintenanceLog) => latestMaint.has(log.id!)
            ? maintDueStatus(log, kmSinceMaint(log, kmDriven, car, allRoutes, userTags))
            : null;
          const hasWarning = mLogs.some(log => maintDue(log) != null);

          return (
            <View key={car.id} style={[styles.carCard, isActive && styles.carCardActive]}>
              {/* カードヘッダー */}
              <TouchableOpacity style={styles.carHeader} onPress={() => handleExpand(car)}>
                <TouchableOpacity style={styles.carIcon} onPress={() => handleUpdateCarPhoto(car)}>
                  {car.photoUrl
                    ? <Image source={{ uri: car.photoUrl }} style={{ width: 52, height: 52, borderRadius: 26 }} cachePolicy="memory-disk" />
                    : <Text style={{ fontSize: 28 }}>{car.vehicleType === 'bicycle' ? '🚲' : '🚗'}</Text>}
                  <View style={styles.carIconEditBadge}><Text style={{ color: colors.onAccent, fontSize: 8 }}>📷</Text></View>
                </TouchableOpacity>
                <View style={styles.carInfo}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={styles.carName}>{car.nickname}</Text>
                    {isActive && <View style={styles.activeBadge}><Text style={styles.activeBadgeText}>記録中</Text></View>}
                    {hasWarning && <Text style={{ fontSize: 16 }}>⚠️</Text>}
                  </View>
                  <Text style={styles.carDetail}>
                    {[car.make, car.model, car.year && `${car.year}年`, car.color].filter(Boolean).join(' / ') || '車両情報未設定'}
                  </Text>
                </View>
                <View style={{ gap: 6 }}>
                  <TouchableOpacity
                    style={[styles.selectBtn, isActive && styles.selectBtnActive]}
                    onPress={() => setActiveCar(isActive ? null : car)}
                  >
                    <Text style={[styles.selectBtnText, isActive && styles.selectBtnTextActive]}>
                      {isActive ? '✓ 使用中' : '選択'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleDeleteCar(car)}>
                    <Text style={styles.deleteText}>削除</Text>
                  </TouchableOpacity>
                </View>
              </TouchableOpacity>

              {/* フルワイド写真（展開時） */}
              {isExpanded && car.photoUrl && (
                <Image
                  source={{ uri: car.photoUrl }}
                  style={{ width: '100%', height: 180 }}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
              )}

              {/* 展開パネル */}
              {isExpanded && (
                <View style={styles.detailPanel}>
                  {/* タブ */}
                  <View style={styles.tabs}>
                    {(car.vehicleType === 'bicycle'
                      ? ['stats', 'maintenance'] as DetailTab[]
                      : ['stats', 'fuel', 'maintenance'] as DetailTab[]
                    ).map(tab => (
                      <TouchableOpacity
                        key={tab}
                        style={[styles.tab, detailTab === tab && styles.tabActive]}
                        onPress={() => {
                          setDetailTab(tab);
                          if (tab === 'fuel') loadFuel(car.id!);
                          if (tab === 'maintenance') loadMaint(car.id!);
                          if (tab === 'stats') loadStats(car);
                        }}
                      >
                        <Text style={[styles.tabText, detailTab === tab && styles.tabTextActive]}>
                          {tab === 'stats' ? '📊 統計' : tab === 'fuel' ? '⛽ 燃費' : '🔧 整備'}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {/* 統計タブ */}
                  {detailTab === 'stats' && (
                    <View style={styles.tabContent}>
                      {/* 統計タグ表示・変更 */}
                      {(() => {
                        const carTag = userTags.find(t => t.id === car.tagId);
                        return (
                          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                            <Text style={{ fontSize: 11, color: colors.sub }}>統計タグ:</Text>
                            {carTag
                              ? <View style={{ backgroundColor: carTag.color, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 }}><Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{carTag.name}</Text></View>
                              : <Text style={{ fontSize: 11, color: colors.danger }}>未設定 / 削除済み</Text>
                            }
                            <TouchableOpacity
                              onPress={() => setTagPickerCarId(tagPickerCarId === car.id ? null : car.id!)}
                              style={{ borderWidth: 1, borderColor: colors.edge, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 }}
                            >
                              <Text style={{ fontSize: 11, color: colors.accent }}>変更</Text>
                            </TouchableOpacity>
                            {stats && stats.count === 0 && car.tagId && (
                              <Text style={{ fontSize: 11, color: colors.warning }}>⚠ ルートが見つかりません</Text>
                            )}
                          </View>
                        );
                      })()}
                      {/* タグピッカー */}
                      {tagPickerCarId === car.id && (
                        <View style={{ backgroundColor: colors.field, borderRadius: 8, padding: 10, marginBottom: 10, borderWidth: 1, borderColor: colors.edge }}>
                          <Text style={{ fontSize: 11, color: colors.sub, marginBottom: 8 }}>統計に使うタグを選択:</Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {userTags.map(t => (
                              <TouchableOpacity
                                key={t.id}
                                onPress={() => { if (t.id) handleChangeCarTag(car, t.id); }}
                                style={{ backgroundColor: car.tagId === t.id ? t.color : colors.panel, borderWidth: 1, borderColor: t.color, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 }}
                              >
                                <Text style={{ color: car.tagId === t.id ? 'white' : colors.fg, fontSize: 12, fontWeight: car.tagId === t.id ? '700' : '400' }}>{t.name}</Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        </View>
                      )}
                      {/* 総走行距離（編集可能） */}
                      <View style={styles.statsDistCard}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <Text style={styles.statsDistLabel}>総走行距離</Text>
                          {car.odometerKm != null && distanceAfter > 0 && (
                            <View style={styles.manualBadge}><Text style={styles.manualBadgeText}>+{distanceAfter.toFixed(0)}km</Text></View>
                          )}
                        </View>
                        {editOdometerCarId === car.id ? (
                          <TextInput
                            style={styles.odometerInput}
                            value={editOdometerValue}
                            onChangeText={setEditOdometerValue}
                            keyboardType="decimal-pad"
                            autoFocus
                            onBlur={() => handleSaveCarOdometer(car)}
                            onSubmitEditing={() => handleSaveCarOdometer(car)}
                            placeholder="km"
                            placeholderTextColor={colors.sub}
                          />
                        ) : (
                          <TouchableOpacity
                            onPress={() => {
                              setEditOdometerCarId(car.id!);
                              setEditOdometerValue(kmDriven > 0 ? kmDriven.toFixed(1) : '');
                            }}
                          >
                            <Text style={styles.statsDistValue}>
                              {kmDriven > 0 ? `${kmDriven.toFixed(1)} km` : '—'}
                              <Text style={styles.statsDistEdit}>  ✏ 編集</Text>
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>

                      {/* ルート統計グリッド */}
                      {statsLoading[car.id!] ? (
                        <Text style={styles.empty}>読み込み中...</Text>
                      ) : stats ? (
                        <>
                          <View style={styles.statsGrid}>
                            <View style={styles.statCell}>
                              <Text style={styles.statValue}>{stats.count}</Text>
                              <Text style={styles.statLabel}>記録ルート数</Text>
                            </View>
                            <View style={styles.statCell}>
                              <Text style={styles.statValue}>{stats.maxSpeed > 0 ? `${stats.maxSpeed.toFixed(0)}` : '—'}</Text>
                              <Text style={styles.statLabel}>最高速度 km/h</Text>
                            </View>
                            <View style={styles.statCell}>
                              <Text style={styles.statValue}>{stats.avgSpeed > 0 ? `${stats.avgSpeed.toFixed(0)}` : '—'}</Text>
                              <Text style={styles.statLabel}>平均速度 km/h</Text>
                            </View>
                            <View style={styles.statCell}>
                              <Text style={styles.statValue}>{avgEff ? avgEff.toFixed(1) : '—'}</Text>
                              <Text style={styles.statLabel}>
                                平均燃費 km/L{avgEff ? `\n(${effIntervals.length}回分)` : ''}
                              </Text>
                            </View>
                          </View>
                          <TouchableOpacity
                            style={styles.refreshBtn}
                            onPress={() => loadStats(car, true)}
                          >
                            <Text style={styles.refreshBtnText}>🔄 ルートから統計を更新</Text>
                          </TouchableOpacity>
                        </>
                      ) : (
                        <View>
                          {!car.tagId ? (
                            <Text style={styles.empty}>タグが未設定のため統計を取得できません</Text>
                          ) : (
                            <TouchableOpacity
                              style={styles.refreshBtn}
                              onPress={() => loadStats(car, true)}
                            >
                              <Text style={styles.refreshBtnText}>🔄 ルートから統計を取得</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
                    </View>
                  )}

                  {/* 燃費タブ */}
                  {detailTab === 'fuel' && (
                    <View style={styles.tabContent}>
                      <TouchableOpacity style={styles.addLogBtn} onPress={() => setShowAddFuel(car.id!)}>
                        <Text style={styles.addLogBtnText}>+ 給油を記録</Text>
                      </TouchableOpacity>
                      {enrichedFuel.length === 0 && <Text style={styles.empty}>給油記録がありません</Text>}
                      {enrichedFuel.map(log => (
                        <TouchableOpacity key={log.id} style={styles.logItem} onLongPress={() => handleDeleteFuel(car.id!, log)}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.logDate}>{new Date(log.timestamp).toLocaleDateString('ja-JP')}</Text>
                            <Text style={styles.logMain}>
                              {log.liters.toFixed(2)} L{log.totalCost ? `  ¥${log.totalCost.toLocaleString()}` : ''}
                              {log.efficiency != null && <Text style={styles.effText}>  → {log.efficiency.toFixed(1)} km/L</Text>}
                            </Text>
                            {log.pricePerLiter && <Text style={styles.logSub}>{log.pricePerLiter.toFixed(0)}円/L</Text>}
                            {log.distanceSince != null && log.distanceSince > 0 && <Text style={styles.logSub}>前回満タンから {log.distanceSince.toFixed(1)} km</Text>}
                            {!log.isFull && <Text style={styles.notFull}>非満タン（燃費計算対象外）</Text>}
                          </View>
                          <Text style={styles.logDelete}>長押し削除</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}

                  {/* 整備タブ */}
                  {detailTab === 'maintenance' && (
                    <View style={styles.tabContent}>
                      <TouchableOpacity style={styles.addLogBtn} onPress={() => {
                        if (kmDriven > 0) setMaintForm(f => ({ ...f, odometerKm: Math.round(kmDriven).toString() }));
                        setShowAddMaint(car.id!);
                      }}>
                        <Text style={styles.addLogBtnText}>+ 整備を記録</Text>
                      </TouchableOpacity>
                      {mLogs.length === 0 && <Text style={styles.empty}>整備記録がありません</Text>}
                      {mLogs.map(log => {
                        const label = log.type === 'other' ? (log.customLabel || 'その他') : MAINTENANCE_LABELS[log.type];
                        const elapsed = elapsedSince(log.timestamp);
                        const due = maintDue(log);
                        const isWarning = due != null;
                        const dueColor = due ? { color: due.overdue ? colors.danger : colors.warning, fontWeight: '700' as const } : undefined;
                        return (
                          <TouchableOpacity key={log.id} style={[styles.logItem, isWarning ? styles.logItemWarning : undefined]} onPress={() => handleOpenEditMaint(car.id!, log)} onLongPress={() => handleDeleteMaint(car.id!, log)}>
                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={styles.logMain}>{label}</Text>
                                {due && <View style={[styles.warnBadge, !due.overdue && { backgroundColor: '#925300' }]}><Text style={styles.warnBadgeText}>{due.overdue ? '要点検' : 'そろそろ'}</Text></View>}
                              </View>
                              <Text style={styles.logDate}>{new Date(log.timestamp).toLocaleDateString('ja-JP')}</Text>
                              <Text style={styles.logSub}>経過: {elapsed}</Text>
                              {log.odometerKm && <Text style={styles.logSub}>施工時: {log.odometerKm.toLocaleString()} km</Text>}
                              {log.odometerKm && kmDriven > 0 && (() => {
                                const kmSince = kmDriven - log.odometerKm;
                                return kmSince > 0 ? (
                                  <Text style={[styles.logSub, dueColor]}>
                                    前回から: +{Math.round(kmSince).toLocaleString()} km
                                  </Text>
                                ) : null;
                              })()}
                              {log.nextDueMonths && <Text style={styles.logSub}>次回目安: {log.nextDueMonths}ヶ月後</Text>}
                              {log.nextDueKm && <Text style={styles.logSub}>次回目安: +{log.nextDueKm.toLocaleString()}km</Text>}
                              {due && <Text style={[styles.logSub, dueColor]}>→ {due.detail}</Text>}
                            </View>
                            <Text style={styles.logDelete}>長押し削除</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}
                </View>
              )}
            </View>
          );
        })}

        <View style={{ height: 24 }} />
      </ScrollView>

      {/* 追加ボタン */}
      <View style={styles.footer}>
        <TouchableOpacity style={styles.addCarBtn} onPress={() => setShowAddCar(true)}>
          <Text style={styles.addCarBtnText}>+ 愛車を追加</Text>
        </TouchableOpacity>
      </View>

      {/* トースト */}
      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}

      {/* 愛車追加モーダル */}
      <Modal visible={showAddCar} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{form.vehicleType === 'bicycle' ? '🚲' : '🚗'} 愛車を追加</Text>
            {/* 車両タイプ選択 */}
            <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
              {(['car', 'bicycle'] as const).map(vt => (
                <TouchableOpacity
                  key={vt}
                  onPress={() => setForm(f => ({ ...f, vehicleType: vt }))}
                  style={[styles.vtBtn, form.vehicleType === vt && styles.vtBtnActive]}
                >
                  <Text style={{ fontSize: 20 }}>{vt === 'car' ? '🚗' : '🚲'}</Text>
                  <Text style={[styles.vtBtnText, form.vehicleType === vt && styles.vtBtnTextActive]}>
                    {vt === 'car' ? '車' : '自転車'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity onPress={handlePickPhoto} style={styles.photoPickerBtn}>
              {photoUri
                ? <Image source={{ uri: photoUri }} style={styles.photoPreview} />
                : <Text style={styles.photoPickerText}>📷 写真を選択（任意）</Text>}
            </TouchableOpacity>
            <TextInput style={styles.input} placeholder="ニックネーム（必須）" placeholderTextColor={colors.sub} value={form.nickname} onChangeText={v => setForm(f => ({ ...f, nickname: v }))} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="メーカー" placeholderTextColor={colors.sub} value={form.make} onChangeText={v => setForm(f => ({ ...f, make: v }))} />
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="車種" placeholderTextColor={colors.sub} value={form.model} onChangeText={v => setForm(f => ({ ...f, model: v }))} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="年式" placeholderTextColor={colors.sub} keyboardType="numeric" value={form.year} onChangeText={v => setForm(f => ({ ...f, year: v }))} />
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="色" placeholderTextColor={colors.sub} value={form.color} onChangeText={v => setForm(f => ({ ...f, color: v }))} />
            </View>
            <Text style={styles.sectionLabel}>タグカラー（ルート自動タグ付け用）</Text>
            <View style={styles.colorRow}>
              {TAG_COLORS.map(c => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setForm(f => ({ ...f, tagColor: c }))}
                  style={[styles.colorDot, { backgroundColor: c }, form.tagColor === c && styles.colorDotActive]}
                />
              ))}
            </View>
            <TouchableOpacity style={[styles.modalButton, (!form.nickname.trim() || saving) && { opacity: 0.5 }]} onPress={handleSaveCar} disabled={!form.nickname.trim() || saving}>
              <Text style={styles.modalButtonText}>{saving ? '保存中...' : '追加する'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setShowAddCar(false); setForm({ nickname: '', make: '', model: '', year: '', color: '', tagColor: TAG_COLORS[4], vehicleType: 'car' }); setPhotoUri(null); }}>
              <Text style={styles.modalCancel}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 給油記録モーダル */}
      <Modal visible={!!showAddFuel} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>⛽ 給油を記録</Text>
            <TextInput style={styles.input} placeholder="給油量 (L) ※必須" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={fuelForm.liters} onChangeText={v => setFuelForm(f => ({ ...f, liters: v }))} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="単価 (円/L)" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={fuelForm.pricePerLiter} onChangeText={v => setFuelForm(f => ({ ...f, pricePerLiter: v }))} />
              <TextInput style={[styles.input, { flex: 1 }]} placeholder="合計 (円)" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={fuelForm.totalCost} onChangeText={v => setFuelForm(f => ({ ...f, totalCost: v }))} />
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>満タン給油（燃費計算に使用）</Text>
              <Switch value={fuelForm.isFull} onValueChange={v => setFuelForm(f => ({ ...f, isFull: v }))} trackColor={{ true: colors.accent }} />
            </View>
            <TextInput style={styles.input} placeholder="メモ（任意）" placeholderTextColor={colors.sub} value={fuelForm.notes} onChangeText={v => setFuelForm(f => ({ ...f, notes: v }))} />
            <TouchableOpacity
              style={[styles.modalButton, (!fuelForm.liters || savingFuel) && { opacity: 0.5 }]}
              onPress={() => showAddFuel && handleSaveFuel(showAddFuel)}
              disabled={!fuelForm.liters || savingFuel}
            >
              <Text style={styles.modalButtonText}>{savingFuel ? '保存中...' : '記録する'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowAddFuel(null)}>
              <Text style={styles.modalCancel}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 整備記録モーダル（追加・編集共用） */}
      <Modal visible={!!showAddMaint} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <ScrollView>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>{editMaintLog ? '🔧 整備記録を編集' : '🔧 整備を記録'}</Text>
              <TouchableOpacity style={styles.datePickerBtn} onPress={openDatePicker}>
                <Text style={styles.datePickerBtnText}>📅 {new Date(maintForm.timestamp).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' })}</Text>
              </TouchableOpacity>
              <View style={styles.typeGrid}>
                {(Object.keys(MAINTENANCE_LABELS) as MaintenanceType[]).map(t => (
                  <TouchableOpacity
                    key={t}
                    style={[styles.typeBtn, maintForm.type === t && styles.typeBtnActive]}
                    onPress={() => setMaintForm(f => ({ ...f, type: t }))}
                  >
                    <Text style={[styles.typeBtnText, maintForm.type === t && styles.typeBtnTextActive]}>{MAINTENANCE_LABELS[t]}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {maintForm.type === 'other' && (
                <TextInput style={styles.input} placeholder="内容を入力" placeholderTextColor={colors.sub} value={maintForm.customLabel} onChangeText={v => setMaintForm(f => ({ ...f, customLabel: v }))} />
              )}
              {(maintForm.type === 'oil' || maintForm.type === 'tire') && (
                <TextInput style={styles.input} placeholder={maintForm.type === 'oil' ? 'オイル銘柄（例: Mobil 5W-30）任意' : 'タイヤ銘柄（例: MICHELIN Pilot Sport）任意'} placeholderTextColor={colors.sub} value={maintForm.itemType} onChangeText={v => setMaintForm(f => ({ ...f, itemType: v }))} />
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput style={[styles.input, { flex: 1 }]} placeholder="走行距離 (km)" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={maintForm.odometerKm} onChangeText={v => setMaintForm(f => ({ ...f, odometerKm: v }))} />
                <TextInput style={[styles.input, { flex: 1 }]} placeholder="費用 (円)" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={maintForm.cost} onChangeText={v => setMaintForm(f => ({ ...f, cost: v }))} />
              </View>
              <Text style={styles.switchLabel}>次回目安</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput style={[styles.input, { flex: 1 }]} placeholder="○ヶ月後" placeholderTextColor={colors.sub} keyboardType="number-pad" value={maintForm.nextDueMonths} onChangeText={v => setMaintForm(f => ({ ...f, nextDueMonths: v }))} />
                <TextInput style={[styles.input, { flex: 1 }]} placeholder="○km後" placeholderTextColor={colors.sub} keyboardType="decimal-pad" value={maintForm.nextDueKm} onChangeText={v => setMaintForm(f => ({ ...f, nextDueKm: v }))} />
              </View>
              <TextInput style={styles.input} placeholder="メモ（任意）" placeholderTextColor={colors.sub} value={maintForm.notes} onChangeText={v => setMaintForm(f => ({ ...f, notes: v }))} />
              <TouchableOpacity
                style={[styles.modalButton, savingMaint && { opacity: 0.5 }]}
                onPress={() => showAddMaint && handleSaveMaint(showAddMaint)}
                disabled={savingMaint}
              >
                <Text style={styles.modalButtonText}>{savingMaint ? '保存中...' : editMaintLog ? '更新する' : '記録する'}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={closeMaintModal}>
                <Text style={styles.modalCancel}>キャンセル</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  helpBtn: { position: 'absolute', top: 12, right: 16, zIndex: 10, width: 24, height: 24, borderRadius: 12, backgroundColor: colors.edge, justifyContent: 'center', alignItems: 'center' },
  helpBtnText: { fontSize: 13, color: colors.sub, fontWeight: '700', lineHeight: 16 },
  list: { flex: 1 },
  empty: { color: colors.sub, textAlign: 'center', marginTop: 40, fontSize: 14, lineHeight: 22 },
  carCard: { backgroundColor: colors.panel, marginHorizontal: 12, marginTop: 12, borderRadius: 14, overflow: 'hidden', borderWidth: 1, borderColor: colors.edge },
  carCardActive: { borderLeftWidth: 4, borderLeftColor: colors.accent },
  carHeader: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
  carIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.field, alignItems: 'center', justifyContent: 'center', position: 'relative', borderWidth: 2, borderColor: colors.edge, overflow: 'hidden' },
  carIconEditBadge: { position: 'absolute', bottom: 0, right: 0, backgroundColor: colors.accent, borderRadius: 8, width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  carInfo: { flex: 1, gap: 3 },
  carName: { fontSize: 16, fontWeight: '700', color: colors.fg },
  carDetail: { fontSize: 12, color: colors.sub },
  activeBadge: { backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  activeBadgeText: { color: colors.onAccent, fontSize: 10, fontWeight: '700' },
  selectBtn: { backgroundColor: colors.field, borderWidth: 1, borderColor: colors.edge, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5, alignItems: 'center' },
  selectBtnActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  selectBtnText: { color: colors.fg, fontSize: 11, fontWeight: '600' },
  selectBtnTextActive: { color: colors.onAccent },
  deleteText: { color: colors.danger, fontSize: 11, textAlign: 'center', marginTop: 2 },
  detailPanel: { borderTopWidth: 1, borderTopColor: colors.edge },
  tabs: { flexDirection: 'row', backgroundColor: colors.field },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabActive: { borderBottomColor: colors.accent },
  tabText: { fontSize: 12, color: colors.sub, fontWeight: '500' },
  tabTextActive: { color: colors.accent, fontWeight: '700' },
  tabContent: { padding: 12 },
  // Stats tab
  statsDistCard: { backgroundColor: colors.tint, borderRadius: 10, padding: 14, marginBottom: 12 },
  statsDistLabel: { fontSize: 11, color: colors.accent, fontWeight: '700', letterSpacing: 0.5 },
  statsDistValue: { fontSize: 24, fontWeight: '800', color: colors.fg, marginTop: 2 },
  statsDistEdit: { fontSize: 12, color: colors.accent, fontWeight: '400' },
  manualBadge: { backgroundColor: colors.tint, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  manualBadgeText: { color: colors.accent, fontSize: 10, fontWeight: '700' },
  odometerInput: { backgroundColor: colors.field, borderWidth: 1.5, borderColor: colors.accent, borderRadius: 8, padding: 10, fontSize: 20, fontWeight: '700', color: colors.fg, marginTop: 4 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  statCell: { flex: 1, minWidth: '45%', backgroundColor: colors.field, borderRadius: 10, padding: 12, alignItems: 'center' },
  statValue: { fontSize: 20, fontWeight: '800', color: colors.fg },
  statLabel: { fontSize: 10, color: colors.sub, marginTop: 2, textAlign: 'center' },
  refreshBtn: { borderWidth: 1.5, borderColor: colors.accent, borderStyle: 'dashed', borderRadius: 8, padding: 10, alignItems: 'center', marginTop: 4 },
  refreshBtnText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  // Fuel/Maint tabs
  addLogBtn: { borderWidth: 1.5, borderColor: colors.accent, borderStyle: 'dashed', borderRadius: 8, padding: 10, alignItems: 'center', marginBottom: 10 },
  addLogBtnText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  logItem: { backgroundColor: colors.field, borderRadius: 8, padding: 12, marginBottom: 8, flexDirection: 'row', alignItems: 'center' },
  logItemWarning: { backgroundColor: colors.dangerBg, borderWidth: 1, borderColor: colors.danger },
  logDate: { color: colors.sub, fontSize: 11, marginBottom: 2 },
  logMain: { color: colors.fg, fontSize: 14, fontWeight: '600' },
  logSub: { color: colors.sub, fontSize: 12, marginTop: 1 },
  notFull: { color: colors.warning, fontSize: 10, marginTop: 2 },
  logDelete: { color: colors.edge, fontSize: 10 },
  warnBadge: { backgroundColor: '#bb2939', borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  warnBadgeText: { color: '#fff', fontSize: 9, fontWeight: '700' },
  // Activity stats cards
  actCard: { backgroundColor: colors.panel, marginHorizontal: 12, marginTop: 12, borderRadius: 14, padding: 14, borderLeftWidth: 4, borderWidth: 1, borderColor: colors.edge },
  actCardTitle: { fontSize: 14, fontWeight: '700', color: colors.fg },
  actGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actCell: { width: '30%', backgroundColor: colors.field, borderRadius: 8, padding: 8, alignItems: 'center' },
  actVal: { fontSize: 16, fontWeight: '800', color: colors.fg },
  actLbl: { fontSize: 9, color: colors.sub, marginTop: 2, textAlign: 'center' },
  actDetailRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.edge },
  actDetailPeriod: { width: 36, fontSize: 12, fontWeight: '700', color: colors.sub },
  actDetailCell: { flex: 1, alignItems: 'center' },
  actDetailVal: { fontSize: 15, fontWeight: '800', color: colors.fg },
  actDetailLbl: { fontSize: 9, color: colors.sub, marginTop: 1 },
  effText: { color: colors.accent, fontWeight: '700', fontSize: 13 },
  summaryStrip: { backgroundColor: colors.bg, paddingHorizontal: 16, paddingBottom: 10, borderBottomWidth: 1, borderColor: colors.edge },
  summaryFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  summaryText: { fontSize: 13, color: colors.fg },
  summaryDropdown: { backgroundColor: colors.panel, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 12, borderWidth: 1, borderColor: colors.edge },
  summarySection: { fontSize: 11, color: colors.sub, fontWeight: '700', marginTop: 6, marginBottom: 6 },
  // Vehicle type selector
  vtBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1.5, borderColor: colors.edge, borderRadius: 10, paddingVertical: 10, backgroundColor: colors.field },
  vtBtnActive: { borderColor: colors.accent, backgroundColor: colors.tint },
  vtBtnText: { fontSize: 13, color: colors.sub, fontWeight: '500' },
  vtBtnTextActive: { color: colors.accent, fontWeight: '700' },
  // Toast
  toast: { position: 'absolute', bottom: 90, left: 24, right: 24, backgroundColor: 'rgba(31,41,55,0.92)', borderRadius: 12, padding: 14, alignItems: 'center' },
  toastText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  // Footer
  footer: { padding: 16, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.edge },
  addCarBtn: { backgroundColor: colors.accent, borderRadius: 12, padding: 16, alignItems: 'center' },
  addCarBtnText: { color: colors.onAccent, fontSize: 16, fontWeight: '700' },
  // Modals
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 20 },
  modalCard: { backgroundColor: colors.panel, borderRadius: 16, padding: 24 },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.fg, marginBottom: 16 },
  input: { backgroundColor: colors.field, color: colors.fg, borderRadius: 10, padding: 12, marginBottom: 10, fontSize: 14, borderWidth: 1.5, borderColor: colors.edge },
  switchRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 10 },
  switchLabel: { color: colors.fg, fontSize: 13, flex: 1 },
  typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  typeBtn: { borderWidth: 1.5, borderColor: colors.edge, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: colors.field },
  typeBtnActive: { borderColor: colors.accent, backgroundColor: colors.tint },
  typeBtnText: { color: colors.sub, fontSize: 12 },
  typeBtnTextActive: { color: colors.accent, fontWeight: '700' },
  modalButton: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12, marginTop: 4 },
  modalButtonText: { color: colors.onAccent, fontWeight: '700', fontSize: 16 },
  modalCancel: { color: colors.sub, textAlign: 'center', fontSize: 14 },
  datePickerBtn: { backgroundColor: colors.field, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 12, alignSelf: 'flex-start' },
  datePickerBtnText: { fontSize: 14, color: colors.fg, fontWeight: '600' },
  sectionLabel: { color: colors.sub, fontSize: 11, fontWeight: '600', letterSpacing: 0.5, marginBottom: 8 },
  colorRow: { flexDirection: 'row', gap: 10, marginBottom: 14, flexWrap: 'wrap' },
  colorDot: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: 'transparent' },
  colorDotActive: { borderColor: colors.fg, transform: [{ scale: 1.15 }] },
  photoPickerBtn: { backgroundColor: colors.field, borderWidth: 1.5, borderColor: colors.edge, borderRadius: 10, height: 80, alignItems: 'center', justifyContent: 'center', marginBottom: 12, overflow: 'hidden' },
  photoPickerText: { color: colors.sub, fontSize: 14 },
  photoPreview: { width: '100%', height: '100%' },
});
