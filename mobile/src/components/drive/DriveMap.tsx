import { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
    html,body,#map{margin:0;height:100%;overflow:hidden;background:var(--surface)}
    .night .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) saturate(.36) brightness(1.65)}
    .day .leaflet-tile-pane{filter:saturate(.48)}
    .leaflet-bar a{background:var(--surface);color:var(--ink)}
    .leaflet-control-attribution{font-size:10px}
  </style></head><body>
  <div id="map"></div>
  <script>
    const map=L.map('map',{zoomControl:false}).setView([35.681236,139.767125],14);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
    const outline=L.polyline([],{weight:7}).addTo(map);
    const line=L.polyline([],{weight:4}).addTo(map);
    const fresh=L.polyline([],{weight:5}).addTo(map);
    const candidates=L.layerGroup().addTo(map);
    const start=L.circleMarker([0,0],{radius:4,weight:3,fillOpacity:1});
    const current=L.circleMarker([0,0],{radius:7,color:'#fff',weight:2,fillOpacity:1});
    let points=[], follow=true;
    function fit(){
      if(!follow || !points.length)return;
      if(points.length===1)map.setView(points[0],15,{animate:false});
      else map.fitBounds(line.getBounds(),{padding:[26,26],maxZoom:17,animate:false});
    }
    map.on('dragstart',()=>follow=false);
    map.getContainer().addEventListener('touchstart',event=>{if(event.touches.length>1)follow=false});
    window.recenter=()=>{follow=true;fit()};
    window.setSkin=(day,accent,bg,fg)=>{
      document.body.className=day?'day':'night';
      document.documentElement.style.setProperty('--surface',bg);
      document.documentElement.style.setProperty('--ink',fg);
      outline.setStyle({color:bg});line.setStyle({color:accent});
      fresh.setStyle({color:accent});
      current.setStyle({fillColor:accent});start.setStyle({color:accent,fillColor:bg});
    };
    window.setDiscoveries=(paths,stops,base)=>{
      line.setStyle({color:base});
      fresh.setLatLngs(paths);
      candidates.clearLayers();
      stops.forEach(p=>L.circleMarker(p,{radius:6,color:'#fff',weight:2,fillColor:'#e27715',fillOpacity:1}).addTo(candidates));
    };
    window.updateRoute=coords=>{
      points=coords;
      outline.setLatLngs(coords);line.setLatLngs(coords);
      if(!coords.length){start.remove();current.remove();follow=true;return}
      start.setLatLng(coords[0]).addTo(map);
      current.setLatLng(coords[coords.length-1]).addTo(map);
      fit();
    };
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
  useEffect(() => {
    if (ready) ref.current?.injectJavaScript(
      'window.setSkin(...' + JSON.stringify([day, accent, bg, fg]) + ');true;'
    );
  }, [ready, day, accent, bg, fg]);
  useEffect(() => {
    if (ready) ref.current?.injectJavaScript('window.updateRoute(' + JSON.stringify(mapPreview(points)) + ');true;');
  }, [ready, points]);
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
            onPress={() => ref.current?.injectJavaScript('window.recenter();true;')}>
            <Ionicons name="locate-outline" size={21} color={accent} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  wait: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  buttons: { position: 'absolute', top: 8, right: 8, gap: 6 },
  circle: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', elevation: 3 },
});
