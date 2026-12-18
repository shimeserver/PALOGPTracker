import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, BackHandler, ScrollView, StyleSheet, Text, TouchableOpacity,
  useWindowDimensions, View,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useCarStore } from '../../store/carStore';
import { useDriveStore } from '../../store/driveStore';
import { useTrackingStore } from '../../store/trackingStore';
import { useUiStore } from '../../store/uiStore';
import { isExternalGpsLive, useExternalGpsStore } from '../../store/externalGpsStore';
import { driveTheme, DriveTheme, formatDuration, speedReading } from '../../utils/driveDisplay';
import { DriveMap } from './DriveMap';
import { SpeedChart } from './SpeedChart';
import { Appearance } from './Appearance';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const modes = [
  { name: 'car', icon: 'car-sport-outline', label: '車' },
  { name: 'walk', icon: 'walk-outline', label: '徒歩・公共交通' },
  { name: 'bicycle', icon: 'bicycle-outline', label: '自転車' },
] as const;

function Source({ theme }: { theme: DriveTheme }) {
  const gps = useExternalGpsStore();
  const { isTracking, trackingMode, setTrackingMode, currentPoints } = useTrackingStore();
  const activeCar = useCarStore(s => s.activeCar);
  const mode = modes.find(m => m.name === trackingMode) ?? modes[0];
  const external = gps.enabled && !!gps.deviceId;
  const live = external && isExternalGpsLive(gps);
  const retry = external && isTracking && ['notFound', 'off', 'error'].includes(gps.status);
  const text = live && gps.lastFix
    ? (gps.deviceName ?? 'RaceBox') + ' ' + gps.measuredHz + ' Hz'
    : retry ? 'スマホGPS · 再検索' : 'スマホGPS';
  const choose = () => Alert.alert('移動手段', '記録開始前に変更できます', modes.map(m => ({
    text: m.label, onPress: () => setTrackingMode(m.name),
  })), { cancelable: true });
  return (
    <View style={s.source}>
      <TouchableOpacity style={s.item} disabled={!retry} onPress={() => void gps.connect()}>
        <Ionicons name={live || (external && !isTracking) ? 'bluetooth' : 'location-outline'} size={16} color={theme.accent} />
        <Text numberOfLines={1} adjustsFontSizeToFit style={[s.sourceText, { color: retry ? theme.accent : theme.fg }]}>{text}</Text>
      </TouchableOpacity>
      {live && gps.lastFix && <Text style={[s.sourceText, { color: theme.sub }]} numberOfLines={1}>
        {gps.lastFix.satellites}衛星 ±{gps.lastFix.hAcc.toFixed(1)} m
      </Text>}
      <TouchableOpacity accessibilityLabel="移動手段" disabled={isTracking || currentPoints.length >= 2} onPress={choose} style={s.item}>
        <Ionicons name={mode.icon} size={17} color={theme.accent} />
        <Text numberOfLines={1} style={[s.sourceText, { color: theme.fg }]}>
          {trackingMode === 'car' ? activeCar?.nickname || mode.label : mode.label}
        </Text>
        {!isTracking && <Ionicons name="chevron-down" size={12} color={theme.sub} />}
      </TouchableOpacity>
    </View>
  );
}

interface Props {
  notices: ReactNode;
  onStart: () => void;
  onStop: () => void;
  starting: boolean;
}

export function Dashboard({ notices, onStart, onStop, starting }: Props) {
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const { prefs, change, showTabs, setShowTabs } = useDriveStore();
  const theme = useMemo(() => driveTheme(prefs), [prefs]);
  const { bg, fg, sub, edge, box, accent, day, onAccent } = theme;
  const { isTracking, isPaused, isSaving, currentDistance, currentSpeed, currentPoints,
    startTime, switchingGps, lastFixAt, pauseTracking, resumeTracking } = useTrackingStore();
  const [appearance, setAppearance] = useState(false);
  const [full, setFull] = useState(false);
  const toggle = useCallback(() => setFull(v => !v), []);
  const [now, setNow] = useState(Date.now);
  const [panelHeight, setPanelHeight] = useState(0);
  useEffect(() => {
    if (!isTracking || !focused) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isTracking, focused]);
  useEffect(() => {
    if (!focused || !wide) setShowTabs(false);
  }, [focused, wide, setShowTabs]);
  useEffect(() => {
    if (!focused || !full) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => { setFull(false); return true; });
    return () => handler.remove();
  }, [full, focused]);

  const compact = wide ? panelHeight < 305 : panelHeight < 545;
  const gutter = compact ? 12 : 16;
  const panelWidth = Math.min(wide ? (width - insets.left - insets.right) * 0.55 : width, 530);
  const size = Math.min(panelWidth * (wide ? 0.214 : 0.168), wide ? (compact ? 68 : 94) : 74);
  const last = currentPoints[currentPoints.length - 1];
  const speed = speedReading(currentSpeed, last?.timestamp, now, isTracking && !isPaused);
  const [whole, decimal] = speed.split('.');
  const km = currentDistance.toFixed(2);
  const time = formatDuration(startTime ? now - startTime : 0);
  const paused = isTracking && isPaused;
  const retry = !isTracking && currentPoints.length >= 2;
  const stale = isTracking && !paused && now - (lastFixAt ?? startTime ?? now) >= 60000;
  const status = isSaving ? '保存中' : paused ? '一時停止中' : stale ? 'GPS受信待ち'
    : isTracking ? (lastFixAt ? '記録中' : '測位待ち') : retry ? '未保存' : '待機中';
  const tool = (name: IconName, label: string, onPress: () => void) => (
    <TouchableOpacity accessibilityLabel={label} style={s.tool} onPress={onPress}>
      <Ionicons name={name} size={20} color={fg} />
    </TouchableOpacity>
  );
  const button = (icon: IconName, label: string, onPress: () => void, primary: boolean) => (
    <TouchableOpacity onPress={onPress} disabled={isSaving || switchingGps || starting}
      style={[s.button, { backgroundColor: primary ? accent : box, height: compact ? 45 : 52, opacity: isSaving || switchingGps || starting ? 0.65 : 1 }]}>
      <Ionicons name={icon} size={16} color={primary ? onAccent : '#ef5045'} />
      <Text adjustsFontSizeToFit numberOfLines={1} style={[s.buttonText, { color: primary ? onAccent : fg }]}>{label}</Text>
    </TouchableOpacity>
  );
  const actions = (
    <View style={[s.buttons, { marginHorizontal: gutter, marginVertical: compact ? 7 : 12 }]}>
      {isTracking ? <>
        {button(paused ? 'play' : 'pause', paused ? '再開' : '一時停止', paused ? resumeTracking : pauseTracking, true)}
        {button('square', '停止・保存', onStop, false)}
      </> : button('ellipse', isSaving ? '保存中…' : starting ? '開始中…' : retry ? '保存を再試行' : '記録開始', retry ? onStop : onStart, true)}
    </View>
  );
  const metric = (label: string, value: string, unit?: string) => (
    <View style={wide ? undefined : s.half}>
      <Text style={[s.label, { color: sub }]}>{label}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[s.number, { color: fg, fontSize: Math.min(32, panelWidth * 0.078) }]}>
        {value}{unit && <Text style={[s.unit, { color: sub }]}> {unit}</Text>}
      </Text>
    </View>
  );
  const values = (
    <View style={wide ? [s.stacked, { borderColor: edge, gap: compact ? 4 : 11 }] : [s.pair, { borderColor: edge, paddingVertical: compact ? 7 : 13 }]}>
      {metric('走行距離', km, 'km')}
      {!wide && <View style={{ width: 1, backgroundColor: edge, marginHorizontal: 12 }} />}
      {metric('経過時間', time)}
    </View>
  );
  const chart = <SpeedChart theme={theme} points={currentPoints} now={now} wide={wide} />;
  const altitude = last?.alt;
  const extra = (icon: IconName, label: string, value: string) => (
    <View style={s.item}>
      <Ionicons name={icon} size={15} color={sub} />
      <Text style={[s.label, { color: sub }]}>{label}</Text>
      <Text style={[s.extraValue, { color: fg }]}>{value}</Text>
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: bg, paddingTop: insets.top, paddingLeft: insets.left,
      paddingRight: insets.right, paddingBottom: wide && !showTabs ? insets.bottom : 0 }}>
      <View style={[s.header, { paddingLeft: gutter, borderColor: edge }]}>
        <TouchableOpacity onPress={() => useUiStore.getState().setHelpTarget('track')} style={s.logo} accessibilityLabel="記録画面の使い方">
          <Text style={[s.brand, { color: fg }]}><Text style={{ color: accent }}>// </Text>PALO</Text>
          {width > (wide ? 750 : 385) && <Text style={[s.word, { color: sub }]}>GP TRACKER</Text>}
        </TouchableOpacity>
        <View style={s.item}>
          <View style={[s.dot, { backgroundColor: stale ? '#f59e0b' : isTracking && !paused ? '#ff5347' : sub }]} />
          <Text style={[s.label, { color: stale ? (day ? '#984700' : '#ffbd61') : fg }]}>{status}</Text>
        </View>
        {wide && <Source theme={theme} />}
        <View style={s.tools}>
          {wide && tool('swap-horizontal', '地図と計器の左右を入れ替え', () => change({ metersLeft: !prefs.metersLeft }))}
          {tool(day ? 'moon-outline' : 'sunny-outline', day ? 'Night に切り替え' : 'Day に切り替え', () => change({ day: !day }))}
          {tool('color-palette-outline', '差し色を変更', () => setAppearance(true))}
          {wide && tool(showTabs ? 'close' : 'menu-outline', 'タブ表示を切り替え', () => setShowTabs(!showTabs))}
        </View>
      </View>
      {!wide && <View style={[s.sourceBar, { backgroundColor: box }]}><Source theme={theme} /></View>}
      {notices}
      <View onLayout={e => setPanelHeight(e.nativeEvent.layout.height)}
        style={{ flex: 1, flexDirection: wide ? (prefs.metersLeft ? 'row' : 'row-reverse') : 'column' }}>
        <View style={[wide && { width: '55%' }, full && { display: 'none' }]}>
          <ScrollView style={wide ? { flex: 1 } : undefined} scrollEnabled={wide}
            contentContainerStyle={{ flexGrow: 1, paddingHorizontal: gutter, justifyContent: 'space-between' }}>
            <View style={[s.cluster, { paddingVertical: compact ? 6 : 13 }, wide && { flexGrow: 1 }]}>
              <View style={{ width: wide ? '52%' : '41%', alignItems: 'center' }}>
                <Text numberOfLines={1} adjustsFontSizeToFit style={[s.speed, { color: accent, fontSize: size, letterSpacing: -size * 0.04 }]}>
                  {whole}<Text style={{ fontSize: size * 0.6 }}>.{decimal}</Text>
                </Text>
                <Text style={[s.unit, { color: sub }]}>km/h</Text>
              </View>
              {wide ? values : chart}
            </View>
            {wide ? <View style={{ paddingTop: compact ? 4 : 9, borderTopWidth: 1, borderColor: edge }}>{chart}</View> : values}
            <View style={[s.aux, { height: compact ? 29 : 39 }]}>
              {extra('trail-sign-outline', '標高', altitude == null ? '—' : Math.round(altitude) + ' m')}
              {extra('location-outline', '記録点', currentPoints.length.toLocaleString('ja-JP'))}
            </View>
          </ScrollView>
          {wide && actions}
        </View>
        <View style={[s.map, !wide && !full && { marginHorizontal: gutter, borderRadius: 12 }]}>
          <DriveMap theme={theme} full={full} toggle={toggle} />
          {full && <View pointerEvents="none" style={[s.overlay, { backgroundColor: bg }]}>
            <Text style={[s.number, { fontSize: 21, color: accent }]}>{speed} km/h</Text>
            <Text style={[s.extraValue, { color: fg }]}>{km} km　{time}</Text>
          </View>}
        </View>
        {!wide && !full && actions}
      </View>
      {appearance && <Appearance theme={theme} close={() => setAppearance(false)} />}
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, paddingRight: 5 },
  logo: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 46 },
  brand: { fontSize: 19, fontWeight: '900', fontStyle: 'italic', letterSpacing: -0.8 },
  word: { fontSize: 10, fontWeight: '700', letterSpacing: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  tools: { flexDirection: 'row', marginLeft: 'auto' },
  tool: { width: 43, height: 46, alignItems: 'center', justifyContent: 'center' },
  sourceBar: { flexDirection: 'row', paddingHorizontal: 14 },
  source: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 39 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  sourceText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', borderRadius: 11, paddingHorizontal: 6 },
  buttonText: { fontWeight: '700', fontSize: 15, flexShrink: 1 },
  cluster: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  speed: { fontWeight: '900', fontStyle: 'italic', fontVariant: ['tabular-nums'], includeFontPadding: false, paddingRight: 6 },
  label: { fontSize: 12, fontWeight: '500' },
  number: { fontWeight: '700', fontVariant: ['tabular-nums'], letterSpacing: -0.4, includeFontPadding: false },
  unit: { fontWeight: '500', fontSize: 13 },
  half: { flex: 1 },
  stacked: { flex: 1, borderLeftWidth: 1, paddingLeft: 16 },
  pair: { flexDirection: 'row', borderTopWidth: 1, borderBottomWidth: 1 },
  aux: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  extraValue: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  map: { flex: 1, overflow: 'hidden' },
  overlay: { position: 'absolute', bottom: 20, left: 12, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 14, gap: 4 },
});
