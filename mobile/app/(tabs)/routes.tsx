import { RouteTags } from '../../src/components/drive/RouteTags';
import { routeLabelIndex, routeLabels } from '../../src/utils/routeLabels';
import { Ionicons } from '@expo/vector-icons';
import { MetricStrip } from '../../src/components/drive/MetricStrip';
import { useScreenStyles, type ScreenColors } from '../../src/components/drive/screenTheme';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, ActivityIndicator, TextInput, ScrollView } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useAuthStore } from '../../src/store/authStore';
import { getUserRoutesMetadata, getUserRoutesMetadataSince, deleteRoute, RouteMetadata } from '../../src/firebase/routes';
import { getUserCars, getUserTags, type TagDef } from '../../src/firebase/cars';
import { loadCachedRoutes, saveRoutesCache, clearRoutesCache, mergeRoutes } from '../../src/utils/routeCache';
import HelpModal from '../../src/components/HelpModal';
import { useUiStore } from '../../src/store/uiStore';

const ROUTES_HELP = [
  { q: 'ルートの見方は？', a: 'タップすると詳細マップが開きます。長押しで削除できます。' },
  { q: 'アイコンの意味は？', a: '車・自転車・徒歩／公共交通の移動手段を表します。' },
  { q: 'ルート名を変えるには？', a: '詳細画面のルート名の横にある ✏️ をタップすると変更できます。' },
  { q: '絞り込みは？', a: '検索欄でルート名・車名・タグを検索、その下のチップで車両・年の絞り込みができます。' },
  { q: 'ルートが消えてしまった？', a: '引っ張って更新（プルダウン）してみてください。Firebaseと同期します。' },
];

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' });
}
function formatDuration(start: number, end: number): string {
  const mins = Math.round((end - start) / 60000);
  return mins < 60 ? `${mins}分` : `${Math.floor(mins / 60)}h${mins % 60}m`;
}

export default function RoutesScreen() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const { user } = useAuthStore();
  const [routes, setRoutes] = useState<RouteMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'routes';
  const loadedUidRef = useRef<string | null>(null);
  // 検索・絞り込み（車両=タグID、年）
  const [search, setSearch] = useState('');
  const [carTagFilter, setCarTagFilter] = useState<string | null>(null);
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const [cars, setCars] = useState<{ id?: string; nickname: string; tagId?: string }[]>([]);

  const [tags, setTags] = useState<TagDef[]>([]);
  const labelIndex = useMemo(() => routeLabelIndex(tags, cars), [tags, cars]);

  useFocusEffect(useCallback(() => {
    if (!user) return;
    let active = true;
    getUserCars(user.uid).then(data => { if (active) setCars(data); }).catch(() => {});
    getUserTags(user.uid).then(data => { if (active) setTags(data); }).catch(() => {});
    return () => { active = false; };
  }, [user?.uid]));

  const years = useMemo(
    () => Array.from(new Set(routes.map(r => new Date(r.startTime).getFullYear()))).sort((a, b) => b - a),
    [routes]
  );

  const filteredRoutes = useMemo(() => routes.filter(r =>
    (!search || (r.name ?? '').toLowerCase().includes(search.toLowerCase()) ||
      routeLabels(r.tags, labelIndex).some(tag => tag.name.toLowerCase().includes(search.toLowerCase()))) &&
    (!carTagFilter || (r.tags ?? []).includes(carTagFilter)) &&
    (!yearFilter || new Date(r.startTime).getFullYear() === yearFilter)
  ), [routes, search, carTagFilter, yearFilter, labelIndex]);

  // 起動時 / アカウント切替時: キャッシュを即表示 → 差分フェッチ
  useEffect(() => {
    if (!user) return;
    if (loadedUidRef.current === user.uid) return; // 同一ユーザーは再ロードしない
    // アカウントが変わったら前ユーザーのデータをクリア
    loadedUidRef.current = user.uid;
    setRoutes([]);
    setTags([]);
    setCars([]);
    setCarTagFilter(null);
    setLoading(true);

    (async () => {
      const cached = await loadCachedRoutes(user.uid);
      if (cached) {
        setRoutes(cached.routes);
        setLoading(false);
        // 差分フェッチ
        setSyncing(true);
        try {
          const newRoutes = await getUserRoutesMetadataSince(user.uid, cached.lastFetchTime);
          if (newRoutes.length > 0) {
            const merged = mergeRoutes(cached.routes, newRoutes);
            setRoutes(merged);
            await saveRoutesCache(user.uid, merged, Date.now());
          }
        } catch {
          // 差分フェッチ失敗時はフルフェッチにフォールバック
          try {
            const data = await getUserRoutesMetadata(user.uid);
            setRoutes(data);
            await saveRoutesCache(user.uid, data, Date.now());
          } catch {
            // フルフェッチも失敗した場合はキャッシュ表示のまま
          }
        } finally {
          setSyncing(false);
        }
      } else {
        // キャッシュなし: フルフェッチ
        try {
          const data = await getUserRoutesMetadata(user.uid);
          setRoutes(data);
          await saveRoutesCache(user.uid, data, Date.now());
        } catch {
          Alert.alert('エラー', 'データの読み込みに失敗しました');
        } finally {
          setLoading(false);
        }
      }
    })();
  }, [user?.uid]);

  // プルダウン更新: フルフェッチでキャッシュ再構築（リストは表示したまま）
  const loadRoutes = async () => {
    if (!user) return;
    setSyncing(true);
    try {
      const data = await getUserRoutesMetadata(user.uid);
      setRoutes(data);
      await saveRoutesCache(user.uid, data, Date.now());
    } catch {
      Alert.alert('エラー', 'データの読み込みに失敗しました');
    } finally {
      setSyncing(false);
    }
  };

  const handleDelete = (route: RouteMetadata) => {
    if (!route.id) return;
    Alert.alert('削除確認', `「${route.name}」を削除しますか？`, [
      { text: 'キャンセル', style: 'cancel' },
      {
        text: '削除', style: 'destructive',
        onPress: async () => {
          try {
            await deleteRoute(route.id!);
            setRoutes(r => {
              const updated = r.filter(x => x.id !== route.id);
              if (user) saveRoutesCache(user.uid, updated, Date.now());
              return updated;
            });
          } catch {
            Alert.alert('エラー', '削除に失敗しました');
          }
        },
      },
    ]);
  };

  const distance = useMemo(() => filteredRoutes.reduce((sum, r) => sum + r.totalDistance, 0), [filteredRoutes]);

  const renderItem = ({ item }: { item: RouteMetadata }) => (
    <TouchableOpacity
      style={styles.card}
      onPress={() => router.push(`/route/${item.id}`)}
      onLongPress={() => handleDelete(item)}
    >
      <View style={styles.cardHeader}>
        <Ionicons name={item.mode === 'walk' ? 'walk-outline' : item.mode === 'bicycle' ? 'bicycle-outline' : 'car-sport-outline'}
          size={19} color={colors.accent} style={{ marginRight: 8 }} />
        <Text style={styles.cardName} numberOfLines={1}>{item.name}</Text>
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          {item.source === 'imported' && (
            <Text style={[styles.badge, styles.badgeImported]}>インポート</Text>
          )}
          <TouchableOpacity onPress={() => handleDelete(item)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="trash-outline" accessibilityLabel="削除" size={17} color={colors.sub} />
          </TouchableOpacity>
        </View>
      </View>
      <View style={styles.cardInfo}>
        <Text style={styles.cardDate}>{formatDate(item.startTime)}</Text>
        <RouteTags colors={colors} ids={item.tags} index={labelIndex} />
      </View>
      <View style={styles.cardMetrics}>
        <Text style={styles.distance}>{item.totalDistance.toFixed(1)} <Text style={styles.cardMetric}>km</Text></Text>
        <Text style={styles.cardMetric}>{formatDuration(item.startTime, item.endTime)}</Text>
        <Text style={styles.cardMetric}>平均 {item.avgSpeed.toFixed(0)} km/h</Text>
      </View>
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="ルート画面の使い方" items={ROUTES_HELP} />
      {syncing && (
        <View style={styles.syncBar}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={styles.syncText}>同期中...</Text>
        </View>
      )}
      {/* 検索・絞り込み */}
      <View style={styles.filterArea}>
        <MetricStrip theme={colors} items={[
          ['走行距離', distance.toLocaleString('ja-JP', { maximumFractionDigits: 1 }), 'km'],
          ['ルート', filteredRoutes.length.toLocaleString('ja-JP'), '件'],
        ]} />
        <TextInput
          style={styles.searchInput}
          placeholder="ルート名・車名・タグで検索"
          placeholderTextColor={colors.sub}
          value={search}
          onChangeText={setSearch}
        />
        {(cars.some(c => c.tagId) || years.length > 1) && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
            {cars.filter(c => c.tagId).map(c => (
              <TouchableOpacity
                key={c.id}
                style={[styles.filterChip, carTagFilter === c.tagId && styles.filterChipActive]}
                onPress={() => setCarTagFilter(carTagFilter === c.tagId ? null : c.tagId!)}
              >
                <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: labelIndex.get(c.tagId!)?.color || colors.sub }} />
                <Text style={[styles.filterChipText, carTagFilter === c.tagId && styles.filterChipTextActive]}>{c.nickname}</Text>
              </TouchableOpacity>
            ))}
            {years.map(y => (
              <TouchableOpacity
                key={y}
                style={[styles.filterChip, yearFilter === y && styles.filterChipActive]}
                onPress={() => setYearFilter(yearFilter === y ? null : y)}
              >
                <Text style={[styles.filterChipText, yearFilter === y && styles.filterChipTextActive]}>{y}年</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
      </View>
      {loading ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 64 }} />
      ) : (
        <FlatList
          data={filteredRoutes}
          renderItem={renderItem}
          keyExtractor={item => item.id!}
          contentContainerStyle={{ padding: 16 }}
          onRefresh={loadRoutes}
          refreshing={syncing}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {routes.length > 0 ? '条件に合うルートがありません' : 'ルートがありません\n記録タブから記録を開始してください'}
            </Text>
          }
        />
      )}
    </View>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  syncBar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: colors.tint },
  syncText: { fontSize: 12, color: colors.accent },
  filterArea: { paddingHorizontal: 16, paddingBottom: 10, backgroundColor: colors.bg, borderBottomWidth: 1, borderBottomColor: colors.edge },
  searchInput: { backgroundColor: colors.field, color: colors.fg, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14 },
  filterChip: { flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: colors.field, borderWidth: 1, borderColor: colors.edge, marginRight: 8, marginBottom: 6 },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterChipText: { fontSize: 12, color: colors.sub, fontWeight: '500' },
  filterChipTextActive: { color: colors.onAccent, fontWeight: '700' },
  card: {
    backgroundColor: colors.panel, borderRadius: 12, padding: 16, marginBottom: 10,
    borderWidth: 1, borderColor: colors.edge,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  cardName: { color: colors.fg, fontSize: 15, fontWeight: '600', flex: 1, marginRight: 8 },
  badge: { backgroundColor: colors.successBg, color: colors.success, fontSize: 11, fontWeight: '500', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 2 },
  badgeImported: { backgroundColor: colors.warningBg, color: colors.warning },
  cardInfo: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, marginBottom: 8 },
  cardDate: { color: colors.sub, fontSize: 12 },
  distance: { fontSize: 21, fontWeight: '700', fontVariant: ['tabular-nums'], color: colors.fg },
  cardMetrics: { flexDirection: 'row', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' },
  cardMetric: { color: colors.sub, fontSize: 13 },
  empty: { color: colors.sub, textAlign: 'center', marginTop: 80, lineHeight: 26, fontSize: 15 },
});
