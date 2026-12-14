import { useEffect, useMemo, useState } from 'react';
import type { Landmark, LandmarkPhoto } from '../firebase/data';
import { updateLandmark, removeLandmarkPhoto, backfillThumbs, thumbOf } from '../firebase/data';

// スポットの写真アルバム: 撮影日ごとのサムネイル一覧と、拡大表示（←→で移動・カバー変更・削除）。
// スマホの「ギャラリーから取り込む」で入れた写真もここに並ぶ。

const PREVIEW = 12;

function dayKey(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

interface Props {
  landmark: Landmark;
  onChange: (photos: LandmarkPhoto[]) => void;
}

export default function SpotAlbum({ landmark, onChange }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  // 撮影日の新しい順（カバーは photos[0] のまま）
  const album = useMemo(
    () => [...(landmark.photos ?? [])].sort((a, b) => (b.takenAt ?? 0) - (a.takenAt ?? 0)),
    [landmark.photos]
  );
  const days = useMemo(() => {
    const shown = showAll ? album : album.slice(0, PREVIEW);
    const out: { key: string; items: { photo: LandmarkPhoto; index: number }[] }[] = [];
    shown.forEach((photo, index) => {
      const k = dayKey(photo.takenAt);
      const last = out[out.length - 1];
      if (last && last.key === k) last.items.push({ photo, index });
      else out.push({ key: k, items: [{ photo, index }] });
    });
    return out;
  }, [album, showAll]);

  // 別のスポットを開いたら閉じる
  useEffect(() => { setViewer(null); setShowAll(false); }, [landmark.id]);

  // サムネイルの無い既存写真は、開いた時に裏で作っておく（次回から一覧の通信量が減る）
  const needThumbs = (landmark.photos ?? []).some(p => p.storagePath && !p.thumbUrl);
  useEffect(() => {
    if (!needThumbs || !landmark.id) return;
    let alive = true;
    backfillThumbs(landmark.userId, landmark.id, landmark.photos)
      .then(next => { if (alive && next) onChange(next); })
      .catch(() => {});
    return () => { alive = false; };
  // 写真の中身ではなく「どのスポットか」で1回だけ走らせる
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landmark.id, needThumbs]);

  useEffect(() => {
    if (viewer == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewer(null);
      else if (e.key === 'ArrowLeft') setViewer(v => (v == null ? v : Math.max(0, v - 1)));
      else if (e.key === 'ArrowRight') setViewer(v => (v == null ? v : Math.min(album.length - 1, v + 1)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer, album.length]);

  if (album.length === 0) return null;
  const cover = landmark.photos[0];
  const cur = viewer != null ? album[viewer] : null;

  const setCover = async (photo: LandmarkPhoto) => {
    if (busy) return;
    setBusy(true);
    try {
      const photos = [photo, ...landmark.photos.filter(p => p !== photo)];
      await updateLandmark(landmark.id!, { photos });
      onChange(photos);
    } catch (e) {
      alert(`変更できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (photo: LandmarkPhoto) => {
    if (busy || !confirm('この写真をアルバムから削除しますか？')) return;
    setBusy(true);
    try {
      await removeLandmarkPhoto(landmark.id!, photo);
      const photos = landmark.photos.filter(p => p !== photo);
      onChange(photos);
      setViewer(v => (v == null || photos.length === 0 ? null : Math.min(v, photos.length - 1)));
    } catch (e) {
      alert(`削除できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: '12px 16px 4px', borderBottom: '1px solid var(--edge)' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--sub)', marginBottom: 8 }}>📷 アルバム（{album.length}枚）</div>
      {days.map(day => (
        <div key={day.key} style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--sub)', marginBottom: 4 }}>{day.key}（{day.items.length}枚）</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
            {day.items.map(({ photo, index }) => (
              <div key={photo.storagePath || photo.url} style={{ position: 'relative', cursor: 'zoom-in' }} onClick={() => setViewer(index)}>
                <img src={thumbOf(photo)} loading="lazy" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6, display: 'block', background: 'var(--box)' }} />
                {photo === cover && (
                  <span style={{ position: 'absolute', left: 3, top: 3, background: 'rgba(0,0,0,0.6)', color: '#fcd34d', fontSize: 9, fontWeight: 700, padding: '1px 4px', borderRadius: 4 }}>カバー</span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      {album.length > PREVIEW && (
        <button onClick={() => setShowAll(v => !v)} style={{ width: '100%', background: 'none', border: 'none', color: 'var(--accent)', fontSize: 12, cursor: 'pointer', padding: '4px 0 8px' }}>
          {showAll ? '閉じる' : `すべて見る（${album.length}枚）`}
        </button>
      )}

      {cur && viewer != null && (
        <div onClick={() => setViewer(null)} style={{ position: 'fixed', inset: 0, zIndex: 4000, background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column' }}>
          <div onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 18px', color: '#fff', fontSize: 13 }}>
            <span style={{ fontWeight: 700 }}>{landmark.name}</span>
            <span style={{ opacity: 0.8 }}>
              {new Date(cur.takenAt).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </span>
            <span style={{ opacity: 0.6 }}>{viewer + 1} / {album.length}</span>
            <span style={{ flex: 1 }} />
            <button disabled={busy || cur === cover} onClick={() => setCover(cur)} style={{ ...lb.btn, opacity: busy || cur === cover ? 0.45 : 1 }}>
              {cur === cover ? '★ カバー' : '☆ カバーにする'}
            </button>
            <button disabled={busy} onClick={() => remove(cur)} style={{ ...lb.btn, color: '#fca5a5' }}>🗑 削除</button>
            <button onClick={() => setViewer(null)} style={{ ...lb.btn, fontSize: 18 }} title="閉じる（Esc）">✕</button>
          </div>
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', minHeight: 0 }}>
            <img
              key={cur.url}
              src={cur.url}
              onClick={e => e.stopPropagation()}
              style={{ maxWidth: '92vw', maxHeight: '100%', objectFit: 'contain', backgroundImage: cur.thumbUrl ? `url("${cur.thumbUrl}")` : undefined, backgroundSize: 'contain', backgroundRepeat: 'no-repeat', backgroundPosition: 'center' }}
            />
            {viewer > 0 && (
              <button onClick={e => { e.stopPropagation(); setViewer(viewer - 1); }} style={{ ...lb.nav, left: 16 }} title="前へ（←）">‹</button>
            )}
            {viewer < album.length - 1 && (
              <button onClick={e => { e.stopPropagation(); setViewer(viewer + 1); }} style={{ ...lb.nav, right: 16 }} title="次へ（→）">›</button>
            )}
          </div>
          <div style={{ height: 16 }} />
        </div>
      )}
    </div>
  );
}

const lb: Record<string, React.CSSProperties> = {
  btn: { background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff', borderRadius: 6, padding: '6px 12px', fontSize: 13, cursor: 'pointer' },
  nav: { position: 'absolute', top: '50%', transform: 'translateY(-50%)', width: 48, height: 64, background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff', fontSize: 36, borderRadius: 8, cursor: 'pointer' },
};
