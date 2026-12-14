import { markerScript, markerStyle } from './mapMarkers';
import { memo, useEffect, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import * as Location from 'expo-location';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import WebView from 'react-native-webview';
import { useTrackingStore } from '../../store/trackingStore';
import { mapPreview } from '../../utils/mapPreview';
import type { DriveTheme } from '../../utils/driveDisplay';
import type { TrackPoint } from '../../types';
import type { Discoveries } from '../../utils/driveResult';
import type { StopCluster } from '../../utils/visitDetection';

const source = {
  baseUrl: 'https://localhost',
  html: `<!DOCTYPE html><html><head>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
  <script src="file:///android_asset/leaflet.min.js"></script>
  <style>
    ${markerStyle}
    html,body,#map{margin:0;width:100%;height:100%;overflow:hidden;background:var(--surface)}
    #map{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}
    .night .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) saturate(.36) brightness(1.65)}
    .day .leaflet-tile-pane{filter:saturate(.48)}
    .leaflet-bar a{background:var(--surface);color:var(--ink)}
    .leaflet-control-attribution{font-size:10px}
  </style></head><body>
  <div id="map"></div>
  <script>
    ${markerScript}
    const map=L.map('map',{zoomControl:false}).setView([35.681236,139.767125],14);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
    const outline=L.polyline([],{weight:7}).addTo(map);
    const line=L.polyline([],{weight:4}).addTo(map);
    const fresh=L.polyline([],{weight:5}).addTo(map);
    const candidates=L.layerGroup().addTo(map);
    const start=L.marker([0,0],{icon:pin('start'),interactive:false,keyboard:false});
    const current=L.marker([0,0],{icon:pin('cursor'),interactive:false,keyboard:false,zIndexOffset:200});
    let points=[], follow=true, closeUp=false, bearing=null;
    const pane=map.getContainer();
    const attribution=map.attributionControl.getContainer();
    Object.assign(attribution.style,{position:'absolute',bottom:'0',right:'0',margin:'0'});
    document.body.appendChild(attribution);
    window.heading=deg=>{
      bearing=deg;
      const size=deg===null?'100%':Math.ceil(Math.hypot(innerWidth,innerHeight))+'px';
      if(pane.style.width!==size){
        pane.style.width=pane.style.height=size;
        map.invalidateSize({animate:false});
      }
      const angle=deg===null?0:deg+(screen.orientation?.angle||0);
      pane.style.transform='translate(-50%,-50%) rotate('+(-angle)+'deg)';
    };
    function fit(){
      if(!follow || !points.length)return;
      if(closeUp)map.setView(points[points.length-1],16,{animate:false});
      else if(points.length===1)map.setView(points[0],15,{animate:false});
      else map.fitBounds(line.getBounds(),{padding:[26,26],maxZoom:17,animate:false});
    }
    function release(){
      if(closeUp)window.ReactNativeWebView?.postMessage('free');
      follow=false;closeUp=false;window.heading(null);
    }
    map.on('dragstart',release);
    pane.addEventListener('touchstart',event=>{if(event.touches.length>1)release()});
    window.recenter=(near=false)=>{follow=true;closeUp=near;fit()};
    window.setSkin=(day,accent,bg,fg)=>{
      document.body.className=day?'day':'night';
      document.documentElement.style.setProperty('--surface',bg);
      document.documentElement.style.setProperty('--ink',fg);
      outline.setStyle({color:bg});line.setStyle({color:accent});
      fresh.setStyle({color:accent});
      pinTheme(bg,fg,accent);
    };
    window.setDiscoveries=(paths,stops,base)=>{
      line.setStyle({color:base});
      fresh.setLatLngs(paths);
      candidates.clearLayers();
      stops.forEach(p=>L.marker(p,{icon:pin('stop'),interactive:false,keyboard:false}).addTo(candidates));
    };
    window.updateRoute=(coords,saved)=>{
      points=coords;
      outline.setLatLngs(coords);line.setLatLngs(coords);
      if(!coords.length){start.remove();current.remove();follow=true;closeUp=false;return}
      if(!map.hasLayer(current))current.setIcon(pin(saved?'finish':'cursor'));
      start.setLatLng(coords[0]).addTo(map);
      current.setLatLng(coords[coords.length-1]).addTo(map);
      if(!saved)pointAlong(current,coords);
      fit();
    };
    window.addEventListener('resize',()=>{if(bearing!==null)window.heading(bearing)});
    new ResizeObserver(()=>{map.invalidateSize({animate:false});fit()}).observe(map.getContainer());
  </script></body></html>`,
};

export const DriveMap = memo(function DriveMap({ theme, full, toggle, savedPoints, discoveries, newStops }: {
  theme: DriveTheme; full: boolean; toggle: () => void;
  savedPoints?: TrackPoint[];
  discoveries?: Discoveries;
  newStops?: StopCluster[];
}) {
  const ref = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const points = useTrackingStore(s => savedPoints ?? s.currentPoints);
  const tracking = useTrackingStore(s => s.isTracking);
  const { day, accent, bg, fg } = theme;
  const focused = useIsFocused();
  const live = !savedPoints && tracking && points.length > 0;
  const [mode, setMode] = useState<'overview' | 'follow' | 'heading' | 'free'>('overview');
  const center = (next: 'overview' | 'follow' | 'heading') => {
    setMode(next);
    ref.current?.injectJavaScript('window.recenter(' + (next !== 'overview') + ');true;');
  };
  useEffect(() => {
    if (!live || !ready) setMode('overview');
  }, [live, ready]);
  useEffect(() => {
    if (mode !== 'heading' || !live || !focused || !ready) return;
    let active = true;
    let sub: Location.LocationSubscription | undefined;
    let last: number | undefined;
    const view = ref.current;
    void Location.watchHeadingAsync(h => {
      const deg = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
      if (!active || !Number.isFinite(deg) || deg < 0) return;
      if (last !== undefined && Math.abs(last - deg) < 4) return;
      last = deg;
      view?.injectJavaScript('window.heading(' + deg + ');true;');
    }).then(subscription => {
      if (active) sub = subscription;
      else subscription.remove();
    }).catch(() => {
      if (!active) return;
      setMode('follow');
      Alert.alert('方位を取得できないため、現在地に追従します');
    });
    return () => {
      active = false;
      sub?.remove();
      view?.injectJavaScript('window.heading(null);true;');
    };
  }, [mode, live, focused, ready]);
  useEffect(() => {
    if (ready) ref.current?.injectJavaScript(
      'window.setSkin(...' + JSON.stringify([day, accent, bg, fg]) + ');true;'
    );
  }, [ready, day, accent, bg, fg]);
  useEffect(() => {
    if (ready) ref.current?.injectJavaScript('window.updateRoute(' + JSON.stringify(mapPreview(points)) + ',' + !!savedPoints + ');true;');
  }, [ready, points, savedPoints]);
  useEffect(() => {
    if (!ready || !savedPoints) return;
    const base = discoveries ? (day ? '#657790' : '#9ba8b9') : accent;
    const pins = newStops?.map(s => [s.lat, s.lng]) ?? [];
    ref.current?.injectJavaScript('window.setDiscoveries(...' +
      JSON.stringify([discoveries?.paths ?? [], pins, base]) + ');true;');
  }, [ready, savedPoints, discoveries, newStops, accent, day]);
  return (
    <View style={[styles.frame, { backgroundColor: theme.box }]}>
      <WebView
        ref={ref} source={source} style={{ flex: 1, backgroundColor: theme.box }}
        javaScriptEnabled allowFileAccess domStorageEnabled
        originWhitelist={['*']} scrollEnabled={false} overScrollMode="never"
        onMessage={event => { if (event.nativeEvent.data === 'free') setMode('free'); }}
        onLoadStart={() => setReady(false)}
        onLoad={() => setReady(true)}
        onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url.startsWith('https://localhost/')}
      />
      {!points.length && (
        <View pointerEvents="none" style={[styles.wait, { backgroundColor: bg + '9e' }]}>
          <Text style={{ color: fg, fontWeight: '600', fontSize: 13 }}>
            {tracking ? '測位を待っています…' : '記録開始で軌跡を表示'}
          </Text>
        </View>
      )}
      <View style={styles.buttons}>
        <TouchableOpacity accessibilityLabel={full ? (savedPoints ? 'リザルトに戻る' : '計器に戻る') : '地図を拡大'} onPress={toggle} style={[styles.circle, { backgroundColor: bg }]}>
          <Ionicons name={full ? 'contract-outline' : 'expand-outline'} size={20} color={fg} />
        </TouchableOpacity>
        {!!points.length && (
          <TouchableOpacity accessibilityLabel="軌跡全体を表示" style={[styles.circle, { backgroundColor: bg }]}
            onPress={() => center('overview')}>
            <Ionicons name="scan-outline" size={21} color={fg} />
          </TouchableOpacity>
        )}
        {live && <>
          <TouchableOpacity accessibilityLabel="現在地に追従" accessibilityState={{ selected: mode === 'follow' }}
            style={[styles.circle, { backgroundColor: mode === 'follow' ? accent : bg }]}
            onPress={() => center(mode === 'follow' ? 'overview' : 'follow')}>
            <Ionicons name="locate-outline" size={21} color={mode === 'follow' ? theme.onAccent : fg} />
          </TouchableOpacity>
          <TouchableOpacity accessibilityLabel="主観モード" accessibilityState={{ selected: mode === 'heading' }}
            style={[styles.circle, { backgroundColor: mode === 'heading' ? accent : bg }]}
            onPress={() => center(mode === 'heading' ? 'follow' : 'heading')}>
            <Ionicons name="compass-outline" size={21} color={mode === 'heading' ? theme.onAccent : fg} />
          </TouchableOpacity>
        </>}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  wait: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  buttons: { position: 'absolute', top: 8, right: 8, gap: 6, flexDirection: 'row-reverse', flexWrap: 'wrap', maxWidth: '96%' },
  circle: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', elevation: 3 },
});
