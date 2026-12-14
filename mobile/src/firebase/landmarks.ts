import {
  collection, addDoc, getDocs, doc, updateDoc,
  query, where, Timestamp, increment, setDoc, arrayUnion, arrayRemove
} from 'firebase/firestore';
import { ref, deleteObject } from 'firebase/storage';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { db, storage } from './config';
import { Landmark, LandmarkPhoto, Visit } from '../../src/types';
import { uploadLocalFileToStorage } from './storageUpload';
import { resizeTarget, fitTarget, THUMB_MAX_EDGE } from '../utils/photoAlbum';

// ランドマーク保存
export async function saveLandmark(landmark: Omit<Landmark, 'id'>): Promise<string> {
  const docRef = await addDoc(collection(db, 'landmarks'), {
    ...landmark,
    createdAt: Timestamp.fromMillis(landmark.createdAt),
    firstVisit: landmark.firstVisit ? Timestamp.fromMillis(landmark.firstVisit) : null,
    lastVisit: landmark.lastVisit ? Timestamp.fromMillis(landmark.lastVisit) : null,
  });
  return docRef.id;
}

// ランドマーク一覧取得
export async function getUserLandmarks(userId: string): Promise<Landmark[]> {
  const q = query(collection(db, 'landmarks'), where('userId', '==', userId));
  const snapshot = await getDocs(q);
  const landmarks = snapshot.docs.map(d => {
    const data = d.data();
    return {
      id: d.id,
      ...data,
      createdAt: data.createdAt.toMillis(),
      firstVisit: data.firstVisit?.toMillis(),
      lastVisit: data.lastVisit?.toMillis(),
    } as Landmark;
  });
  return landmarks.sort((a, b) => b.createdAt - a.createdAt);
}

// 来訪記録（visitCount を increment する）
export async function recordVisit(landmarkId: string, visit: Omit<Visit, 'id'>, previous?: Landmark): Promise<string> {
  const visitRef = await addDoc(
    collection(db, 'landmarks', landmarkId, 'visits'),
    { ...visit, timestamp: Timestamp.fromMillis(visit.timestamp) }
  );
  await updateDoc(doc(db, 'landmarks', landmarkId), {
    visitCount: increment(1),
    ...(!previous?.lastVisit || previous.lastVisit < visit.timestamp
      ? { lastVisit: Timestamp.fromMillis(visit.timestamp) } : {}),
    ...(previous && !previous.firstVisit && previous.visitCount === 0
      ? { firstVisit: Timestamp.fromMillis(visit.timestamp) } : {}),
  });
  return visitRef.id;
}

// 来訪ログのみ追加（visitCount は変更しない。saveLandmark(visitCount:1)と組み合わせる用）
export async function recordVisitOnly(landmarkId: string, visit: Omit<Visit, 'id'>): Promise<string> {
  const visitRef = await addDoc(
    collection(db, 'landmarks', landmarkId, 'visits'),
    { ...visit, timestamp: Timestamp.fromMillis(visit.timestamp) }
  );
  return visitRef.id;
}

// 来訪履歴取得
export async function getVisits(landmarkId: string): Promise<Visit[]> {
  const snapshot = await getDocs(collection(db, 'landmarks', landmarkId, 'visits'));
  const visits = snapshot.docs.map(d => {
    const data = d.data();
    return { id: d.id, ...data, timestamp: data.timestamp.toMillis() } as Visit;
  });
  return visits.sort((a, b) => b.timestamp - a.timestamp);
}

async function renderJpeg(uri: string, resize: { width?: number; height?: number } | null, compress: number) {
  const ctx = ImageManipulator.manipulate(uri);
  try {
    if (resize) ctx.resize(resize);
    const img = await ctx.renderAsync();
    const saved = await img.saveAsync({ compress, format: SaveFormat.JPEG });
    return { uri: saved.uri, width: saved.width, height: saved.height };
  } finally {
    ctx.release();
  }
}

/**
 * スポットの写真を登録用に用意してアップロードする（撮影・選択・ギャラリー取り込みの共通処理）。
 * 本体は長辺1600px（元写真は数MBあるため）、一覧用のサムネイルは長辺640px。
 * サムネイルだけ失敗しても本体は登録する（表示は本体で代用される）。
 */
export async function uploadSpotPhoto(
  userId: string,
  landmarkId: string,
  src: { uri: string; width?: number; height?: number; takenAt: number; sourceId?: string },
): Promise<LandmarkPhoto> {
  const full = await renderJpeg(src.uri, resizeTarget(src.width ?? 0, src.height ?? 0), 0.85);
  const base = `${src.takenAt}_${Math.random().toString(36).slice(2, 8)}`;
  const storagePath = `landmarks/${userId}/${landmarkId}/${base}.jpg`;
  const url = await uploadLocalFileToStorage(full.uri, storagePath);
  // Firestore は undefined を保存できないので、ある項目だけ入れる
  const photo: LandmarkPhoto = { url, storagePath, takenAt: src.takenAt };
  if (src.sourceId) photo.sourceId = src.sourceId;
  try {
    const thumb = await renderJpeg(full.uri, fitTarget(full.width, full.height, THUMB_MAX_EDGE), 0.7);
    // 本体と同じフォルダに置く（Storage のルールが既存の写真と同じ場所しか許していなくても通るように）
    const thumbPath = `landmarks/${userId}/${landmarkId}/${base}_t.jpg`;
    photo.thumbUrl = await uploadLocalFileToStorage(thumb.uri, thumbPath);
    photo.thumbPath = thumbPath;
  } catch {
    // サムネイル無し: 一覧は本体の画像で表示される
  }
  return photo;
}

// 写真の追加・削除は配列の差分で書く（Web と同時に編集しても他の写真を消さない）
export async function addLandmarkPhotos(landmarkId: string, photos: LandmarkPhoto[]): Promise<void> {
  if (photos.length === 0) return;
  await updateDoc(doc(db, 'landmarks', landmarkId), { photos: arrayUnion(...photos) });
}

export async function removeLandmarkPhoto(landmarkId: string, photo: LandmarkPhoto): Promise<void> {
  await updateDoc(doc(db, 'landmarks', landmarkId), { photos: arrayRemove(photo) });
  if (photo.storagePath) await deleteObject(ref(storage, photo.storagePath)).catch(() => {});
  if (photo.thumbPath) await deleteObject(ref(storage, photo.thumbPath)).catch(() => {});
}

// ランドマーク更新（写真追加等）
export async function updateLandmark(landmarkId: string, data: Partial<Landmark>): Promise<void> {
  await updateDoc(doc(db, 'landmarks', landmarkId), data);
}
