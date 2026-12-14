import { DriveAchievements } from './DriveAchievements';
import { useEffect, useMemo, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { Route } from '../../types';
import { useDriveStore } from '../../store/driveStore';
import { driveTheme, formatDuration } from '../../utils/driveDisplay';
import { compareHistory, HistoryState } from '../../utils/driveHistory';
import { newCandidates, VisitedSpots } from '../../utils/driveResult';
import { formatSegmentResult, SegmentResult } from '../../utils/segmentResults';
import { DriveMap } from './DriveMap';

export interface ResultData {
  route: Route;
  car?: string;
  spots?: VisitedSpots | null;
  segments?: SegmentResult[];
  visitFailed?: boolean;
}

interface Props {
  data: ResultData;
  onClose: () => void;
  onDetails?: () => void;
  replay?: boolean;
}

export function DriveResult({ data, onClose, onDetails, replay }: Props) {
  const { route, car, spots, segments, visitFailed } = data;
  const prefs = useDriveStore(s => s.prefs);
  const theme = useMemo(() => driveTheme(prefs), [prefs]);
  const { bg, fg, sub, accent, box, onAccent, edge } = theme;
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const [full, setFull] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [history, setHistory] = useState<HistoryState>({ status: 'loading', done: 0, total: 0 });

  useEffect(() => {
    let active = true;
    setHistory({ status: 'loading', done: 0, total: 0 });
    void compareHistory(route, confirmed, () => active, setHistory);
    return () => { active = false; };
  }, [route, attempt, confirmed]);

  const discoveries = history.status === 'ready' ? history.discoveries : undefined;
  const candidates = useMemo(() => spots && discoveries ? newCandidates(spots, discoveries) : undefined,
    [spots, discoveries]);
  const firstVisits = spots?.known.filter(s => s.first).length ?? 0;
  const firstRoad = discoveries?.km ?? 0;
  const newKm = firstRoad > 0 && firstRoad < 0.05 ? '0.1 km 未満' : '約 ' + firstRoad.toFixed(1) + ' km';
  const date = new Date(route.startTime);
  const dateLabel = date.toLocaleDateString('ja-JP') + '  ' +
    [date.getHours(), date.getMinutes()].map(x => String(x).padStart(2, '0')).join(':');
  const mode = route.mode === 'walk' ? '徒歩・公共交通' : route.mode === 'bicycle' ? '自転車' : car ?? '車';
  const caption = [s.caption, { color: sub }];
  const rule = [s.rule, { borderColor: edge }];
  const metric = (label: string, value: string, unit?: string) => (
    <View style={{ flex: 1 }}>
      <Text style={caption}>{label}</Text>
      <Text style={[s.metric, { color: fg }]} adjustsFontSizeToFit numberOfLines={1}>
        {value}{unit && <Text style={caption}> {unit}</Text>}
      </Text>
    </View>
  );
  const map = (
    <View style={[s.map, full ? { flex: 1 } : wide ? { width: '45%' } : { height: Math.min(height * 0.27, 245) }]}>
      <DriveMap theme={theme} savedPoints={route.points} discoveries={discoveries} newStops={candidates}
        full={full} toggle={() => setFull(v => !v)} />
    </View>
  );
  const details = (
    <View style={s.column}>
      <ScrollView contentContainerStyle={s.scroll}>
        <Text style={caption}>{dateLabel}　/　{mode}</Text>
        <Text style={[s.title, { color: fg }]}>{route.name}</Text>
        <View style={s.totals}>
          {metric('走行距離', route.totalDistance.toFixed(2), 'km')}
          {metric('経過時間', formatDuration(route.endTime - route.startTime))}
        </View>
        {!route.id && <Text style={caption}>端末に保存済みです。送信後にルート詳細から再確認できます。</Text>}
        <View style={[s.highlight, { backgroundColor: box }]}>
          <View style={s.row}>
            <View style={[s.line, { backgroundColor: accent }]} />
            <Text style={[s.label, { color: fg }]}>新しく通った道</Text>
            {discoveries && <Text style={[s.value, { color: accent }]}>{newKm}</Text>}
          </View>
          {history.status === 'ready' && <Text style={caption}>
            {history.first ? '最初の記録です。' : ''}過去の記録にない約250m四方の区画を通った距離の目安です。
          </Text>}
          {history.status === 'loading' && <Text style={caption}>
            過去のルートと照合中{history.total ? '　' + history.done + ' / ' + history.total : '…'}
          </Text>}
          {history.status === 'pending' && <Text style={caption}>送信待ちの記録があるため、初走行と実績の判定は保留中です。</Text>}
          {(history.status === 'confirm' || history.status === 'failed') && <>
            <Text style={caption}>{history.status === 'confirm'
              ? '過去' + history.total + '件の走行データを読み込みます。通信量が多くなるためWi-Fiをおすすめします。'
              : '履歴を取得できないため、新しい道の距離と実績は未集計です。'}</Text>
            <TouchableOpacity style={s.retry} onPress={() =>
              history.status === 'confirm' ? setConfirmed(true) : setAttempt(n => n + 1)}>
              <Text style={[s.label, { color: accent }]}>{history.status === 'confirm' ? '履歴を読み込んで集計' : '再試行'}</Text>
            </TouchableOpacity>
          </>}
        </View>
        {history.status === 'ready' && <DriveAchievements userId={route.userId} progress={history.progress} theme={theme} />}
        <View style={rule}>
          <View style={s.row}>
            <Ionicons name="location-outline" size={18} color={sub} />
            <Text style={[s.label, { color: fg }]}>立ち寄りスポット</Text>
            {spots && <Text style={[s.label, { color: fg }]}>{spots.known.length + spots.candidates.length}か所</Text>}
          </View>
          {!spots && <Text style={caption}>{spots === null ? 'スポット情報を取得できませんでした。' : 'スポットを確認中…'}</Text>}
          {spots && <>
            <View style={s.row}>
              <Text style={[s.label, { color: accent }]}>新スポット</Text>
              <Text style={{ color: fg }}>初訪問 {firstVisits}か所{candidates?.length ? ' ＋ 候補 ' + candidates.length + 'か所' : ''}</Text>
            </View>
            {spots.known.map(place => (
              <View key={place.id} style={s.row}>
                <Text style={{ color: fg, flex: 1 }}>{place.name}</Text>
                {place.first && <Text style={{ color: accent }}>初訪問</Text>}
              </View>
            ))}
            {!!spots.candidates.length && <>
              <Text style={caption}>未登録の停車地点 {spots.candidates.length}か所{!candidates && '（初回判定は履歴照合後）'}</Text>
              {!!candidates?.length && <View style={s.row}>
                <View style={s.pin} />
                <Text style={[caption, { flex: 1 }]}>初めての停車候補は地図のオレンジの＋です。ルート詳細から登録できます。</Text>
              </View>}
            </>}
          </>}
          {visitFailed && <Text style={caption}>一部の来訪履歴を更新できませんでした。</Text>}
        </View>
        {!!segments?.length && (
          <View style={rule}>
            <Text style={[s.label, { color: fg }]}>区間タイム</Text>
            {segments.map(r => <Text key={r.segment.id + String(r.reverse)} style={{ color: r.isNewBest ? accent : fg }}>
              {formatSegmentResult(r)}
            </Text>)}
          </View>
        )}
        <Text style={caption}>平均 {route.avgSpeed.toFixed(1)} km/h　・　{route.points.length.toLocaleString('ja-JP')} 記録点</Text>
      </ScrollView>
      <View style={[s.actions, { borderColor: edge }]}>
        {onDetails && <TouchableOpacity onPress={onDetails} style={[s.button, { backgroundColor: box }]}>
          <Text style={[s.buttonText, { color: fg }]}>ルート詳細</Text>
        </TouchableOpacity>}
        <TouchableOpacity onPress={onClose} style={[s.button, { backgroundColor: accent }]}>
          <Text style={[s.buttonText, { color: onAccent }]}>{replay ? '詳細に戻る' : '完了'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
  return (
    <Modal visible animationType="fade" supportedOrientations={['portrait', 'landscape']} onRequestClose={() => full ? setFull(false) : onClose()}>
      <SafeAreaView style={{ flex: 1, backgroundColor: bg }}>
        <View style={[s.header, { borderColor: edge }]}>
          <Ionicons name={replay ? 'stats-chart-outline' : 'checkmark-circle'} color={accent} size={21} />
          <Text style={[s.label, { color: fg }]}>{replay ? 'リザルト' : route.id ? '記録を保存しました' : '端末に保存・送信待ち'}</Text>
          {segments?.some(r => r.isNewBest) && <Text style={{ color: accent, fontSize: 12 }}>自己ベスト更新</Text>}
          <TouchableOpacity accessibilityLabel="閉じる" onPress={onClose} style={s.close}>
            <Ionicons name="close" size={23} color={fg} />
          </TouchableOpacity>
        </View>
        <View style={{ flex: 1, flexDirection: wide ? (prefs.metersLeft ? 'row-reverse' : 'row') : 'column' }}>
          {map}
          {!full && details}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: 16, paddingRight: 6, minHeight: 48, borderBottomWidth: 1 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  map: { overflow: 'hidden' },
  column: { flex: 1 },
  scroll: { paddingHorizontal: 17, paddingVertical: 15, gap: 9 },
  title: { fontSize: 21, fontWeight: 'bold' },
  caption: { fontSize: 12, lineHeight: 18 },
  totals: { flexDirection: 'row', marginVertical: 4, gap: 12 },
  metric: { fontWeight: '700', fontSize: 27, fontVariant: ['tabular-nums'] },
  label: { fontSize: 14, fontWeight: '700', flexShrink: 1, marginRight: 'auto' },
  value: { fontSize: 19, fontWeight: '700', fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  highlight: { padding: 14, borderRadius: 12, gap: 7 },
  line: { width: 15, height: 4, borderRadius: 2 },
  pin: { width: 9, height: 9, backgroundColor: '#e27715', borderRadius: 5 },
  retry: { minHeight: 42, justifyContent: 'center' },
  rule: { paddingVertical: 12, borderTopWidth: 1, gap: 9 },
  actions: { flexDirection: 'row', padding: 12, gap: 10, borderTopWidth: 1 },
  button: { flex: 1, minHeight: 46, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontWeight: '700', fontSize: 15 },
});
