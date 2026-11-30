import { useState, useEffect, useRef } from 'react';
import { useUiStore } from '../../src/store/uiStore';
import { mapPreview } from '../../src/utils/mapPreview';
import { View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, Modal } from 'react-native';
import WebView from 'react-native-webview';
import { router, useLocalSearchParams } from 'expo-router';
import HelpModal from '../../src/components/HelpModal';
import { useTrackingStore, loadRecovery, clearRecovery, RecoveryData } from '../../src/store/trackingStore';
import { useAuthStore } from '../../src/store/authStore';
import { useCarStore } from '../../src/store/carStore';
import { useExternalGpsStore, isExternalGpsLive } from '../../src/store/externalGpsStore';
import { saveRoute } from '../../src/firebase/routes';
import { flushPendingRoutes, getPendingRouteCount, enqueuePendingRoute, isLegacyQueueUnreadable } from '../../src/utils/uploadQueue';
import { bridgeGaps } from '../../src/utils/gapBridge';
import { getUserLandmarks } from '../../src/firebase/landmarks';
import { recordVisit } from '../../src/firebase/landmarks';
import { detectStops, matchStopsToLandmarks } from '../../src/utils/visitDetection';
import { checkSegmentsForRoute } from '../../src/firebase/segments';
import { formatSegmentResult } from '../../src/utils/segmentResults';
import { refreshRecordWidget } from '../../src/widget/widgetSync';

// ホーム画面ウィジェットから届いた指示（同じ指示を2回処理しないよう、画面を作り直しても覚えておく）
let lastWidgetAction = '';

const TRACK_HELP = [
  { q: '記録を開始するには？', a: '「▶ 記録開始」ボタンをタップしてください。GPS取得が始まり、移動に合わせてポイントが記録されます。' },
  { q: '電源が落ちた/アプリが落ちたら？', a: '記録は自動でバックアップされています。再起動後に出るバナーから「▶ 続きから記録」でそのまま継続、「保存」でそこまでを保存できます。中断区間は保存時に道なりに補間されます。' },
  { q: '記録中に画面を閉じても大丈夫？', a: 'はい。バックグラウンドでも記録が続きます。ロック画面にしてもOKです。' },
  { q: '🚗 / 🚶 のモード切り替えは？', a: '記録開始前に右上のアイコンで「車」か「徒歩（散歩・公共交通含む）」を選べます。記録中は変更できません。' },
  { q: '保存時のルート名は？', a: '停止後にルート名を入力できます。空欄のまま保存すると日付が自動で入ります。' },
  { q: '外部GPS（RaceBox）を使うには？', a: '設定タブの「外部GPSレシーバー」から RaceBox を検索して接続してください。接続中は記録に外部GPSが使われ、途切れると自動でスマホのGPSに戻ります。現在どちらを使っているかは「ポイント記録済み」の下に表示されます。' },
  { q: '下のミニマップは？', a: '記録中の軌跡を約1秒ごとに更新します。表示用の軌跡は軽量化していますが、保存データは設定した頻度のまま残します。' },
];

const MINI_MAP_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
  <script src="file:///android_asset/leaflet.min.js"></script>
  <style>
    body,html,#map{margin:0;padding:0;width:100%;height:100%;overflow:hidden}
    .leaflet-control-attribution{display:none}
    .leaflet-control-zoom{margin:6px!important}
    .loc-dot{width:14px;height:14px;background:#ef4444;border:2px solid #fff;border-radius:50%;box-shadow:0 0 0 3px rgba(239,68,68,0.3)}
    .route-start{background:#22c55e;color:#fff;font-size:9px;font-weight:700;padding:2px 6px;border-radius:10px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.3);white-space:nowrap}
  </style>
</head>
<body>
<div id="map"></div>
<script>
var map = L.map('map',{zoomControl:true,attributionControl:false}).setView([35.681236,139.767125],14);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19}).addTo(map);
var routeLine=null,locMarker=null,startMarker=null;
function makeLocIcon(){return L.divIcon({html:'<div class="loc-dot"></div>',iconSize:[14,14],iconAnchor:[7,7],className:''});}
window.updateRoute=function(coords){
  if(routeLine){map.removeLayer(routeLine);routeLine=null;}
  if(startMarker){map.removeLayer(startMarker);startMarker=null;}
  if(locMarker){map.removeLayer(locMarker);locMarker=null;}
  if(!coords||coords.length<1)return;
  if(coords.length>=2){
    routeLine=L.polyline(coords,{color:'#2563eb',weight:4,opacity:0.9}).addTo(map);
    var sIcon=L.divIcon({html:'<div class="route-start">START</div>',className:'',iconAnchor:[20,10]});
    startMarker=L.marker(coords[0],{icon:sIcon}).addTo(map);
    map.fitBounds(routeLine.getBounds(),{padding:[20,20]});
  }
  var last=coords[coords.length-1];
  locMarker=L.marker(last,{icon:makeLocIcon(),zIndexOffset:1000}).addTo(map);
  if(coords.length<2){map.setView(last,15);}
};
window.addEventListener('message',function(e){try{var m=JSON.parse(e.data);if(m.type==='updateRoute')window.updateRoute(m.coords);}catch(err){console.error('Message parse error:',err);}});
document.addEventListener('message',function(e){try{var m=JSON.parse(e.data);if(m.type==='updateRoute')window.updateRoute(m.coords);}catch(err){console.error('Message parse error:',err);}});
</script>
</body>
</html>`;

// 現在どちらのGPSで記録しているかの表示（外部GPS登録時のみ）。
// 記録中に見つからない／切れたままのときはタップで探し直せる
function GpsSourceBadge() {
  const s = useExternalGpsStore();
  const isTracking = useTrackingStore(t => t.isTracking);
  if (!s.deviceId || !s.enabled) return null;
  const live = isExternalGpsLive(s);
  const fix = s.lastFix;
  const canRetry = isTracking && (s.status === 'off' || s.status === 'error' || s.status === 'notFound');
  const text = live && fix
    ? `📡 ${s.deviceName ?? 'RaceBox'} · ${fix.satellites}衛星 · ±${fix.hAcc.toFixed(1)}m · ${s.measuredHz}Hz`
    : s.status === 'connected'
      ? '📱 スマホGPS（RaceBox 測位待ち）'
      : s.status === 'connecting' || s.status === 'reconnecting'
        ? '📱 スマホGPS（RaceBox 検索・接続中…）'
        : !isTracking
          ? `📡 ${s.deviceName ?? 'RaceBox'}：記録開始時に自動で接続します`
          : s.status === 'notFound'
            ? '📱 スマホGPS（RaceBox 見つかりません）'
            : '📱 スマホGPS（RaceBox 未接続）';
  if (canRetry) {
    return (
      <TouchableOpacity onPress={() => { void s.connect(); }}>
        <Text style={styles.gpsSource} numberOfLines={1}>{text}  <Text style={styles.gpsRetry}>再検索</Text></Text>
      </TouchableOpacity>
    );
  }
  return <Text style={[styles.gpsSource, live && styles.gpsSourceLive]} numberOfLines={1}>{text}</Text>;
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function haversine(p1: { lat: number; lng: number }, p2: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((p2.lat - p1.lat) * Math.PI) / 180;
  const dLng = ((p2.lng - p1.lng) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((p1.lat * Math.PI) / 180) * Math.cos((p2.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const MODE_CONFIG = {
  car:     { label: '車',     icon: '🚗' },
  walk:    { label: '徒歩',   icon: '🚶' },
  bicycle: { label: '自転車', icon: '🚲' },
} as const;

export default function TrackScreen() {
  const { isTracking, isPaused, currentPoints, currentSpeed, currentDistance, storageError, isSaving, startTime, startTracking, stopTracking, pauseTracking, resumeTracking, trackingMode, setTrackingMode, resumeFromRecovery } = useTrackingStore();
  const { user } = useAuthStore();
  const activeCar = useCarStore(s => s.activeCar);
  const maintenanceDue = useCarStore(s => s.maintenanceDue);
  const [elapsed, setElapsed] = useState(0);
  const [showNameModal, setShowNameModal] = useState(false);
  const [routeName, setRouteName] = useState('');
  const [recovery, setRecovery] = useState<RecoveryData | null>(null);
  // バックアップが読み込めない（救出もできない）状態。ここから再試行・破棄できないと記録開始もできなくなる
  const [recoveryUnreadable, setRecoveryUnreadable] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [flushing, setFlushing] = useState(false);
  const miniMapRef = useRef<WebView>(null);
  const miniMapReady = useRef(false);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'track';

  useEffect(() => {
    if (!isTracking || !startTime) return;
    const timer = setInterval(() => setElapsed(Date.now() - startTime), 1000);
    return () => clearInterval(timer);
  }, [isTracking, startTime]);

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

  const handleMiniMapLoad = () => {
    miniMapReady.current = true;
    if (currentPoints.length >= 1) {
      const coords = mapPreview(currentPoints);
      miniMapRef.current?.injectJavaScript(
        `window.updateRoute(${JSON.stringify(coords)});true;`
      );
    }
  };

  useEffect(() => {
    if (!miniMapReady.current) return;
    const coords = mapPreview(currentPoints);
    miniMapRef.current?.injectJavaScript(
      `window.updateRoute(${JSON.stringify(coords)});true;`
    );
  }, [currentPoints.length]);

  const totalDist = currentDistance;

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
      try {
        await saveRoute(routeData);
        Alert.alert('復元完了', `「${name}」として保存しました`);
      } catch {
        // オフライン時はキューに退避
        await enqueuePendingRoute(routeData);
        setPendingCount(c => c + 1);
        Alert.alert('オフライン保存', '通信できないため端末に保存しました。オンライン時に自動送信されます。');
      }
      await clearRecovery();
      setRecovery(null);
    } catch {
      Alert.alert('エラー', '復元に失敗しました');
    }
  };

  // 電源断バックアップから「続きとして」記録を再開する。
  // 中断していた区間のギャップは保存時の自動補間（bridgeGaps）が道なりに埋める
  const handleResumeRecovery = async () => {
    if (!recovery) return;
    try {
      await resumeFromRecovery(recovery);
      setRecovery(null);
      router.replace('/(tabs)/map');
    } catch (e) {
      Alert.alert('エラー', e instanceof Error ? e.message : String(e));
    }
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
    try {
      await startTracking();
      router.replace('/(tabs)/map');
    } catch (error) {
      Alert.alert('エラー', error instanceof Error ? error.message : String(error));
    }
  };

  // ホーム画面ウィジェットのボタン: 記録していなければ開始、記録中なら保存画面を開く
  // （停止は誤タップで記録が切れないよう、いつもの保存画面で確定する）
  const { widget, n: widgetNonce } = useLocalSearchParams<{ widget?: string; n?: string }>();
  useEffect(() => {
    if (!widget || !user) return;
    const key = `${widget}:${widgetNonce ?? ''}`;
    if (lastWidgetAction === key) return;
    lastWidgetAction = key;
    const st = useTrackingStore.getState();
    if (widget === 'start' && !st.isTracking && st.currentPoints.length < 2 && !st.isSaving) {
      void handleStart();
    } else if (widget === 'stop' && (st.isTracking || st.currentPoints.length >= 2) && !st.isSaving) {
      setShowNameModal(true);
    }
    // 何もしなかった時もリンクを新しくしておく（次のタップを受け付けるため）
    void refreshRecordWidget();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widget, widgetNonce, user]);

  const handleSave = async () => {
    setShowNameModal(false);
    if (!user) return;
    try {
      const tagIds = trackingMode === 'car' && activeCar?.tagId ? [activeCar.tagId] : undefined;
      useTrackingStore.getState().backupNow();
      const savedPoints = useTrackingStore.getState().currentPoints;
      const id = await stopTracking(user.uid, routeName || undefined, tagIds);
      // 登録した区間（家→大黒PA 等）を通っていればタイムを出す。自己ベストなら区間に保存
      const segResults = id ? await checkSegmentsForRoute(user.uid, savedPoints, id === 'queued' ? undefined : id) : [];
      const segMsg = segResults.length > 0 ? `\n\n⏱ 区間タイム\n${segResults.map(formatSegmentResult).join('\n')}` : '';
      const segTitle = segResults.some(r => r.isNewBest) ? '🏆 自己ベスト更新！' : null;
      if (id === 'queued') {
        setPendingCount(c => c + 1);
        Alert.alert(segTitle ?? 'オフライン保存', `通信できないため端末に保存しました（${savedPoints.length}ポイント）。\nオンライン時に自動送信されます。${segMsg}`);
      } else if (id) {
        // 来訪自動判定（API不使用）
        if (user) {
          const stops = detectStops(savedPoints);
          if (stops.length > 0) {
            const landmarks = await getUserLandmarks(user.uid).catch(() => []);
            const { matchedLandmarkIds, unmatchedStops } = matchStopsToLandmarks(stops, landmarks);
            // 既存スポットに来訪記録
            await Promise.all(matchedLandmarkIds.map(lmId =>
              recordVisit(lmId, { landmarkId: lmId, userId: user.uid, timestamp: Date.now(), routeId: id }).catch(() => {})
            ));
            // 未登録スポットはroute詳細に渡すためrouteIdで取得できるよう保存済み
            const visitMsg = matchedLandmarkIds.length > 0 ? `\n📍 ${matchedLandmarkIds.length}か所のスポットに来訪記録` : '';
            const newPlaceMsg = unmatchedStops.length > 0 ? `\n🔵 ${unmatchedStops.length}か所の未登録スポット候補あり（ルート詳細で確認）` : '';
            const carMsg = trackingMode === 'car' && activeCar ? `\n🚗 ${activeCar.nickname} でタグ付け` : '';
            Alert.alert(segTitle ?? '保存完了', `ルートを保存しました（${savedPoints.length}ポイント）${carMsg}${visitMsg}${newPlaceMsg}${segMsg}`);
          } else {
            const carMsg = trackingMode === 'car' && activeCar ? `\n🚗 ${activeCar.nickname} でタグ付け` : '';
            Alert.alert(segTitle ?? '保存完了', `ルートを保存しました（${savedPoints.length}ポイント）${carMsg}${segMsg}`);
          }
        }
      } else {
        // id === null: ポイントが2点未満で保存されなかった
        Alert.alert('保存できません', 'GPSポイントが少なすぎて記録を保存できませんでした。');
      }
    } catch (error) {
      Alert.alert('保存エラー', error instanceof Error ? error.message : String(error));
    }
    setRouteName('');
    setElapsed(0);
  };

  return (
    <View style={styles.container}>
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

      {/* ステータス */}
      <View style={styles.statusBar}>
        {isTracking && <View style={styles.statusDotActive} />}
        {isTracking && <Text style={styles.statusText}>記録中</Text>}
        <View style={styles.statusRight}>
          {activeCar && trackingMode === 'car' && (
            <View style={styles.activeCarBadge}>
              <Text style={styles.activeCarText}>🚗 {activeCar.nickname}</Text>
            </View>
          )}
          {/* モード選択（記録前のみ変更可） */}
          <View style={styles.modePicker}>
            {(Object.keys(MODE_CONFIG) as (keyof typeof MODE_CONFIG)[]).map(m => (
              <TouchableOpacity
                key={m}
                style={[styles.modeBtn, trackingMode === m && styles.modeBtnActive]}
                onPress={() => !isTracking && setTrackingMode(m)}
                disabled={isTracking}
              >
                <Text style={styles.modeBtnText}>{MODE_CONFIG[m].icon}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </View>

      {/* メトリクス */}
      <View style={styles.metrics}>
        <View style={styles.metric}>
          <Text style={styles.metricValue}>{currentSpeed.toFixed(1)}</Text>
          <Text style={styles.metricLabel}>km/h</Text>
        </View>
        <View style={styles.metric}>
          <Text style={styles.metricValue}>{formatDuration(elapsed)}</Text>
          <Text style={styles.metricLabel}>経過時間</Text>
        </View>
        <View style={styles.metric}>
          <Text style={styles.metricValue}>{totalDist.toFixed(2)}</Text>
          <Text style={styles.metricLabel}>km</Text>
        </View>
      </View>

      <Text style={styles.points}>{currentPoints.length} ポイント記録済み</Text>
      <GpsSourceBadge />
      {storageError && <Text style={{ color: '#dc2626', textAlign: 'center', marginBottom: 8 }}>{storageError}</Text>}

      {/* ミニマップ */}
      <View style={styles.miniMapContainer}>
        <WebView
          ref={miniMapRef}
          source={{ html: MINI_MAP_HTML, baseUrl: 'https://localhost' }}
          style={styles.miniMap}
          javaScriptEnabled
          domStorageEnabled
          cacheEnabled
          cacheMode="LOAD_CACHE_ELSE_NETWORK"
          originWhitelist={['*']}
          mixedContentMode="always"
          onLoad={handleMiniMapLoad}
          overScrollMode="never"
          bounces={false}
          scrollEnabled={false}
        />
        {!isTracking && currentPoints.length === 0 && (
          <View style={styles.miniMapOverlay}>
            <Text style={styles.miniMapOverlayText}>記録開始すると軌跡が表示されます</Text>
          </View>
        )}
      </View>

      {!isTracking ? (
        <TouchableOpacity style={styles.startButton} onPress={currentPoints.length >= 2 ? () => setShowNameModal(true) : handleStart} disabled={isSaving}>
          <Text style={styles.startButtonText}>{isSaving ? '保存中…' : currentPoints.length >= 2 ? '保存を再試行' : '▶ 記録開始'}</Text>
        </TouchableOpacity>
      ) : (
        <View style={styles.trackingButtons}>
          <TouchableOpacity
            style={[styles.pauseButton, isPaused && styles.resumeButton]}
            disabled={isSaving}
            onPress={() => isPaused ? resumeTracking() : pauseTracking()}
          >
            <Text style={styles.pauseButtonText}>{isPaused ? '▶ 再開' : '⏸ 一時停止'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.stopButton} onPress={() => setShowNameModal(true)} disabled={isSaving}>
            <Text style={styles.stopButtonText}>■ 停止・保存</Text>
          </TouchableOpacity>
        </View>
      )}

      {isTracking && (
        <Text style={styles.bgNote}>
          {isPaused ? '⏸ 一時停止中 — 再開すると記録を続けます' : '画面をロックしても記録は継続されます'}
        </Text>
      )}

      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="記録画面の使い方" items={TRACK_HELP} />

      <Modal visible={showNameModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>ルート名を入力</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="例: 奥多摩ドライブ"
              placeholderTextColor="#9ca3af"
              value={routeName}
              onChangeText={setRouteName}
              autoFocus
            />
            <TouchableOpacity style={styles.modalButton} onPress={handleSave}>
              <Text style={styles.modalButtonText}>保存する</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowNameModal(false)}>
              <Text style={styles.modalCancel}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f4f6f9', padding: 24 },
  statusBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  helpBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#e5e7eb', justifyContent: 'center', alignItems: 'center' },
  helpBtnText: { fontSize: 13, color: '#6b7280', fontWeight: '700', lineHeight: 16 },
  statusRight: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 8 },
  modePicker: { flexDirection: 'row', gap: 4 },
  modeBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#e5e7eb', justifyContent: 'center', alignItems: 'center' },
  modeBtnActive: { backgroundColor: '#2563eb' },
  modeBtnText: { fontSize: 16 },
  statusDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: '#d1d5db', marginRight: 8 },
  statusDotActive: { backgroundColor: '#22c55e' },
  statusText: { color: '#6b7280', fontSize: 16, fontWeight: '500' },
  metrics: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 12, backgroundColor: '#fff', borderRadius: 16, padding: 20, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 3 },
  metric: { alignItems: 'center' },
  metricValue: { fontSize: 28, fontWeight: 'bold', color: '#1f2937' },
  metricLabel: { fontSize: 12, color: '#9ca3af', marginTop: 4 },
  points: { color: '#9ca3af', textAlign: 'center', marginBottom: 8, fontSize: 14 },
  gpsSource: { color: '#9ca3af', textAlign: 'center', marginTop: -4, marginBottom: 8, fontSize: 12 },
  gpsSourceLive: { color: '#16a34a', fontWeight: '600' },
  gpsRetry: { color: '#2563eb', fontWeight: '700' },
  miniMapContainer: { borderRadius: 14, overflow: 'hidden', height: 200, marginBottom: 16, borderWidth: 1, borderColor: '#e5e7eb' },
  miniMap: { flex: 1 },
  miniMapOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(244,246,249,0.7)', justifyContent: 'center', alignItems: 'center' },
  miniMapOverlayText: { color: '#9ca3af', fontSize: 13, textAlign: 'center' },
  startButton: {
    backgroundColor: '#22c55e', borderRadius: 60, height: 120, width: 120,
    alignSelf: 'center', justifyContent: 'center', alignItems: 'center',
    shadowColor: '#22c55e', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 12, elevation: 8,
  },
  startButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  trackingButtons: { flexDirection: 'row', alignSelf: 'center', gap: 16, alignItems: 'center' },
  pauseButton: {
    backgroundColor: '#f59e0b', borderRadius: 50, height: 90, width: 90,
    justifyContent: 'center', alignItems: 'center',
    shadowColor: '#f59e0b', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 10, elevation: 6,
  },
  resumeButton: { backgroundColor: '#22c55e', shadowColor: '#22c55e' },
  pauseButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 13, textAlign: 'center' },
  stopButton: {
    backgroundColor: '#ef4444', borderRadius: 60, height: 120, width: 120,
    justifyContent: 'center', alignItems: 'center',
    shadowColor: '#ef4444', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 12, elevation: 8,
  },
  stopButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 14, textAlign: 'center' },
  bgNote: { color: '#9ca3af', textAlign: 'center', marginTop: 20, fontSize: 13 },
  activeCarBadge: { backgroundColor: '#eff6ff', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  activeCarText: { color: '#2563eb', fontSize: 12, fontWeight: '600' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 32 },
  modalCard: { backgroundColor: '#fff', borderRadius: 16, padding: 24, shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.15, shadowRadius: 24, elevation: 10 },
  modalTitle: { color: '#1f2937', fontSize: 18, fontWeight: 'bold', marginBottom: 16 },
  modalInput: { backgroundColor: '#f8f9fa', color: '#1f2937', borderRadius: 10, padding: 14, marginBottom: 16, fontSize: 16, borderWidth: 1.5, borderColor: '#e8eaed' },
  modalButton: { backgroundColor: '#2563eb', borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12 },
  modalButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  modalCancel: { color: '#9ca3af', textAlign: 'center', fontSize: 14 },
  maintBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fffbeb', borderRadius: 12, padding: 12, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: '#f59e0b' },
  maintBannerOver: { backgroundColor: '#fef2f2', borderLeftColor: '#ef4444' },
  maintText: { color: '#92400e', fontWeight: '600', fontSize: 13, flex: 1 },
  maintTextOver: { color: '#b91c1c' },
  maintArrow: { color: '#9ca3af', fontSize: 20, marginLeft: 8 },
  pendingBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#e0f2fe', borderRadius: 12, padding: 12, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: '#0284c7' },
  pendingText: { color: '#075985', fontWeight: '600', fontSize: 13, flex: 1 },
  pendingBtn: { backgroundColor: '#0284c7', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14 },
  pendingBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  recoveryBanner: { backgroundColor: '#fef3c7', borderRadius: 12, padding: 14, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: '#f59e0b' },
  recoveryTitle: { color: '#92400e', fontWeight: '700', fontSize: 14, marginBottom: 2 },
  recoveryDesc: { color: '#78350f', fontSize: 12, marginBottom: 10 },
  recoveryButtons: { flexDirection: 'row', gap: 8 },
  recoveryResumeBtn: { flex: 1.4, backgroundColor: '#16a34a', borderRadius: 8, padding: 10, alignItems: 'center' },
  recoverySaveBtn: { flex: 1, backgroundColor: '#2563eb', borderRadius: 8, padding: 10, alignItems: 'center' },
  recoverySaveBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  recoveryDiscardBtn: { backgroundColor: '#f3f4f6', borderRadius: 8, padding: 10, paddingHorizontal: 16, alignItems: 'center' },
  recoveryDiscardBtnText: { color: '#6b7280', fontSize: 13 },
});
