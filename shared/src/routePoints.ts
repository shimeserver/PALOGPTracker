// 分割アップロード中でも親ドキュメントは先に見える。旧形式には点数がない。
export function completePoints<T>(points: T[] | null | undefined, expected?: number): points is T[] {
  return Array.isArray(points) && points.length > 0 && (expected == null || points.length === expected);
}

export class IncompleteRouteError extends Error {
  constructor() {
    super('GPSデータがまだ揃っていません。同期後に再読み込みしてください。');
  }
}

// Firestore からは i の昇順で読む。点数が偶然一致する欠番・重複も拒否する。
export function collectPoints<T>(
  docs: readonly { data(): { i?: number; points?: T[]; pointCount?: number } }[], expected?: number,
): T[] {
  const result: T[] = [];
  for (const [index, doc] of docs.entries()) {
    const { i, points, pointCount } = doc.data();
    // 新しいバックアップは親に頼らず、先頭チャンクだけでも期待点数を判定できる。
    if (index === 0 && pointCount != null) {
      if (expected != null && expected !== pointCount) throw new IncompleteRouteError();
      expected = pointCount;
    }
    if (i !== index || !completePoints(points)) throw new IncompleteRouteError();
    for (const point of points) result.push(point);
  }
  if (!completePoints(result, expected)) throw new IncompleteRouteError();
  return result;
}

// 送信中に当たった場合だけ1回再取得。通信障害や恒久的な欠損で読み取りを繰り返さない。
export async function retryIncomplete<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof IncompleteRouteError)) throw error;
    await new Promise(resolve => setTimeout(resolve, 2500));
    return read();
  }
}
