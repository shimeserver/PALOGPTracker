// 区間タイムの区間定義（Web の「⏱ 区間」タブで作成）。スマホは読み取りと、自己ベストの更新だけ行う。
import { collection, getDocs, query, where, doc, updateDoc } from 'firebase/firestore';
import { db } from './config';
import { SegmentDef, SegmentBest, SegmentResult, computeSegmentResults } from '../utils/segmentResults';
import { TrackPoint } from '../types';

export async function getUserSegments(userId: string): Promise<SegmentDef[]> {
  const q = query(collection(db, 'segments'), where('userId', '==', userId));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as SegmentDef));
}

// 自己ベストを更新（順方向は best、逆方向は bestRev）
export async function updateSegmentBest(segmentId: string, reverse: boolean, best: SegmentBest): Promise<void> {
  await updateDoc(doc(db, 'segments', segmentId), { [reverse ? 'bestRev' : 'best']: best });
}

/**
 * 記録したルートの区間タイムを調べ、ベストを更新したら保存する。
 * 区間が無い・読めない（オフライン・ルール未設定）ときは空配列（記録の保存は邪魔しない）。
 */
export async function checkSegmentsForRoute(userId: string, points: TrackPoint[], routeId?: string, timeoutMs = 4000): Promise<SegmentResult[]> {
  try {
    const segments = await Promise.race([
      getUserSegments(userId),
      new Promise<SegmentDef[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    const results = computeSegmentResults(points, segments, routeId);
    await Promise.all(results.filter(r => r.isNewBest).map(r => {
      const best: SegmentBest = { ms: r.ms, at: r.startTime };
      if (routeId) best.routeId = routeId;
      return updateSegmentBest(r.segment.id, r.reverse, best).catch(() => {});
    }));
    return results;
  } catch {
    return [];
  }
}
