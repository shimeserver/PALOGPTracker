import { useScreenStyles, type ScreenColors } from '../../src/components/drive/screenTheme';
import { useState, useEffect } from 'react';
import { useUiStore } from '../../src/store/uiStore';
import { Dashboard } from '../../src/components/drive/Dashboard';
import { UpdateNotice } from '../../src/components/AppUpdate';
import { updateBlocked, useAppUpdateStore } from '../../src/store/appUpdateStore';
import { View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, Modal, ScrollView } from 'react-native';
import { router } from 'expo-router';
import HelpModal from '../../src/components/HelpModal';
import { useTrackingStore, loadRecovery, clearRecovery, RecoveryData } from '../../src/store/trackingStore';
import { useAuthStore } from '../../src/store/authStore';
import { useCarStore } from '../../src/store/carStore';
import { saveRoute } from '../../src/firebase/routes';
import { flushPendingRoutes, getPendingRouteCount, enqueuePendingRoute, isLegacyQueueUnreadable } from '../../src/utils/uploadQueue';
import { bridgeGaps } from '../../src/utils/gapBridge';
import { getUserLandmarks } from '../../src/firebase/landmarks';
import { recordVisit } from '../../src/firebase/landmarks';
import { detectStops } from '../../src/utils/visitDetection';
import { checkSegmentsForRoute } from '../../src/firebase/segments';
import { DriveResult, ResultData } from '../../src/components/drive/DriveResult';
import { visitedSpots } from '../../src/utils/driveResult';
import type { Route } from '../../src/types';

const TRACK_HELP = [
  { q: '記録を開始するには？', a: '「記録開始」ボタンをタップしてください。GPS取得が始まり、移動に合わせてポイントが記録されます。' },
  { q: '電源が落ちた/アプリが落ちたら？', a: '記録は自動でバックアップされています。再起動後に出るバナーから「▶ 続きから記録」でそのまま継続、「保存」でそこまでを保存できます。中断区間は保存時に道なりに補間されます。' },
  { q: '記録中に画面を閉じても大丈夫？', a: 'はい。バックグラウンドでも記録が続きます。ロック画面にしてもOKです。' },
  { q: '移動手段を変えるには？', a: '記録開始前に車名や移動手段をタップして、車・徒歩・自転車から選べます。記録中は変更できません。' },
  { q: '保存時のルート名は？', a: '停止後にルート名を入力できます。空欄のまま保存すると日付が自動で入ります。' },
  { q: '外部GPS（RaceBox）を使うには？', a: '設定タブの「外部GPSレシーバー」から RaceBox を検索して接続してください。接続中は記録に外部GPSが使われ、途切れると自動でスマホのGPSに戻ります。現在どちらを使っているかは上部に表示されます。' },
  { q: '横置きや配色を変えるには？', a: '横向きで計器と地図が左右に並び、⇄で入れ替えられます。≡でタブを表示できます。太陽・月でDayとNightを切り替え、パレットでそれぞれの差し色を選べます。' },
  { q: '地図を大きく見るには？', a: '地図右上の拡大ボタンを押してください。記録中は位置ボタンで現在地に追従し、コンパスで端末の向きに地図を回転します。地図を動かすと追従が止まり、全体表示ボタンで軌跡全体に戻れます。' },
  { q: 'ミニマップは？', a: '記録中の軌跡を約1秒ごとに更新します。表示用の軌跡は軽量化していますが、保存データは設定した頻度のまま残します。' },
];

function haversine(p1: { lat: number; lng: number }, p2: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((p2.lat - p1.lat) * Math.PI) / 180;
  const dLng = ((p2.lng - p1.lng) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((p1.lat * Math.PI) / 180) * Math.cos((p2.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function TrackScreen() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const { isTracking, gpsError, storageError, isSaving, startTracking, stopTracking, trackingMode, resumeFromRecovery } = useTrackingStore();
  const { user } = useAuthStore();
  const activeCar = useCarStore(s => s.activeCar);
  const maintenanceDue = useCarStore(s => s.maintenanceDue);
  const [result, setResult] = useState<ResultData | null>(null);
  const [starting, setStarting] = useState(false);
  const [showNameModal, setShowNameModal] = useState(false);
  const [routeName, setRouteName] = useState('');
  const [recovery, setRecovery] = useState<RecoveryData | null>(null);
  // バックアップが読み込めない（救出もできない）状態。ここから再試行・破棄できないと記録開始もできなくなる
  const [recoveryUnreadable, setRecoveryUnreadable] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [flushing, setFlushing] = useState(false);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'track';

  const checkRecovery = () => loadRecovery().then(data => {
    setRecoveryUnreadable(false);
    if (data && data.points.length >= 2) {
      setRecovery(data);
      if (data.lostPoints) {
        Alert.alert('バックアップを一部復元', `電源断などでバックアップの一部（約${data.lostPoints}ポイント）が読み込めませんでした。読み込めた分を復元しています。`);
      }
    }
  }).catch(() => {
    setRecoveryUnreadable(true);
  });

  // 起動時: 電源断で失われた未保存データを確認
  useEffect(() => {
    if (isTracking) return; // 記録中は不要
    void checkRecovery();
    // 未送信キューがあれば自動再送
    (async () => {
      const count = await getPendingRouteCount();
      if (isLegacyQueueUnreadable()) {
        useTrackingStore.setState({ storageError: '以前の形式の未送信記録が読み込めません（端末内には残しています）。新しい記録の保存・送信は通常どおり行えます。' });
      }
      if (count === 0) return;
      setPendingCount(count);
      const { uploaded, remaining, unreadable } = await flushPendingRoutes();
      setPendingCount(remaining);
      if (uploaded > 0) Alert.alert('自動送信完了', `未送信だった ${uploaded} 件のルートを保存しました`);
      if (unreadable > 0) useTrackingStore.setState({ storageError: `未送信記録のうち ${unreadable} 件が読み込めません（端末内には残しています）。` });
    })().catch(() => {
      useTrackingStore.setState({ storageError: '未送信記録の読み込み・送信に失敗しました。端末内のデータは保持しています。' });
    });
  }, []);

  const handleFlushPending = async () => {
    if (flushing) return;
    setFlushing(true);
    try {
      const { uploaded, remaining } = await flushPendingRoutes();
      setPendingCount(remaining);
      if (uploaded > 0) Alert.alert('送信完了', `${uploaded} 件のルートを保存しました`);
      else Alert.alert('送信失敗', '通信環境を確認してもう一度お試しください');
    } catch {
      Alert.alert('送信できません', '未送信記録の読み込み・送信に失敗しました。端末内のデータは保持しています。');
    } finally { setFlushing(false); }
  };

  // 保存成功と集計の成否は独立。閉じた後も来訪・ベストの更新を1度だけ実行する。
  const showResult = (route: Route, car?: string) => {
    const update = (patch: Partial<ResultData>) =>
      setResult(prev => prev?.route === route ? { ...prev, ...patch } : prev);
    setResult({ route, car });
    if (!route.id) setPendingCount(n => n + 1);
    void checkSegmentsForRoute(route.userId, route.points, route.id)
      .then(segments => update({ segments })).catch(() => update({ segments: [] }));
    const stops = detectStops(route.points);
    if (!stops.length) {
      update({ spots: { known: [], candidates: [] } });
    } else if (route.id) {
      const routeId = route.id;
      void getUserLandmarks(route.userId).then(landmarks => {
        const spots = visitedSpots(stops, landmarks, route.startTime, route.endTime);
        update({ spots });
        for (const spot of spots.known) {
          const previous = landmarks.find(l => l.id === spot.id);
          // 記録中に手動登録したスポットにはすでに初回の来訪がある。
          if (previous?.lastVisit && previous.lastVisit >= route.startTime && previous.lastVisit <= route.endTime) continue;
          void recordVisit(spot.id, {
            landmarkId: spot.id, userId: route.userId, timestamp: spot.visitedAt, routeId,
          }, previous).catch(() => update({ visitFailed: true }));
        }
      }).catch(() => update({ spots: null }));
    } else {
      update({ spots: null });
    }
  };

  const handleSaveRecovery = async () => {
    if (!user || !recovery) return;
    try {
      const { points: rawPoints, startTime: recStart, mode } = recovery;
      // トンネル/電波切れギャップを補間（車のみ・失敗時は直線のまま）
      const points = mode === 'car' ? await bridgeGaps(rawPoints).catch(() => rawPoints) : rawPoints;
      const dt = new Date(recStart);
      const name = `ルート ${dt.getFullYear()}/${String(dt.getMonth()+1).padStart(2,'0')}/${String(dt.getDate()).padStart(2,'0')} ${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
      let totalDist = 0;
      for (let i = 1; i < points.length; i++) totalDist += haversine(points[i-1], points[i]);
      const speeds = points.map(p => p.speed).filter(s => s > 0);
      const avgSpeed = speeds.length > 0 ? speeds.reduce((a,b)=>a+b)/speeds.length : 0;
      const maxSpeed = speeds.reduce((m, s) => s > m ? s : m, 0);
      const routeData = {
        userId: user.uid, name, tags: [], mode,
        startTime: recStart, endTime: points[points.length-1].timestamp,
        totalDistance: totalDist, avgSpeed, maxSpeed,
        points, source: 'recorded' as const, createdAt: Date.now(),
      };
      let id: string | undefined;
      try {
        id = await saveRoute(routeData);
      } catch {
        await enqueuePendingRoute(routeData);
      }
      await clearRecovery();
      setRecovery(null);
      showResult({ ...routeData, id });
    } catch {
      Alert.alert('エラー', '復元に失敗しました');
    }
  };

  // 電源断バックアップから「続きとして」記録を再開する。
  // 中断していた区間のギャップは保存時の自動補間（bridgeGaps）が道なりに埋める
  const handleResumeRecovery = async () => {
    if (!recovery || starting) return;
    setStarting(true);
    try {
      await resumeFromRecovery(recovery);
      setRecovery(null);
    } catch (e) {
      Alert.alert('エラー', e instanceof Error ? e.message : String(e));
    } finally { setStarting(false); }
  };

  // 読み込めないバックアップの破棄（救出もできなかった場合の最終手段）
  const handleDiscardUnreadable = () => {
    Alert.alert('破棄確認', '読み込めないバックアップを削除して、新しく記録できる状態に戻しますか？\n（このバックアップの記録は失われます）', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '破棄する', style: 'destructive', onPress: async () => {
        try {
          await clearRecovery();
          setRecoveryUnreadable(false);
          useTrackingStore.setState({ storageError: null });
        } catch (e) {
          Alert.alert('エラー', e instanceof Error ? e.message : String(e));
        }
      }},
    ]);
  };

  const handleDiscardRecovery = () => {
    Alert.alert('破棄確認', 'バックアップデータを削除しますか？', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '破棄する', style: 'destructive', onPress: async () => {
        await clearRecovery(); setRecovery(null);
      }},
    ]);
  };

  const handleStart = async () => {
    if (starting) return;
    setStarting(true);
    try {
      await startTracking();
    } catch (error) {
      Alert.alert('エラー', error instanceof Error ? error.message : String(error));
    } finally { setStarting(false); }
  };

  const handleSave = async () => {
    setShowNameModal(false);
    if (!user) return;
    try {
      const tagIds = trackingMode === 'car' && activeCar?.tagId ? [activeCar.tagId] : undefined;
      useTrackingStore.getState().backupNow();
      const route = await stopTracking(user.uid, routeName || undefined, tagIds);
      if (route) {
        showResult(route, trackingMode === 'car' ? activeCar?.nickname : undefined);
      } else {
        Alert.alert('保存できません', 'GPSポイントが少なすぎて記録を保存できませんでした。');
      }
    } catch (error) {
      Alert.alert('保存エラー', error instanceof Error ? error.message : String(error));
    }
    setRouteName('');
  };

  const updateAvailable = useAppUpdateStore(s => !!s.release && s.release.version !== s.dismissed && s.automatic);
  const blocked = useTrackingStore(updateBlocked);
  const showUpdate = updateAvailable && !blocked && !starting && !recovery && !recoveryUnreadable && !result;
  const hasNotice = !!(showUpdate || gpsError || storageError || pendingCount || (!isTracking && (maintenanceDue.length || recovery || recoveryUnreadable)));
  const notices = hasNotice ? (
    <ScrollView style={{ maxHeight: '32%', flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 6 }}>
      {gpsError && <Text style={styles.error}>{gpsError}</Text>}
      {storageError && <Text style={styles.error}>{storageError}</Text>}
      {showUpdate && <UpdateNotice />}
      {/* 電源断バックアップ復元バナー */}
      {recovery && !isTracking && (
        <View style={styles.recoveryBanner}>
          <Text style={styles.recoveryTitle}>⚡ 未保存のルートがあります</Text>
          <Text style={styles.recoveryDesc}>
            {new Date(recovery.startTime).toLocaleString('ja-JP')} 開始 / {recovery.points.length}pt
            {Date.now() - recovery.startTime > 86400000 ? `（${Math.floor((Date.now() - recovery.startTime) / 86400000)}日前）` : ''}
          </Text>
          <View style={styles.recoveryButtons}>
            <TouchableOpacity style={styles.recoveryResumeBtn} onPress={handleResumeRecovery}>
              <Text style={styles.recoverySaveBtnText}>▶ 続きから記録</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.recoverySaveBtn} onPress={handleSaveRecovery}>
              <Text style={styles.recoverySaveBtnText}>保存</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.recoveryDiscardBtn} onPress={handleDiscardRecovery}>
              <Text style={styles.recoveryDiscardBtnText}>破棄</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 読み込めないバックアップ（再試行・破棄） */}
      {recoveryUnreadable && !recovery && !isTracking && (
        <View style={styles.recoveryBanner}>
          <Text style={styles.recoveryTitle}>⚠ 前回の記録のバックアップを読み込めません</Text>
          <Text style={styles.recoveryDesc}>端末内のデータは削除していません。再試行しても読めない場合は、破棄すると新しく記録できます。</Text>
          <View style={styles.recoveryButtons}>
            <TouchableOpacity style={styles.recoverySaveBtn} onPress={() => { void checkRecovery(); }}>
              <Text style={styles.recoverySaveBtnText}>再試行</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.recoveryDiscardBtn} onPress={handleDiscardUnreadable}>
              <Text style={styles.recoveryDiscardBtnText}>破棄</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 整備の時期（記録前だけ。走り出す前に気づけるように） */}
      {maintenanceDue.length > 0 && !isTracking && (
        <TouchableOpacity
          style={[styles.maintBanner, maintenanceDue.some(d => d.overdue) && styles.maintBannerOver]}
          onPress={() => router.push('/(tabs)/cars')}
          activeOpacity={0.7}
        >
          <Text style={[styles.maintText, maintenanceDue.some(d => d.overdue) && styles.maintTextOver]} numberOfLines={2}>
            🔧 {maintenanceDue[0].label}の時期（{maintenanceDue[0].carName}）: {maintenanceDue[0].detail}
            {maintenanceDue.length > 1 ? `  ほか${maintenanceDue.length - 1}件` : ''}
          </Text>
          <Text style={styles.maintArrow}>›</Text>
        </TouchableOpacity>
      )}

      {/* 未送信キューバナー */}
      {pendingCount > 0 && !isTracking && (
        <View style={styles.pendingBanner}>
          <Text style={styles.pendingText}>📡 未送信ルート {pendingCount} 件</Text>
          <TouchableOpacity style={styles.pendingBtn} onPress={handleFlushPending} disabled={flushing}>
            <Text style={styles.pendingBtnText}>{flushing ? '送信中…' : '今すぐ送信'}</Text>
          </TouchableOpacity>
        </View>
      )}

    </ScrollView>
  ) : null;

  return (
    <>
      <Dashboard notices={notices} onStart={handleStart} onStop={() => setShowNameModal(true)} starting={starting} />
      {result && result.route.userId === user?.uid && (
        <DriveResult data={result} onClose={() => setResult(null)}
          onDetails={result.route.id ? () => {
            setResult(null);
            router.push(`/route/${result.route.id}`);
          } : undefined} />
      )}
      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="記録画面の使い方" items={TRACK_HELP} />

      <Modal visible={showNameModal} transparent animationType="fade" onRequestClose={() => setShowNameModal(false)}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.bg }]}>
            <Text style={[styles.modalTitle, { color: colors.fg }]}>停止して保存</Text>
            <TextInput
              style={[styles.modalInput, { backgroundColor: colors.box, color: colors.fg }]}
              accessibilityLabel="ルート名" placeholder="ルート名（空欄なら日付）"
              placeholderTextColor={colors.sub} value={routeName} onChangeText={setRouteName} autoFocus
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity style={[styles.modalButton, { backgroundColor: colors.box }]} onPress={() => setShowNameModal(false)}>
                <Text style={[styles.modalButtonText, { color: colors.fg }]}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalButton, { backgroundColor: colors.accent }]} disabled={isSaving} onPress={handleSave}>
                <Text style={[styles.modalButtonText, { color: colors.onAccent }]}>保存する</Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      </Modal>
    </>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  error: { color: colors.danger, backgroundColor: colors.dangerBg, padding: 10, borderRadius: 10, marginBottom: 6 },
  modalOverlay: { flexGrow: 1, backgroundColor: '#0008', justifyContent: 'center', alignItems: 'center', padding: 18 },
  modalCard: { width: '100%', maxWidth: 410, borderRadius: 16, padding: 20, gap: 14 },
  modalTitle: { fontSize: 20, fontWeight: '700' },
  modalInput: { borderRadius: 10, padding: 13, fontSize: 16 },
  modalButton: { flex: 1, borderRadius: 10, padding: 12, alignItems: 'center' },
  modalButtonText: { fontWeight: '700', fontSize: 15 },
  maintBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.warningBg, borderRadius: 12, padding: 12, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: colors.warning },
  maintBannerOver: { backgroundColor: colors.dangerBg, borderLeftColor: colors.danger },
  maintText: { color: colors.warning, fontWeight: '600', fontSize: 13, flex: 1 },
  maintTextOver: { color: colors.danger },
  maintArrow: { color: colors.sub, fontSize: 20, marginLeft: 8 },
  pendingBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.tint, borderRadius: 12, padding: 12, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: colors.accent },
  pendingText: { color: colors.accent, fontWeight: '600', fontSize: 13, flex: 1 },
  pendingBtn: { backgroundColor: colors.accent, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14 },
  pendingBtnText: { color: colors.onAccent, fontWeight: '700', fontSize: 12 },
  recoveryBanner: { backgroundColor: colors.warningBg, borderRadius: 12, padding: 14, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: colors.warning },
  recoveryTitle: { color: colors.warning, fontWeight: '700', fontSize: 14, marginBottom: 2 },
  recoveryDesc: { color: colors.warning, fontSize: 12, marginBottom: 10 },
  recoveryButtons: { flexDirection: 'row', gap: 8 },
  recoveryResumeBtn: { flex: 1.4, backgroundColor: colors.accent, borderRadius: 8, padding: 10, alignItems: 'center' },
  recoverySaveBtn: { flex: 1, backgroundColor: colors.accent, borderRadius: 8, padding: 10, alignItems: 'center' },
  recoverySaveBtnText: { color: colors.onAccent, fontWeight: '700', fontSize: 13 },
  recoveryDiscardBtn: { backgroundColor: colors.field, borderRadius: 8, padding: 10, paddingHorizontal: 16, alignItems: 'center' },
  recoveryDiscardBtnText: { color: colors.sub, fontSize: 13 },
});
