import { useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  Modal, TextInput, Alert, ScrollView, ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import { useAuthStore } from '../../src/store/authStore';
import {
  getUserLandmarks, saveLandmark, recordVisit,
  uploadSpotPhoto, updateLandmark,
} from '../../src/firebase/landmarks';
import { Landmark } from '../../src/types';
import { deleteDoc, doc } from 'firebase/firestore';
import { db } from '../../src/firebase/config';
import HelpModal from '../../src/components/HelpModal';
import PhotoImportModal from '../../src/components/PhotoImportModal';
import { thumbOf } from '../../src/utils/photoAlbum';
import { useUiStore } from '../../src/store/uiStore';
import { SPOT_CATEGORIES, categorizeByName } from '../../src/utils/spotCategory';
import { fetchNearbyPois, NearbyPoi } from '../../src/utils/nearbyPoi';

const LANDMARKS_HELP = [
  { q: 'スポットの追加方法は？', a: '「＋ 現在地にスポットを追加」ボタンで現在地にスポットを登録できます。近くの施設が候補に出るので、タップすると名前とカテゴリが自動入力されます。' },
  { q: '名前・カテゴリの変更は？', a: 'スポット詳細画面の ✏️ をタップすると編集できます。' },
  { q: '🪄 自動分類とは？', a: '名前からコンビニ・ガソリンスタンド・SA/PAを判定して一括でカテゴリを付けます。手動で設定したカテゴリは変更しません。' },
  { q: '来訪回数を増やすには？', a: 'スポット詳細画面の「来訪を記録」ボタンを押すと来訪回数が増えます。' },
  { q: 'スポットを削除するには？', a: 'リスト右のゴミ箱アイコンをタップすると削除できます。' },
  { q: '📷 写真をアルバムに取り込むとは？', a: 'スマホのギャラリーの写真を撮影場所で判定し、近くのスポットのアルバムに振り分けて取り込みます。取り込む前に確認でき、チェックを外した写真は次回から表示しません。' },
];

const CATEGORIES = SPOT_CATEGORIES;
type SortKey = 'visitCount' | 'category' | 'lastVisit';

export default function LandmarksScreen() {
  const { user } = useAuthStore();
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>('visitCount');
  const [sortAsc, setSortAsc] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('その他');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<{ uri: string; width: number; height: number }[]>([]);
  const [saving, setSaving] = useState(false);
  const [nearbyPois, setNearbyPois] = useState<NearbyPoi[]>([]);
  const [autoCategorizing, setAutoCategorizing] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const { helpTarget, setHelpTarget } = useUiStore();
  const showHelp = helpTarget === 'landmarks';

  const load = async () => {
    if (!user) return;
    setLoading(true);
    const data = await getUserLandmarks(user.uid);
    setLandmarks(data);
    setLoading(false);
  };

  useEffect(() => { load(); }, [user]);

  const handlePickPhoto = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') { Alert.alert('エラー', 'カメラロールへのアクセス許可が必要です'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.9 });
    const a = result.canceled ? null : result.assets[0];
    if (a) setPhotos(p => [...p, { uri: a.uri, width: a.width, height: a.height }]);
  };

  const handleTakePhoto = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') { Alert.alert('エラー', 'カメラへのアクセス許可が必要です'); return; }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.9 });
    const a = result.canceled ? null : result.assets[0];
    if (a) setPhotos(p => [...p, { uri: a.uri, width: a.width, height: a.height }]);
  };

  const handleSave = async () => {
    if (!name.trim()) { Alert.alert('エラー', 'スポット名を入力してください'); return; }
    if (!user) return;
    setSaving(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') throw new Error('位置情報の許可が必要です');
      const loc = await Location.getCurrentPositionAsync({});
      const now = Date.now();
      const id = await saveLandmark({
        userId: user.uid, name: name.trim(), category,
        lat: loc.coords.latitude, lng: loc.coords.longitude,
        description: description.trim(), photos: [],
        visitCount: 1, firstVisit: now, lastVisit: now, createdAt: now,
      });
      const uploadedPhotos = [];
      for (const ph of photos) {
        uploadedPhotos.push(await uploadSpotPhoto(user.uid, id, { ...ph, takenAt: now }));
      }
      if (uploadedPhotos.length > 0) await updateLandmark(id, { photos: uploadedPhotos });
      // visitCountはsaveLandmark時に1で初期化済みなのでrecordVisitは不要（二重カウント防止）
      Alert.alert('登録完了', `${name}を登録しました`);
      setName(''); setCategory('その他'); setDescription(''); setPhotos([]);
      setShowAdd(false);
      await load();
    } catch (e: any) {
      Alert.alert('エラー', e.message);
    } finally {
      setSaving(false);
    }
  };

  // 追加モーダルを開く: 現在地の近隣施設候補も取得（タップで名前・カテゴリ自動入力）。
  // モーダルを閉じて開き直した場合に古いレスポンスで上書きしないようトークンで守る
  const poiReqIdRef = useRef(0);
  const openAddModal = async () => {
    setShowAdd(true);
    setNearbyPois([]);
    const reqId = ++poiReqIdRef.current;
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      const loc = await Location.getCurrentPositionAsync({});
      const pois = await fetchNearbyPois(loc.coords.latitude, loc.coords.longitude);
      if (poiReqIdRef.current === reqId) setNearbyPois(pois);
    } catch { /* 候補なしでも手入力できるので黙って続行 */ }
  };

  // 名前からコンビニ/ガソスタ/SA・PAを一括分類（判定と一致済みのものは触らない）
  const handleAutoCategorize = () => {
    const targets = landmarks
      .map(lm => ({ lm, cat: categorizeByName(lm.name) }))
      .filter((x): x is { lm: Landmark; cat: string } => x.cat != null && x.lm.category !== x.cat);
    if (targets.length === 0) {
      Alert.alert('自動分類', '分類できるスポットはありませんでした。\n（名前からコンビニ・ガソリンスタンド・SA/PAと判定できるものが対象です）');
      return;
    }
    const counts: Record<string, number> = {};
    targets.forEach(t => { counts[t.cat] = (counts[t.cat] ?? 0) + 1; });
    const summary = Object.entries(counts).map(([c, n]) => `${c}: ${n}件`).join(' / ');
    Alert.alert('自動分類', `${targets.length}件を分類します。\n${summary}`, [
      { text: 'キャンセル', style: 'cancel' },
      {
        text: '実行', onPress: async () => {
          setAutoCategorizing(true);
          try {
            for (const { lm, cat } of targets) {
              await updateLandmark(lm.id!, { category: cat });
              setLandmarks(prev => prev.map(x => x.id === lm.id ? { ...x, category: cat } : x));
            }
            Alert.alert('完了', `${targets.length}件を分類しました`);
          } catch {
            Alert.alert('エラー', '分類中にエラーが発生しました');
          } finally {
            setAutoCategorizing(false);
          }
        },
      },
    ]);
  };

  const handleDelete = (lm: Landmark) => {
    Alert.alert('削除確認', `「${lm.name}」を削除しますか？`, [
      { text: 'キャンセル', style: 'cancel' },
      {
        text: '削除', style: 'destructive',
        onPress: async () => {
          await deleteDoc(doc(db, 'landmarks', lm.id!));
          setLandmarks(prev => prev.filter(x => x.id !== lm.id));
        },
      },
    ]);
  };

  const renderItem = ({ item }: { item: Landmark }) => (
    <TouchableOpacity style={styles.card} onPress={() => router.push(`/landmark/${item.id}`)}>
      {item.photos.length > 0 && (
        <View>
          <Image source={{ uri: thumbOf(item.photos[0]) }} style={styles.cardPhoto} cachePolicy="memory-disk" contentFit="cover" />
          {item.photos.length > 1 && (
            <View style={styles.photoCount}><Text style={styles.photoCountText}>📷 {item.photos.length}</Text></View>
          )}
        </View>
      )}
      <View style={styles.cardBody}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardName} numberOfLines={1}>{item.name}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={styles.visitCount}>{item.visitCount}回</Text>
            <TouchableOpacity onPress={() => handleDelete(item)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={styles.deleteIcon}>🗑</Text>
            </TouchableOpacity>
          </View>
        </View>
        <Text style={styles.cardCategory}>{item.category}</Text>
        {item.description ? <Text style={styles.cardDesc} numberOfLines={2}>{item.description}</Text> : null}
      </View>
    </TouchableOpacity>
  );

  const sortedLandmarks = [...landmarks].sort((a, b) => {
    const dir = sortAsc ? 1 : -1;
    if (sortKey === 'visitCount') return dir * (a.visitCount - b.visitCount);
    if (sortKey === 'category') return dir * a.category.localeCompare(b.category, 'ja');
    return dir * ((a.lastVisit ?? 0) - (b.lastVisit ?? 0));
  });

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(a => !a);
    else { setSortKey(key); setSortAsc(false); }
  };

  const SORT_LABELS: Record<SortKey, string> = { visitCount: '来訪回数', category: 'カテゴリ', lastVisit: '最終訪問' };

  return (
    <View style={styles.container}>
      <HelpModal visible={showHelp} onClose={() => setHelpTarget(null)} title="スポット画面の使い方" items={LANDMARKS_HELP} />
      <View style={styles.topButtons}>
        <TouchableOpacity style={[styles.addButton, { flex: 1, margin: 0 }]} onPress={openAddModal}>
          <Text style={styles.addButtonText}>＋ 現在地にスポットを追加</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.importButton} onPress={() => setShowImport(true)} disabled={landmarks.length === 0}>
          <Text style={styles.importButtonText}>📷 写真を取り込む</Text>
        </TouchableOpacity>
      </View>
      {user && (
        <PhotoImportModal
          visible={showImport}
          onClose={() => setShowImport(false)}
          userId={user.uid}
          landmarks={landmarks}
          onImported={(id, added) => setLandmarks(prev => prev.map(l => l.id === id ? { ...l, photos: [...l.photos, ...added] } : l))}
        />
      )}

      {/* ソートバー */}
      <View style={styles.sortBar}>
        {(['visitCount', 'category', 'lastVisit'] as SortKey[]).map(key => (
          <TouchableOpacity
            key={key}
            style={[styles.sortBtn, sortKey === key && styles.sortBtnActive]}
            onPress={() => handleSort(key)}
          >
            <Text style={[styles.sortBtnText, sortKey === key && styles.sortBtnTextActive]}>
              {SORT_LABELS[key]}{sortKey === key ? (sortAsc ? ' ↑' : ' ↓') : ''}
            </Text>
          </TouchableOpacity>
        ))}
        <View style={{ flex: 1 }} />
        <TouchableOpacity
          style={[styles.sortBtn, autoCategorizing && { opacity: 0.5 }]}
          onPress={handleAutoCategorize}
          disabled={autoCategorizing}
        >
          <Text style={styles.sortBtnText}>{autoCategorizing ? '分類中…' : '🪄'}</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator color="#2563eb" style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          data={sortedLandmarks}
          renderItem={renderItem}
          keyExtractor={item => item.id!}
          contentContainerStyle={{ padding: 16 }}
          onRefresh={load}
          refreshing={loading}
          ListEmptyComponent={
            <Text style={styles.empty}>スポットがありません{'\n'}「＋ 現在地にスポットを追加」で登録</Text>
          }
        />
      )}

      <Modal visible={showAdd} animationType="slide">
        <ScrollView style={styles.modal} contentContainerStyle={{ paddingBottom: 60 }}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>スポットを追加</Text>
            <TouchableOpacity onPress={() => setShowAdd(false)}>
              <Text style={styles.modalClose}>✕</Text>
            </TouchableOpacity>
          </View>

          {nearbyPois.length > 0 && (
            <View style={{ marginBottom: 16 }}>
              <Text style={styles.label}>📍 近くの施設（タップで自動入力）</Text>
              <View style={{ backgroundColor: '#fff', borderRadius: 10, borderWidth: 1.5, borderColor: '#e8eaed' }}>
                {nearbyPois.map((p, i) => (
                  <TouchableOpacity
                    key={`${p.name}-${i}`}
                    onPress={() => { setName(p.name); setCategory(p.category); }}
                    style={{ paddingVertical: 10, paddingHorizontal: 12, borderBottomWidth: i < nearbyPois.length - 1 ? 1 : 0, borderBottomColor: '#f3f4f6', backgroundColor: name === p.name ? '#eff6ff' : 'transparent' }}
                  >
                    <Text style={{ fontSize: 14, color: '#1f2937' }}>
                      {p.name} <Text style={{ color: '#9ca3af', fontSize: 11 }}>{p.category}・{p.distM}m</Text>
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}
          <Text style={styles.label}>スポット名</Text>
          <TextInput style={styles.input} value={name}
            onChangeText={(v) => { setName(v); const c = categorizeByName(v); if (c) setCategory(c); }}
            placeholder="例: お気に入りのカフェ" placeholderTextColor="#9ca3af" />

          <Text style={styles.label}>カテゴリ</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }}>
            {CATEGORIES.map(c => (
              <TouchableOpacity key={c} onPress={() => setCategory(c)}
                style={[styles.chip, category === c && styles.chipActive]}>
                <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{c}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <Text style={styles.label}>メモ</Text>
          <TextInput style={[styles.input, { height: 80 }]} value={description}
            onChangeText={setDescription} multiline
            placeholder="感想や特徴など" placeholderTextColor="#9ca3af" />

          <Text style={styles.label}>写真</Text>
          <View style={styles.photoRow}>
            <TouchableOpacity style={styles.photoBtn} onPress={handleTakePhoto}>
              <Text style={styles.photoBtnText}>📷 撮影</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.photoBtn} onPress={handlePickPhoto}>
              <Text style={styles.photoBtnText}>🖼️ 選択</Text>
            </TouchableOpacity>
          </View>
          <ScrollView horizontal style={{ marginBottom: 20 }}>
            {photos.map((ph, i) => (
              <View key={i} style={{ marginRight: 8 }}>
                <Image source={{ uri: ph.uri }} style={styles.thumb} />
                <TouchableOpacity onPress={() => setPhotos(p => p.filter((_, j) => j !== i))}>
                  <Text style={{ color: '#ef4444', textAlign: 'center', fontSize: 12, marginTop: 4 }}>削除</Text>
                </TouchableOpacity>
              </View>
            ))}
          </ScrollView>

          <TouchableOpacity style={[styles.saveBtn, saving && { opacity: 0.6 }]} onPress={handleSave} disabled={saving}>
            <Text style={styles.saveBtnText}>{saving ? '保存中...' : '現在地に登録'}</Text>
          </TouchableOpacity>
        </ScrollView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f4f6f9' },
  helpBtn: { position: 'absolute', top: 12, right: 16, zIndex: 10, width: 24, height: 24, borderRadius: 12, backgroundColor: '#e5e7eb', justifyContent: 'center', alignItems: 'center' },
  helpBtnText: { fontSize: 13, color: '#6b7280', fontWeight: '700', lineHeight: 16 },
  sortBar: { flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 8, gap: 8, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#e8eaed' },
  sortBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: '#f3f4f6', borderWidth: 1, borderColor: '#e8eaed' },
  sortBtnActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  sortBtnText: { fontSize: 12, color: '#6b7280', fontWeight: '500' },
  sortBtnTextActive: { color: '#fff', fontWeight: '700' },
  addButton: {
    backgroundColor: '#2563eb', margin: 16, borderRadius: 10, padding: 14, alignItems: 'center',
  },
  addButtonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  topButtons: { flexDirection: 'row', gap: 8, margin: 16 },
  importButton: { backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, justifyContent: 'center', borderWidth: 1.5, borderColor: '#bfdbfe' },
  importButtonText: { color: '#2563eb', fontSize: 13, fontWeight: '600' },
  photoCount: { position: 'absolute', right: 8, bottom: 8, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  photoCountText: { color: '#fff', fontSize: 11, fontWeight: '600' },
  card: { backgroundColor: '#fff', borderRadius: 12, marginBottom: 10, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  cardPhoto: { width: '100%', height: 140 },
  cardBody: { padding: 14 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  cardName: { color: '#1f2937', fontSize: 15, fontWeight: '600', flex: 1, marginRight: 8 },
  visitCount: { color: '#f59e0b', fontSize: 13, fontWeight: '700' },
  deleteIcon: { fontSize: 15, opacity: 0.5 },
  cardCategory: { color: '#2563eb', fontSize: 12, backgroundColor: '#eff6ff', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start', marginBottom: 4 },
  cardDesc: { color: '#9ca3af', fontSize: 13 },
  empty: { color: '#9ca3af', textAlign: 'center', marginTop: 80, lineHeight: 26, fontSize: 15 },
  modal: { flex: 1, backgroundColor: '#f4f6f9', padding: 20, paddingTop: 60 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 },
  modalTitle: { color: '#1f2937', fontSize: 20, fontWeight: 'bold' },
  modalClose: { color: '#9ca3af', fontSize: 20 },
  label: { color: '#6b7280', fontSize: 13, fontWeight: '500', marginBottom: 8 },
  input: { backgroundColor: '#fff', color: '#1f2937', borderRadius: 10, padding: 14, marginBottom: 16, fontSize: 15, borderWidth: 1.5, borderColor: '#e8eaed' },
  chip: { backgroundColor: '#fff', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, marginRight: 8, borderWidth: 1.5, borderColor: '#e8eaed' },
  chipActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  chipText: { color: '#6b7280', fontSize: 13 },
  chipTextActive: { color: '#fff', fontWeight: '600' },
  photoRow: { flexDirection: 'row', gap: 12, marginBottom: 12 },
  photoBtn: { flex: 1, backgroundColor: '#fff', borderRadius: 10, padding: 14, alignItems: 'center', borderWidth: 1.5, borderColor: '#e8eaed' },
  photoBtnText: { color: '#2563eb', fontSize: 14 },
  thumb: { width: 80, height: 80, borderRadius: 8 },
  saveBtn: { backgroundColor: '#2563eb', borderRadius: 12, padding: 16, alignItems: 'center' },
  saveBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
});
