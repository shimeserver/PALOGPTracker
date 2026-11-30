import {
  collection, addDoc, getDocs, doc, updateDoc,
  query, where, Timestamp, increment, setDoc, arrayUnion, arrayRemove
} from 'firebase/firestore';
import { ref, deleteObject } from 'firebase/storage';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { db, storage } from './config';
import { Landmark, LandmarkPhoto, Visit } from '../../src/types';
import { uploadLocalFileToStorage } from './storageUpload';
import { resizeTarget } from '../utils/photoAlbum';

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
export async function recordVisit(landmarkId: string, visit: Omit<Visit, 'id'>): Promise<string> {
  const visitRef = await addDoc(
    collection(db, 'landmarks', landmarkId, 'visits'),
    { ...visit, timestamp: Timestamp.fromMillis(visit.timestamp) }
  );
  await updateDoc(doc(db, 'landmarks', landmarkId), {
    visitCount: increment(1),
    lastVisit: Timestamp.fromMillis(visit.timestamp),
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

// 写真アップロード
export async function uploadLandmarkPhoto(
  userId: string,
  landmarkId: string,
  localUri: string
): Promise<{ url: string; storagePath: string }> {
  const filename = `${Date.now()}.jpg`;
  const storagePath = `landmarks/${userId}/${landmarkId}/${filename}`;
  const url = await uploadLocalFileToStorage(localUri, storagePath);
  return { url, storagePath };
}

// ギャラリーの写真をアルバムに取り込む: 長辺1600pxに縮小してからアップロード（元写真は数MBあるため）
export async function uploadAlbumPhoto(
  userId: string,
  landmarkId: string,
  src: { uri: string; width: number; height: number; takenAt: number; sourceId: string },
): Promise<LandmarkPhoto> {
  let uploadUri = src.uri;
  const target = resizeTarget(src.width, src.height);
  const ctx = ImageManipulator.manipulate(src.uri);
  try {
    if (target) ctx.resize(target);
    const img = await ctx.renderAsync();
    const saved = await img.saveAsync({ compress: 0.85, format: SaveFormat.JPEG });
    uploadUri = saved.uri;
  } finally {
    ctx.release();
  }
  const storagePath = `landmarks/${userId}/${landmarkId}/${src.takenAt}_${Math.random().toString(36).slice(2, 8)}.jpg`;
  const url = await uploadLocalFileToStorage(uploadUri, storagePath);
  return { url, storagePath, takenAt: src.takenAt, sourceId: src.sourceId };
}

// 写真の追加・削除は配列の差分で書く（Web と同時に編集しても他の写真を消さない）
export async function addLandmarkPhotos(landmarkId: string, photos: LandmarkPhoto[]): Promise<void> {
  if (photos.length === 0) return;
  await updateDoc(doc(db, 'landmarks', landmarkId), { photos: arrayUnion(...photos) });
}

export async function removeLandmarkPhoto(landmarkId: string, photo: LandmarkPhoto): Promise<void> {
  await updateDoc(doc(db, 'landmarks', landmarkId), { photos: arrayRemove(photo) });
  if (photo.storagePath) await deleteObject(ref(storage, photo.storagePath)).catch(() => {});
}

// ランドマーク更新（写真追加等）
export async function updateLandmark(landmarkId: string, data: Partial<Landmark>): Promise<void> {
  await updateDoc(doc(db, 'landmarks', landmarkId), data);
}
