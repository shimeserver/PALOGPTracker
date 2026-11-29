import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '../../src/store/uiStore';
import { mapPreview } from '../../src/utils/mapPreview';
import { View, Text, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';
import WebView from 'react-native-webview';
import * as Location from 'expo-location';
import { useTrackingStore } from '../../src/store/trackingStore';
import { useExternalGpsStore, isExternalGpsLive } from '../../src/store/externalGpsStore';
import { useAuthStore } from '../../src/store/authStore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getUserLandmarks } from '../../src/firebase/landmarks';
import { Landmark } from '../../src/types';
import HelpModal from '../../src/components/HelpModal';
import { categoryEmoji } from '../../src/utils/spotCategory';

// スポットカテゴリのフィルタグループ（Web版と同じ体系）
type SpotCatKey = 'conv' | 'gas' | 'sapa' | 'other';
const SPOT_CAT_CHIPS: { key: SpotCatKey; icon: string }[] = [
  { key: 'conv', icon: '🏪' }, { key: 'gas', icon: '⛽' }, { key: 'sapa', icon: '🅿️' }, { key: 'other', icon: '★' },
];
const SPOT_CAT_DEFAULT: Record<SpotCatKey, boolean> = { conv: true, gas: true, sapa: true, other: true };
const SPOT_CAT_STORE_KEY = 'palogp_map_spot_cats';
function spotCatKey(category: string): SpotCatKey {
  if (category === 'コンビニ') return 'conv';
  if (category === 'ガソリンスタンド') return 'gas';
  if (category === 'SA/PA') return 'sapa';
  return 'other';
}
const SPOT_CAT_COLORS: Record<SpotCatKey, string> = { conv: '#0284c7', gas: '#16a34a', sapa: '#7c3aed', other: '#f59e0b' };

const MAP_HELP = [
  { q: 'マップの見方は？', a: '青い点が現在地、黄色ピンがスポット、青いラインが現在の記録ルートです。' },
  { q: 'スポットをタップすると？', a: 'スポット名・カテゴリ・来訪回数がポップアップ表示されます。' },
  { q: 'スポットの絞り込みは？', a: '右側の★ボタンで 🏪コンビニ / ⛽ガソリンスタンド / 🅿️SA・PA / ★その他 の表示切り替えができます。' },
  { q: '記録中バッジの意味は？', a: '「記録中 ○pt」は現在のルート記録ポイント数です。記録タブで停止できます。' },
  { q: 'マップが動かない？', a: 'インターネット接続を確認してください。地図タイルはOpenStreetMapを使用しています。' },
];

const MAP_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
  <script src="file:///android_asset/leaflet.min.js"></script>
  <style>
    body,html,#map{margin:0;padding:0;width:100%;height:100%;overflow:hidden}
    .leaflet-control-attribution{font-size:9px}
    .leaflet-popup-content-wrapper{border-radius:10px;box-shadow:0 3px 12px rgba(0,0,0,0.2)}
    .leaflet-popup-content{margin:10px 14px;font-size:13px}
    .lm-pin{display:flex;flex-direction:column;align-items:center}
    .lm-pin-dot{width:32px;height:32px;background:#f59e0b;border:3px solid #fff;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.35);font-size:16px;line-height:1}
    .lm-pin-tail{width:3px;height:8px;background:#f59e0b;margin-top:-1px}
    .lm-label{background:rgba(255,255,255,0.95);color:#1f2937;font-size:10px;font-weight:600;padding:2px 6px;border-radius:8px;margin-top:2px;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.18);max-width:90px;overflow:hidden;text-overflow:ellipsis}
    .loc-pulse{width:18px;height:18px;background:#2563eb;border:3px solid #fff;border-radius:50%;box-shadow:0 0 0 4px rgba(37,99,235,0.25)}
    .route-start{background:#22c55e;color:#fff;font-size:10px;font-weight:700;padding:3px 8px;border-radius:12px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.25);white-space:nowrap}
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

var locMarker = null;
var routeLine = null;
var startMarker = null;
var landmarkMarkers = [];
var initialized = false;

var locIcon = L.divIcon({html:'<div class="loc-pulse"></div>',iconSize:[18,18],iconAnchor:[9,9],className:''});

function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function makeLandmarkIcon(name, emoji, color){
  var short = name.length > 8 ? name.slice(0,8)+'…' : name;
  var c = color || '#f59e0b';
  var html = '<div class="lm-pin"><div class="lm-pin-dot" style="background:'+c+'">'+(emoji||'★')+'</div><div class="lm-pin-tail" style="background:'+c+'"></div><div class="lm-label">'+esc(short)+'</div></div>';
  return L.divIcon({html:html,iconSize:[90,52],iconAnchor:[45,40],className:''});
}

window.initMap = function(lat,lng,routeCoords,landmarks){
  if(locMarker) map.removeLayer(locMarker);
  locMarker = L.marker([lat,lng],{icon:locIcon,zIndexOffset:1000}).addTo(map);
  if(!initialized){ map.setView([lat,lng],15); initialized=true; }
  window.updateRoute(routeCoords);
  window.setLandmarks(landmarks);
};

var followMode = false;

window.updateLocation = function(lat,lng){
  if(!locMarker){ locMarker=L.marker([lat,lng],{icon:locIcon,zIndexOffset:1000}).addTo(map); }
  else { locMarker.setLatLng([lat,lng]); }
  if(followMode){ map.panTo([lat,lng],{animate:true,duration:0.5}); }
};

window.panToLocation = function(lat,lng){
  map.setView([lat,lng],16,{animate:true});
};

window.setFollowMode = function(enabled){
  followMode = enabled;
};

// ドラッグで追随・主観モード解除
map.on('dragstart', function(){
  if(followMode){
    followMode = false;
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({type:'headingOff'}));
  }
});

window.updateRoute = function(coords){
  if(routeLine){ map.removeLayer(routeLine); routeLine=null; }
  if(startMarker){ map.removeLayer(startMarker); startMarker=null; }
  if(!coords||coords.length<2) return;
  routeLine = L.polyline(coords,{color:'#2563eb',weight:5,opacity:0.85}).addTo(map);
  var sIcon = L.divIcon({html:'<div class="route-start">START</div>',className:'',iconAnchor:[24,12]});
  startMarker = L.marker(coords[0],{icon:sIcon}).addTo(map);
};

window.setLandmarks = function(landmarks){
  landmarkMarkers.forEach(function(m){map.removeLayer(m);}); landmarkMarkers=[];
  if(!landmarks) return;
  landmarks.forEach(function(lm){
    var m = L.marker([lm.lat,lm.lng],{icon:makeLandmarkIcon(lm.name,lm.emoji,lm.color),zIndexOffset:500}).addTo(map);
    m.bindPopup(
      '<div style="line-height:1.6"><b style="font-size:14px">'+esc(lm.name)+'</b><br>'+
      '<span style="color:#2563eb;font-size:11px">'+esc(lm.category)+'</span>'+
      '<span style="color:#f59e0b;font-weight:700;margin-left:8px">'+lm.visitCount+'回</span></div>',
      {maxWidth:200}
    );
    landmarkMarkers.push(m);
  });
};

window.addEventListener('message',function(e){
  try{
    var msg=JSON.parse(e.data);
    if(msg.type==='init') window.initMap(msg.lat,msg.lng,msg.route,msg.landmarks);
    if(msg.type==='updateLocation') window.updateLocation(msg.lat,msg.lng);
    if(msg.type==='updateRoute') window.updateRoute(msg.coords);
  }catch(err){}
});
document.addEventListener('message',function(e){
  try{
    var msg=JSON.parse(e.data);
    if(msg.type==='init') window.initMap(msg.lat,msg.lng,msg.route,msg.landmarks);
    if(msg.type==='updateLocation') window.updateLocation(msg.lat,msg.lng);
    if(msg.type==='updateRoute') window.updateRoute(msg.coords);
  }catch(err){}
});
</script>
</body>
</html>`;

export default function MapScreen() {
  const webviewRef = useRef<WebView>(null);
  const { isTracking, currentPoints } = useTrackingStore();
  // RaceBox登録時のみ、記録中バッジに使用中のGPS（📡RaceBox / 📱スマホ）を出す
  // （真偽値のセレクタで購読し、受信中の4Hz更新で地図画面を再描画しない）
  const extGpsOn = useExternalGpsStore(g => !!g.deviceId && g.enabled);
  const extGpsLive = useExternalGpsStore(g => isExternalGpsLive(g));
  const { user } = useAuthStore();
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [currentLocation, setCurrentLocation] = useState<{ lat: number; lng: number } | null>(null);
  const initialized = useRef(false);
  const landmarksRef = useRef<Landmark[]>([]);
  const landmarksCachedUidRef = useRef<string | null>(null);
  const locUpdateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'map';
  const [following, setFollowing] = useState(false);
  const [headingMode, setHeadingMode] = useState(false);
  // スポットカテゴリフィルタ（設定は端末に保存）
  const [spotCats, setSpotCats] = useState<Record<SpotCatKey, boolean>>(SPOT_CAT_DEFAULT);
  const spotCatsRef = useRef(spotCats);
  const [showCatChips, setShowCatChips] = useState(false);
  const headingSubRef = useRef<Location.LocationSubscription | null>(null);
  const mapContainerRef = useRef<View>(null);
  const { width: screenW, height: screenH } = useWindowDimensions();

  useEffect(() => {
    let cancelled = false;
    let sub: Location.LocationSubscription | null = null;
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled || status !== 'granted') return;
        // 記録中: 3秒/5m（高精度）、非記録中: 10秒/20m（省電力）
        sub = await Location.watchPositionAsync(
          isTracking
            ? { accuracy: Location.Accuracy.Balanced, timeInterval: 3000, distanceInterval: 5 }
            : { accuracy: Location.Accuracy.Balanced, timeInterval: 10000, distanceInterval: 20 },
          (loc) => setCurrentLocation({ lat: loc.coords.latitude, lng: loc.coords.longitude })
        );
        // await 解決前に cleanup が走った場合は即座に破棄
        if (cancelled) sub.remove();
      } catch (error) {
        console.error('Location error:', error);
      }
    })();
    return () => { cancelled = true; sub?.remove(); };
  }, [isTracking]);

  // フィルタ適用済みのランドマーク送信ペイロードを作る
  const lmPayload = (data: Landmark[], cats: Record<SpotCatKey, boolean>) =>
    data
      .filter(lm => cats[spotCatKey(lm.category)])
      .map(lm => ({
        lat: lm.lat, lng: lm.lng, name: lm.name, category: lm.category, visitCount: lm.visitCount,
        emoji: categoryEmoji(lm.category), color: SPOT_CAT_COLORS[spotCatKey(lm.category)],
      }));

  const pushLandmarks = (cats: Record<SpotCatKey, boolean>) => {
    if (!initialized.current) return;
    webviewRef.current?.injectJavaScript(`window.setLandmarks(${JSON.stringify(lmPayload(landmarksRef.current, cats))});true;`);
  };

  // 保存済みフィルタ設定を復元
  useEffect(() => {
    AsyncStorage.getItem(SPOT_CAT_STORE_KEY).then(v => {
      if (!v) return;
      try {
        const parsed = { ...SPOT_CAT_DEFAULT, ...JSON.parse(v) };
        setSpotCats(parsed);
        spotCatsRef.current = parsed;
        pushLandmarks(parsed);
      } catch {}
    }).catch(() => {});
  }, []);

  const toggleSpotCat = (key: SpotCatKey) => {
    const next = { ...spotCats, [key]: !spotCats[key] };
    setSpotCats(next);
    spotCatsRef.current = next;
    AsyncStorage.setItem(SPOT_CAT_STORE_KEY, JSON.stringify(next)).catch(() => {});
    pushLandmarks(next);
  };

  useEffect(() => {
    if (!user) return;
    // UID が変わった（アカウント切替）ときはキャッシュをクリアして再フェッチ
    if (landmarksCachedUidRef.current === user.uid && landmarksRef.current.length > 0) return;
    landmarksCachedUidRef.current = user.uid;
    landmarksRef.current = [];
    getUserLandmarks(user.uid).then(data => {
      setLandmarks(data);
      landmarksRef.current = data;
      pushLandmarks(spotCatsRef.current);
    });
  }, [user]);

  // 記録終了時に追随解除
  useEffect(() => {
    if (!isTracking && following) {
      setFollowing(false);
      webviewRef.current?.injectJavaScript(`window.setFollowMode(false);true;`);
    }
  }, [isTracking]);

  // 主観モードON/OFF
  const toggleHeadingMode = async () => {
    if (headingMode) {
      // OFF
      headingSubRef.current?.remove();
      headingSubRef.current = null;
      setHeadingMode(false);
      setFollowing(false);
      mapContainerRef.current?.setNativeProps({ style: { transform: [{ rotate: '0deg' }] } });
    } else {
      // ON
      setHeadingMode(true);
      setFollowing(true);
      if (currentLocation) {
        webviewRef.current?.injectJavaScript(`window.panToLocation(${currentLocation.lat},${currentLocation.lng});true;`);
      }
      let lastDeg = -1;
      headingSubRef.current = await Location.watchHeadingAsync((heading) => {
        const deg = heading.trueHeading >= 0 ? heading.trueHeading : heading.magHeading;
        // 5°未満の変化は無視してピクつきを抑制
        if (lastDeg >= 0) {
          let diff = Math.abs(deg - lastDeg);
          if (diff > 180) diff = 360 - diff;
          if (diff < 5) return;
        }
        lastDeg = deg;
        mapContainerRef.current?.setNativeProps({ style: { transform: [{ rotate: `${-deg}deg` }] } });
      });
    }
  };

  // アンマウント時にheading購読を解除
  useEffect(() => {
    return () => { headingSubRef.current?.remove(); };
  }, []);

  // WebView読み込み完了後に初期データを送信
  const handleLoad = () => {
    const lat = currentLocation?.lat ?? 35.681236;
    const lng = currentLocation?.lng ?? 139.767125;
    const route = mapPreview(currentPoints);
    const lms = lmPayload(landmarksRef.current, spotCatsRef.current);
    webviewRef.current?.injectJavaScript(
      `window.initMap(${lat},${lng},${JSON.stringify(route)},${JSON.stringify(lms)});true;`
    );
    initialized.current = true;
  };

  // 位置更新（デバウンス: 2秒）
  useEffect(() => {
    if (!initialized.current || !currentLocation) return;
    if (locUpdateTimer.current) clearTimeout(locUpdateTimer.current);
    let isMounted = true;
    locUpdateTimer.current = setTimeout(() => {
      if (isMounted && webviewRef.current) {
        webviewRef.current.injectJavaScript(
          `window.updateLocation(${currentLocation.lat},${currentLocation.lng});true;`
        );
      }
    }, 2000);
    return () => {
      isMounted = false;
      if (locUpdateTimer.current) clearTimeout(locUpdateTimer.current);
    };
  }, [currentLocation]);

  // 約1秒ごとの記録スナップショットを表示用に間引いて反映
  useEffect(() => {
    if (!initialized.current) return;
    const coords = mapPreview(currentPoints);
    webviewRef.current?.injectJavaScript(
      `window.updateRoute(${JSON.stringify(coords)});true;`
    );
  }, [currentPoints.length]);

  return (
    <View style={styles.container}>
      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="マップ画面の使い方" items={MAP_HELP} />
      {/* 主観モード用：150%×150%のViewでWebViewを囲み、RN側でrotate */}
      <View style={styles.mapOuter}>
        <View ref={mapContainerRef} style={{ position: 'absolute', width: screenW * 1.5, height: screenH * 1.5, left: -screenW * 0.25, top: -screenH * 0.25 }}>
      <WebView
        ref={webviewRef}
        source={{ html: MAP_HTML, baseUrl: 'https://localhost' }}
        style={{ flex: 1 }}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        cacheMode="LOAD_CACHE_ELSE_NETWORK"
        originWhitelist={['*']}
        mixedContentMode="always"
        onLoad={handleLoad}
        onError={(e) => console.log('WebView error:', e.nativeEvent)}
        onMessage={(e) => {
          try {
            const msg = JSON.parse(e.nativeEvent.data);
            if (msg.type === 'followOff') setFollowing(false);
            if (msg.type === 'headingOff') {
              headingSubRef.current?.remove();
              headingSubRef.current = null;
              setHeadingMode(false);
              setFollowing(false);
              mapContainerRef.current?.setNativeProps({ style: { transform: [{ rotate: '0deg' }] } });
            }
          } catch {}
        }}
        overScrollMode="never"
        bounces={false}
      />
        </View>
      </View>

      {/* スポットカテゴリフィルタ（★ボタンで展開） */}
      <View style={styles.catRow}>
        {showCatChips && SPOT_CAT_CHIPS.map(c => (
          <TouchableOpacity
            key={c.key}
            style={[styles.catChip, !spotCats[c.key] && styles.catChipOff]}
            onPress={() => toggleSpotCat(c.key)}
          >
            <Text style={[styles.catChipText, !spotCats[c.key] && { opacity: 0.35 }]}>{c.icon}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          style={[styles.catToggleBtn, showCatChips && styles.catToggleBtnActive]}
          onPress={() => setShowCatChips(v => !v)}
        >
          <Text style={{ fontSize: 15 }}>{showCatChips ? '✕' : '★'}</Text>
        </TouchableOpacity>
      </View>

      {/* 主観モードボタン（常時表示） */}
      <TouchableOpacity
        style={[styles.headingBtn, headingMode && styles.headingBtnActive]}
        onPress={toggleHeadingMode}
      >
        <Text style={[styles.headingBtnText, headingMode && styles.headingBtnTextActive]}>
          {headingMode ? '🧭主観中' : '🧭主観'}
        </Text>
      </TouchableOpacity>

      {/* 現在位置ボタン */}
      <TouchableOpacity
        style={styles.locBtn}
        onPress={() => {
          if (currentLocation) {
            webviewRef.current?.injectJavaScript(`window.panToLocation(${currentLocation.lat},${currentLocation.lng});true;`);
          }
        }}
      >
        <Text style={styles.locBtnText}>◎</Text>
      </TouchableOpacity>

      {/* 追随ボタン（記録中のみ・主観モード中は非表示） */}
      {isTracking && !headingMode && (
        <TouchableOpacity
          style={[styles.followBtn, following && styles.followBtnActive]}
          onPress={() => {
            const next = !following;
            setFollowing(next);
            webviewRef.current?.injectJavaScript(`window.setFollowMode(${next});true;`);
            if (next && currentLocation) {
              webviewRef.current?.injectJavaScript(`window.panToLocation(${currentLocation.lat},${currentLocation.lng});true;`);
            }
          }}
        >
          <Text style={[styles.followBtnText, following && styles.followBtnTextActive]}>
            {following ? '追随中' : '追随'}
          </Text>
        </TouchableOpacity>
      )}

      {isTracking && (
        <View style={styles.recordingBadge}>
          <View style={styles.recordingDot} />
          <Text style={styles.recordingText}>記録中 {currentPoints.length}pt</Text>
          {extGpsOn && <Text style={styles.recordingText}>{extGpsLive ? ' · 📡' : ' · 📱'}</Text>}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  mapOuter: { flex: 1, overflow: 'hidden' },
  helpBtn: { position: 'absolute', top: 16, right: 16, zIndex: 10, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.9)', justifyContent: 'center', alignItems: 'center', elevation: 4 },
  helpBtnText: { fontSize: 13, color: '#6b7280', fontWeight: '700', lineHeight: 16 },
  locBtn: { position: 'absolute', bottom: 24, right: 16, zIndex: 10, width: 44, height: 44, borderRadius: 22, backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center', elevation: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4 },
  locBtnText: { fontSize: 22, color: '#2563eb' },
  headingBtn: { position: 'absolute', bottom: 128, right: 16, zIndex: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20, backgroundColor: '#fff', elevation: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4 },
  headingBtnActive: { backgroundColor: '#f59e0b' },
  headingBtnText: { fontSize: 13, fontWeight: '700', color: '#6b7280' },
  headingBtnTextActive: { color: '#fff' },
  followBtn: { position: 'absolute', bottom: 76, right: 16, zIndex: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20, backgroundColor: '#fff', elevation: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4 },
  followBtnActive: { backgroundColor: '#2563eb' },
  followBtnText: { fontSize: 13, fontWeight: '700', color: '#2563eb' },
  followBtnTextActive: { color: '#fff' },
  recordingBadge: {
    position: 'absolute', top: 16, right: 16,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8,
    flexDirection: 'row', alignItems: 'center',
    borderWidth: 1, borderColor: '#22c55e',
    elevation: 4,
  },
  recordingDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#22c55e', marginRight: 8 },
  recordingText: { color: '#1f2937', fontSize: 13, fontWeight: '600' },
  catRow: { position: 'absolute', bottom: 180, right: 16, zIndex: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  catToggleBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center', elevation: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4 },
  catToggleBtnActive: { backgroundColor: '#fef3c7' },
  catChip: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center', elevation: 5, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.15, shadowRadius: 3 },
  catChipOff: { backgroundColor: '#f3f4f6' },
  catChipText: { fontSize: 15 },
});
