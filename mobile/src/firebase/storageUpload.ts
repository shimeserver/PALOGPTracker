import * as FileSystem from 'expo-file-system/legacy';
import { ref, getDownloadURL } from 'firebase/storage';
import { getAuth } from 'firebase/auth';
import { storage } from './config';

// 端末内のファイル（file://）を Firebase Storage にアップロードする。
// RN 0.83.2 (Android) では fetch() も XMLHttpRequest も file:// を読めない
// （NetworkingModule が OkHttp の Request を file:// URL で作ろうとして
//  "Expected URL scheme 'http' or 'https' but was 'file'" で落ちる）。
// そのため JS 側でファイルを Blob にせず、expo-file-system の uploadAsync で
// ネイティブから Storage の REST API へ直接送る（Electron 版の main.cjs と同じ認証方式）。
export async function uploadLocalFileToStorage(
  localUri: string, storagePath: string, contentType = 'image/jpeg'
): Promise<string> {
  // 初期化済みの Auth を取得（config の auth / app は型が any になるため storage.app 経由）
  const user = getAuth(storage.app).currentUser;
  if (!user) throw new Error('ログインが必要です');
  const token = await user.getIdToken();
  const bucket = storage.app.options.storageBucket;
  if (!bucket) throw new Error('保存先（Storage バケット）が設定されていません');
  const url = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o?name=${encodeURIComponent(storagePath)}`;
  const res = await FileSystem.uploadAsync(url, localUri, {
    httpMethod: 'POST',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { Authorization: `Firebase ${token}`, 'Content-Type': contentType },
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`写真のアップロードに失敗しました（${res.status}）${res.body ? ': ' + res.body.slice(0, 200) : ''}`);
  }
  // ダウンロードURLはアップロードの応答に入っているトークンから作る（getDownloadURL と同じ形式）。
  // SDK の getDownloadURL は内部でタイマーを使うため、画面が消えてアプリが裏に回ると止まってしまう
  try {
    const meta = JSON.parse(res.body) as { downloadTokens?: string };
    const dlToken = meta.downloadTokens?.split(',')[0];
    if (dlToken) {
      return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(storagePath)}?alt=media&token=${dlToken}`;
    }
  } catch {
    // 応答が読めなければ SDK で取得
  }
  return getDownloadURL(ref(storage, storagePath));
}
