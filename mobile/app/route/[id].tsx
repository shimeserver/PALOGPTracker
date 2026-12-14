import { useScreenStyles, type ScreenColors } from '../../src/components/drive/screenTheme';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DriveResult } from '../../src/components/drive/DriveResult';
import { visitedSpots } from '../../src/utils/driveResult';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Modal, TextInput, Alert, ScrollView, FlatList, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import WebView from 'react-native-webview';
import { getRoute, updateRoute } from '../../src/firebase/routes';
import { getUserTags, getUserCars, addFuelLog, getFuelLogs } from '../../src/firebase/cars';
import { loadCachedRoutes } from '../../src/utils/routeCache';
import { carForRoute, estimateFuelCost, formatYen, FuelCostEstimate } from '../../src/utils/carMetrics';
import { checkSegmentsForRoute } from '../../src/firebase/segments';
import { SegmentResult, formatSegmentResult, isSameAsBest } from '../../src/utils/segmentResults';
import { RoutePhoto, albumPhotosForRoute, mergeRoutePhotos, positionAt, PHOTO_WINDOW_MS } from '../../src/utils/routePhotos';
import { devicePhotosBetween, hasMediaAccess, requestMediaAccess } from '../../src/utils/galleryScan';
import { Landmark } from '../../src/types';
import { saveLandmark, getUserLandmarks, recordVisit, recordVisitOnly } from '../../src/firebase/landmarks';
import { Route, TrackingMode } from '../../src/types';
import { useAuthStore } from '../../src/store/authStore';
import { detectStops, matchStopsToLandmarks, StopCluster } from '../../src/utils/visitDetection';
import { SPOT_CATEGORIES, categorizeByName, categoryEmoji } from '../../src/utils/spotCategory';
import { fetchNearbyPois, NearbyPoi } from '../../src/utils/nearbyPoi';

function formatDate(ms: number) {
  return new Date(ms).toLocaleString('ja-JP');
}
function formatDuration(startMs: number, endMs: number) {
  const mins = Math.round((endMs - startMs) / 60000);
  if (mins < 60) return `${mins}分`;
  return `${Math.floor(mins / 60)}時間${mins % 60}分`;
}

const CATEGORIES = SPOT_CATEGORIES;

const makeMapHtml = (colors: ScreenColors) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
  <script src="file:///android_asset/leaflet.min.js"></script>
  <style>
    body,html,#map{margin:0;padding:0;width:100%;height:100%;overflow:hidden}
    .leaflet-control-attribution{font-size:9px}
    .pin-start{background:#22c55e;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:12px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);white-space:nowrap}
    .pin-end{background:#ef4444;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:12px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);white-space:nowrap}
    .pin-cursor{width:16px;height:16px;background:#4fc3f7;border:3px solid #fff;border-radius:50%;box-shadow:0 0 0 3px rgba(79,195,247,0.4)}
    ${colors.day ? '' : '.leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) saturate(.36) brightness(1.65)}'}
    .pin-stop{width:20px;height:20px;background:#3b82f6;border:3px solid #fff;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.4);cursor:pointer}
    .pin-lm{display:flex;flex-direction:column;align-items:center;cursor:pointer}
    .pin-lm-dot{width:28px;height:28px;background:#f59e0b;border:2.5px solid #fff;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 2px 6px rgba(0,0,0,0.3)}
    .pin-lm-fuel{background:#16a34a}
    .pin-photo{width:26px;height:26px;background:#fff;border:2px solid #f97316;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:13px;box-shadow:0 2px 6px rgba(0,0,0,0.35);position:relative}
    .pin-photo-n{position:absolute;top:-7px;right:-9px;background:#f97316;color:#fff;font-size:9px;font-weight:700;border-radius:8px;padding:0 4px;border:1.5px solid #fff}
    .pin-lm-label{background:rgba(255,255,255,0.95);color:#1f2937;font-size:9px;font-weight:600;padding:1px 5px;border-radius:6px;margin-top:1px;white-space:nowrap;max-width:80px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 3px rgba(0,0,0,0.15)}
  </style>
</head>
<body>
<div id="map"></div>
<script>
var map = L.map('map',{zoomControl:true}).setView([35.681236,139.767125],13);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
  attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  maxZoom:19
}).addTo(map);

var routeLine = null;
var startMarker = null;
var endMarker = null;
var cursorMarker = null;
var stopMarkers = [];
var lmMarkers = [];
var playbackPoints = null;

function makeIcon(cls){ return L.divIcon({html:'<div class="'+cls+'"></div>',className:'',iconAnchor:[20,10]}); }
function makeCursor(){ return L.divIcon({html:'<div class="pin-cursor"></div>',className:'',iconSize:[16,16],iconAnchor:[8,8]}); }
function makeStopIcon(){ return L.divIcon({html:'<div class="pin-stop"></div>',className:'',iconSize:[20,20],iconAnchor:[10,10]}); }

window.initRoute = function(points) {
  if(!points||points.length===0) return;
  var latlngs = points.map(function(p){return[p.lat,p.lng];});
  routeLine = L.polyline(latlngs,{color:'${colors.accent}',weight:4,opacity:0.9}).addTo(map);
  map.fitBounds(routeLine.getBounds(),{padding:[40,40]});
  startMarker = L.marker([points[0].lat,points[0].lng],{icon:makeIcon('pin-start')}).addTo(map);
  if(points.length>1){
    endMarker = L.marker([points[points.length-1].lat,points[points.length-1].lng],{icon:makeIcon('pin-end')}).addTo(map);
  }
};

function escHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
window.setLandmarks = function(landmarks) {
  lmMarkers.forEach(function(m){map.removeLayer(m);});
  lmMarkers = [];
  landmarks.forEach(function(lm){
    var isFuel = lm.category === 'ガソリンスタンド';
    var emoji = lm.emoji || '★';
    var dotCls = 'pin-lm-dot' + (isFuel ? ' pin-lm-fuel' : '');
    var short = lm.name.length > 8 ? lm.name.slice(0,8)+'…' : lm.name;
    var html = '<div class="pin-lm"><div class="'+dotCls+'">'+emoji+'</div><div class="pin-lm-label">'+escHtml(short)+'</div></div>';
    var icon = L.divIcon({html:html,className:'',iconSize:[80,42],iconAnchor:[40,34]});
    var m = L.marker([lm.lat,lm.lng],{icon:icon}).addTo(map);
    m.on('click',function(){
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type:'tapLandmark',id:lm.id,name:lm.name,category:lm.category,lat:lm.lat,lng:lm.lng
      }));
    });
    lmMarkers.push(m);
  });
};

window.setStopCandidates = function(stops) {
  stopMarkers.forEach(function(m){map.removeLayer(m);});
  stopMarkers = [];
  stops.forEach(function(stop){
    var m = L.marker([stop.lat,stop.lng],{icon:makeStopIcon()}).addTo(map);
    m.bindPopup(
      '<b style="font-size:13px">🔵 未登録スポット候補</b><br>' +
      '<span style="font-size:11px;color:#6b7280">' + Math.round(stop.durationMs/60000) + '分滞在</span><br>' +
      '<span style="font-size:11px;color:#2563eb">タップしてスポット追加</span>',
      {maxWidth:200}
    );
    m.on('click', function(){
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'addStop',
        lat: stop.lat,
        lng: stop.lng,
        durationMs: stop.durationMs
      }));
    });
    stopMarkers.push(m);
  });
};

var photoMarkers = [];
window.setPhotos = function(photos) {
  photoMarkers.forEach(function(m){map.removeLayer(m);});
  photoMarkers = [];
  photos.forEach(function(p){
    var html = '<div class="pin-photo">📷' + (p.n > 1 ? '<span class="pin-photo-n">' + p.n + '</span>' : '') + '</div>';
    var icon = L.divIcon({html:html,className:'',iconSize:[26,26],iconAnchor:[13,13]});
    var m = L.marker([p.lat,p.lng],{icon:icon,zIndexOffset:500}).addTo(map);
    m.on('click',function(){ window.ReactNativeWebView.postMessage(JSON.stringify({type:'tapPhoto',i:p.i})); });
    photoMarkers.push(m);
  });
};
window.focusPoint = function(lat,lng){ map.setView([lat,lng], Math.max(map.getZoom(), 15)); };

window.startPlayback = function(points) {
  playbackPoints = points;
  if(endMarker){ endMarker.remove(); endMarker=null; }
};

window.updatePlayback = function(index) {
  if(!playbackPoints) return;
  var slice = playbackPoints.slice(0, index+1);
  var latlngs = slice.map(function(p){return[p.lat,p.lng];});
  if(routeLine) routeLine.setLatLngs(latlngs);
  var cur = playbackPoints[index];
  if(!cursorMarker){
    cursorMarker = L.marker([cur.lat,cur.lng],{icon:makeCursor(),zIndexOffset:1000}).addTo(map);
  } else {
    cursorMarker.setLatLng([cur.lat,cur.lng]);
  }
  map.panTo([cur.lat,cur.lng],{animate:true,duration:0.2});
};

window.resetPlayback = function(points) {
  if(!points||points.length===0) return;
  var latlngs = points.map(function(p){return[p.lat,p.lng];});
  if(routeLine) routeLine.setLatLngs(latlngs);
  if(cursorMarker){ cursorMarker.remove(); cursorMarker=null; }
  if(!endMarker && points.length>1){
    endMarker = L.marker([points[points.length-1].lat,points[points.length-1].lng],{icon:makeIcon('pin-end')}).addTo(map);
  }
  map.fitBounds(L.polyline(latlngs).getBounds(),{padding:[40,40]});
};
</script>
</body>
</html>`;

export default function RouteDetailScreen() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const mapHtml = useMemo(() => makeMapHtml(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuthStore();
  const webviewRef = useRef<WebView>(null);
  const initialized = useRef(false);
  const [route, setRoute] = useState<Route | null>(null);
  const [loading, setLoading] = useState(true);
  const [playback, setPlayback] = useState(false);
  const [playIndex, setPlayIndex] = useState(0);
  const playRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 未登録スポット候補
  const [stopCandidates, setStopCandidates] = useState<StopCluster[]>([]);
  const [addStopModal, setAddStopModal] = useState<{ lat: number; lng: number; durationMs: number } | null>(null);
  const [newSpotName, setNewSpotName] = useState('');
  const [newSpotCategory, setNewSpotCategory] = useState('その他');
  const [saving, setSaving] = useState(false);
  const [nearbyPois, setNearbyPois] = useState<NearbyPoi[]>([]);
  const poiReqIdRef = useRef(0);

  // 名前変更
  const [renameModal, setRenameModal] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  // 給油モーダル
  const [fuelModal, setFuelModal] = useState<{ name: string; lat: number; lng: number } | null>(null);
  const [fuelForm, setFuelForm] = useState({ liters: '', pricePerLiter: '', totalCost: '', isFull: true, notes: '' });
  const [fuelCarId, setFuelCarId] = useState('');
  const [fuelTimestamp, setFuelTimestamp] = useState(0);
  const [savingFuel, setSavingFuel] = useState(false);
  const [userCars, setUserCars] = useState<{ id: string; nickname: string; tagId?: string }[]>([]);

  // モード／タグ編集
  const [editModeModal, setEditModeModal] = useState(false);
  const [editMode, setEditMode] = useState<TrackingMode>('car');
  const [editTagId, setEditTagId] = useState<string | null>(null);
  const [userTags, setUserTags] = useState<{ id: string; name: string; color: string }[]>([]);
  const [savingMode, setSavingMode] = useState(false);

  // ガソリン代の目安（車・燃費・単価が揃わなければ null）
  const [fuelCost, setFuelCost] = useState<FuelCostEstimate | null>(null);
  const [fuelReload, setFuelReload] = useState(0);
  // このルートが通った区間のタイム（Web の「⏱ 区間」で登録した区間）
  const [segResults, setSegResults] = useState<SegmentResult[]>([]);
  // このドライブ中に撮った写真（スポットのアルバム＋スマホの写真）
  const [allLandmarks, setAllLandmarks] = useState<Landmark[] | null>(null);
  const [showResult, setShowResult] = useState(false);
  const resultSpots = useMemo(() => {
    if (!showResult || !route || !allLandmarks) return null;
    return visitedSpots(detectStops(route.points), allLandmarks, route.startTime, route.endTime);
  }, [showResult, route, allLandmarks]);
  const [mediaGranted, setMediaGranted] = useState<boolean | null>(null);
  const [routePhotos, setRoutePhotos] = useState<RoutePhoto[]>([]);
  const [photoViewer, setPhotoViewer] = useState<number | null>(null);
  const photoMarkersRef = useRef('[]');
  const { width: screenW, height: screenH } = useWindowDimensions();

  useEffect(() => {
    if (!id) return;
    getRoute(id).then(r => { setRoute(r); setLoading(false); });
  }, [id]);

  useEffect(() => {
    if (!user) return;
    getUserTags(user.uid).then(setUserTags).catch(() => {});
  }, [user]);

  // ガソリン代の目安 = 距離 ÷ その車の平均燃費（満タン法）× ルート当時の単価
  useEffect(() => {
    if (!route || !user) return;
    let alive = true;
    (async () => {
      try {
        const [cars, tags, cache] = await Promise.all([getUserCars(user.uid), getUserTags(user.uid), loadCachedRoutes(user.uid)]);
        const hit = carForRoute(route, cars, tags);
        if (!hit) { if (alive) setFuelCost(null); return; }
        const logs = await getFuelLogs(hit.car.id);
        // 燃費の距離はルート一覧のキャッシュから（このルートがまだ入っていなければ足す）
        const all = cache?.routes ?? [];
        const routes = all.some(r => r.id === route.id) ? all : [...all, route];
        if (alive) setFuelCost(estimateFuelCost(route, hit.car, hit.assumed, logs, routes, tags));
      } catch {
        if (alive) setFuelCost(null);
      }
    })();
    return () => { alive = false; };
  }, [route?.id, route?.tags?.join(','), route?.mode, route?.totalDistance, user?.uid, fuelReload]);

  useEffect(() => {
    if (!route || !user || route.points.length < 2) { setSegResults([]); return; }
    let alive = true;
    checkSegmentsForRoute(user.uid, route.points, route.id, 8000).then(r => { if (alive) setSegResults(r); });
    return () => { alive = false; };
  }, [route?.id, route?.points.length, user?.uid]);

  // ルート読み込み後に停車クラスタ解析＋ランドマーク表示
  useEffect(() => {
    if (!route || !user) return;
    const stops = detectStops(route.points);
    getUserLandmarks(user.uid).then(landmarks => {
      setAllLandmarks(landmarks);
      // 停車候補（未登録スポット）
      if (stops.length > 0) {
        const { unmatchedStops } = matchStopsToLandmarks(stops, landmarks);
        setStopCandidates(unmatchedStops);
        if (initialized.current && unmatchedStops.length > 0) {
          webviewRef.current?.injectJavaScript(`window.setStopCandidates(${JSON.stringify(unmatchedStops)});true;`);
        }
      }
      // ランドマーク表示
      const lmData = landmarks.map(lm => ({ id: lm.id, name: lm.name, category: lm.category, lat: lm.lat, lng: lm.lng, emoji: categoryEmoji(lm.category) }));
      if (initialized.current) {
        webviewRef.current?.injectJavaScript(`window.setLandmarks(${JSON.stringify(lmData)});true;`);
      }
    }).catch(() => {});
  }, [route, user]);

  useEffect(() => { hasMediaAccess().then(setMediaGranted); }, []);

  useEffect(() => {
    if (!route || route.points.length === 0 || !allLandmarks) return;
    let alive = true;
    (async () => {
      const album = albumPhotosForRoute(route.points, allLandmarks);
      let device: RoutePhoto[] = [];
      if (mediaGranted) {
        const from = route.points[0].timestamp - PHOTO_WINDOW_MS;
        const to = route.points[route.points.length - 1].timestamp + PHOTO_WINDOW_MS;
        const found = await devicePhotosBetween(from, to).catch(() => []);
        device = found.flatMap(d => {
          // 写真の位置情報 → 無ければ撮影時刻のルート上の位置
          const pos = d.lat != null && d.lng != null ? { lat: d.lat, lng: d.lng } : positionAt(route.points, d.takenAt);
          return pos ? [{ key: `d:${d.id}`, url: d.uri, thumb: d.uri, takenAt: d.takenAt, lat: pos.lat, lng: pos.lng, source: 'device' as const, sourceId: d.id }] : [];
        });
      }
      if (alive) setRoutePhotos(mergeRoutePhotos(album, device));
    })();
    return () => { alive = false; };
  }, [route?.id, route?.points.length, allLandmarks, mediaGranted]);

  // 地図に写真のピン（同じ場所の写真はまとめる）
  useEffect(() => {
    const groups: { lat: number; lng: number; i: number; n: number }[] = [];
    routePhotos.forEach((p, i) => {
      const g = groups.find(x => Math.abs(x.lat - p.lat) < 0.0004 && Math.abs(x.lng - p.lng) < 0.0005);
      if (g) g.n++; else groups.push({ lat: p.lat, lng: p.lng, i, n: 1 });
    });
    photoMarkersRef.current = JSON.stringify(groups);
    if (initialized.current) webviewRef.current?.injectJavaScript(`window.setPhotos(${photoMarkersRef.current});true;`);
  }, [routePhotos]);

  const openPhoto = (i: number) => {
    const p = routePhotos[i];
    if (!p) return;
    setPhotoViewer(i);
    webviewRef.current?.injectJavaScript(`window.focusPoint(${p.lat},${p.lng});true;`);
  };

  const handleLoad = () => {
    initialized.current = true;
    if (photoMarkersRef.current !== '[]') webviewRef.current?.injectJavaScript(`window.setPhotos(${photoMarkersRef.current});true;`);
    if (!route) return; // route未着なら useEffect([route]) が後で送る
    const pts = JSON.stringify(route.points);
    webviewRef.current?.injectJavaScript(`window.initRoute(${pts});true;`);
    if (stopCandidates.length > 0) {
      webviewRef.current?.injectJavaScript(`window.setStopCandidates(${JSON.stringify(stopCandidates)});true;`);
    }
  };

  useEffect(() => {
    if (route && initialized.current) {
      webviewRef.current?.injectJavaScript(`window.initRoute(${JSON.stringify(route.points)});true;`);
      // WebViewロード後にrouteが到着したケース: stopCandidatesはまだ空なので
      // useEffect([route, user]) 内の matchStopsToLandmarks 完了後に送られる
    }
  }, [route]);

  const handleWebViewMessage = (event: { nativeEvent: { data: string } }) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'addStop') {
        setAddStopModal({ lat: msg.lat, lng: msg.lng, durationMs: msg.durationMs });
        setNewSpotName('');
        setNewSpotCategory('その他');
        // 近隣施設候補を取得（タップで名前・カテゴリ自動入力）。
        // 別の停車ピンを素早くタップした場合に古いレスポンスで上書きしないようトークンで守る
        const reqId = ++poiReqIdRef.current;
        setNearbyPois([]);
        fetchNearbyPois(msg.lat, msg.lng)
          .then(pois => { if (poiReqIdRef.current === reqId) setNearbyPois(pois); })
          .catch(() => {});
      } else if (msg.type === 'tapLandmark' && msg.category === 'ガソリンスタンド' && route) {
        openFuelModal(msg);
      } else if (msg.type === 'tapPhoto' && typeof msg.i === 'number') {
        setPhotoViewer(msg.i);
      }
    } catch {}
  };

  const openFuelModal = async (lm: { name: string; lat: number; lng: number }) => {
    if (!user || !route) return;
    // 愛車を自動取得・特定
    let cars = userCars;
    if (cars.length === 0) {
      try { cars = await getUserCars(user.uid); setUserCars(cars); } catch {}
    }
    const tagId = route.tags?.[0];
    const matched = cars.find(c => c.tagId === tagId);
    setFuelCarId(matched?.id ?? (cars.length === 1 ? (cars[0].id ?? '') : ''));
    // タイムスタンプ: 停車クラスタ中間 > 最近傍GPS点
    let ts = route.startTime;
    const stops = detectStops(route.points);
    const cosLat = Math.cos((lm.lat * Math.PI) / 180); // 経度は緯度により縮む
    let usedStop = false;
    for (const stop of stops) {
      const dLat = stop.lat - lm.lat, dLng = (stop.lng - lm.lng) * cosLat;
      const d = Math.sqrt(dLat ** 2 + dLng ** 2) * 111;
      if (d < 0.2) { ts = Math.round((stop.startTime + stop.endTime) / 2); usedStop = true; break; }
    }
    if (!usedStop) {
      let minD = Infinity;
      for (const pt of route.points) {
        const dLat = pt.lat - lm.lat, dLng = (pt.lng - lm.lng) * cosLat;
        const d = dLat ** 2 + dLng ** 2;
        if (d < minD) { minD = d; ts = pt.timestamp; }
      }
    }
    setFuelTimestamp(ts);
    setFuelForm({ liters: '', pricePerLiter: '', totalCost: '', isFull: true, notes: '' });
    setFuelModal(lm);
  };

  const handleSaveFuel = async () => {
    if (!fuelCarId || !fuelForm.liters) return;
    const liters = parseFloat(fuelForm.liters);
    if (isNaN(liters) || liters <= 0) { Alert.alert('エラー', '給油量を正しく入力してください'); return; }
    setSavingFuel(true);
    try {
      const pricePerLiter = fuelForm.pricePerLiter ? parseFloat(fuelForm.pricePerLiter) : undefined;
      const totalCost = fuelForm.totalCost ? parseFloat(fuelForm.totalCost)
        : (pricePerLiter ? pricePerLiter * liters : undefined);
      const logData: Omit<import('../../src/types').FuelLog, 'id' | 'carId'> = {
        timestamp: fuelTimestamp,
        liters,
        isFull: fuelForm.isFull,
        ...(pricePerLiter !== undefined && { pricePerLiter }),
        ...(totalCost !== undefined && { totalCost }),
        ...(fuelForm.notes.trim() && { notes: fuelForm.notes.trim() }),
      };
      await addFuelLog(fuelCarId, logData);
      setFuelReload(n => n + 1);
      setFuelModal(null);
      Alert.alert('完了', `⛽ ${fuelModal?.name} の給油記録を保存しました`);
    } catch (e: any) {
      Alert.alert('エラー', e.message ?? '保存に失敗しました');
    } finally {
      setSavingFuel(false);
    }
  };

  const handleSaveRename = async () => {
    if (!route?.id) return;
    const name = renameValue.trim();
    if (!name) return;
    setSavingRename(true);
    try {
      await updateRoute(route.id, { name });
      setRoute(r => r ? { ...r, name } : r);
      setRenameModal(false);
    } catch {
      Alert.alert('エラー', '名前の変更に失敗しました');
    } finally {
      setSavingRename(false);
    }
  };

  const handleOpenEditMode = () => {
    if (!route) return;
    setEditMode((route.mode ?? 'car') as TrackingMode);
    setEditTagId(route.tags?.[0] ?? null);
    setEditModeModal(true);
  };

  const handleSaveMode = async () => {
    if (!route?.id) return;
    setSavingMode(true);
    try {
      const tags = editTagId ? [editTagId] : [];
      await updateRoute(route.id, { mode: editMode, tags });
      setRoute(r => r ? { ...r, mode: editMode, tags } : r);
      setEditModeModal(false);
    } catch {
      Alert.alert('エラー', '更新に失敗しました');
    } finally {
      setSavingMode(false);
    }
  };

  const handleSaveSpot = async () => {
    if (!user || !addStopModal || !newSpotName.trim()) return;
    setSaving(true);
    try {
      const now = Date.now();
      const visitedAt = stopCandidates.find(s => s.lat === addStopModal.lat && s.lng === addStopModal.lng)?.startTime ?? now;
      const landmark = {
        userId: user.uid,
        name: newSpotName.trim(),
        category: newSpotCategory,
        lat: addStopModal.lat,
        lng: addStopModal.lng,
        description: '',
        photos: [],
        visitCount: 1,
        firstVisit: visitedAt,
        lastVisit: visitedAt,
        createdAt: now,
      };
      const landmarkId = await saveLandmark(landmark);
      // visitsサブコレクションに初回来訪ドキュメントを作成（visitCount:1と一致）
      // recordVisitはincrementするため直接visits追加のみ行う
      await recordVisitOnly(landmarkId, { landmarkId, userId: user.uid, timestamp: visitedAt, routeId: id ?? undefined });
      setAllLandmarks(previous => [{ ...landmark, id: landmarkId }, ...(previous ?? [])]);
      // 保存済み候補を除去してマップから消す
      const remaining = stopCandidates.filter(s => s.lat !== addStopModal.lat || s.lng !== addStopModal.lng);
      setStopCandidates(remaining);
      webviewRef.current?.injectJavaScript(`window.setStopCandidates(${JSON.stringify(remaining)});true;`);
      setAddStopModal(null);
      Alert.alert('追加完了', `「${newSpotName.trim()}」をスポットに追加しました`);
    } catch {
      Alert.alert('エラー', 'スポットの保存に失敗しました');
    } finally {
      setSaving(false);
    }
  };

  const startPlayback = () => {
    if (!route) return;
    const pts = JSON.stringify(route.points);
    webviewRef.current?.injectJavaScript(`window.startPlayback(${pts});true;`);
    setPlayIndex(0);
    setPlayback(true);
    playRef.current = setInterval(() => {
      setPlayIndex(i => {
        const next = i + 1;
        if (next >= route.points.length) {
          clearInterval(playRef.current!);
          setPlayback(false);
          return i;
        }
        webviewRef.current?.injectJavaScript(`window.updatePlayback(${next});true;`);
        return next;
      });
    }, 100);
  };

  const stopPlayback = () => {
    if (playRef.current) clearInterval(playRef.current);
    setPlayback(false);
    if (route) {
      webviewRef.current?.injectJavaScript(`window.resetPlayback(${JSON.stringify(route.points)});true;`);
    }
  };

  useEffect(() => {
    return () => { if (playRef.current) clearInterval(playRef.current); };
  }, []);

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={colors.accent} size="large" /></View>;
  }
  if (!route) {
    return <View style={styles.center}><Text style={styles.errorText}>ルートが見つかりません</Text></View>;
  }

  const currentPlayPoint = route.points[playIndex];

  return (
    <View style={styles.container}>
      <WebView
        ref={webviewRef}
        source={{ html: mapHtml, baseUrl: 'https://localhost' }}
        style={styles.map}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        cacheMode="LOAD_CACHE_ELSE_NETWORK"
        originWhitelist={['*']}
        mixedContentMode="always"
        onLoad={handleLoad}
        onMessage={handleWebViewMessage}
        overScrollMode="never"
        bounces={false}
      />

      {stopCandidates.length > 0 && (
        <View style={styles.stopBadge}>
          <Text style={styles.stopBadgeText}>🔵 {stopCandidates.length}か所の未登録スポット候補（ピンをタップ）</Text>
        </View>
      )}

      <View style={styles.panel}>
        <TouchableOpacity onPress={() => { setRenameValue(route.name); setRenameModal(true); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={styles.routeName} numberOfLines={1}>{route.name}</Text>
          <Text style={{ color: colors.accent, fontSize: 14 }}>✏️</Text>
        </TouchableOpacity>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4, gap: 10 }}>
          <Text style={styles.routeDate}>{formatDate(route.startTime)}</Text>
          <TouchableOpacity onPress={handleOpenEditMode} style={{ backgroundColor: colors.tint, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3 }}>
            <Text style={{ color: colors.accent, fontSize: 12 }}>
              {route.mode === 'walk' ? '🚶' : route.mode === 'bicycle' ? '🚲' : '🚗'} 変更
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => { setLoading(true); getRoute(id!).then(r => { setRoute(r); setLoading(false); initialized.current = false; }); }} style={{ backgroundColor: colors.tint, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3 }}>
            <Text style={{ color: colors.accent, fontSize: 12 }}>🔄</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.metrics}>
          <View style={styles.metric}>
            <Text style={styles.metricVal}>{route.totalDistance.toFixed(1)}</Text>
            <Text style={styles.metricLbl}>km</Text>
          </View>
          <View style={styles.metric}>
            <Text style={styles.metricVal}>{route.avgSpeed.toFixed(0)}</Text>
            <Text style={styles.metricLbl}>平均km/h</Text>
          </View>
          <View style={styles.metric}>
            <Text style={styles.metricVal}>{route.maxSpeed.toFixed(0)}</Text>
            <Text style={styles.metricLbl}>最高km/h</Text>
          </View>
          <View style={styles.metric}>
            <Text style={styles.metricVal}>{formatDuration(route.startTime, route.endTime)}</Text>
            <Text style={styles.metricLbl}>時間</Text>
          </View>
        </View>

        {fuelCost && (
          <TouchableOpacity
            style={styles.fuelCostRow}
            activeOpacity={0.7}
            onPress={() => {
              const d = new Date(fuelCost.priceAt);
              const lines = [
                `${route.totalDistance.toFixed(1)}km ÷ ${fuelCost.kmPerL.toFixed(1)}km/L ≒ ${fuelCost.liters.toFixed(1)}L`,
                `× ${Math.round(fuelCost.pricePerLiter)}円/L（${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}の給油）`,
                `≒ 約${formatYen(fuelCost.yen)}`,
                '',
                `燃費は「${fuelCost.carName}」の給油記録（満タン法）の平均です。`,
              ];
              if (fuelCost.assumedCar) lines.push('このルートには車タグが無いため、登録されている唯一の車で計算しています。');
              Alert.alert('⛽ ガソリン代の目安', lines.join('\n'));
            }}
          >
            <Text style={styles.fuelCostText}>
              ⛽ ガソリン代の目安 <Text style={styles.fuelCostYen}>約{formatYen(fuelCost.yen)}</Text>
            </Text>
            <Text style={styles.fuelCostSub}>{fuelCost.carName} {fuelCost.kmPerL.toFixed(1)}km/L × {Math.round(fuelCost.pricePerLiter)}円/L</Text>
          </TouchableOpacity>
        )}

        {segResults.length > 0 && (
          <View style={styles.segBox}>
            <Text style={styles.segTitle}>⏱ 区間タイム</Text>
            {segResults.map(r => (
              <Text key={`${r.segment.id}-${r.reverse}`} style={[styles.segLine, (r.isNewBest || isSameAsBest(r)) && styles.segLineBest]}>
                {formatSegmentResult(r)}
              </Text>
            ))}
          </View>
        )}

        {(routePhotos.length > 0 || mediaGranted === false) && (
          <View style={styles.photoBox}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: routePhotos.length > 0 ? 8 : 0 }}>
              <Text style={[styles.segTitle, { flex: 1, marginBottom: 0 }]}>📸 このドライブの写真{routePhotos.length > 0 ? `（${routePhotos.length}枚）` : ''}</Text>
              {mediaGranted === false && (
                <TouchableOpacity onPress={async () => { const a = await requestMediaAccess().catch(() => 'denied'); setMediaGranted(a !== 'denied'); }}>
                  <Text style={{ color: colors.accent, fontSize: 12 }}>スマホの写真も表示</Text>
                </TouchableOpacity>
              )}
            </View>
            {routePhotos.length > 0 && (
              <FlatList
                horizontal
                data={routePhotos}
                keyExtractor={p => p.key}
                showsHorizontalScrollIndicator={false}
                initialNumToRender={8}
                renderItem={({ item, index }) => (
                  <TouchableOpacity onPress={() => openPhoto(index)} activeOpacity={0.8} style={{ marginRight: 6 }}>
                    <Image source={{ uri: item.thumb }} style={styles.photoThumb} contentFit="cover" cachePolicy="memory-disk" recyclingKey={item.key} />
                    <Text style={styles.photoTime}>{new Date(item.takenAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</Text>
                  </TouchableOpacity>
                )}
              />
            )}
          </View>
        )}

        <Modal visible={photoViewer != null} animationType="fade" onRequestClose={() => setPhotoViewer(null)}>
          <View style={{ flex: 1, backgroundColor: '#000' }}>
            {photoViewer != null && routePhotos[photoViewer] && (
              <>
                <FlatList
                  data={routePhotos}
                  horizontal
                  pagingEnabled
                  initialScrollIndex={photoViewer}
                  getItemLayout={(_, i) => ({ length: screenW, offset: screenW * i, index: i })}
                  keyExtractor={p => p.key}
                  showsHorizontalScrollIndicator={false}
                  onMomentumScrollEnd={e => setPhotoViewer(Math.round(e.nativeEvent.contentOffset.x / screenW))}
                  renderItem={({ item }) => (
                    <Image source={{ uri: item.url }} placeholder={item.thumb !== item.url ? { uri: item.thumb } : undefined} placeholderContentFit="contain"
                      style={{ width: screenW, height: screenH }} contentFit="contain" cachePolicy="memory-disk" />
                  )}
                />
                <View style={styles.viewerTop}>
                  <Text style={styles.viewerText} numberOfLines={1}>
                    {new Date(routePhotos[photoViewer].takenAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {routePhotos[photoViewer].spotName ? `  ⭐ ${routePhotos[photoViewer].spotName}` : ''}
                    {'  '}{photoViewer + 1} / {routePhotos.length}
                  </Text>
                  <TouchableOpacity onPress={() => setPhotoViewer(null)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                    <Text style={[styles.viewerText, { fontSize: 22 }]}>✕</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </Modal>

        {playback ? (
          <View style={styles.playbackRow}>
            <Text style={styles.playbackInfo}>
              {Math.round((playIndex / route.points.length) * 100)}%{'  '}{currentPlayPoint?.speed.toFixed(0)}km/h
            </Text>
            <TouchableOpacity style={styles.stopBtn} onPress={stopPlayback}>
              <Text style={styles.stopBtnText}>■ 停止</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <TouchableOpacity style={[styles.playBtn, { flex: 1, paddingHorizontal: 4 }]} onPress={startPlayback}>
              <Text style={styles.playBtnText}>▶ ルートを再生</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.playBtn, { flex: 1, backgroundColor: colors.tint }]} onPress={() => setShowResult(true)}>
              <Text style={[styles.playBtnText, { color: colors.accent }]}>リザルト</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {showResult && (
        <DriveResult replay onClose={() => setShowResult(false)}
          data={{ route, spots: resultSpots, segments: segResults, car: userCars.find(c => c.tagId && route.tags?.includes(c.tagId))?.nickname }} />
      )}
      {/* スポット追加モーダル */}
      <Modal visible={!!addStopModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>スポットを追加</Text>
            {addStopModal && (
              <Text style={styles.modalSub}>{Math.round(addStopModal.durationMs / 60000)}分滞在したエリア</Text>
            )}
            {nearbyPois.length > 0 && (
              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: colors.sub, fontSize: 11, fontWeight: '600', marginBottom: 6 }}>📍 近くの施設（タップで自動入力）</Text>
                <View style={{ maxHeight: 130, borderWidth: 1, borderColor: colors.edge, borderRadius: 8 }}>
                  <ScrollView>
                    {nearbyPois.map((p, i) => (
                      <TouchableOpacity
                        key={`${p.name}-${i}`}
                        onPress={() => { setNewSpotName(p.name); setNewSpotCategory(p.category); }}
                        style={{ paddingVertical: 8, paddingHorizontal: 10, borderBottomWidth: 1, borderBottomColor: colors.edge, backgroundColor: newSpotName === p.name ? colors.tint : colors.panel }}
                      >
                        <Text style={{ fontSize: 13, color: colors.fg }}>
                          {categoryEmoji(p.category)} {p.name}
                          <Text style={{ color: colors.sub, fontSize: 11 }}>  {p.distM}m</Text>
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              </View>
            )}
            <TextInput placeholderTextColor={colors.sub}
              style={styles.input}
              placeholder="スポット名"
              value={newSpotName}
              onChangeText={(v) => { setNewSpotName(v); const c = categorizeByName(v); if (c) setNewSpotCategory(c); }}
              autoFocus
            />
            <Text style={styles.catLabel}>カテゴリ</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.catScroll}>
              {CATEGORIES.map(cat => (
                <TouchableOpacity
                  key={cat}
                  style={[styles.catBtn, newSpotCategory === cat && styles.catBtnActive]}
                  onPress={() => setNewSpotCategory(cat)}
                >
                  <Text style={[styles.catBtnText, newSpotCategory === cat && styles.catBtnTextActive]}>{cat}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setAddStopModal(null)}>
                <Text style={styles.cancelBtnText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, (!newSpotName.trim() || saving) && styles.saveBtnDisabled]}
                onPress={handleSaveSpot}
                disabled={!newSpotName.trim() || saving}
              >
                <Text style={styles.saveBtnText}>{saving ? '保存中...' : '追加'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* 給油記録モーダル */}
      <Modal visible={!!fuelModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <ScrollView>
            <View style={[styles.modalCard, { maxHeight: '90%' }]}>
              <Text style={styles.modalTitle}>⛽ 給油記録</Text>
              <Text style={{ color: colors.sub, fontSize: 13, marginBottom: 4 }}>{fuelModal?.name}</Text>
              <Text style={{ color: colors.sub, fontSize: 11, marginBottom: 16 }}>
                🕐 {new Date(fuelTimestamp).toLocaleString('ja-JP')}
              </Text>
              {/* 愛車の選択（複数ある場合や自動特定できない場合に選べる） */}
              {userCars.length > 0 && (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ color: colors.sub, fontSize: 12, marginBottom: 6 }}>
                    愛車{!fuelCarId ? ' — 選択してください' : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {userCars.map(c => (
                      <TouchableOpacity key={c.id} onPress={() => setFuelCarId(c.id ?? '')}
                        style={{
                          paddingVertical: 6, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1.5,
                          borderColor: fuelCarId === c.id ? colors.success : colors.edge,
                          backgroundColor: fuelCarId === c.id ? colors.successBg : colors.panel,
                        }}>
                        <Text style={{ color: fuelCarId === c.id ? colors.success : colors.sub, fontSize: 13, fontWeight: fuelCarId === c.id ? '700' : '400' }}>
                          🚗 {c.nickname}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.sub, fontSize: 12, marginBottom: 4 }}>給油量 (L) *</Text>
                  <TextInput style={styles.modalInput} placeholder="例: 45.5" placeholderTextColor={colors.sub}
                    keyboardType="decimal-pad" value={fuelForm.liters}
                    onChangeText={v => setFuelForm(f => ({ ...f, liters: v }))} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.sub, fontSize: 12, marginBottom: 4 }}>単価 (円/L)</Text>
                  <TextInput style={styles.modalInput} placeholder="例: 165" placeholderTextColor={colors.sub}
                    keyboardType="decimal-pad" value={fuelForm.pricePerLiter}
                    onChangeText={v => setFuelForm(f => ({ ...f, pricePerLiter: v }))} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.sub, fontSize: 12, marginBottom: 4 }}>合計 (円)</Text>
                  <TextInput style={styles.modalInput} placeholder="例: 7500" placeholderTextColor={colors.sub}
                    keyboardType="decimal-pad" value={fuelForm.totalCost}
                    onChangeText={v => setFuelForm(f => ({ ...f, totalCost: v }))} />
                </View>
              </View>
              <TouchableOpacity onPress={() => setFuelForm(f => ({ ...f, isFull: !f.isFull }))}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <View style={{ width: 20, height: 20, borderRadius: 4, borderWidth: 2, borderColor: fuelForm.isFull ? colors.accent : colors.edge, backgroundColor: fuelForm.isFull ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {fuelForm.isFull && <Text style={{ color: colors.onAccent, fontSize: 12 }}>✓</Text>}
                </View>
                <Text style={{ color: colors.fg, fontSize: 14 }}>満タン給油</Text>
              </TouchableOpacity>
              <TextInput style={styles.modalInput} placeholder="メモ（任意）" placeholderTextColor={colors.sub}
                value={fuelForm.notes} onChangeText={v => setFuelForm(f => ({ ...f, notes: v }))} />
              <TouchableOpacity style={[styles.modalButton, { backgroundColor: (!fuelCarId || !fuelForm.liters) ? colors.sub : colors.accent, marginTop: 16 }]}
                onPress={handleSaveFuel} disabled={savingFuel || !fuelForm.liters || !fuelCarId}>
                <Text style={styles.modalButtonText}>{savingFuel ? '保存中...' : !fuelCarId ? '愛車を選択してください' : '⛽ 給油記録を保存'}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setFuelModal(null)}>
                <Text style={styles.modalCancel}>キャンセル</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* 名前変更モーダル */}
      <Modal visible={renameModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>ルート名を変更</Text>
            <TextInput placeholderTextColor={colors.sub}
              style={styles.input}
              value={renameValue}
              onChangeText={setRenameValue}
              placeholder="ルート名"
              autoFocus
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setRenameModal(false)}>
                <Text style={styles.cancelBtnText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, (!renameValue.trim() || savingRename) && styles.saveBtnDisabled]}
                onPress={handleSaveRename}
                disabled={!renameValue.trim() || savingRename}
              >
                <Text style={styles.saveBtnText}>{savingRename ? '保存中...' : '保存'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* モード／タグ編集モーダル */}
      <Modal visible={editModeModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>移動モードを変更</Text>
            <View style={{ flexDirection: 'row', gap: 10, marginBottom: 20 }}>
              {([['car', '🚗 車'], ['walk', '🚶 徒歩'], ['bicycle', '🚲 自転車']] as [TrackingMode, string][]).map(([m, label]) => (
                <TouchableOpacity
                  key={m}
                  style={[styles.catBtn, { flex: 1, alignItems: 'center' }, editMode === m && styles.catBtnActive]}
                  onPress={() => setEditMode(m)}
                >
                  <Text style={[styles.catBtnText, editMode === m && styles.catBtnTextActive]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {userTags.length > 0 && (
              <>
                <Text style={styles.catLabel}>タグ（車）</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 20 }}>
                  <TouchableOpacity
                    style={[styles.catBtn, !editTagId && styles.catBtnActive]}
                    onPress={() => setEditTagId(null)}
                  >
                    <Text style={[styles.catBtnText, !editTagId && styles.catBtnTextActive]}>なし</Text>
                  </TouchableOpacity>
                  {userTags.map(tag => (
                    <TouchableOpacity
                      key={tag.id}
                      style={[styles.catBtn, { marginLeft: 8, borderColor: tag.color, borderWidth: 2 }, editTagId === tag.id && { backgroundColor: tag.color }]}
                      onPress={() => setEditTagId(tag.id)}
                    >
                      <Text style={[styles.catBtnText, editTagId === tag.id && { color: '#fff' }]}>{tag.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            )}
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditModeModal(false)}>
                <Text style={styles.cancelBtnText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.saveBtn, savingMode && styles.saveBtnDisabled]} onPress={handleSaveMode} disabled={savingMode}>
                <Text style={styles.saveBtnText}>{savingMode ? '保存中...' : '保存'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg },
  errorText: { color: colors.fg },
  map: { flex: 1 },
  stopBadge: { backgroundColor: colors.tint, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.edge },
  stopBadgeText: { color: colors.accent, fontSize: 12 },
  panel: { backgroundColor: colors.panel, padding: 20, borderTopWidth: 1, borderTopColor: colors.edge },
  routeName: { color: colors.fg, fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  routeDate: { color: colors.sub, fontSize: 13 },
  metrics: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 16 },
  fuelCostRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', backgroundColor: colors.tint, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: -6, marginBottom: 14 },
  fuelCostText: { color: colors.sub, fontSize: 13 },
  fuelCostYen: { color: colors.accent, fontSize: 16, fontWeight: 'bold' },
  fuelCostSub: { color: colors.sub, fontSize: 11 },
  segBox: { backgroundColor: colors.panel, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: -6, marginBottom: 14 },
  segTitle: { color: colors.sub, fontSize: 12, fontWeight: 'bold', marginBottom: 4 },
  segLine: { color: colors.sub, fontSize: 13, lineHeight: 20 },
  segLineBest: { color: colors.warning, fontWeight: '700' },
  photoBox: { backgroundColor: colors.panel, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: -6, marginBottom: 14 },
  photoThumb: { width: 72, height: 72, borderRadius: 8, backgroundColor: colors.edge },
  photoTime: { color: colors.sub, fontSize: 10, textAlign: 'center', marginTop: 2 },
  viewerTop: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 48, paddingHorizontal: 18, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  viewerText: { color: '#fff', fontSize: 14, flexShrink: 1 },
  metric: { alignItems: 'center' },
  metricVal: { color: colors.accent, fontSize: 22, fontWeight: 'bold' },
  metricLbl: { color: colors.sub, fontSize: 11, marginTop: 2 },
  playBtn: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: 'center' },
  playBtnText: { color: colors.onAccent, fontWeight: 'bold', fontSize: 16 },
  stopBtn: { backgroundColor: '#bb2939', borderRadius: 10, padding: 12, alignItems: 'center', flex: 1 },
  stopBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  playbackRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  playbackInfo: { color: colors.accent, fontSize: 16, fontWeight: 'bold', flex: 1 },
  // モーダル
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: colors.panel, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24 },
  modalTitle: { fontSize: 17, fontWeight: '700', color: colors.fg, marginBottom: 4 },
  modalSub: { fontSize: 12, color: colors.sub, marginBottom: 16 },
  input: { backgroundColor: colors.field, color: colors.fg, borderWidth: 1, borderColor: colors.edge, borderRadius: 10, padding: 12, fontSize: 15, marginBottom: 16 },
  catLabel: { fontSize: 13, color: colors.sub, marginBottom: 8 },
  catScroll: { marginBottom: 20 },
  catBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, backgroundColor: colors.field, marginRight: 8, borderWidth: 1, borderColor: colors.edge },
  catBtnActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  catBtnText: { fontSize: 13, color: colors.fg },
  catBtnTextActive: { color: colors.onAccent },
  modalActions: { flexDirection: 'row', gap: 12 },
  cancelBtn: { flex: 1, padding: 14, borderRadius: 10, backgroundColor: colors.field, alignItems: 'center' },
  cancelBtnText: { color: colors.sub, fontWeight: '600' },
  saveBtn: { flex: 1, padding: 14, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center' },
  saveBtnDisabled: { opacity: 0.5 },
  saveBtnText: { color: colors.onAccent, fontWeight: '700' },
  modalInput: { borderWidth: 1.5, borderColor: colors.edge, borderRadius: 10, padding: 10, fontSize: 14, color: colors.fg, backgroundColor: colors.field, marginBottom: 0 },
  modalButton: { padding: 14, borderRadius: 10, alignItems: 'center' as const, backgroundColor: colors.accent },
  modalButtonText: { color: colors.onAccent, fontWeight: '700' as const, fontSize: 15 },
  modalCancel: { textAlign: 'center' as const, color: colors.sub, fontSize: 14, marginTop: 12 },
});
