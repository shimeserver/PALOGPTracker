import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import WebView from 'react-native-webview';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Landmark } from '../../types';
import type { ScreenColors } from './screenTheme';
import { categoryEmoji } from '../../utils/spotCategory';

// スポットカテゴリのフィルタグループ（Web版と同じ体系）
type SpotCatKey = 'conv' | 'gas' | 'sapa' | 'other';
const SPOT_CAT_CHIPS: { key: SpotCatKey; label: string }[] = [
  { key: 'conv', label: 'コンビニ' }, { key: 'gas', label: '給油' }, { key: 'sapa', label: 'SA/PA' }, { key: 'other', label: 'その他' },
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

const source = {
  baseUrl: 'https://localhost',
  html: `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
<script src="file:///android_asset/leaflet.min.js"></script>
<style>
  body,html,#map{margin:0;width:100%;height:100%;overflow:hidden;background:var(--bg)}
  .night .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) saturate(.36) brightness(1.65)}
  .leaflet-control-attribution{font-size:10px}
  .leaflet-popup-content-wrapper,.leaflet-popup-tip{background:var(--bg);color:var(--fg)}
  .leaflet-popup-content{line-height:1.7}
  button{display:block;background:none;border:none;padding:10px 0 2px;color:var(--accent);font-weight:700}
</style></head><body><div id="map"></div><script>
const map=L.map('map',{zoomControl:false}).setView([35.68,139.76],10);
map.attributionControl.setPrefix(false);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
  maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);
const pins=L.featureGroup().addTo(map);
let here;
window.locate=(lat,lng)=>{
  if(here)here.remove();
  here=L.circleMarker([lat,lng],{color:'#fff',fillColor:'#277af6',fillOpacity:1,radius:8}).addTo(map);
  map.setView([lat,lng],15);
};
window.fit=()=>{if(pins.getLayers().length)map.fitBounds(pins.getBounds(),{padding:[32,32],maxZoom:15,animate:false})};
window.showSpots=(items,day,bg,fg,accent)=>{
  document.body.className=day?'day':'night';
  const style=document.documentElement.style;
  style.setProperty('--bg',bg);style.setProperty('--fg',fg);style.setProperty('--accent',accent);
  pins.clearLayers();
  items.forEach((item,index)=>{
    const marker=L.circleMarker([item.lat,item.lng],{
      radius:9,color:bg,weight:2,fillColor:item.color,fillOpacity:.96
    }).addTo(pins);
    marker.bindPopup(()=>{
      const card=document.createElement('div');
      const name=document.createElement('strong');
      name.textContent=item.icon+' '+item.name;
      const info=document.createElement('div');
      info.textContent=item.category+'　訪問 '+item.visits+'回';
      const open=document.createElement('button');
      open.textContent='スポット詳細 ›';
      open.onclick=()=>window.ReactNativeWebView.postMessage(String(index));
      card.append(name,info,open);
      return card;
    });
  });
  window.fit();
};
</script></body></html>`,
};

type Props = { landmarks: Landmark[]; colors: ScreenColors; onOpen: (id: string) => void };

export function SpotMap({ landmarks, colors, onOpen }: Props) {
  const ref = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const [filters, setFilters] = useState(SPOT_CAT_DEFAULT);
  const [locating, setLocating] = useState(false);
  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(SPOT_CAT_STORE_KEY).then(raw => {
      if (!active || !raw) return;
      const data = JSON.parse(raw);
      const restored = { ...SPOT_CAT_DEFAULT };
      for (const { key } of SPOT_CAT_CHIPS) {
        if (typeof data?.[key] === 'boolean') restored[key] = data[key];
      }
      setFilters(current => current === SPOT_CAT_DEFAULT ? restored : current);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const toggle = (key: SpotCatKey) => {
    const next = { ...filters, [key]: !filters[key] };
    setFilters(next);
    void AsyncStorage.setItem(SPOT_CAT_STORE_KEY, JSON.stringify(next)).catch(() => {});
  };
  const visible = useMemo(() => landmarks.filter(l => filters[spotCatKey(l.category)] &&
    Number.isFinite(l.lat) && Number.isFinite(l.lng)), [landmarks, filters]);
  useEffect(() => {
    if (!ready) return;
    const pins = visible.map(l => ({
      lat: l.lat, lng: l.lng, name: l.name, category: l.category, visits: l.visitCount,
      icon: categoryEmoji(l.category), color: SPOT_CAT_COLORS[spotCatKey(l.category)],
    }));
    ref.current?.injectJavaScript('window.showSpots(...' +
      JSON.stringify([pins, colors.day, colors.bg, colors.fg, colors.accent]) + ');true;');
  }, [ready, visible, colors]);
  const locate = async () => {
    setLocating(true);
    try {
      if (!(await Location.requestForegroundPermissionsAsync()).granted) {
        Alert.alert('現在地の表示には位置情報の許可が必要です');
        return;
      }
      const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      ref.current?.injectJavaScript('window.locate(' + coords.latitude + ',' + coords.longitude + ');true;');
    } catch { Alert.alert('現在地を取得できませんでした'); }
    finally { setLocating(false); }
  };
  return (
    <View style={{ flex: 1 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
        contentContainerStyle={s.filters}>
        {SPOT_CAT_CHIPS.map(({ key, label }) => (
          <TouchableOpacity key={key} onPress={() => toggle(key)} accessibilityState={{ selected: filters[key] }}
            style={[s.chip, { borderColor: colors.edge, backgroundColor: colors.panel }]}>
            <View style={[s.dot, { backgroundColor: filters[key] ? SPOT_CAT_COLORS[key] : colors.edge }]} />
            <Text style={{ color: filters[key] ? colors.fg : colors.sub, fontSize: 12 }}>{label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      <View style={{ flex: 1 }}>
        <WebView ref={ref} source={source} allowFileAccess scrollEnabled={false} originWhitelist={['*']}
          onLoadStart={() => setReady(false)} onLoad={() => setReady(true)}
          onShouldStartLoadWithRequest={r => r.url === 'about:blank' || r.url.startsWith('https://localhost/')}
          onMessage={({ nativeEvent }) => {
            const id = visible[Number(nativeEvent.data)]?.id;
            if (id) onOpen(id);
          }} />
        <View style={s.tools}>
          <TouchableOpacity accessibilityLabel="スポット全体を表示" style={[s.control, { backgroundColor: colors.bg }]}
            disabled={!ready} onPress={() => ref.current?.injectJavaScript('window.fit();true;')}>
            <Ionicons name="scan-outline" size={20} color={colors.fg} />
          </TouchableOpacity>
          <TouchableOpacity accessibilityLabel="現在地を表示" style={[s.control, { backgroundColor: colors.bg }]}
            onPress={locate} disabled={locating || !ready}>
            <Ionicons name={locating ? 'hourglass-outline' : 'locate-outline'} size={20} color={colors.accent} />
          </TouchableOpacity>
        </View>
        {!visible.length && <Text style={[s.empty, { backgroundColor: colors.bg, color: colors.fg }]}>
          {landmarks.length ? '表示するカテゴリを選択してください' : 'スポットがありません'}
        </Text>}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  filters: { paddingHorizontal: 14, paddingBottom: 10, gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, height: 38 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  tools: { position: 'absolute', right: 12, top: 12, gap: 8 },
  control: { borderRadius: 22, width: 44, height: 44, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  empty: { position: 'absolute', bottom: 28, alignSelf: 'center', borderRadius: 8, padding: 12 },
});
