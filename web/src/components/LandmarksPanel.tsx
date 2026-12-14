import { useEffect, useRef, useState } from 'react';
import { getUserLandmarks, getVisits, deleteLandmark, updateLandmark, mergeLandmarks, deleteVisit, persistLandmarkPhoto, PHOTO_PERSIST_HELP, uploadLandmarkPhoto, thumbOf } from '../firebase/data';
import { resizeImage } from '../utils/imageResize';
import SpotAlbum from './SpotAlbum';
import { categorizeByName, placeTypeToCategory, SPOT_CATEGORIES } from '../utils/spotCategory';
import type { Landmark, LandmarkPhoto, Visit } from '../firebase/data';

const NO_PHOTO_PLACEHOLDER = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='90' viewBox='0 0 120 90'%3E%3Crect width='120' height='90' fill='%23f3f4f6'/%3E%3Ccircle cx='60' cy='34' r='14' fill='%23d1d5db'/%3E%3Cellipse cx='60' cy='68' rx='24' ry='14' fill='%23d1d5db'/%3E%3C/svg%3E`;

function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

interface Props {
  userId: string;
  active: boolean;
  onFocus: (lm: Landmark) => void;
  onCountChange: (n: number) => void;
  getPlacesService: () => google.maps.places.PlacesService | null;
  startMapPickMode: (cb: (lat: number, lng: number, placeId?: string) => void) => void;
  stopMapPickMode: () => void;
  startPinDragMode: (id: string, originalLat: number, originalLng: number, onDragEnd: (lat: number, lng: number) => void) => void;
  stopPinDragMode: () => void;
  revertLandmarkPosition: (id: string, lat: number, lng: number) => void;
  activePinDragId: string | null;
}

const CATEGORIES = SPOT_CATEGORIES;

// 自己修復イメージ: Google Placesの一時URL（storagePath空で保存されたもの）は期限切れで
// 表示に失敗することがある。エラー時に placeId から新しいURLを取り直して表示し直す。
// 修復関数(heal)は新URLの永続保存も裏で行う。
function HealableImg({ lm, heal, style, thumb = false }: {
  lm: Landmark;
  heal: (lm: Landmark) => Promise<string | null>;
  style?: React.CSSProperties;
  thumb?: boolean; // 一覧ではサムネイルを使う（通信量を減らす）
}) {
  const first = lm.photos[0];
  const initial = first ? (thumb ? thumbOf(first) : first.url) : '';
  const [src, setSrc] = useState(initial);
  const tried = useRef(false);
  useEffect(() => { setSrc(initial); tried.current = false; }, [lm.id, initial]);
  if (!src) return null;
  return (
    <img src={src} loading="lazy" style={style}
      onError={async () => {
        // サムネイルが読めなければまず本体で
        if (first && src !== first.url && src === first.thumbUrl) { setSrc(first.url); return; }
        if (tried.current) { setSrc(''); return; }
        tried.current = true;
        const fresh = await heal(lm);
        if (fresh) setSrc(fresh); else setSrc('');
      }}
    />
  );
}

export default function LandmarksPanel({ userId, active, onFocus, onCountChange, getPlacesService, startMapPickMode, stopMapPickMode, startPinDragMode, stopPinDragMode, revertLandmarkPosition, activePinDragId }: Props) {
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [autoCategorizing, setAutoCategorizing] = useState(false);
  const [editCategory, setEditCategory] = useState('その他');
  const [selected, setSelected]   = useState<Landmark | null>(null);
  const [visits, setVisits]       = useState<Visit[]>([]);
  const [loading, setLoading]     = useState(true);
  const [search, setSearch]       = useState('');
  const [sortKey, setSortKey]       = useState<'visitCount' | 'category' | 'year'>('visitCount');
  const [sortAsc, setSortAsc]       = useState(false);
  const [filterYear, setFilterYear] = useState<number | null>(null);
  const [filterCategory, setFilterCategory] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName]   = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  // 詳細編集
  const [detailEditing, setDetailEditing]   = useState(false);
  const [detailName, setDetailName]         = useState('');
  const [detailDesc, setDetailDesc]         = useState('');
  const [detailCategory, setDetailCategory] = useState('');

  // 来訪回数編集
  const [editingCount, setEditingCount]     = useState(false);
  const [editCountVal, setEditCountVal]     = useState(0);

  // ピン位置ドラッグ編集
  const [pinDragActive, setPinDragActive] = useState(false);
  const [pinDragNewPos, setPinDragNewPos] = useState<{ lat: number; lng: number } | null>(null);
  const [pinDragSaving, setPinDragSaving] = useState(false);

  // タブ切替など外部からドラッグモードが解除されたときにパネル状態をリセット
  useEffect(() => {
    if (!activePinDragId && pinDragActive) {
      setPinDragActive(false);
      setPinDragNewPos(null);
    }
  }, [activePinDragId]);

  // 地図で確定
  const [pickModeActive, setPickModeActive] = useState(false);
  const [pendingPlace, setPendingPlace]     = useState<google.maps.places.PlaceResult | null>(null);
  const [pendingPhotoUrl, setPendingPhotoUrl] = useState<string | null>(null);
  const [confirming, setConfirming]         = useState(false);
  const [pickHint, setPickHint]             = useState(false); // POI以外クリック時のヒント
  const [mergeCandidate, setMergeCandidate] = useState<Landmark | null>(null);

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    getUserLandmarks(userId).then(l => { setLandmarks(l); setLoading(false); onCountChange(l.length); });
  }, [userId, active]);

  // 期限切れ写真の自己修復: placeIdから写真を取り直してStorageへ永続保存し、表示を差し替える
  const healingRef = useRef<Set<string>>(new Set());
  const photoHelpShownRef = useRef(false); // 永続保存できない理由の案内はセッション中1回だけ

  // 写真のドラッグ&ドロップ／ファイル選択による登録
  const [photoDragOver, setPhotoDragOver] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const addPhotoFiles = async (files: FileList | File[]) => {
    const target = selected;
    if (!target?.id || uploadingPhoto) return;
    const images = Array.from(files).filter(f => f.type.startsWith('image/'));
    if (images.length === 0) {
      alert('画像ファイルをドロップしてください。\n（Webページ上の画像は、いったんPCに保存してからドロップしてください）');
      return;
    }
    setUploadingPhoto(true);
    try {
      const added: LandmarkPhoto[] = [];
      for (let i = 0; i < images.length; i++) {
        // 長辺1600pxのJPEGに縮小（ブラウザで読めない形式＝HEIC等はそのまま送る）
        const blob = await resizeImage(images[i], 1600, 0.85).catch(() => null);
        const file = blob ? new File([blob], `photo-${i}.jpg`, { type: 'image/jpeg' }) : images[i];
        added.push(await uploadLandmarkPhoto(userId, target.id, file));
      }
      // ドロップした写真を先頭（表紙）に。期限切れで消える一時URL（storagePath空）はこの機会に外す
      const photos = [...added, ...(target.photos || []).filter(p => p.storagePath)];
      await updateLandmark(target.id, { photos });
      setLandmarks(prev => prev.map(x => x.id === target.id ? { ...x, photos } : x));
      setSelected(prev => (prev && prev.id === target.id) ? { ...prev, photos } : prev);
    } catch (e) {
      alert(`写真の登録に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUploadingPhoto(false);
    }
  };

  // 詳細表示中は、ドロップ位置が少しずれてもブラウザが画像を開いて画面を離れないようにする
  const detailOpen = selected != null;
  useEffect(() => {
    if (!detailOpen) return;
    const block = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => { window.removeEventListener('dragover', block); window.removeEventListener('drop', block); };
  }, [detailOpen]);
  const applyPersistedPhoto = (lm: Landmark, photo: LandmarkPhoto) => {
    // 表示に失敗した先頭（一時URL）を置き換え、永続保存済みの写真（カメラで撮った写真など）は残す
    const photos = [photo, ...(lm.photos || []).slice(1).filter(p => p.storagePath)];
    updateLandmark(lm.id!, { photos }).catch(() => {});
    setLandmarks(prev => prev.map(x => x.id === lm.id ? { ...x, photos } : x));
    setSelected(prev => (prev && prev.id === lm.id) ? { ...prev, photos } : prev);
  };
  const healPhoto = async (lm: Landmark): Promise<string | null> => {
    if (!lm.placeId || !lm.id) return null;
    if (healingRef.current.has(lm.id)) return null; // 同一スポットの多重修復を防ぐ
    healingRef.current.add(lm.id);
    // 1) Places API (New) 経由で取得→永続保存（成功すれば以後は期限切れしない）
    const r = await persistLandmarkPhoto(userId, lm.id, { placeId: lm.placeId }).catch(() => null);
    if (r?.persisted && r.photo) { applyPersistedPhoto(lm, r.photo); return r.photo.url; }
    // 2) 使えなければ旧APIで表示用の一時URLを取り直す（Electronならここから永続保存もできる）
    const svc = getPlacesService();
    if (!svc) return null;
    return new Promise(resolve => {
      svc.getDetails({ placeId: lm.placeId!, fields: ['photos'] }, (result, status) => {
        const fresh = status === google.maps.places.PlacesServiceStatus.OK && result?.photos?.[0]
          ? result.photos[0].getUrl({ maxWidth: 600 })
          : null;
        if (fresh) {
          persistLandmarkPhoto(userId, lm.id!, { googleUrl: fresh }).then(p => {
            if (p.persisted && p.photo) applyPersistedPhoto(lm, p.photo);
          }).catch(() => {});
        }
        resolve(fresh);
      });
    });
  };

  // 詳細から離れたらピックモード・ドラッグモード解除
  useEffect(() => {
    if (!selected) {
      setPickModeActive(false);
      { setPendingPlace(null); setPendingPhotoUrl(null); };
      stopMapPickMode();
      setPinDragActive(false);
      setPinDragNewPos(null);
      stopPinDragMode();
    }
  }, [selected]);

  // ========== 地図で確定 ==========
  const handleEnterPickMode = () => {
    const service = getPlacesService();
    if (!service) { alert('地図タブを一度開いてから試してください'); return; }
    setPickModeActive(true);
    { setPendingPlace(null); setPendingPhotoUrl(null); };
    startMapPickMode((_lat, _lng, placeId) => {
      if (!placeId) {
        // POI以外の場所をクリック — ヒントを表示してピックモード継続
        setPickHint(true);
        setTimeout(() => setPickHint(false), 3000);
        return;
      }
      setPickModeActive(false);
      stopMapPickMode();
      service.getDetails(
        { placeId, fields: ['name', 'place_id', 'geometry', 'photos', 'types', 'vicinity', 'rating'] },
        (result, status) => {
          if (status === google.maps.places.PlacesServiceStatus.OK && result) {
            setPendingPlace(result);
            setPendingPhotoUrl(result.photos?.[0]?.getUrl({ maxWidth: 600 }) ?? null);
          }
        }
      );
    });
  };

  // 名前からコンビニ/ガソスタ/SA・PAと判定できるスポットを一括分類。
  // チェーン名の名前判定は確度が高いため、Places由来の誤分類（コンビニがtypes:foodで
  // グルメに化ける等）も対象にして上書きする。判定と一致済みのものは触らない。
  const handleAutoCategorize = async () => {
    if (autoCategorizing) return;
    const targets = landmarks
      .map(lm => ({ lm, cat: categorizeByName(lm.name) }))
      .filter((x): x is { lm: Landmark; cat: string } => x.cat != null && x.lm.category !== x.cat);
    if (targets.length === 0) {
      alert('自動分類できるスポットはありませんでした。\n（名前からコンビニ・ガソリンスタンド・SA/PAと判定できるものが対象です）');
      return;
    }
    const counts: Record<string, number> = {};
    targets.forEach(t => { const key = `${t.lm.category || 'その他'} → ${t.cat}`; counts[key] = (counts[key] ?? 0) + 1; });
    const summary = Object.entries(counts).map(([c, n]) => `${c}: ${n}件`).join('\n');
    if (!confirm(`${targets.length}件のスポットを自動分類します。\n${summary}`)) return;
    setAutoCategorizing(true);
    try {
      let done = 0;
      for (const { lm, cat } of targets) {
        await updateLandmark(lm.id!, { category: cat });
        setLandmarks(prev => prev.map(x => x.id === lm.id ? { ...x, category: cat } : x));
        done++;
      }
      alert(`${done}件を分類しました。\n${summary}`);
    } catch (e) {
      alert(`分類中にエラー: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAutoCategorizing(false);
    }
  };

  const handleConfirmPlace = async (forceMerge = false) => {
    if (!selected || !pendingPlace) return;

    // 同じ placeId の別ランドマークを検索
    const pid = pendingPlace.place_id;
    if (pid && !forceMerge) {
      const dup = landmarks.find(lm => lm.id !== selected.id && lm.placeId === pid);
      if (dup) { setMergeCandidate(dup); return; }
    }

    setConfirming(true);
    const googlePhotoUrl = pendingPhotoUrl;
    const newLat = pendingPlace.geometry?.location?.lat();
    const newLng = pendingPlace.geometry?.location?.lng();
    const patch: Parameters<typeof updateLandmark>[1] = {
      name: pendingPlace.name || selected.name,
      // 名前ベースの自動分類を優先（SA/PAはPlaces typesでは判別できないため）、次にPlaces types
      category: categorizeByName(pendingPlace.name || selected.name) ?? placeTypeToCategory(pendingPlace.types || []),
      placeId: pid,
    };
    // 施設写真をFirebase Storageに永続保存（既存写真は保持）
    if ((googlePhotoUrl || pid) && selected.id) {
      const r = await persistLandmarkPhoto(userId, selected.id, { placeId: pid || undefined, googleUrl: googlePhotoUrl || undefined });
      if (r.photo) {
        // 既存写真（Firebase Storage保存済み）は残し、新しい写真を先頭に追加
        const existingPhotos = (selected.photos || []).filter(p => p.storagePath);
        patch.photos = [r.photo, ...existingPhotos];
      }
      if (!r.persisted && r.photo) {
        // 一時URLのまま保存した（表示はできるが期限切れで消える）。理由が設定なら1回だけ案内
        console.warn('[spot photo] not persisted:', r.reason);
        if (r.reason === 'places-new-denied' && !photoHelpShownRef.current) {
          photoHelpShownRef.current = true;
          alert(`写真を永続保存できませんでした（一時的なURLで保存したため、後で表示されなくなります）。\n${PHOTO_PERSIST_HELP}`);
        }
      }
    }
    if (newLat !== undefined && newLng !== undefined) { patch.lat = newLat; patch.lng = newLng; }

    if (forceMerge && mergeCandidate) {
      const merged = {
        visitCount: selected.visitCount + mergeCandidate.visitCount,
        firstVisit: Math.min(selected.firstVisit ?? Infinity, mergeCandidate.firstVisit ?? Infinity),
        lastVisit:  Math.max(selected.lastVisit  ?? 0,        mergeCandidate.lastVisit  ?? 0),
      };
      patch.visitCount = merged.visitCount;
      if (merged.firstVisit !== Infinity) patch.firstVisit = merged.firstVisit;
      if (merged.lastVisit  !== 0)        patch.lastVisit  = merged.lastVisit;
      await mergeLandmarks(selected.id!, mergeCandidate.id!, merged);
      setLandmarks(prev => prev.filter(x => x.id !== mergeCandidate.id));
      setMergeCandidate(null);
    } else {
      await updateLandmark(selected.id!, patch);
    }

    const updated = { ...selected, ...patch };
    setSelected(updated);
    setLandmarks(prev => prev.map(x => x.id === selected.id ? updated : x));
    { setPendingPlace(null); setPendingPhotoUrl(null); };
    setConfirming(false);
  };


  // ========== 近接マージウィザード ==========
  const [proxGroups, setProxGroups]     = useState<Landmark[][] | null>(null);
  const [proxIdx, setProxIdx]           = useState(0);
  const [proxMerging, setProxMerging]   = useState(false);
  const [proxDone, setProxDone]         = useState(0);
  const [proxSelected, setProxSelected] = useState<Set<string>>(new Set());
  const [proxKeepId, setProxKeepId]     = useState<string | null>(null);

  const PROX_KM = 0.1;
  function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
    const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
    const x = Math.sin(dLat/2)**2 + Math.cos(a.lat*Math.PI/180)*Math.cos(b.lat*Math.PI/180)*Math.sin(dLng/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1-x));
  }

  const openProximityWizard = () => {
    // 100m以内のランドマークをグループ化（greedy clustering）
    const remaining = [...landmarks];
    const groups: Landmark[][] = [];
    while (remaining.length > 0) {
      const seed = remaining.shift()!;
      const group = [seed];
      for (let i = remaining.length - 1; i >= 0; i--) {
        if (haversineKm(seed, remaining[i]) < PROX_KM) {
          group.push(remaining.splice(i, 1)[0]);
        }
      }
      if (group.length > 1) {
        groups.push(group.sort((a, b) => b.visitCount - a.visitCount));
      }
    }
    if (groups.length === 0) { alert('100m以内に複数のスポットは見つかりませんでした'); return; }
    setProxGroups(groups);
    setProxIdx(0);
    setProxDone(0);
    setProxKeepId(groups[0][0].id!);
    setProxSelected(new Set(groups[0].slice(1).map(x => x.id!)));
  };

  const advanceProx = (groups: Landmark[][], nextIdx: number) => {
    if (nextIdx >= groups.length) { setProxGroups(null); return; }
    setProxIdx(nextIdx);
    setProxKeepId(groups[nextIdx][0].id!);
    setProxSelected(new Set(groups[nextIdx].slice(1).map(x => x.id!)));
  };

  const handleProxMerge = async () => {
    if (!proxGroups) return;
    const group = proxGroups[proxIdx];
    const keep = group.find(x => x.id === proxKeepId) ?? group[0];
    const toMerge = group.filter(x => x.id !== keep.id && proxSelected.has(x.id!));
    if (toMerge.length === 0) { advanceProx(proxGroups, proxIdx + 1); return; }

    setProxMerging(true);
    const mergeGroup = [keep, ...toMerge];
    const visitCount = mergeGroup.reduce((s, x) => s + x.visitCount, 0);
    const firstVisit = mergeGroup.map(x => x.firstVisit).filter((v): v is number => v != null).reduce((a, b) => Math.min(a, b), keep.firstVisit ?? Date.now());
    const lastVisit  = mergeGroup.map(x => x.lastVisit ).filter((v): v is number => v != null).reduce((a, b) => Math.max(a, b), keep.lastVisit  ?? Date.now());
    for (const dup of toMerge) {
      await mergeLandmarks(keep.id!, dup.id!, { visitCount, firstVisit, lastVisit });
    }
    await updateLandmark(keep.id!, { visitCount, firstVisit, lastVisit });
    setLandmarks(prev => {
      const deleteIds = new Set(toMerge.map(x => x.id!));
      return prev
        .filter(x => !deleteIds.has(x.id!))
        .map(x => x.id === keep.id ? { ...x, visitCount, firstVisit, lastVisit } : x);
    });
    setProxDone(d => d + 1);
    setProxMerging(false);
    advanceProx(proxGroups, proxIdx + 1);
  };

  const handleProxSkip = () => {
    if (!proxGroups) return;
    advanceProx(proxGroups, proxIdx + 1);
  };

  // ========== 一括マージ ==========
  const [bulkMerging, setBulkMerging] = useState(false);
  const [mergePreview, setMergePreview] = useState<Landmark[][] | null>(null);

  const openMergePreview = () => {
    const groups = new Map<string, Landmark[]>();
    for (const lm of landmarks) {
      if (!lm.placeId) continue;
      const g = groups.get(lm.placeId) ?? [];
      g.push(lm);
      groups.set(lm.placeId, g);
    }
    const targets = [...groups.values()]
      .filter(g => g.length > 1)
      .map(g => [...g].sort((a, b) => b.visitCount - a.visitCount));
    if (targets.length === 0) { alert('マージできる重複スポットはありません\n（「地図で場所を確定」済みのスポット同士のみ対象）'); return; }
    setMergePreview(targets);
  };

  const executeBulkMerge = async () => {
    if (!mergePreview) return;
    setBulkMerging(true);
    let mergedCount = 0;
    for (const group of mergePreview) {
      const keep = group[0];
      const rest = group.slice(1);
      const visitCount = group.reduce((s, x) => s + x.visitCount, 0);
      const firstVisit = group.map(x => x.firstVisit).filter((v): v is number => v != null).reduce((a, b) => Math.min(a, b), keep.firstVisit ?? Date.now());
      const lastVisit  = group.map(x => x.lastVisit ).filter((v): v is number => v != null).reduce((a, b) => Math.max(a, b), keep.lastVisit  ?? Date.now());
      for (const dup of rest) {
        await mergeLandmarks(keep.id!, dup.id!, { visitCount, firstVisit, lastVisit });
        mergedCount++;
      }
      await updateLandmark(keep.id!, { visitCount, firstVisit, lastVisit });
    }
    setLandmarks(prev => {
      const deleteIds = new Set(mergePreview.flatMap(g => g.slice(1).map(x => x.id!)));
      const updateMap = new Map(mergePreview.map(g => {
        const keep = g[0];
        const visitCount = g.reduce((s, x) => s + x.visitCount, 0);
        const firstVisit = g.map(x => x.firstVisit).filter((v): v is number => v != null).reduce((a, b) => Math.min(a, b), keep.firstVisit ?? Date.now());
        const lastVisit  = g.map(x => x.lastVisit ).filter((v): v is number => v != null).reduce((a, b) => Math.max(a, b), keep.lastVisit  ?? Date.now());
        return [keep.id!, { ...keep, visitCount, firstVisit, lastVisit }];
      }));
      return prev.filter(x => !deleteIds.has(x.id!)).map(x => updateMap.get(x.id!) ?? x);
    });
    setBulkMerging(false);
    setMergePreview(null);
    alert(`完了！${mergedCount}件の重複スポットをマージしました`);
  };

  // ========== ピン位置ドラッグ ==========
  const handleStartPinDrag = () => {
    if (!selected) return;
    onFocus(selected);
    setPinDragActive(true);
    setPinDragNewPos(null);
    startPinDragMode(selected.id!, selected.lat, selected.lng, (lat, lng) => {
      setPinDragNewPos({ lat, lng });
    });
  };

  const handleConfirmPinDrag = async () => {
    if (!selected || !pinDragNewPos) return;
    const landmarkId = selected.id!;
    const originalLat = selected.lat;
    const originalLng = selected.lng;
    const newLat = pinDragNewPos.lat;
    const newLng = pinDragNewPos.lng;

    setPinDragSaving(true);
    // await前にdrag modeを解除 → タブ切替による意図しないリバートを防止
    // pinDragSavingがtrueの間は「✥ 位置修正」ボタンも非表示になるため二重起動も不可
    stopPinDragMode();
    try {
      await updateLandmark(landmarkId, { lat: newLat, lng: newLng });
      const updated = { ...selected, lat: newLat, lng: newLng };
      setSelected(updated);
      setLandmarks(prev => prev.map(x => x.id === landmarkId ? updated : x));
    } catch (e: any) {
      // 保存失敗時はマップのマーカーを元の位置に戻す
      revertLandmarkPosition(landmarkId, originalLat, originalLng);
      alert(`保存に失敗しました: ${e.message}`);
    } finally {
      setPinDragActive(false);
      setPinDragNewPos(null);
      setPinDragSaving(false);
    }
  };

  const handleCancelPinDrag = () => {
    // ドラッグ後にキャンセルした場合はマーカーを元の座標に戻す
    if (selected && pinDragNewPos) {
      revertLandmarkPosition(selected.id!, selected.lat, selected.lng);
    }
    setPinDragActive(false);
    setPinDragNewPos(null);
    stopPinDragMode();
  };

  // ========== 共通操作 ==========
  const handleSelect = async (lm: Landmark) => {
    setSelected(lm); setDetailEditing(false); { setPendingPlace(null); setPendingPhotoUrl(null); }; onFocus(lm);
    const v = await getVisits(lm.id!); setVisits(v);
  };

  const handleDelete = async (lm: Landmark, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!confirm(`「${lm.name}」を削除しますか？`)) return;
    await deleteLandmark(lm.id!);
    setLandmarks(prev => { const next = prev.filter(x => x.id !== lm.id); onCountChange(next.length); return next; });
    if (selected?.id === lm.id) setSelected(null);
  };

  const startInlineEdit = (lm: Landmark, e: React.MouseEvent) => {
    e.stopPropagation(); setEditingId(lm.id!); setEditName(lm.name);
    setEditCategory(lm.category || 'その他');
    setTimeout(() => editInputRef.current?.focus(), 50);
  };

  const saveInlineEdit = async (lm: Landmark) => {
    const name = editName.trim() || lm.name;
    const category = editCategory;
    if (name !== lm.name || category !== lm.category) {
      await updateLandmark(lm.id!, { name, category });
      setLandmarks(prev => prev.map(x => x.id === lm.id ? { ...x, name, category } : x));
      if (selected?.id === lm.id) setSelected(s => s ? { ...s, name, category } : s);
    }
    setEditingId(null);
  };

  const startDetailEdit = () => {
    if (!selected) return;
    setDetailName(selected.name); setDetailDesc(selected.description || '');
    setDetailCategory(selected.category || 'その他'); setDetailEditing(true);
  };

  const saveDetailEdit = async () => {
    if (!selected) return;
    const patch = { name: detailName.trim() || selected.name, description: detailDesc, category: detailCategory };
    await updateLandmark(selected.id!, patch);
    const updated = { ...selected, ...patch };
    setSelected(updated); setLandmarks(prev => prev.map(x => x.id === selected.id ? updated : x));
    setDetailEditing(false);
  };

  const saveVisitCount = async () => {
    if (!selected) return;
    const count = Math.max(0, editCountVal);
    await updateLandmark(selected.id!, { visitCount: count });
    const updated = { ...selected, visitCount: count };
    setSelected(updated); setLandmarks(prev => prev.map(x => x.id === selected.id ? updated : x));
    setEditingCount(false);
  };

  const handleDeleteVisit = async (visitId: string) => {
    if (!selected) return;
    await deleteVisit(selected.id!, visitId);
    setVisits(prev => prev.filter(v => v.id !== visitId));
    const newCount = Math.max(0, selected.visitCount - 1);
    await updateLandmark(selected.id!, { visitCount: newCount });
    const updated = { ...selected, visitCount: newCount };
    setSelected(updated); setLandmarks(prev => prev.map(x => x.id === selected.id ? updated : x));
  };

  const handleDeduplicateVisits = async () => {
    if (!selected) return;
    const seen = new Set<string>();
    const toDelete: string[] = [];
    for (const v of visits) {
      const day = new Date(v.timestamp).toDateString();
      const key = `${day}__${v.notes ?? ''}`;
      if (seen.has(key)) toDelete.push(v.id!);
      else seen.add(key);
    }
    if (toDelete.length === 0) { alert('重複はありませんでした'); return; }
    if (!confirm(`${toDelete.length}件の重複訪問ログを削除しますか？`)) return;
    for (const id of toDelete) await deleteVisit(selected.id!, id);
    const newVisits = visits.filter(v => !toDelete.includes(v.id!));
    setVisits(newVisits);
    const newCount = Math.max(0, selected.visitCount - toDelete.length);
    await updateLandmark(selected.id!, { visitCount: newCount });
    const updated = { ...selected, visitCount: newCount };
    setSelected(updated); setLandmarks(prev => prev.map(x => x.id === selected.id ? updated : x));
  };

  const years = Array.from(new Set(
    landmarks.filter(l => l.lastVisit).map(l => new Date(l.lastVisit!).getFullYear())
  )).sort((a, b) => b - a);

  // 実際に使われているカテゴリと件数（絞り込みセレクト用・件数降順）
  const usedCategories = Object.entries(
    landmarks.reduce<Record<string, number>>((acc, l) => {
      const c = l.category || 'その他';
      acc[c] = (acc[c] ?? 0) + 1;
      return acc;
    }, {})
  ).sort((a, b) => b[1] - a[1]);

  const filtered = landmarks
    .filter(l =>
      (l.name.toLowerCase().includes(search.toLowerCase()) ||
       l.category.toLowerCase().includes(search.toLowerCase())) &&
      (filterYear === null || (l.lastVisit ? new Date(l.lastVisit).getFullYear() === filterYear : false)) &&
      (filterCategory === null || (l.category || 'その他') === filterCategory)
    )
    .slice()
    .sort((a, b) => {
      const dir = sortAsc ? 1 : -1;
      if (sortKey === 'visitCount') return dir * (a.visitCount - b.visitCount);
      if (sortKey === 'category')   return dir * a.category.localeCompare(b.category, 'ja');
      if (sortKey === 'year')       return dir * ((a.lastVisit ?? 0) - (b.lastVisit ?? 0));
      return 0;
    });

  // ========== 詳細画面 ==========
  if (selected) {
    const coverUrl = selected.photos.length > 0
      ? selected.photos[0].url
      : NO_PHOTO_PLACEHOLDER;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {/* ヘッダー */}
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--edge)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button onClick={() => {
            if (pinDragActive && pinDragNewPos) revertLandmarkPosition(selected.id!, selected.lat, selected.lng);
            setSelected(null);
          }} disabled={pinDragSaving} style={{ ...s.linkBtn, opacity: pinDragSaving ? 0.4 : 1 }}>← 一覧に戻る</button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => onFocus(selected)} style={{ ...s.linkBtn, color: 'var(--accent)' }}>📍 地図</button>
            {!detailEditing && !pinDragActive && <button onClick={startDetailEdit} style={{ ...s.linkBtn, color: 'var(--sub)' }}>✏️ 編集</button>}
            {!pinDragActive && !pinDragSaving && <button onClick={handleStartPinDrag} style={{ ...s.linkBtn, color: '#f97316' }}>✥ 位置修正</button>}
            <button onClick={e => handleDelete(selected, e)} style={{ ...s.linkBtn, color: 'var(--danger)' }}>🗑</button>
          </div>
        </div>

        {/* ピン位置ドラッグモード */}
        {pinDragActive && (
          <div style={{ background: 'var(--warn-bg)', borderBottom: '1px solid var(--warn-bg)', padding: '10px 16px' }}>
            {pinDragNewPos ? (
              <>
                <p style={{ color: 'var(--warn)', fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  新しい位置: {pinDragNewPos.lat.toFixed(6)}, {pinDragNewPos.lng.toFixed(6)}
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={handleConfirmPinDrag} disabled={pinDragSaving}
                    style={{ flex: 1, background: '#f97316', color: '#fff', border: 'none', borderRadius: 8, padding: '9px', fontWeight: 700, fontSize: 13, cursor: 'pointer', opacity: pinDragSaving ? 0.6 : 1 }}
                  >
                    {pinDragSaving ? '保存中...' : '✓ この位置で保存'}
                  </button>
                  <button onClick={handleCancelPinDrag} disabled={pinDragSaving} style={{ background: 'var(--box)', color: 'var(--sub)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '9px 14px', cursor: pinDragSaving ? 'not-allowed' : 'pointer', fontSize: 13, opacity: pinDragSaving ? 0.4 : 1 }}>
                    キャンセル
                  </button>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--warn)', fontSize: 13, fontWeight: 600 }}>✥ 地図上の赤いピンをドラッグして移動</span>
                <button onClick={handleCancelPinDrag} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>キャンセル</button>
              </div>
            )}
          </div>
        )}

        {/* ピックモード：待機中 */}
        {pickModeActive && (
          <div style={{ background: 'var(--tint)', borderBottom: '1px solid var(--line)', padding: '10px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--accent)', fontSize: 13, fontWeight: 600 }}>👆 地図上のスポット（店舗・施設）をクリック</span>
              <button onClick={() => { setPickModeActive(false); setPickHint(false); stopMapPickMode(); }} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>キャンセル</button>
            </div>
            {pickHint && (
              <p style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>店舗・施設などのアイコン（ピンマーク）をクリックしてください</p>
            )}
          </div>
        )}

        {/* ピックモード：確定待ち */}
        {pendingPlace && !mergeCandidate && (
          <div style={{ background: 'var(--ok-bg)', borderBottom: '1px solid #86efac', padding: '12px 16px' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 10 }}>
              {pendingPhotoUrl && (
                <img src={pendingPhotoUrl} style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
              )}
              <div>
                <p style={{ color: 'var(--ok)', fontWeight: 700, fontSize: 14, marginBottom: 2 }}>{pendingPlace.name}</p>
                {pendingPlace.vicinity && <p style={{ color: 'var(--sub)', fontSize: 12 }}>{pendingPlace.vicinity}</p>}
                {pendingPlace.geometry?.location && (
                  <p style={{ color: 'var(--sub)', fontSize: 11 }}>
                    {distanceM(selected.lat, selected.lng, pendingPlace.geometry.location.lat(), pendingPlace.geometry.location.lng())}m 離れた場所
                  </p>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => handleConfirmPlace(false)} disabled={confirming}
                style={{ flex: 1, background: '#22c55e', color: '#fff', border: 'none', borderRadius: 8, padding: '9px', fontWeight: 700, fontSize: 13, cursor: 'pointer', opacity: confirming ? 0.6 : 1 }}
              >
                {confirming ? '保存中...' : 'このスポットで確定！'}
              </button>
              <button onClick={() => { setPendingPlace(null); setPendingPhotoUrl(null); }} style={{ background: 'var(--box)', color: 'var(--sub)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '9px 14px', cursor: 'pointer', fontSize: 13 }}>
                別の場所
              </button>
            </div>
          </div>
        )}

        {/* マージ確認 */}
        {pendingPlace && mergeCandidate && (
          <div style={{ background: 'var(--warn-bg)', borderBottom: '1px solid #fcd34d', padding: '12px 16px' }}>
            <p style={{ color: 'var(--warn)', fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
              ⚠️ 「{mergeCandidate.name}」と同じスポットです
            </p>
            <p style={{ color: 'var(--sub)', fontSize: 12, marginBottom: 10 }}>
              来訪 {selected.visitCount}回 + {mergeCandidate.visitCount}回 = {selected.visitCount + mergeCandidate.visitCount}回 にマージできます
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => handleConfirmPlace(true)} disabled={confirming}
                style={{ flex: 1, background: '#f59e0b', color: '#fff', border: 'none', borderRadius: 8, padding: '9px', fontWeight: 700, fontSize: 13, cursor: 'pointer', opacity: confirming ? 0.6 : 1 }}
              >
                {confirming ? 'マージ中...' : 'マージして確定'}
              </button>
              <button
                onClick={() => { setMergeCandidate(null); handleConfirmPlace(false); }}
                disabled={confirming}
                style={{ flex: 1, background: 'var(--box)', color: 'var(--sub)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '9px', cursor: 'pointer', fontSize: 13 }}
              >
                マージせず確定
              </button>
            </div>
            <button onClick={() => { setMergeCandidate(null); { setPendingPlace(null); setPendingPhotoUrl(null); }; }} style={{ width: '100%', marginTop: 6, background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>
              キャンセル
            </button>
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto' }}>
          <div
            style={{ position: 'relative' }}
            onDragEnter={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setPhotoDragOver(true); } }}
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPhotoDragOver(false); }}
            onDrop={e => { e.preventDefault(); setPhotoDragOver(false); void addPhotoFiles(e.dataTransfer.files); }}
          >
            {selected.photos.length > 0 ? (
              <HealableImg lm={selected} heal={healPhoto}
                style={{ width: '100%', height: 160, objectFit: 'cover', display: 'block' }} />
            ) : (
              <img src={coverUrl} loading="lazy"
                style={{ width: '100%', height: 160, objectFit: 'cover', display: 'block' }}
                onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}
              />
            )}
            {selected.photos.length === 0 && (
              <span style={{ position: 'absolute', bottom: 6, right: 8, background: 'rgba(0,0,0,0.5)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4 }}>Street View</span>
            )}
            {/* 写真の追加（クリックでファイル選択。画像をここへドラッグ&ドロップでも登録できる） */}
            <button
              onClick={() => photoInputRef.current?.click()}
              disabled={uploadingPhoto}
              title="写真を追加（画像をこの写真の上にドラッグ&ドロップしても登録できます）"
              style={{ position: 'absolute', bottom: 6, left: 8, background: 'rgba(0,0,0,0.55)', color: '#fff', border: 'none', borderRadius: 6, fontSize: 11, fontWeight: 600, padding: '4px 8px', cursor: 'pointer' }}
            >
              📷 写真を追加
            </button>
            <input
              ref={photoInputRef} type="file" accept="image/*" multiple style={{ display: 'none' }}
              onChange={e => { if (e.target.files) void addPhotoFiles(e.target.files); e.target.value = ''; }}
            />
            {(photoDragOver || uploadingPhoto) && (
              <div style={{ position: 'absolute', inset: 0, background: 'rgba(37,99,235,0.78)', border: '2px dashed var(--panel)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 14, fontWeight: 700, pointerEvents: 'none' }}>
                {uploadingPhoto ? '⏳ 写真を登録中…' : '📷 ここにドロップして写真を登録'}
              </div>
            )}
          </div>

          <SpotAlbum
            landmark={selected}
            onChange={photos => {
              setLandmarks(prev => prev.map(x => x.id === selected.id ? { ...x, photos } : x));
              setSelected(prev => (prev && prev.id === selected.id) ? { ...prev, photos } : prev);
            }}
          />

          <div style={{ padding: 16 }}>
            {/* 地図で確定ボタン */}
            {!pickModeActive && !pendingPlace && !detailEditing && (
              <button
                onClick={handleEnterPickMode}
                style={{ width: '100%', background: 'var(--box)', color: 'var(--accent)', border: '1.5px dashed var(--line)', borderRadius: 8, padding: '9px', fontSize: 13, fontWeight: 600, cursor: 'pointer', marginBottom: 12 }}
              >
                🗺 地図で場所を確定する
              </button>
            )}

            {detailEditing ? (
              <div style={{ marginBottom: 16 }} onClick={e => e.stopPropagation()}>
                <input value={detailName} onChange={e => setDetailName(e.target.value)} style={s.editInput} placeholder="スポット名" autoFocus />
                <select value={detailCategory} onChange={e => setDetailCategory(e.target.value)} style={{ ...s.editInput, marginTop: 8 }}>
                  {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <textarea value={detailDesc} onChange={e => setDetailDesc(e.target.value)}
                  style={{ ...s.editInput, marginTop: 8, minHeight: 80, resize: 'vertical' }} placeholder="メモ・説明" />
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button className="btn-primary" style={{ flex: 1, padding: '9px' }} onClick={saveDetailEdit}>保存</button>
                  <button onClick={() => setDetailEditing(false)} style={s.cancelBtn}>キャンセル</button>
                </div>
              </div>
            ) : (
              <>
                <h2 style={{ color: 'var(--fg)', fontSize: 18, marginBottom: 6 }}>{selected.name}</h2>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--accent)', fontSize: 12, background: 'var(--tint)', borderRadius: 4, padding: '2px 10px', fontWeight: 500 }}>{selected.category}</span>
                  {editingCount ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="number" min={0} value={editCountVal}
                        onChange={e => setEditCountVal(Number(e.target.value))}
                        onKeyDown={e => { if (e.key === 'Enter') saveVisitCount(); if (e.key === 'Escape') setEditingCount(false); }}
                        style={{ width: 64, background: 'var(--box)', border: '1.5px solid #f59e0b', borderRadius: 6, padding: '3px 8px', fontSize: 14, color: 'var(--fg)', outline: 'none' }}
                        autoFocus
                      />
                      <span style={{ color: 'var(--sub)', fontSize: 13 }}>回</span>
                      <button onClick={saveVisitCount} style={{ background: '#f59e0b', color: '#fff', border: 'none', borderRadius: 6, padding: '3px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>保存</button>
                      <button onClick={() => setEditingCount(false)} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>✕</button>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setEditCountVal(selected.visitCount); setEditingCount(true); }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                      title="来訪回数を編集"
                    >
                      <span style={{ color: '#f59e0b', fontSize: 14, fontWeight: 700 }}>来訪 {selected.visitCount}回 ✏️</span>
                    </button>
                  )}
                </div>
                {selected.description && <p style={{ color: 'var(--sub)', fontSize: 14, lineHeight: 1.7, marginBottom: 16 }}>{selected.description}</p>}
              </>
            )}

            <div style={{ borderTop: '1px solid var(--edge)', paddingTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <p style={{ color: 'var(--sub)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 }}>来訪履歴 ({visits.length}件)</p>
                {visits.length > 1 && (
                  <button
                    onClick={handleDeduplicateVisits}
                    style={{ background: 'var(--warn-bg)', color: 'var(--warn)', border: '1.5px solid var(--warn-bg)', borderRadius: 6, padding: '3px 8px', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}
                  >
                    🧹 重複削除
                  </button>
                )}
              </div>
              {visits.length === 0 && <p style={{ color: 'var(--sub)', fontSize: 14 }}>履歴なし</p>}
              {visits.slice(0, 50).map(v => (
                <div key={v.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 0', borderBottom: '1px solid var(--edge)' }}>
                  <div style={{ flex: 1 }}>
                    <span style={{ color: 'var(--fg)', fontSize: 14 }}>
                      {new Date(v.timestamp).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' })}
                    </span>
                    {v.notes && <p style={{ color: 'var(--sub)', fontSize: 13, marginTop: 2 }}>{v.notes}</p>}
                  </div>
                  <button
                    onClick={() => handleDeleteVisit(v.id!)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--sub)', fontSize: 14, padding: '2px 4px', flexShrink: 0 }}
                    title="この訪問を削除"
                  >🗑</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ========== 一覧画面 ==========
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--edge)' }}>
        <input style={s.search} placeholder="スポットを検索..." value={search} onChange={e => setSearch(e.target.value)} />
        <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ color: 'var(--sub)', fontSize: 11, fontWeight: 600 }}>並順:</span>
          {(['visitCount', 'category', 'year'] as const).map(key => (
            <button key={key} onClick={() => {
              if (sortKey === key) setSortAsc(a => !a);
              else { setSortKey(key); setSortAsc(false); }
            }} style={{
              background: sortKey === key ? 'var(--accent)' : 'var(--box)',
              color: sortKey === key ? 'var(--ink)' : 'var(--sub)',
              border: 'none', borderRadius: 20, padding: '4px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer',
            }}>
              {key === 'visitCount' ? '来訪回数' : key === 'category' ? 'カテゴリ' : '最終訪問'}
              {sortKey === key ? (sortAsc ? ' ↑' : ' ↓') : ''}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ color: 'var(--sub)', fontSize: 11, fontWeight: 600 }}>絞込:</span>
          {years.length > 0 && (
            <select
              value={filterYear ?? ''}
              onChange={e => setFilterYear(e.target.value ? Number(e.target.value) : null)}
              style={{ background: filterYear ? 'var(--warn-bg)' : 'var(--box)', color: filterYear ? 'var(--warn)' : 'var(--sub)', border: 'none', borderRadius: 20, padding: '4px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
            >
              <option value=''>全年</option>
              {years.map(y => <option key={y} value={y}>{y}年</option>)}
            </select>
          )}
          <select
            value={filterCategory ?? ''}
            onChange={e => setFilterCategory(e.target.value || null)}
            style={{ background: filterCategory ? 'var(--tint)' : 'var(--box)', color: filterCategory ? 'var(--accent)' : 'var(--sub)', border: 'none', borderRadius: 20, padding: '4px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
          >
            <option value=''>全カテゴリ</option>
            {usedCategories.map(([c, n]) => <option key={c} value={c}>{c}（{n}）</option>)}
          </select>
          {(filterYear !== null || filterCategory !== null) && (
            <button
              onClick={() => { setFilterYear(null); setFilterCategory(null); }}
              style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: '2px 4px' }}
            >✕ 解除</button>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <p style={{ color: 'var(--sub)', fontSize: 12 }}>{filtered.length}件のスポット</p>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={handleAutoCategorize}
              disabled={autoCategorizing}
              title="名前からコンビニ・ガソリンスタンド・SA/PAを自動分類（誤分類の修正も含む・実行前に内訳を確認できます）"
              style={{ background: 'var(--tint)', color: 'var(--accent)', border: '1.5px solid var(--line)', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap', opacity: autoCategorizing ? 0.6 : 1 }}
            >
              {autoCategorizing ? '分類中...' : '🪄 自動分類'}
            </button>
            <button
              onClick={openMergePreview}
              style={{ background: 'var(--warn-bg)', color: 'var(--warn)', border: '1.5px solid var(--warn-bg)', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap' }}
            >
              🔀 重複マージ
            </button>
            <button
              onClick={openProximityWizard}
              style={{ background: 'var(--ok-bg)', color: 'var(--ok)', border: '1.5px solid #86efac', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap' }}
            >
              📍 近接マージ
            </button>
          </div>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {loading && <div style={{ padding: 20, color: 'var(--sub)' }}>読み込み中...</div>}
        {!loading && filtered.length === 0 && (
          <p style={{ color: 'var(--sub)', textAlign: 'center', marginTop: 40, fontSize: 14 }}>
            スポットがありません<br />CSVをインポートしてください
          </p>
        )}
        {filtered.map(lm => {
          return (
            <div key={lm.id} style={s.card} onClick={() => handleSelect(lm)}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                {lm.photos.length > 0 ? (
                  <HealableImg lm={lm} heal={healPhoto} thumb
                    style={{ width: 60, height: 60, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
                ) : (
                  <img src={NO_PHOTO_PLACEHOLDER} loading="lazy"
                    style={{ width: 60, height: 60, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    {editingId === lm.id ? (
                      <input ref={editInputRef} value={editName} onChange={e => setEditName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') saveInlineEdit(lm); if (e.key === 'Escape') setEditingId(null); }}
                        onClick={e => e.stopPropagation()} style={s.inlineInput} />
                    ) : (
                      <span style={{ color: 'var(--fg)', fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, marginRight: 4 }}>{lm.name}</span>
                    )}
                    <div style={{ display: 'flex', gap: 3, alignItems: 'center', flexShrink: 0 }}>
                      {editingId === lm.id ? (
                        <>
                          <button onClick={e => { e.stopPropagation(); saveInlineEdit(lm); }} style={{ ...s.iconBtn, color: 'var(--ok)', fontWeight: 700 }} title="保存">✓</button>
                          <button onClick={e => { e.stopPropagation(); setEditingId(null); }} style={s.iconBtn} title="キャンセル">✕</button>
                        </>
                      ) : (
                        <>
                          <span style={{ color: '#f59e0b', fontSize: 12, fontWeight: 700 }}>{lm.visitCount}回</span>
                          <button onClick={e => startInlineEdit(lm, e)} style={s.iconBtn} title="名前・カテゴリを編集">✏️</button>
                          <button onClick={e => handleDelete(lm, e)} style={s.iconBtn} title="削除">🗑</button>
                        </>
                      )}
                    </div>
                  </div>
                  {editingId === lm.id ? (
                    <select
                      value={editCategory}
                      onChange={e => setEditCategory(e.target.value)}
                      onClick={e => e.stopPropagation()}
                      style={{ background: 'var(--tint)', color: 'var(--accent)', border: '1.5px solid var(--line)', borderRadius: 6, padding: '2px 6px', fontSize: 12, cursor: 'pointer' }}
                    >
                      {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  ) : (
                    <span style={{ color: 'var(--accent)', fontSize: 11, background: 'var(--tint)', borderRadius: 4, padding: '1px 6px', fontWeight: 500 }}>{lm.category}</span>
                  )}
                  {lm.description && (
                    <p style={{ color: 'var(--sub)', fontSize: 12, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lm.description}</p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 一括マージ プレビューモーダル */}
      {mergePreview && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.4)' }} onClick={() => !bulkMerging && setMergePreview(null)}>
          <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', background: 'var(--panel)', borderRadius: 14, padding: 20, width: 340, maxHeight: '80vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ color: 'var(--fg)', fontSize: 15, fontWeight: 700 }}>🔀 重複マージの確認</h3>
              <button onClick={() => setMergePreview(null)} disabled={bulkMerging} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 18 }}>✕</button>
            </div>
            <p style={{ color: 'var(--sub)', fontSize: 12, marginBottom: 12 }}>
              以下 {mergePreview.length} グループをマージします（各グループの最上位に統合）
            </p>
            <div style={{ overflowY: 'auto', flex: 1, marginBottom: 16 }}>
              {mergePreview.map((group, i) => (
                <div key={i} style={{ marginBottom: 12, padding: 10, background: 'var(--box)', borderRadius: 8, border: '1px solid var(--edge)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <span style={{ color: '#22c55e', fontSize: 13, fontWeight: 700 }}>✓ {group[0].name}</span>
                    <span style={{ color: '#f59e0b', fontSize: 12, fontWeight: 700 }}>→ {group.reduce((s, x) => s + x.visitCount, 0)}回</span>
                  </div>
                  {group.slice(1).map(dup => (
                    <div key={dup.id} style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 8 }}>
                      <span style={{ color: 'var(--danger)', fontSize: 12 }}>🗑 {dup.name}</span>
                      <span style={{ color: 'var(--sub)', fontSize: 11 }}>({dup.visitCount}回)</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <button
              onClick={executeBulkMerge} disabled={bulkMerging}
              style={{ width: '100%', background: bulkMerging ? 'var(--box)' : '#f59e0b', color: bulkMerging ? 'var(--sub)' : '#fff', border: 'none', borderRadius: 8, padding: '11px', fontWeight: 700, fontSize: 14, cursor: bulkMerging ? 'not-allowed' : 'pointer' }}
            >
              {bulkMerging ? 'マージ中...' : `${mergePreview.reduce((s, g) => s + g.length - 1, 0)}件を削除してマージ実行`}
            </button>
          </div>
        </div>
      )}
      {/* 近接マージ ウィザード */}
      {proxGroups && (() => {
        const group = proxGroups[proxIdx];
        return (
          <div style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.4)' }}>
            <div style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', background: 'var(--panel)', borderRadius: 14, padding: 20, width: 340, boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <h3 style={{ color: 'var(--fg)', fontSize: 15, fontWeight: 700 }}>📍 近接マージ</h3>
                <span style={{ color: 'var(--sub)', fontSize: 12 }}>{proxIdx + 1} / {proxGroups.length}グループ</span>
              </div>
              <p style={{ color: 'var(--sub)', fontSize: 12, marginBottom: 12 }}>100m以内に複数のスポットがあります</p>

              <p style={{ color: 'var(--sub)', fontSize: 11, marginBottom: 8 }}>★をタップで主スポットを変更 · チェックでマージ対象を選択</p>
              {/* グループ内スポット一覧 */}
              <div style={{ marginBottom: 14 }}>
                {group.map(lm => {
                  const isKeep    = lm.id === proxKeepId;
                  const isChecked = !isKeep && proxSelected.has(lm.id!);
                  return (
                    <div key={lm.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', background: isKeep ? 'var(--ok-bg)' : isChecked ? 'var(--danger-bg)' : 'var(--box)', borderRadius: 8, marginBottom: 6, border: isKeep ? '1.5px solid #86efac' : isChecked ? '1.5px solid #fca5a5' : '1.5px solid var(--edge)' }}>
                      {/* 主スポット選択ボタン */}
                      <button
                        onClick={() => {
                          if (isKeep) return;
                          // 今のkeepをselectedに追加、このlmをkeepに
                          setProxSelected(prev => { const s = new Set(prev); s.add(proxKeepId!); s.delete(lm.id!); return s; });
                          setProxKeepId(lm.id!);
                        }}
                        title="主スポットにする"
                        style={{ background: 'none', border: 'none', cursor: isKeep ? 'default' : 'pointer', fontSize: 16, padding: '0 2px', flexShrink: 0, opacity: isKeep ? 1 : 0.3 }}
                      >★</button>
                      {lm.photos[0] && <img src={thumbOf(lm.photos[0])} loading="lazy" style={{ width: 36, height: 36, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }} />}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ color: 'var(--fg)', fontSize: 13, fontWeight: isKeep ? 700 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lm.name}</p>
                        <p style={{ color: 'var(--sub)', fontSize: 11 }}>{lm.visitCount}回{!isKeep && ` · ${Math.round(haversineKm(group[0], lm) * 1000)}m`}</p>
                      </div>
                      {isKeep ? (
                        <span style={{ color: 'var(--ok)', fontSize: 11, fontWeight: 700, flexShrink: 0 }}>主</span>
                      ) : (
                        <input
                          type="checkbox" checked={isChecked}
                          onChange={() => setProxSelected(prev => { const s = new Set(prev); isChecked ? s.delete(lm.id!) : s.add(lm.id!); return s; })}
                          onClick={e => e.stopPropagation()}
                          style={{ flexShrink: 0, width: 16, height: 16, cursor: 'pointer' }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <p style={{ color: 'var(--sub)', fontSize: 12, marginBottom: 12, textAlign: 'center' }}>
                マージ後: <strong>{group.find(x => x.id === proxKeepId)?.name}</strong> — 来訪 {[...group.filter(x => x.id === proxKeepId || proxSelected.has(x.id!))].reduce((s, x) => s + x.visitCount, 0)}回
              </p>
              {proxDone > 0 && <p style={{ color: '#22c55e', fontSize: 11, textAlign: 'center', marginBottom: 8 }}>{proxDone}グループ処理済み</p>}

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={handleProxMerge} disabled={proxMerging}
                  style={{ flex: 2, background: proxMerging ? 'var(--box)' : '#22c55e', color: proxMerging ? 'var(--sub)' : '#fff', border: 'none', borderRadius: 8, padding: '10px', fontWeight: 700, fontSize: 13, cursor: proxMerging ? 'not-allowed' : 'pointer' }}
                >
                  {proxMerging ? 'マージ中...' : 'マージ'}
                </button>
                <button
                  onClick={handleProxSkip} disabled={proxMerging}
                  style={{ flex: 1, background: 'var(--box)', color: 'var(--sub)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '10px', cursor: 'pointer', fontSize: 13 }}
                >
                  スキップ
                </button>
              </div>
              <button onClick={() => setProxGroups(null)} disabled={proxMerging} style={{ width: '100%', marginTop: 8, background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>
                終了
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  search: { width: '100%', background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '8px 12px', fontSize: 14, outline: 'none', marginBottom: 8 },
  card: { padding: '14px 16px', cursor: 'pointer', borderBottom: '1px solid var(--edge)', transition: 'background 0.12s' },
  iconBtn: { background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, padding: '1px 3px', opacity: 0.6 },
  linkBtn: { background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13, fontWeight: 500 },
  editInput: { width: '100%', background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '10px 12px', fontSize: 14, outline: 'none', display: 'block' },
  inlineInput: { flex: 1, background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--accent)', borderRadius: 6, padding: '2px 8px', fontSize: 14, outline: 'none', marginRight: 4 },
  cancelBtn: { flex: 1, background: 'var(--box)', color: 'var(--sub)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '9px', cursor: 'pointer', fontSize: 14 },
};
