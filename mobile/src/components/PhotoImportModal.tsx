import { useScreenStyles, type ScreenColors } from './drive/screenTheme';
import { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, FlatList, ActivityIndicator, Linking } from 'react-native';
import { Image } from 'expo-image';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Landmark, LandmarkPhoto } from '../types';
import { requestMediaAccess, scanGeotaggedPhotos, loadDismissed, addDismissed, MediaAccess, ScanProgress } from '../utils/galleryScan';
import { matchPhotosToSpots, importedSourceIds, SpotPhotoGroup, GeoPhoto } from '../utils/photoAlbum';
import { uploadSpotPhoto, addLandmarkPhotos } from '../firebase/landmarks';

// ギャラリーの写真を、撮った場所の近くのスポットのアルバムに取り込む。
// 期間を選ぶ → 位置情報つきの写真を探す → スポットごとに確認（チェックを外せる）→ 縮小してアップロード

type Phase = 'start' | 'scanning' | 'review' | 'uploading' | 'done';
type Range = '3m' | '1y' | 'all';

const RANGES: { key: Range; label: string }[] = [
  { key: '3m', label: '最近3ヶ月' },
  { key: '1y', label: '最近1年' },
  { key: 'all', label: 'すべて' },
];
const EST_MB_PER_PHOTO = 0.5; // 本体1600px＋サムネイル640px のおおよそ
const KEEP_AWAKE_TAG = 'photo-import';

function sinceOf(range: Range): number {
  const now = Date.now();
  if (range === '3m') return now - 92 * 86400000;
  if (range === '1y') return now - 366 * 86400000;
  return 0;
}

function shortDate(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear() % 100}/${d.getMonth() + 1}/${d.getDate()}`;
}

interface Props {
  visible: boolean;
  onClose: () => void;
  userId: string;
  landmarks: Landmark[];
  onlySpot?: Landmark;  // スポット詳細から開いた時: そのスポットの写真だけ探す
  onImported: (landmarkId: string, photos: LandmarkPhoto[]) => void;
}

export default function PhotoImportModal({ visible, onClose, userId, landmarks, onlySpot, onImported }: Props) {
  const { colors, styles } = useScreenStyles(makeStyles);
  const [phase, setPhase] = useState<Phase>('start');
  const [range, setRange] = useState<Range>(onlySpot ? 'all' : '1y');
  const [includeSkipped, setIncludeSkipped] = useState(!!onlySpot);
  const [access, setAccess] = useState<MediaAccess | null>(null);
  const [progress, setProgress] = useState<ScanProgress>({ checked: 0, total: 0, newlyRead: 0 });
  const [groups, setGroups] = useState<SpotPhotoGroup<Landmark>[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [upload, setUpload] = useState({ done: 0, total: 0, failed: 0, spot: '' });
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef(false);

  // 写真を探している間・アップロード中は画面を消さない
  // （画面が消えてアプリが裏に回ると、Android では JS のタイマーが止まり取り込みも止まるため）
  const busy = phase === 'scanning' || phase === 'uploading';
  useEffect(() => {
    if (!busy) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => { deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {}); };
  }, [busy]);

  // 開くたびに最初から
  useEffect(() => {
    if (!visible) return;
    setPhase('start');
    setRange(onlySpot ? 'all' : '1y');
    setIncludeSkipped(!!onlySpot);
    setGroups([]);
    setSelected(new Set());
    setError(null);
    cancelRef.current = false;
  }, [visible, onlySpot?.id]);

  const startScan = async () => {
    setError(null);
    const acc = await requestMediaAccess().catch(() => 'denied' as const);
    setAccess(acc);
    if (acc === 'denied') {
      setError('写真へのアクセスが許可されていません。設定アプリでこのアプリの「写真と動画」を許可してください。');
      return;
    }
    cancelRef.current = false;
    setProgress({ checked: 0, total: 0, newlyRead: 0 });
    setPhase('scanning');
    try {
      const photos = await scanGeotaggedPhotos(sinceOf(range), setProgress, () => cancelRef.current);
      const exclude = importedSourceIds(landmarks);
      if (!includeSkipped) (await loadDismissed()).forEach(id => exclude.add(id));
      const found = matchPhotosToSpots(photos, onlySpot ? [onlySpot] : landmarks, exclude);
      setGroups(found);
      setSelected(new Set(found.flatMap(g => g.photos.map(p => p.id))));
      setPhase('review');
    } catch (e) {
      setError(`写真を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`);
      setPhase('start');
    }
  };

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleGroup = (g: SpotPhotoGroup<Landmark>) => setSelected(prev => {
    const next = new Set(prev);
    const allOn = g.photos.every(p => next.has(p.id));
    g.photos.forEach(p => { if (allOn) next.delete(p.id); else next.add(p.id); });
    return next;
  });

  const startUpload = async () => {
    const plan = groups
      .map(g => ({ spot: g.spot, photos: g.photos.filter(p => selected.has(p.id)) }))
      .filter(g => g.photos.length > 0);
    const total = plan.reduce((s, g) => s + g.photos.length, 0);
    // チェックを外した写真は次回から候補に出さない
    const skipped = groups.flatMap(g => g.photos.filter(p => !selected.has(p.id)).map(p => p.id));
    await addDismissed(skipped).catch(() => {});
    if (total === 0) { onClose(); return; }

    cancelRef.current = false;
    setUpload({ done: 0, total, failed: 0, spot: '' });
    setPhase('uploading');
    let done = 0, failed = 0;
    for (const g of plan) {
      if (cancelRef.current) break;
      for (const p of g.photos) {
        if (cancelRef.current) break;
        setUpload({ done, total, failed, spot: g.spot.name });
        try {
          const photo = await uploadSpotPhoto(userId, g.spot.id!, {
            uri: p.uri, width: p.width, height: p.height, takenAt: p.takenAt, sourceId: p.id,
          });
          // 1枚ごとに保存（途中で止まっても、そこまでの写真はアルバムに残り、次回は残りだけが候補に出る）
          await addLandmarkPhotos(g.spot.id!, [photo]);
          onImported(g.spot.id!, [photo]);
        } catch {
          failed++;
        }
        done++;
      }
    }
    setUpload({ done, total, failed, spot: '' });
    setPhase('done');
  };

  const selectedCount = selected.size;
  const pct = progress.total > 0 ? Math.min(100, Math.round(progress.checked / progress.total * 100)) : 0;

  const renderThumb = (p: GeoPhoto) => {
    const on = selected.has(p.id);
    return (
      <TouchableOpacity key={p.id} onPress={() => toggle(p.id)} activeOpacity={0.8} style={styles.thumbWrap}>
        <Image source={{ uri: p.uri }} style={[styles.thumb, !on && { opacity: 0.35 }]} contentFit="cover" recyclingKey={p.id} />
        <View style={[styles.check, on && styles.checkOn]}>{on && <Text style={styles.checkMark}>✓</Text>}</View>
        <Text style={styles.thumbDate}>{shortDate(p.takenAt)}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => { if (phase !== 'uploading') onClose(); }}>
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>{onlySpot ? `📷 ${onlySpot.name} の写真を探す` : '📷 写真をアルバムに取り込む'}</Text>
          {phase !== 'uploading' && (
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={styles.close}>✕</Text>
            </TouchableOpacity>
          )}
        </View>

        {phase === 'start' && (
          <View style={styles.body}>
            <Text style={styles.lead}>
              {onlySpot
                ? `ギャラリーの写真から、「${onlySpot.name}」の近くで撮った写真を探してアルバムに追加します。`
                : 'ギャラリーの写真の撮影場所を見て、近くのスポットごとにアルバムへ振り分けます。取り込む前に確認できます。'}
            </Text>
            <Text style={styles.label}>探す期間</Text>
            <View style={styles.chips}>
              {RANGES.map(r => (
                <TouchableOpacity key={r.key} onPress={() => setRange(r.key)} style={[styles.chip, range === r.key && styles.chipOn]}>
                  <Text style={[styles.chipText, range === r.key && styles.chipTextOn]}>{r.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {!onlySpot && (
              <TouchableOpacity onPress={() => setIncludeSkipped(v => !v)} style={styles.optRow}>
                <View style={[styles.box, includeSkipped && styles.boxOn]}>{includeSkipped && <Text style={styles.boxMark}>✓</Text>}</View>
                <Text style={styles.optText}>前にスキップした写真も表示する</Text>
              </TouchableOpacity>
            )}
            <Text style={styles.note}>
              初回は写真の位置を1枚ずつ読むので時間がかかります（数千枚で数分）。2回目からは新しい写真だけを読みます。
              位置情報のない写真（スクリーンショット等）は対象外です。
            </Text>
            {error && <Text style={styles.error}>{error}</Text>}
            {error && access === 'denied' && (
              <TouchableOpacity onPress={() => Linking.openSettings()}><Text style={styles.link}>設定アプリを開く</Text></TouchableOpacity>
            )}
            <TouchableOpacity style={styles.primary} onPress={startScan}>
              <Text style={styles.primaryText}>写真を探す</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'scanning' && (
          <View style={[styles.body, { alignItems: 'center', justifyContent: 'center', flex: 1 }]}>
            <ActivityIndicator color={colors.accent} size="large" />
            <Text style={styles.progressText}>写真を確認中… {progress.checked.toLocaleString()} / {progress.total.toLocaleString()}（{pct}%）</Text>
            {progress.newlyRead > 0 && <Text style={styles.note}>新しく位置を読んだ写真: {progress.newlyRead.toLocaleString()}枚</Text>}
            <View style={styles.bar}><View style={[styles.barFill, { width: `${pct}%` }]} /></View>
            <TouchableOpacity onPress={() => { cancelRef.current = true; }} style={styles.secondary}>
              <Text style={styles.secondaryText}>ここまでの結果を見る</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'review' && (
          groups.length === 0 ? (
            <View style={styles.body}>
              <Text style={styles.lead}>
                {onlySpot ? 'このスポットの近くで撮った新しい写真は見つかりませんでした。' : 'スポットの近くで撮った新しい写真は見つかりませんでした。'}
              </Text>
              {access === 'limited' && <Text style={styles.note}>写真へのアクセスが「一部の写真のみ」になっています。すべての写真を対象にするには、設定アプリで「すべて許可」にしてください。</Text>}
              <TouchableOpacity style={styles.primary} onPress={onClose}><Text style={styles.primaryText}>閉じる</Text></TouchableOpacity>
            </View>
          ) : (
            <>
              <FlatList
                data={groups}
                keyExtractor={g => g.spot.id!}
                contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
                ListHeaderComponent={
                  <Text style={styles.note}>
                    {groups.length}か所・{groups.reduce((s, g) => s + g.photos.length, 0)}枚 見つかりました。タップで選択を外せます（外した写真は次回から表示しません）。
                  </Text>
                }
                renderItem={({ item: g }) => {
                  const on = g.photos.filter(p => selected.has(p.id)).length;
                  return (
                    <View style={styles.group}>
                      <View style={styles.groupHeader}>
                        <Text style={styles.groupName} numberOfLines={1}>⭐ {g.spot.name}</Text>
                        <Text style={styles.groupCount}>{on}/{g.photos.length}枚</Text>
                        <TouchableOpacity onPress={() => toggleGroup(g)}>
                          <Text style={styles.link}>{on === g.photos.length ? '全解除' : '全選択'}</Text>
                        </TouchableOpacity>
                      </View>
                      <FlatList
                        horizontal
                        data={g.photos}
                        keyExtractor={p => p.id}
                        renderItem={({ item }) => renderThumb(item)}
                        initialNumToRender={6}
                        showsHorizontalScrollIndicator={false}
                      />
                    </View>
                  );
                }}
              />
              <View style={styles.footer}>
                <TouchableOpacity style={[styles.primary, { marginTop: 0 }, selectedCount === 0 && { backgroundColor: colors.sub }]} onPress={startUpload}>
                  <Text style={styles.primaryText}>
                    {selectedCount > 0 ? `${selectedCount}枚を取り込む（約${Math.max(1, Math.round(selectedCount * EST_MB_PER_PHOTO))}MB）` : '取り込まずに閉じる'}
                  </Text>
                </TouchableOpacity>
                {selectedCount >= 50 && <Text style={[styles.note, { textAlign: 'center', marginTop: 6, marginBottom: 0 }]}>枚数が多いので Wi-Fi での取り込みがおすすめです</Text>}
              </View>
            </>
          )
        )}

        {phase === 'uploading' && (
          <View style={[styles.body, { alignItems: 'center', justifyContent: 'center', flex: 1 }]}>
            <ActivityIndicator color={colors.accent} size="large" />
            <Text style={styles.progressText}>アップロード中… {upload.done} / {upload.total}</Text>
            {!!upload.spot && <Text style={styles.note}>{upload.spot}</Text>}
            <Text style={[styles.note, { textAlign: 'center' }]}>終わるまで画面は自動で消えません。{'\n'}他のアプリに切り替えると一時停止し、戻ると続きから再開します。</Text>
            <View style={styles.bar}><View style={[styles.barFill, { width: `${upload.total ? Math.round(upload.done / upload.total * 100) : 0}%` }]} /></View>
            <TouchableOpacity onPress={() => { cancelRef.current = true; }} style={styles.secondary}>
              <Text style={styles.secondaryText}>中止（ここまでの写真は保存）</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'done' && (
          <View style={styles.body}>
            <Text style={styles.lead}>
              {upload.done - upload.failed}枚をアルバムに取り込みました
              {upload.failed > 0 ? `（${upload.failed}枚は失敗。もう一度「写真を探す」と再挑戦できます）` : ''}
              {upload.done < upload.total ? `\n中止したため ${upload.total - upload.done}枚は取り込んでいません。` : ''}
            </Text>
            <TouchableOpacity style={styles.primary} onPress={onClose}><Text style={styles.primaryText}>閉じる</Text></TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 52, paddingBottom: 14, backgroundColor: colors.bg, borderBottomWidth: 1, borderBottomColor: colors.edge },
  title: { flex: 1, color: colors.fg, fontSize: 17, fontWeight: '700' },
  close: { color: colors.sub, fontSize: 20 },
  body: { padding: 20 },
  lead: { color: colors.fg, fontSize: 15, lineHeight: 23, marginBottom: 18 },
  label: { color: colors.sub, fontSize: 13, fontWeight: '600', marginBottom: 8 },
  chips: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.panel, borderWidth: 1.5, borderColor: colors.edge },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.fg, fontSize: 13 },
  chipTextOn: { color: colors.onAccent, fontWeight: '700' },
  optRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: colors.edge, backgroundColor: colors.panel, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  boxMark: { color: colors.onAccent, fontSize: 13, fontWeight: '700' },
  optText: { color: colors.fg, fontSize: 13 },
  note: { color: colors.sub, fontSize: 12, lineHeight: 18, marginBottom: 12 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 19, marginBottom: 8 },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  primary: { backgroundColor: colors.accent, borderRadius: 12, padding: 15, alignItems: 'center', marginTop: 12 },
  primaryText: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
  secondary: { marginTop: 20, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1.5, borderColor: colors.edge, backgroundColor: colors.panel },
  secondaryText: { color: colors.fg, fontSize: 14 },
  progressText: { color: colors.fg, fontSize: 15, fontWeight: '600', marginTop: 16, marginBottom: 6 },
  bar: { width: '80%', height: 6, borderRadius: 3, backgroundColor: colors.edge, overflow: 'hidden', marginTop: 6 },
  barFill: { height: 6, backgroundColor: colors.accent },
  group: { backgroundColor: colors.panel, borderRadius: 12, padding: 12, marginBottom: 12 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  groupName: { flex: 1, color: colors.fg, fontSize: 15, fontWeight: '700' },
  groupCount: { color: colors.sub, fontSize: 12 },
  thumbWrap: { marginRight: 8, alignItems: 'center' },
  thumb: { width: 84, height: 84, borderRadius: 8, backgroundColor: colors.edge },
  thumbDate: { color: colors.sub, fontSize: 10, marginTop: 3 },
  check: { position: 'absolute', top: 4, right: 4, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.fg, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.accent },
  checkMark: { color: colors.onAccent, fontSize: 12, fontWeight: '800' },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, paddingBottom: 28, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.edge },
});
