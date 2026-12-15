import {
  collection, getDocs, query, where, Timestamp, doc, deleteDoc, updateDoc, addDoc,
  orderBy, writeBatch, deleteField, arrayRemove, runTransaction, getDocsFromServer, getDocFromServer
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { db, storage } from './config';
import { resizeImage } from '../utils/imageResize';
import { collectPoints, completePoints, IncompleteRouteError, retryIncomplete } from '../../../shared/src/routePoints';

// --- 愛車 ---
export interface Car {
  id: string;
  userId: string;
  nickname: string;
  vehicleType?: 'car' | 'bicycle';
  make?: string;
  model?: string;
  year?: number;
  color?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  tagId?: string;
  odometerKm?: number;       // 手動入力した時点のオドメーター値（ベース）
  odometerSetAt?: number;    // odometerKm を入力した時刻（ms）— これ以降のルートを加算
  createdAt: number;
}

export interface FuelLog {
  id?: string;
  carId: string;
  timestamp: number;
  liters: number;
  pricePerLiter?: number;
  totalCost?: number;
  isFull: boolean;
  notes?: string;
}

export type MaintenanceType = 'oil' | 'tire' | 'brake' | 'battery' | 'inspection' | 'other';

export const MAINTENANCE_LABELS: Record<MaintenanceType, string> = {
  oil: 'オイル交換',
  tire: 'タイヤ交換/ローテーション',
  brake: 'ブレーキ',
  battery: 'バッテリー',
  inspection: '車検',
  other: 'その他',
};

export interface MaintenanceLog {
  id?: string;
  carId: string;
  type: MaintenanceType;
  customLabel?: string;
  itemType?: string; // オイル銘柄・タイヤ銘柄など任意
  timestamp: number;
  odometerKm?: number;
  cost?: number;
  notes?: string;
  nextDueMonths?: number;
  nextDueKm?: number;
}

export interface TrackPoint { lat: number; lng: number; timestamp: number; speed: number; alt?: number; }
export type TrackingMode = 'car' | 'walk' | 'bicycle';
export interface Route {
  id?: string; userId: string; name: string; tags: string[];
  startTime: number; endTime: number; totalDistance: number;
  avgSpeed: number; maxSpeed: number; points: TrackPoint[];
  source: 'recorded' | 'imported'; mode?: TrackingMode; createdAt: number;
  gapsOk?: boolean; // true = 残ギャップは意図的な直線（フェリー等）としてギャップ点検の対象外にする
  hasBackup?: boolean; // true = 修復前の点列バックアップ(bakチャンク)が存在し「元に戻す」が可能
  backupAt?: number;   // バックアップ作成時刻(Unix ms)
  pointCount?: number; // チャンク形式の総点数（点列キャッシュのフィンガープリントに使用）
}
export interface TagDef {
  id?: string; userId: string; name: string; color: string;
}
export interface LandmarkPhoto {
  url: string; storagePath: string; takenAt: number;
  sourceId?: string;  // スマホのギャラリーから取り込んだ写真の端末内ID
  thumbUrl?: string;  // 一覧用の小さい画像（長辺640px）。無ければ url を使う
  thumbPath?: string;
}

// 一覧・カードはサムネイル、拡大表示だけ本体（通信量を減らす）
export const THUMB_MAX_EDGE = 640;
export function thumbOf(photo: { url: string; thumbUrl?: string }): string {
  return photo.thumbUrl || photo.url;
}
export interface Landmark {
  id?: string; userId: string; name: string; category: string;
  lat: number; lng: number; description: string; photos: LandmarkPhoto[];
  visitCount: number; firstVisit?: number; lastVisit?: number; createdAt: number;
  placeId?: string;
}
export interface Visit {
  id?: string; landmarkId: string; userId: string;
  timestamp: number; routeId?: string; notes?: string;
}

const toMs = (v: unknown): number =>
  typeof (v as any)?.toMillis === 'function' ? (v as any).toMillis() : (typeof v === 'number' ? v : 0);

// --- points チャンク化 ---
// 大きな points 配列はルート本体から分離し routes/{id}/pts/{i} に分割保存する。
// 本体ドキュメントが軽くなり一覧取得が高速・低コストになる（Firestoreの1MB制限対策も兼ねる）。
const PTS_CHUNK = 1500;

// 1コミットあたりのチャンク数上限。Firestoreはコミット1回10MiB制限があり、
// 1チャンク(1500点)はエンコード後 約250KB になるため、まとめすぎると超過して保存が丸ごと失敗する。
const CHUNKS_PER_COMMIT = 15;

// 点列チャンクの書き込み共通処理。col='pts'（現行データ）/ 'bak'（修復前バックアップ1世代）
// finalizeDoc を渡すと、最後のチャンクバッチと同一コミットで本体docを更新する。
// メタ（フィンガープリント）は全チャンク書き込み成功と原子的に切り替わるため、
// 「チャンクは新・メタは旧」のままローカルキャッシュが恒久的に古い点列を返す事故を防ぐ。
async function writeChunkDocs(
  routeId: string, col: 'pts' | 'bak', points: TrackPoint[],
  finalizeDoc?: Record<string, unknown>
): Promise<void> {
  // 既存チャンクを消してから書き直す（チャンク数が減るケースに対応）
  const old = await getDocsFromServer(collection(db, 'routes', routeId, col));
  if (!old.empty) {
    const delBatch = writeBatch(db);
    old.docs.forEach(d => delBatch.delete(d.ref));
    await delBatch.commit();
  }
  const chunkCount = Math.ceil(points.length / PTS_CHUNK);
  for (let start = 0; start < chunkCount; start += CHUNKS_PER_COMMIT) {
    const batch = writeBatch(db);
    const isLast = start + CHUNKS_PER_COMMIT >= chunkCount;
    for (let i = start; i < Math.min(start + CHUNKS_PER_COMMIT, chunkCount); i++) {
      batch.set(doc(db, 'routes', routeId, col, String(i).padStart(4, '0')),
        { i, ...(i === 0 ? { pointCount: points.length } : {}),
          points: points.slice(i * PTS_CHUNK, (i + 1) * PTS_CHUNK) });
    }
    if (isLast && finalizeDoc) batch.update(doc(db, 'routes', routeId), finalizeDoc);
    await batch.commit();
  }
}

export async function writeRoutePointChunks(routeId: string, points: TrackPoint[]): Promise<void> {
  await writeChunkDocs(routeId, 'pts', points);
}

export async function loadRoutePoints(routeId: string, expected: number | undefined): Promise<TrackPoint[]> {
  const snap = await getDocsFromServer(query(collection(db, 'routes', routeId, 'pts'), orderBy('i')));
  return collectPoints<TrackPoint>(snap.docs, expected);
}

async function deleteRoutePointChunks(routeId: string): Promise<void> {
  for (const col of ['pts', 'bak'] as const) {
    const snap = await getDocs(collection(db, 'routes', routeId, col));
    if (snap.empty) continue;
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
}

// ルート新規保存（チャンク形式）
export async function saveRouteChunked(route: Omit<Route, 'id'>): Promise<string> {
  const { points, ...meta } = route;
  const docRef = await addDoc(collection(db, 'routes'), {
    ...meta,
    startTime: Timestamp.fromMillis(route.startTime),
    endTime: Timestamp.fromMillis(route.endTime),
    createdAt: Timestamp.fromMillis(route.createdAt),
    ptsChunked: true,
    pointCount: points.length,
  });
  try {
    await writeRoutePointChunks(docRef.id, points);
  } catch (e) {
    // 分割コミット途中の失敗で「メタあり・点列欠損」の壊れたルートを一覧に残さない
    await deleteDoc(docRef).catch(() => {});
    throw e;
  }
  return docRef.id;
}

// 旧形式（本体にpoints内蔵）のルートをチャンク形式に移行する。戻り値=移行件数
export async function migrateRoutesToChunks(userId: string, onProgress?: (done: number, total: number) => void): Promise<number> {
  const q = query(collection(db, 'routes'), where('userId', '==', userId));
  const snap = await getDocs(q);
  const legacy = snap.docs.filter(d => Array.isArray(d.data().points) && d.data().points.length > 0);
  let done = 0;
  for (const d of legacy) {
    const points = d.data().points as TrackPoint[];
    await writeRoutePointChunks(d.id, points);
    await updateDoc(d.ref, { points: deleteField(), ptsChunked: true, pointCount: points.length });
    done++;
    onProgress?.(done, legacy.length);
  }
  return done;
}

export async function getUserRoutes(userId: string): Promise<Route[]> {
  const q = query(collection(db, 'routes'), where('userId', '==', userId));
  const snap = await getDocs(q);
  const routes = snap.docs.map(d => {
    const data = d.data();
    return {
      id: d.id, ...data,
      tags: data.tags || [],
      points: completePoints(data.points, data.pointCount) ? data.points : [],
      startTime: toMs(data.startTime),
      endTime: toMs(data.endTime),
      createdAt: toMs(data.createdAt),
    } as Route;
  });
  return routes.sort((a, b) => b.startTime - a.startTime);
}

// points未ロード（チャンク形式）のルートに点列を順次補充する。1件ロードするごとにcbを呼ぶ。
// cacheGet/cachePut を渡すとローカルキャッシュ優先（フィンガープリント一致時はFirestore読み取りゼロ）。
export async function hydrateRoutePoints(
  routes: Route[],
  cb: (routeId: string, points: TrackPoint[]) => void,
  cache?: {
    get: (route: Route) => Promise<TrackPoint[] | null>;
    put: (route: Route, points: TrackPoint[]) => Promise<void>;
  },
  onFailure?: (routeId: string) => void,
): Promise<void> {
  const targets = routes.filter(r => r.id && !completePoints(r.points, r.pointCount));
  const CONCURRENCY = 4;
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
    while (idx < targets.length) {
      const r = targets[idx++];
      try {
        if (cache) {
          const cached = await cache.get(r).catch(() => null);
          if (completePoints(cached, r.pointCount)) { cb(r.id!, cached); continue; }
        }
        const pts = await retryIncomplete(() => loadRoutePoints(r.id!, r.pointCount));
        cb(r.id!, pts);
        if (cache) cache.put(r, pts).catch(() => {});
      } catch { onFailure?.(r.id!); }
    }
  }));
}

export async function getRoute(routeId: string): Promise<Route | null> {
  const snap = await getDocFromServer(doc(db, 'routes', routeId));
  if (!snap.exists()) return null;
  const data = snap.data();
  const points: TrackPoint[] = completePoints<TrackPoint>(data.points, data.pointCount)
    ? data.points
    : await loadRoutePoints(routeId, data.pointCount); // チャンク形式
  return {
    id: snap.id, ...data,
    tags: data.tags || [],
    points,
    startTime: toMs(data.startTime),
    endTime: toMs(data.endTime),
    createdAt: toMs(data.createdAt),
  } as Route;
}

export async function getUserLandmarks(userId: string): Promise<Landmark[]> {
  const q = query(collection(db, 'landmarks'), where('userId', '==', userId));
  const snap = await getDocs(q);
  const landmarks = snap.docs.map(d => {
    const data = d.data();
    return {
      id: d.id, ...data,
      createdAt: toMs(data.createdAt),
      firstVisit: data.firstVisit ? toMs(data.firstVisit) : undefined,
      lastVisit: data.lastVisit ? toMs(data.lastVisit) : undefined,
    } as Landmark;
  });
  return landmarks.sort((a, b) => b.visitCount - a.visitCount);
}

export async function deleteRoute(routeId: string): Promise<void> {
  await deleteRoutePointChunks(routeId); // チャンクも削除
  await deleteDoc(doc(db, 'routes', routeId));
}

function haversineKm(p1: TrackPoint, p2: TrackPoint): number {
  const R = 6371;
  const dLat = ((p2.lat - p1.lat) * Math.PI) / 180;
  const dLng = ((p2.lng - p1.lng) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((p1.lat * Math.PI) / 180) * Math.cos((p2.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeRouteStats(points: TrackPoint[]) {
  let totalDistance = 0;
  for (let i = 1; i < points.length; i++) totalDistance += haversineKm(points[i - 1], points[i]);
  // 300km/h超は異常値として集計から除外（高度混入や微小dt由来のスパイク対策）
  const speeds = points.map(p => p.speed).filter(s => s > 0 && s <= 300);
  const avgSpeed = speeds.length > 0 ? speeds.reduce((a, b) => a + b) / speeds.length : 0;
  const maxSpeed = speeds.reduce((m, s) => s > m ? s : m, 0);
  return { totalDistance, avgSpeed, maxSpeed, endTime: points[points.length - 1].timestamp };
}

// 比較するのは編集前の点数。切り取り・延長で編集後の長さは正当に変わりうる。
async function readCurrentPoints(base: Route): Promise<TrackPoint[]> {
  if (!base.id || !completePoints(base.points, base.pointCount)) throw new IncompleteRouteError();
  const current = await getRoute(base.id);
  if (!current || current.points.length !== base.points.length || current.endTime !== base.endTime ||
      current.points.some((p, index) => {
        const q = base.points[index];
        return p.lat !== q.lat || p.lng !== q.lng || p.timestamp !== q.timestamp ||
          p.speed !== q.speed || p.alt !== q.alt;
      })) {
    throw new Error('ルートが更新されました。再読み込みしてから編集してください。');
  }
  return current.points;
}

export async function updateRoutePoints(base: Route, points: TrackPoint[]): Promise<number> {
  if (points.length < 2) throw new IncompleteRouteError();
  const current = await readCurrentPoints(base);
  const routeId = base.id!;
  // 上書き前に現在の点列を1世代だけバックアップ（「修復前に戻す」用）。
  if (current.length < 2) throw new IncompleteRouteError();
  await writeChunkDocs(routeId, 'bak', current);
  const backupAt = Date.now();
  const { totalDistance, avgSpeed, maxSpeed, endTime } = computeRouteStats(points);
  // pointsはチャンク側に保存し、本体からは除去（旧形式ルートもこの操作でチャンク化される）。
  // メタ更新は最終チャンクと同一コミット（キャッシュのフィンガープリント整合性のため）。
  // startTimeも更新: ➕延長で先頭に追記した場合に開始時刻が変わるため
  await writeChunkDocs(routeId, 'pts', points, {
    points: deleteField(), ptsChunked: true, pointCount: points.length,
    totalDistance, avgSpeed, maxSpeed,
    startTime: Timestamp.fromMillis(points[0].timestamp),
    endTime: Timestamp.fromMillis(endTime),
    hasBackup: true, backupAt,
  });
  return backupAt;
}

// 「修復前に戻す」: 現在の点列とバックアップを入れ替える。
// 交換式なのでもう一度実行すると修復後の状態に戻れる（押し間違いも安全）。
export async function restoreRoutePoints(base: Route) {
  const current = await readCurrentPoints(base);
  const routeId = base.id!;
  const bakSnap = await getDocsFromServer(query(collection(db, 'routes', routeId, 'bak'), orderBy('i')));
  const bakPoints = collectPoints<TrackPoint>(bakSnap.docs);
  if (bakPoints.length < 2) throw new Error('バックアップがありません');
  const { totalDistance, avgSpeed, maxSpeed, endTime } = computeRouteStats(bakPoints);
  await writeChunkDocs(routeId, 'bak', current); // 現在値をbakへ（交換）
  const backupAt = Date.now();
  await writeChunkDocs(routeId, 'pts', bakPoints, {
    points: deleteField(), ptsChunked: true, pointCount: bakPoints.length,
    totalDistance, avgSpeed, maxSpeed,
    startTime: Timestamp.fromMillis(bakPoints[0].timestamp),
    endTime: Timestamp.fromMillis(endTime),
    hasBackup: true, backupAt,
  });
  return { points: bakPoints, backupAt };
}

export async function deleteAllUserLandmarks(userId: string): Promise<number> {
  const q = query(collection(db, 'landmarks'), where('userId', '==', userId));
  const snap = await getDocs(q);
  await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
  return snap.docs.length;
}

export async function updateLandmark(
  landmarkId: string,
  patch: {
    name?: string; description?: string; category?: string;
    photos?: LandmarkPhoto[]; lat?: number; lng?: number;
    placeId?: string; visitCount?: number; firstVisit?: number; lastVisit?: number;
  }
): Promise<void> {
  const data: Record<string, unknown> = { ...patch };
  if (patch.firstVisit !== undefined) data.firstVisit = Timestamp.fromMillis(patch.firstVisit);
  if (patch.lastVisit  !== undefined) data.lastVisit  = Timestamp.fromMillis(patch.lastVisit);
  await updateDoc(doc(db, 'landmarks', landmarkId), data);
}

export async function mergeLandmarks(keepId: string, deleteId: string, merged: {
  visitCount: number; firstVisit: number; lastVisit: number;
}): Promise<void> {
  // visits を転送
  const visitsSnap = await getDocs(collection(db, 'landmarks', deleteId, 'visits'));
  await Promise.all(visitsSnap.docs.map(d =>
    addDoc(collection(db, 'landmarks', keepId, 'visits'), d.data())
  ));
  await Promise.all(visitsSnap.docs.map(d => deleteDoc(d.ref)));
  await deleteDoc(doc(db, 'landmarks', deleteId));
  await updateDoc(doc(db, 'landmarks', keepId), {
    visitCount: merged.visitCount,
    firstVisit: Timestamp.fromMillis(merged.firstVisit),
    lastVisit:  Timestamp.fromMillis(merged.lastVisit),
  });
}

export async function saveLandmark(lm: Omit<Landmark, 'id'>): Promise<string> {
  const docRef = await addDoc(collection(db, 'landmarks'), {
    ...lm,
    createdAt: Timestamp.fromMillis(lm.createdAt),
    ...(lm.firstVisit !== undefined ? { firstVisit: Timestamp.fromMillis(lm.firstVisit) } : {}),
    ...(lm.lastVisit  !== undefined ? { lastVisit:  Timestamp.fromMillis(lm.lastVisit)  } : {}),
  });
  return docRef.id;
}

export async function deleteLandmark(landmarkId: string): Promise<void> {
  // visitsサブコレクションを先に削除（Firestoreは親削除時にサブコレクションを自動削除しない）
  const visitsSnap = await getDocs(collection(db, 'landmarks', landmarkId, 'visits'));
  await Promise.all(visitsSnap.docs.map(d => deleteDoc(d.ref)));
  await deleteDoc(doc(db, 'landmarks', landmarkId));
}

export async function deleteAllUserRoutes(userId: string): Promise<number> {
  const q = query(collection(db, 'routes'), where('userId', '==', userId));
  const snap = await getDocs(q);
  for (const d of snap.docs) {
    await deleteRoutePointChunks(d.id); // チャンクも削除
    await deleteDoc(d.ref);
  }
  return snap.docs.length;
}

export async function deleteVisit(landmarkId: string, visitId: string): Promise<void> {
  await deleteDoc(doc(db, 'landmarks', landmarkId, 'visits', visitId));
}

export async function getVisits(landmarkId: string): Promise<Visit[]> {
  const snap = await getDocs(collection(db, 'landmarks', landmarkId, 'visits'));
  const visits = snap.docs.map(d => ({
    id: d.id, ...d.data(),
    timestamp: (d.data().timestamp as Timestamp).toMillis(),
  } as Visit));
  return visits.sort((a, b) => b.timestamp - a.timestamp);
}

// --- 区間タイム（スタート/ゴールの円で区切った区間。タイムはルートの点列から都度計算） ---
export interface SegmentGateDef { lat: number; lng: number; radiusM: number; label?: string; }
// 区間のベスト（Web が全ルートから計算して保存。スマホは記録の保存時にこれと比べて「自己ベスト」を出す）
export interface SegmentBest { ms: number; at: number; routeId?: string; }
export interface SegmentDef {
  id: string; userId: string; name: string;
  start: SegmentGateDef; end: SegmentGateDef;
  stopAtEnd?: boolean; // ゴールで停車した記録だけ数える（SA/PAの横の素通りを除く）
  best?: SegmentBest;     // 順方向（スタート→ゴール）
  bestRev?: SegmentBest;  // 逆方向
  stopFilterMin?: number; // 途中でこの分数以上止まった記録はランキング・ベストから除外（未設定=5分、0=除外しない）
  runOverrides?: Record<string, 'in' | 'out'>; // 記録ごとの手動指定（キーは runKey）
  createdAt: number;
}

export async function getUserSegments(userId: string): Promise<SegmentDef[]> {
  const q = query(collection(db, 'segments'), where('userId', '==', userId));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as SegmentDef)).sort((a, b) => a.createdAt - b.createdAt);
}

export async function createSegment(seg: Omit<SegmentDef, 'id'>): Promise<SegmentDef> {
  const docRef = await addDoc(collection(db, 'segments'), seg);
  return { ...seg, id: docRef.id };
}

export async function updateSegment(id: string, patch: Partial<Pick<SegmentDef, 'name' | 'start' | 'end' | 'stopAtEnd' | 'best' | 'bestRev' | 'stopFilterMin' | 'runOverrides'>>): Promise<void> {
  await updateDoc(doc(db, 'segments', id), patch);
}

export async function deleteSegment(id: string): Promise<void> {
  await deleteDoc(doc(db, 'segments', id));
}

// --- タグ ---
export async function getUserTags(userId: string): Promise<TagDef[]> {
  const q = query(collection(db, 'tags'), where('userId', '==', userId));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as TagDef));
}

export async function createTag(tag: Omit<TagDef, 'id'>): Promise<TagDef> {
  const docRef = await addDoc(collection(db, 'tags'), tag);
  return { ...tag, id: docRef.id };
}

export async function deleteTag(tagId: string): Promise<void> {
  await deleteDoc(doc(db, 'tags', tagId));
}

export async function updateRouteTags(routeId: string, tagIds: string[]): Promise<void> {
  await updateDoc(doc(db, 'routes', routeId), { tags: tagIds });
}

export async function updateRouteName(routeId: string, name: string): Promise<void> {
  await updateDoc(doc(db, 'routes', routeId), { name });
}

export async function updateRouteMode(routeId: string, mode: TrackingMode, tags: string[]): Promise<void> {
  await updateDoc(doc(db, 'routes', routeId), { mode, tags });
}

// ギャップ点検で「残りは直線でOK」とマークする（フェリー航路等の意図的な直線）
export async function updateRouteGapsOk(routeId: string, gapsOk: boolean): Promise<void> {
  await updateDoc(doc(db, 'routes', routeId), { gapsOk });
}

// --- 写真アップロード（Web） ---
export async function uploadLandmarkPhoto(
  userId: string, landmarkId: string, file: File
): Promise<LandmarkPhoto> {
  const base = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `landmarks/${userId}/${landmarkId}/${base}_${file.name}`;
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, file);
  const url = await getDownloadURL(storageRef);
  const photo: LandmarkPhoto = { url, storagePath: path, takenAt: Date.now() };
  // 一覧用サムネイル（失敗しても本体だけで登録する）
  try {
    const thumb = await resizeImage(file, THUMB_MAX_EDGE, 0.7);
    const thumbPath = `landmarks/${userId}/${landmarkId}/${base}_t.jpg`;
    const thumbRef = ref(storage, thumbPath);
    await uploadBytes(thumbRef, thumb, { contentType: 'image/jpeg' });
    photo.thumbUrl = await getDownloadURL(thumbRef);
    photo.thumbPath = thumbPath;
  } catch { /* サムネイル無し: 一覧は本体で表示 */ }
  return photo;
}

/**
 * サムネイルの無い既存写真に、サムネイルを作って付ける（アルバムを開いた時に裏で少しずつ）。
 * もともと小さい写真（Places 由来の600px等）は作らず、本体をそのままサムネイル扱いにする。
 * 書き込みはトランザクションで最新の配列に反映する（同時にスマホで取り込んでも消さない）。
 * 何も変わらなければ null、変わったら更新後の photos を返す。
 */
export async function backfillThumbs(userId: string, landmarkId: string, photos: LandmarkPhoto[], max = 24): Promise<LandmarkPhoto[] | null> {
  const targets = photos
    .filter(p => p.storagePath && !p.thumbUrl && p.url.includes('firebasestorage'))
    .slice(0, max);
  if (targets.length === 0) return null;
  const made: Record<string, Pick<LandmarkPhoto, 'thumbUrl' | 'thumbPath'>> = {};
  for (const p of targets) {
    try {
      const res = await fetch(p.url);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (blob.size <= 150 * 1024) { made[p.storagePath] = { thumbUrl: p.url }; continue; }
      const thumb = await resizeImage(new File([blob], 'photo.jpg', { type: blob.type || 'image/jpeg' }), THUMB_MAX_EDGE, 0.7);
      const name = p.storagePath.split('/').pop()!.replace(/\.[^.]+$/, '');
      const thumbPath = `landmarks/${userId}/${landmarkId}/${name}_t.jpg`;
      const thumbRef = ref(storage, thumbPath);
      await uploadBytes(thumbRef, thumb, { contentType: 'image/jpeg' });
      made[p.storagePath] = { thumbUrl: await getDownloadURL(thumbRef), thumbPath };
    } catch {
      // 読めない写真は次の機会に
    }
  }
  if (Object.keys(made).length === 0) return null;
  const docRef = doc(db, 'landmarks', landmarkId);
  return runTransaction(db, async tx => {
    const snap = await tx.get(docRef);
    const cur = ((snap.data()?.photos ?? []) as LandmarkPhoto[]);
    const next = cur.map(p => (made[p.storagePath] && !p.thumbUrl ? { ...p, ...made[p.storagePath] } : p));
    tx.update(docRef, { photos: next });
    return next;
  });
}

// アルバムから写真を1枚削除（配列の差分で書くので、スマホからの同時取り込みを消さない）
export async function removeLandmarkPhoto(landmarkId: string, photo: LandmarkPhoto): Promise<void> {
  await updateDoc(doc(db, 'landmarks', landmarkId), { photos: arrayRemove(photo) });
  if (photo.storagePath) await deleteObject(ref(storage, photo.storagePath)).catch(() => {});
  if (photo.thumbPath) await deleteObject(ref(storage, photo.thumbPath)).catch(() => {});
}

// img→canvasでGoogleURLをBlobに変換（fetchのCORS回避用）
function urlToBlobViaCanvas(url: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 600;
      canvas.height = img.naturalHeight || 600;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('no canvas context')); return; }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('toBlob failed')), 'image/jpeg', 0.9);
    };
    img.onerror = () => reject(new Error('image load failed'));
    img.src = url;
  });
}

// --- スポット写真の永続保存 ---
// 旧 Maps JS API の PlacePhoto.getUrl() が返すURL（maps.googleapis.com/.../PhotoService.GetPhoto）は
// CORSヘッダーを返さないため、ブラウザからは画像の中身を読めず Storage へ保存できない
// （Electron は main.cjs でCORSヘッダーを付けているので通る）。保存できないと一時URLのまま残り、
// 期限切れで「取得したはずの写真が消える」。Places API (New) と実体の配信元(lh3.googleusercontent.com)は
// CORS対応なので、ブラウザでもこちら経由なら保存できる（Places API (New) の有効化が必要）。
const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

export type PhotoPersistFailure = 'places-new-denied' | 'no-photo' | 'failed';
export interface PhotoPersistResult {
  photo: LandmarkPhoto | null; // persisted=false でも表示用の一時URLが入ることがある（storagePath 空）
  persisted: boolean;          // true = Firebase Storage の永続URL
  reason?: PhotoPersistFailure;
}

class PlacesNewDenied extends Error {}

async function fetchPlacePhotoBlobViaPlacesNew(placeId: string, maxWidthPx = 600): Promise<Blob | null> {
  if (!MAPS_KEY) throw new PlacesNewDenied('no key');
  // fields はURLパラメータで指定（独自ヘッダーを付けるとCORSのプリフライトが必要になるため）
  const det = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?fields=photos&key=${MAPS_KEY}`);
  if (det.status === 403) throw new PlacesNewDenied(await det.text());
  if (!det.ok) throw new Error(`place details ${det.status}`);
  const name: string | undefined = (await det.json()).photos?.[0]?.name;
  if (!name) return null; // 写真のない施設
  const media = await fetch(`https://places.googleapis.com/v1/${name}/media?maxWidthPx=${maxWidthPx}&skipHttpRedirect=true&key=${MAPS_KEY}`);
  if (media.status === 403) throw new PlacesNewDenied(await media.text());
  if (!media.ok) throw new Error(`photo media ${media.status}`);
  const photoUri: string | undefined = (await media.json()).photoUri;
  if (!photoUri) throw new Error('no photoUri');
  const img = await fetch(photoUri);
  if (!img.ok) throw new Error(`photo ${img.status}`);
  return img.blob();
}

async function uploadPhotoBlob(userId: string, landmarkId: string, blob: Blob): Promise<LandmarkPhoto> {
  const path = `landmarks/${userId}/${landmarkId}/${Date.now()}.jpg`;
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, blob);
  return { url: await getDownloadURL(storageRef), storagePath: path, takenAt: Date.now() };
}

// スポット写真を取得して Firebase Storage に永続保存する。
// placeId があれば Places API (New) 経由（ブラウザでも可）、だめなら googleUrl を直接/canvasで（Electronで可）。
// どちらも失敗したら persisted=false（googleUrl があれば表示用に一時URLを photo に入れて返す）。
export async function persistLandmarkPhoto(
  userId: string, landmarkId: string, src: { placeId?: string; googleUrl?: string }
): Promise<PhotoPersistResult> {
  let reason: PhotoPersistFailure = 'failed';
  if (src.placeId) {
    try {
      const blob = await fetchPlacePhotoBlobViaPlacesNew(src.placeId);
      if (blob) return { photo: await uploadPhotoBlob(userId, landmarkId, blob), persisted: true };
      reason = 'no-photo';
    } catch (e) {
      if (e instanceof PlacesNewDenied) reason = 'places-new-denied';
    }
  }
  if (src.googleUrl) {
    try {
      const res = await fetch(src.googleUrl);
      if (!res.ok) throw new Error('fetch failed');
      return { photo: await uploadPhotoBlob(userId, landmarkId, await res.blob()), persisted: true };
    } catch { /* canvasへ */ }
    try {
      const blob = await urlToBlobViaCanvas(src.googleUrl);
      return { photo: await uploadPhotoBlob(userId, landmarkId, blob), persisted: true };
    } catch { /* 永続化できず */ }
    return { photo: { url: src.googleUrl, storagePath: '', takenAt: Date.now() }, persisted: false, reason };
  }
  return { photo: null, persisted: false, reason };
}

export const PHOTO_PERSIST_HELP =
  'Google Cloud Console で「Places API (New)」を有効にし、地図用APIキーの「APIの制限」に追加すると、ブラウザからでも写真を永続保存できます。';

// --- 愛車 CRUD ---
export async function getUserCars(userId: string): Promise<Car[]> {
  const q = query(collection(db, 'cars'), where('userId', '==', userId));
  const snap = await getDocs(q);
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as Car))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function createCar(car: Omit<Car, 'id'>): Promise<Car> {
  const docRef = await addDoc(collection(db, 'cars'), car);
  return { id: docRef.id, ...car };
}

export async function updateCar(carId: string, patch: Partial<Omit<Car, 'id' | 'userId'>>): Promise<void> {
  await updateDoc(doc(db, 'cars', carId), patch as Record<string, unknown>);
}

export async function deleteCar(carId: string): Promise<void> {
  await deleteDoc(doc(db, 'cars', carId));
}

// --- 給油ログ ---
export async function getFuelLogs(carId: string): Promise<FuelLog[]> {
  const snap = await getDocs(collection(db, 'cars', carId, 'fuelLogs'));
  return snap.docs
    .map(d => ({ id: d.id, carId, ...d.data() } as FuelLog))
    .sort((a, b) => b.timestamp - a.timestamp);
}

export async function addFuelLog(carId: string, log: Omit<FuelLog, 'id' | 'carId'>): Promise<FuelLog> {
  const docRef = await addDoc(collection(db, 'cars', carId, 'fuelLogs'), log);
  return { ...log, id: docRef.id, carId };
}

export async function deleteFuelLog(carId: string, logId: string): Promise<void> {
  await deleteDoc(doc(db, 'cars', carId, 'fuelLogs', logId));
}

export async function updateFuelLog(carId: string, logId: string, patch: Partial<Omit<FuelLog, 'id' | 'carId'>>): Promise<void> {
  await updateDoc(doc(db, 'cars', carId, 'fuelLogs', logId), patch as Record<string, unknown>);
}

// --- 整備ログ ---
export async function getMaintenanceLogs(carId: string): Promise<MaintenanceLog[]> {
  const snap = await getDocs(collection(db, 'cars', carId, 'maintenanceLogs'));
  return snap.docs
    .map(d => ({ id: d.id, carId, ...d.data() } as MaintenanceLog))
    .sort((a, b) => b.timestamp - a.timestamp);
}

export async function addMaintenanceLog(carId: string, log: Omit<MaintenanceLog, 'id' | 'carId'>): Promise<MaintenanceLog> {
  const docRef = await addDoc(collection(db, 'cars', carId, 'maintenanceLogs'), log);
  return { ...log, id: docRef.id, carId };
}

export async function updateMaintenanceLog(carId: string, logId: string, patch: Partial<Omit<MaintenanceLog, 'id' | 'carId'>>): Promise<void> {
  await updateDoc(doc(db, 'cars', carId, 'maintenanceLogs', logId), patch as Record<string, unknown>);
}

export async function deleteMaintenanceLog(carId: string, logId: string): Promise<void> {
  await deleteDoc(doc(db, 'cars', carId, 'maintenanceLogs', logId));
}

export async function uploadCarPhoto(userId: string, carId: string, file: File): Promise<{ url: string; storagePath: string }> {
  const path = `cars/${userId}/${carId}/${Date.now()}_${file.name}`;
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, file);
  const url = await getDownloadURL(storageRef);
  return { url, storagePath: path };
}

export async function uploadCarPhotoBlob(userId: string, carId: string, blob: Blob): Promise<{ url: string; storagePath: string }> {
  const storagePath = `cars/${userId}/${carId}/${Date.now()}.jpg`;
  const storageRef = ref(storage, storagePath);
  await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
  const url = await getDownloadURL(storageRef);
  return { url, storagePath };
}
