// 端末内の画像（file:// / content://）を Blob として読む。
// RN 0.83 の fetch() は file:// を HTTP クライアント(OkHttp)に渡してしまい
// 「Network request failed」になる（logcat: okhttp3.HttpUrl$Builder.parse）。
// XMLHttpRequest を responseType='blob' で使うと、ネイティブの Blob ハンドラが
// ローカルファイルを読んでくれる（Expo の Firebase Storage アップロード例と同じ方式）。
export function localUriToBlob(uri: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.onload = () => {
      if (xhr.response) resolve(xhr.response as Blob);
      else reject(new Error('画像を読み込めませんでした'));
    };
    xhr.onerror = () => reject(new Error('画像ファイルを読み込めませんでした'));
    xhr.responseType = 'blob';
    xhr.open('GET', uri, true);
    xhr.send(null);
  });
}

// 読み込んだ Blob をアップロード後に解放する（RN の Blob はネイティブ側のメモリを持つ）
export function releaseBlob(blob: Blob): void {
  (blob as Blob & { close?: () => void }).close?.();
}
