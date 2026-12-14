import { markerScript, markerStyle } from '../../src/components/drive/mapMarkers';
import { useScreenStyles, type ScreenColors } from '../../src/components/drive/screenTheme';
import { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Alert, ActivityIndicator, Modal, TextInput, FlatList, useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import WebView from 'react-native-webview';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams } from 'expo-router';
import {
  getUserLandmarks, getVisits, recordVisit,
  uploadSpotPhoto, updateLandmark, removeLandmarkPhoto,
} from '../../src/firebase/landmarks';
import { useAuthStore } from '../../src/store/authStore';
import { Landmark, LandmarkPhoto, Visit } from '../../src/types';
import PhotoImportModal from '../../src/components/PhotoImportModal';
import { thumbOf } from '../../src/utils/photoAlbum';

const ALBUM_PREVIEW = 30; // 最初に並べる枚数（多いと重いので「すべて見る」で全部）

function dayKey(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
import { SPOT_CATEGORIES, categorizeByName } from '../../src/utils/spotCategory';

// <script>ブロック内に埋め込むため、"</script>" によるスクリプト脱出とpopupへの
// HTML注入を防ぐ（スポット名はOverpass由来・自由編集可能=信頼できない文字列）
const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const jsSafe = (s: string) => JSON.stringify(htmlEsc(s)).replace(/</g, '\\u003c');

const LANDMARK_MAP_HTML = (lat: number, lng: number, name: string, category: string, colors: ScreenColors) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <link rel="stylesheet" href="file:///android_asset/leaflet.min.css"/>
  <script src="file:///android_asset/leaflet.min.js"></script>
  <style>${markerStyle}${colors.day ? '' : '.leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) saturate(.36) brightness(1.65)}'}body,html,#map{margin:0;padding:0;width:100%;height:100%;overflow:hidden}.leaflet-control-attribution{font-size:9px}</style>
</head>
<body>
<div id="map"></div>
<script>
${markerScript}
pinTheme('${colors.bg}','${colors.fg}','${colors.accent}');
var map = L.map('map',{zoomControl:false}).setView([${lat},${lng}],15);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
  attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',maxZoom:19
}).addTo(map);
L.marker([${lat},${lng}],{icon:pin('spot',${jsSafe(category)})}).addTo(map).bindPopup(${jsSafe(name)});
</script>
</body>
</html>`;

export default function LandmarkDetailScreen() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuthStore();
  const [landmark, setLandmark] = useState<Landmark | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [loading, setLoading] = useState(true);
  const [showVisitModal, setShowVisitModal] = useState(false);
  const [visitNote, setVisitNote] = useState('');
  const [saving, setSaving] = useState(false);
  // 名前・カテゴリ編集
  const [showEditModal, setShowEditModal] = useState(false);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('その他');
  const [savingEdit, setSavingEdit] = useState(false);
  // アルバム
  const [showImport, setShowImport] = useState(false);
  const [showAllPhotos, setShowAllPhotos] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const { width: screenW, height: screenH } = useWindowDimensions();

  // アルバムは撮影日の新しい順（カバーは photos[0] のまま）
  const album = useMemo(
    () => [...(landmark?.photos ?? [])].sort((a, b) => (b.takenAt ?? 0) - (a.takenAt ?? 0)),
    [landmark?.photos]
  );
  const albumDays = useMemo(() => {
    const shown = showAllPhotos ? album : album.slice(0, ALBUM_PREVIEW);
    const days: { key: string; items: { photo: LandmarkPhoto; index: number }[] }[] = [];
    shown.forEach((photo, index) => {
      const k = dayKey(photo.takenAt);
      const last = days[days.length - 1];
      if (last && last.key === k) last.items.push({ photo, index });
      else days.push({ key: k, items: [{ photo, index }] });
    });
    return days;
  }, [album, showAllPhotos]);
  const tile = Math.floor((screenW - 40 - 8) / 3);

  const load = async () => {
    if (!id || !user) return;
    setLoading(true);
    const landmarks = await getUserLandmarks(user.uid);
    const found = landmarks.find(l => l.id === id) || null;
    setLandmark(found);
    if (found) {
      const v = await getVisits(id);
      setVisits(v);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [id, user]);

  const handleAddVisit = async () => {
    if (!user || !id) return;
    setSaving(true);
    try {
      await recordVisit(id, {
        landmarkId: id, userId: user.uid,
        timestamp: Date.now(), notes: visitNote.trim() || undefined,
      });
      setShowVisitModal(false);
      setVisitNote('');
      await load();
    } catch (e: any) {
      Alert.alert('エラー', e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!id || !landmark) return;
    const name = editName.trim() || landmark.name;
    setSavingEdit(true);
    try {
      await updateLandmark(id, { name, category: editCategory });
      setLandmark({ ...landmark, name, category: editCategory });
      setShowEditModal(false);
    } catch (e: any) {
      Alert.alert('エラー', e.message ?? '保存に失敗しました');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddPhoto = async () => {
    if (!user || !id || !landmark) return;
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.7 });
    if (result.canceled || !result.assets[0]) return;
    try {
      const a = result.assets[0];
      const newPhoto = await uploadSpotPhoto(user.uid, id, { uri: a.uri, width: a.width, height: a.height, takenAt: Date.now() });
      const updatedPhotos = [...landmark.photos, newPhoto];
      await updateLandmark(id, { photos: updatedPhotos });
      setLandmark({ ...landmark, photos: updatedPhotos });
    } catch (e: any) {
      Alert.alert('エラー', e.message);
    }
  };

  const handleSetCover = async (photo: LandmarkPhoto) => {
    if (!id || !landmark || photoBusy) return;
    setPhotoBusy(true);
    try {
      const photos = [photo, ...landmark.photos.filter(p => p !== photo)];
      await updateLandmark(id, { photos });
      setLandmark({ ...landmark, photos });
    } catch (e: any) {
      Alert.alert('エラー', e.message ?? '変更できませんでした');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleDeletePhoto = (photo: LandmarkPhoto) => {
    if (!id || !landmark) return;
    Alert.alert('写真を削除', 'この写真をアルバムから削除しますか？（スマホのギャラリーの元写真は消えません）', [
      { text: 'キャンセル', style: 'cancel' },
      {
        text: '削除', style: 'destructive', onPress: async () => {
          setPhotoBusy(true);
          try {
            await removeLandmarkPhoto(id, photo);
            const photos = landmark.photos.filter(p => p !== photo);
            setLandmark({ ...landmark, photos });
            if (photos.length === 0) setViewerIndex(null);
            else setViewerIndex(i => (i == null ? null : Math.min(i, photos.length - 1)));
          } catch (e: any) {
            Alert.alert('エラー', e.message ?? '削除できませんでした');
          } finally {
            setPhotoBusy(false);
          }
        },
      },
    ]);
  };

  if (loading) return <View style={styles.center}><ActivityIndicator color={colors.accent} size="large" /></View>;
  if (!landmark) return <View style={styles.center}><Text style={styles.err}>見つかりません</Text></View>;

  return (
    <ScrollView style={styles.container}>
      {/* 地図 */}
      <WebView
        style={styles.map}
        source={{ html: LANDMARK_MAP_HTML(landmark.lat, landmark.lng, landmark.name, landmark.category || 'その他', colors) }}
        scrollEnabled={false}
      />

      {/* ヘッダー */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => { setEditName(landmark.name); setEditCategory(landmark.category || 'その他'); setShowEditModal(true); }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
        >
          <Text style={[styles.name, { flexShrink: 1 }]}>{landmark.name}</Text>
          <Text style={{ color: colors.accent, fontSize: 15 }}>✏️</Text>
        </TouchableOpacity>
        <Text style={styles.category}>{landmark.category}</Text>
        <Text style={styles.visits}>来訪 {landmark.visitCount}回</Text>
        {landmark.lastVisit && (
          <Text style={styles.lastVisit}>最終来訪: {new Date(landmark.lastVisit).toLocaleDateString('ja-JP')}</Text>
        )}
      </View>

      {/* 説明 */}
      {landmark.description ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>メモ</Text>
          <Text style={styles.description}>{landmark.description}</Text>
        </View>
      ) : null}

      {/* アルバム */}
      <View style={styles.section}>
        <View style={styles.sectionRow}>
          <Text style={styles.sectionTitle}>アルバム{album.length > 0 ? `（${album.length}枚）` : ''}</Text>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <TouchableOpacity onPress={() => setShowImport(true)}>
              <Text style={styles.addLink}>📷 ギャラリーから探す</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleAddPhoto}>
              <Text style={styles.addLink}>＋ 追加</Text>
            </TouchableOpacity>
          </View>
        </View>
        {album.length === 0 ? (
          <Text style={styles.noData}>写真なし — 「ギャラリーから探す」で、ここで撮った写真をまとめて追加できます</Text>
        ) : (
          <>
            {albumDays.map(day => (
              <View key={day.key} style={{ marginBottom: 10 }}>
                <Text style={styles.albumDay}>{day.key}（{day.items.length}枚）</Text>
                <View style={styles.albumGrid}>
                  {day.items.map(({ photo, index }) => (
                    <TouchableOpacity key={photo.storagePath || photo.url} onPress={() => setViewerIndex(index)} activeOpacity={0.85}>
                      <Image source={{ uri: thumbOf(photo) }} style={{ width: tile, height: tile, borderRadius: 6 }} cachePolicy="memory-disk" contentFit="cover" />
                      {photo === landmark.photos[0] && <Text style={styles.coverBadge}>カバー</Text>}
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))}
            {album.length > ALBUM_PREVIEW && (
              <TouchableOpacity onPress={() => setShowAllPhotos(v => !v)} style={{ paddingVertical: 8 }}>
                <Text style={[styles.addLink, { textAlign: 'center' }]}>{showAllPhotos ? '閉じる' : `すべて見る（${album.length}枚）`}</Text>
              </TouchableOpacity>
            )}
          </>
        )}
      </View>

      {user && (
        <PhotoImportModal
          visible={showImport}
          onClose={() => setShowImport(false)}
          userId={user.uid}
          landmarks={[landmark]}
          onlySpot={landmark}
          onImported={(_lid, added) => setLandmark(prev => prev ? { ...prev, photos: [...prev.photos, ...added] } : prev)}
        />
      )}

      {/* 写真ビューア（左右スワイプ） */}
      <Modal visible={viewerIndex != null} animationType="fade" onRequestClose={() => setViewerIndex(null)}>
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          {viewerIndex != null && album[viewerIndex] && (
            <>
              <FlatList
                data={album}
                horizontal
                pagingEnabled
                initialScrollIndex={viewerIndex}
                getItemLayout={(_, i) => ({ length: screenW, offset: screenW * i, index: i })}
                keyExtractor={p => p.storagePath || p.url}
                showsHorizontalScrollIndicator={false}
                onMomentumScrollEnd={e => setViewerIndex(Math.round(e.nativeEvent.contentOffset.x / screenW))}
                renderItem={({ item }) => (
                  <Image source={{ uri: item.url }} placeholder={item.thumbUrl ? { uri: item.thumbUrl } : undefined} placeholderContentFit="contain" style={{ width: screenW, height: screenH }} contentFit="contain" cachePolicy="memory-disk" />
                )}
              />
              <View style={styles.viewerTop}>
                <Text style={styles.viewerText}>
                  {new Date(album[viewerIndex].takenAt).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  {'  '}{viewerIndex + 1} / {album.length}
                </Text>
                <TouchableOpacity onPress={() => setViewerIndex(null)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                  <Text style={[styles.viewerText, { fontSize: 22 }]}>✕</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.viewerBottom}>
                <TouchableOpacity
                  disabled={photoBusy || album[viewerIndex] === landmark.photos[0]}
                  onPress={() => handleSetCover(album[viewerIndex])}
                  style={[styles.viewerBtn, (photoBusy || album[viewerIndex] === landmark.photos[0]) && { opacity: 0.4 }]}
                >
                  <Text style={styles.viewerBtnText}>{album[viewerIndex] === landmark.photos[0] ? '★ カバー' : '☆ カバーにする'}</Text>
                </TouchableOpacity>
                <TouchableOpacity disabled={photoBusy} onPress={() => handleDeletePhoto(album[viewerIndex])} style={[styles.viewerBtn, photoBusy && { opacity: 0.4 }]}>
                  <Text style={[styles.viewerBtnText, { color: colors.danger }]}>🗑 削除</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </Modal>

      {/* 来訪履歴 */}
      <View style={styles.section}>
        <View style={styles.sectionRow}>
          <Text style={styles.sectionTitle}>来訪履歴</Text>
          <TouchableOpacity onPress={() => setShowVisitModal(true)}>
            <Text style={styles.addLink}>＋ 来訪記録</Text>
          </TouchableOpacity>
        </View>
        {visits.slice(0, 10).map(v => (
          <View key={v.id} style={styles.visitRow}>
            <Text style={styles.visitDate}>{new Date(v.timestamp).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' })}</Text>
            {v.notes && <Text style={styles.visitNote}>{v.notes}</Text>}
          </View>
        ))}
        {visits.length === 0 && <Text style={styles.noData}>来訪履歴なし</Text>}
      </View>

      {/* 名前・カテゴリ編集モーダル */}
      <Modal visible={showEditModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>スポットを編集</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="スポット名"
              placeholderTextColor={colors.sub}
              value={editName}
              onChangeText={(v) => { setEditName(v); const c = categorizeByName(v); if (c) setEditCategory(c); }}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }}>
              {SPOT_CATEGORIES.map(c => (
                <TouchableOpacity
                  key={c}
                  onPress={() => setEditCategory(c)}
                  style={{
                    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, marginRight: 8,
                    backgroundColor: editCategory === c ? colors.accent : colors.edge,
                  }}
                >
                  <Text style={{ color: editCategory === c ? colors.onAccent : colors.fg, fontSize: 13, fontWeight: editCategory === c ? '700' : '400' }}>{c}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity
              style={[styles.modalBtn, (savingEdit || !editName.trim()) && { opacity: 0.6 }]}
              onPress={handleSaveEdit} disabled={savingEdit || !editName.trim()}
            >
              <Text style={styles.modalBtnText}>{savingEdit ? '保存中...' : '保存する'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowEditModal(false)}>
              <Text style={styles.modalCancel}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 来訪記録モーダル */}
      <Modal visible={showVisitModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>来訪を記録</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="メモ（任意）"
              placeholderTextColor={colors.sub}
              value={visitNote}
              onChangeText={setVisitNote}
            />
            <TouchableOpacity
              style={[styles.modalBtn, saving && { opacity: 0.6 }]}
              onPress={handleAddVisit} disabled={saving}
            >
              <Text style={styles.modalBtnText}>{saving ? '記録中...' : '記録する'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowVisitModal(false)}>
              <Text style={styles.modalCancel}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg },
  err: { color: colors.fg },
  map: { height: 200 },
  header: { padding: 20, borderBottomWidth: 1, borderBottomColor: colors.edge },
  name: { color: colors.fg, fontSize: 22, fontWeight: 'bold', marginBottom: 6 },
  category: { color: colors.accent, fontSize: 13, marginBottom: 8 },
  visits: { color: colors.warning, fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  lastVisit: { color: colors.sub, fontSize: 13 },
  section: { padding: 20, borderBottomWidth: 1, borderBottomColor: colors.edge },
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sectionTitle: { color: colors.sub, fontSize: 13, fontWeight: 'bold', textTransform: 'uppercase' },
  addLink: { color: colors.accent, fontSize: 14 },
  description: { color: colors.fg, fontSize: 15, lineHeight: 22 },
  albumDay: { color: colors.sub, fontSize: 12, marginBottom: 6 },
  albumGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  coverBadge: { position: 'absolute', left: 4, top: 4, backgroundColor: 'rgba(0,0,0,0.6)', color: colors.warning, fontSize: 10, fontWeight: '700', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, overflow: 'hidden' },
  viewerTop: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 48, paddingHorizontal: 18, paddingBottom: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  viewerBottom: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingBottom: 36, paddingTop: 12, flexDirection: 'row', justifyContent: 'space-around', backgroundColor: 'rgba(0,0,0,0.45)' },
  viewerText: { color: '#fff', fontSize: 14 },
  viewerBtn: { paddingVertical: 10, paddingHorizontal: 18 },
  viewerBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  noData: { color: colors.sub, fontSize: 14 },
  visitRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.panel },
  visitDate: { color: colors.fg, fontSize: 14, fontWeight: 'bold' },
  visitNote: { color: colors.sub, fontSize: 13, marginTop: 2 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: colors.panel, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 28 },
  modalTitle: { color: colors.fg, fontSize: 18, fontWeight: 'bold', marginBottom: 16 },
  modalInput: { backgroundColor: colors.field, color: colors.fg, borderWidth: 1, borderColor: colors.edge, borderRadius: 8, padding: 12, marginBottom: 16, fontSize: 15 },
  modalBtn: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12 },
  modalBtnText: { color: colors.onAccent, fontWeight: 'bold', fontSize: 16 },
  modalCancel: { color: colors.sub, textAlign: 'center', fontSize: 14 },
});
