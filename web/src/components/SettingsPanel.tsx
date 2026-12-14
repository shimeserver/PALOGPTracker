import { useRef, useState } from 'react';
import type { TileKey, ColorMode } from './RouteMapView';
import { deleteAllUserRoutes, deleteAllUserLandmarks, getUserLandmarks, getVisits, deleteVisit, updateLandmark, persistLandmarkPhoto, PHOTO_PERSIST_HELP, migrateRoutesToChunks, deleteRoute } from '../firebase/data';
import { resetDensityCache } from './DensityOverlay';
import { importRouteHistoryCsv, extractSpotsFromTimeline, saveDetectedSpots, parseGoogleTimelineJson, importTimelineRoutes } from '../utils/csvImport';
import { exportRoutesGpx, exportRoutesCsv, downloadBlob, exportFilename } from '../utils/exportRoutes';
import type { Route } from '../firebase/data';

export interface MapSettings {
  tileKey: TileKey;
  colorMode: ColorMode;
  lineWidth: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  settings: MapSettings;
  onSettings: (s: MapSettings) => void;
  userId: string;
  routeCount: number;
  landmarkCount: number;
  onDeleteAllRoutes: () => void;
  onDeleteAllLandmarks: () => void;
  onImportDone: () => void;
  getPlacesService: () => google.maps.places.PlacesService | null;
  routes: Route[];
}

const TILE_OPTIONS: { key: TileKey; label: string; desc: string; preview: string }[] = [
  { key: 'roadmap', label: '通常地図',   desc: 'Google Maps 標準・日本語対応', preview: '🗺️' },
  { key: 'hybrid',  label: '衛星+ラベル', desc: '衛星写真＋日本語地名表示',    preview: '🛰️' },
  { key: 'terrain', label: '地形図',     desc: '標高・地形がわかる地図',       preview: '⛰️' },
];

export default function SettingsPanel({ open, onClose, settings, onSettings, userId, routeCount, landmarkCount, onDeleteAllRoutes, onDeleteAllLandmarks, onImportDone, getPlacesService, routes }: Props) {
  const [dedupProgress, setDedupProgress] = useState('');
  const [deduping, setDeduping]           = useState(false);
  const [importing, setImporting]         = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [restoring, setRestoring]         = useState(false);
  const [restoreProgress, setRestoreProgress] = useState('');
  const [migrating, setMigrating]         = useState(false);
  const [migrateProgress, setMigrateProgress] = useState('');
  const [exporting, setExporting]         = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const csvInputRef  = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const set = (patch: Partial<MapSettings>) => onSettings({ ...settings, ...patch });

  // 二重保存されたルートの検出・削除。
  // 「開始時刻が2分以内 かつ 距離がほぼ同じ」ペアを重複とみなし、点数の少ない方を消す
  // （電波不安定時の保存リトライで同一記録が2件できるケースの掃除用）
  const handleDedupeRoutes = async () => {
    const sorted = [...routes].sort((a, b) => a.startTime - b.startTime);
    const dupes: { keep: Route; drop: Route }[] = [];
    const dropped = new Set<string>();
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      if (dropped.has(a.id!)) continue;
      for (let j = i + 1; j < sorted.length && sorted[j].startTime - a.startTime < 120_000; j++) {
        const b = sorted[j];
        if (dropped.has(b.id!)) continue;
        const distOk = Math.min(a.totalDistance, b.totalDistance) / Math.max(a.totalDistance, b.totalDistance, 0.001) > 0.9;
        if (!distOk) continue;
        const aPts = a.pointCount ?? a.points.length;
        const bPts = b.pointCount ?? b.points.length;
        const [keep, drop] = aPts >= bPts ? [a, b] : [b, a];
        dupes.push({ keep, drop });
        dropped.add(drop.id!);
      }
    }
    if (dupes.length === 0) { alert('重複ルートは見つかりませんでした。'); return; }
    const list = dupes.map(d => `・「${d.drop.name || '（無名）'}」${new Date(d.drop.startTime).toLocaleString('ja-JP')}（${d.drop.pointCount ?? d.drop.points.length}pt を削除 / ${d.keep.pointCount ?? d.keep.points.length}pt を残す）`).join('\n');
    if (!confirm(`重複とみられるルートが ${dupes.length}件 見つかりました。\n点数の少ない方を削除します:\n\n${list}`)) return;
    for (const d of dupes) await deleteRoute(d.drop.id!);
    alert(`${dupes.length}件を削除しました。`);
    onImportDone(); // 一覧再読込
  };

  const handleExport = (format: 'gpx' | 'csv') => async () => {
    if (exporting) return;
    setExporting(true);
    setExportProgress('点データを読み込み中...');
    try {
      const onProgress = (done: number, total: number) => setExportProgress(`ルート ${done} / ${total} を処理中...`);
      const blob = format === 'gpx'
        ? await exportRoutesGpx(routes, onProgress)
        : await exportRoutesCsv(routes, onProgress);
      downloadBlob(blob, exportFilename(format));
    } catch (e) {
      alert(`エクスポート失敗: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
      setExportProgress('');
    }
  };

  const handleMigrateChunks = async () => {
    if (!confirm('全ルートのGPS点列を軽量形式（分割保存）に移行します。\nデータは変わらず、読み込みが速くなります。実行しますか？')) return;
    setMigrating(true); setMigrateProgress('');
    try {
      const n = await migrateRoutesToChunks(userId, (done, total) => setMigrateProgress(`${done} / ${total}`));
      alert(n > 0 ? `${n}件のルートを軽量形式に移行しました。` : 'すべてのルートは移行済みです。');
      if (n > 0) onImportDone(); // 一覧を再読込
    } catch (e) {
      alert(`移行に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setMigrating(false);
    }
  };

  const handleDeleteAllRoutes = async () => {
    if (!confirm(`全ルート（${routeCount}件）を削除しますか？\nこの操作は取り消せません。`)) return;
    await deleteAllUserRoutes(userId);
    onDeleteAllRoutes();
    onClose();
  };

  const handleDeleteAllLandmarks = async () => {
    if (!confirm(`全スポット（${landmarkCount}件）を削除しますか？\nこの操作は取り消せません。`)) return;
    await deleteAllUserLandmarks(userId);
    onDeleteAllLandmarks();
    onClose();
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    setImporting(true); setImportProgress('ファイルを読み込み中...');
    try {
      const text = await file.text();
      const { success, failed, clusters } = await importRouteHistoryCsv(
        text, userId,
        (cur, total, phase) => setImportProgress(`${cur} / ${total} 件 ${phase}`)
      );
      let spotMsg = '';
      if (clusters.length > 0) {
        const save = confirm(`インポート完了\n成功: ${success}件　失敗: ${failed}件\n\nスポット候補 ${clusters.length}件 が検出されました。保存しますか？`);
        if (save) {
          const saved = await saveDetectedSpots(clusters, userId, (cur, total) => setImportProgress(`スポット保存中... ${cur} / ${total}`));
          spotMsg = `\nスポット ${saved}件 を保存しました`;
        }
      } else {
        alert(`インポート完了\n成功: ${success}件　失敗: ${failed}件`);
      }
      if (spotMsg) alert(`完了！${spotMsg}`);
      onImportDone();
    } catch (err: any) { alert('エラー: ' + err.message); }
    finally { setImporting(false); setImportProgress(''); e.target.value = ''; }
  };

  const handleJsonImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    setImporting(true); setImportProgress('JSONを解析中...');
    try {
      const text = await file.text();
      // ルート（実タイムスタンプ・速度付きの移動履歴）のインポート
      const { routes: tlRoutes } = parseGoogleTimelineJson(text);
      if (tlRoutes.length > 0 && confirm(`移動ルートが ${tlRoutes.length}件 見つかりました。ルートとしてインポートしますか？\n（タイムスタンプ・速度付きなので統計・SA/PA踏破にも正しく反映されます）`)) {
        const r = await importTimelineRoutes(text, userId, (cur, total) => setImportProgress(`ルート保存中... ${cur} / ${total}`));
        alert(`ルートインポート完了: 成功 ${r.success}件${r.failed ? ` / 失敗 ${r.failed}件` : ''}`);
        onImportDone();
      }
      // スポット候補の抽出
      const { clusters, placeSpots } = extractSpotsFromTimeline(text);
      const allSpots = [...placeSpots, ...clusters];
      if (allSpots.length === 0) {
        if (tlRoutes.length === 0) alert('ルート・スポット候補が見つかりませんでした。');
      } else {
        const save = confirm(`スポット候補 ${placeSpots.length}件（Google判定）+ ${clusters.length}件（停車検知）見つかりました。保存しますか？`);
        if (save) {
          const saved = await saveDetectedSpots(allSpots, userId, (cur, total) => setImportProgress(`スポット保存中... ${cur} / ${total}`));
          alert(`完了！スポット ${saved}件 を保存しました`);
          onImportDone();
        }
      }
    } catch (err: any) { alert('エラー: ' + err.message); }
    finally { setImporting(false); setImportProgress(''); e.target.value = ''; }
  };

  const handleRestorePhotos = async () => {
    const service = getPlacesService();
    if (!service) { alert('地図が読み込まれていません。地図画面を開いてから再試行してください。'); return; }
    if (!confirm('期限切れ・未保存の写真を持つスポットの写真をPlaces APIで取得し直し、Firebase Storageに永続保存します。\nスポット1件ごとにPlaces APIの利用料金が発生します。続けますか？')) return;
    setRestoring(true);
    const landmarks = await getUserLandmarks(userId);
    // Firebase Storage永続URL以外 = 期限切れ or 未保存 = 復元対象
    // placeIdがないスポットはAPIで復元不可なのでスキップ
    const targets = landmarks.filter(lm =>
      lm.placeId && (
        lm.photos.length === 0 ||
        lm.photos.some(p => !p.url.includes('firebasestorage.googleapis.com'))
      )
    );
    const noPlaceId = landmarks.filter(lm => !lm.placeId && (lm.photos.length === 0 || lm.photos.some(p => !p.url.includes('firebasestorage.googleapis.com'))));
    if (targets.length === 0) {
      const msg = noPlaceId.length > 0
        ? `復元対象のスポットはありません。\n（${noPlaceId.length}件はplaceIDがないため復元不可）`
        : '復元対象のスポットはありません。';
      alert(msg); setRestoring(false); return;
    }
    // 旧APIで表示用URLを取り直す（Places API (New) が使えない環境用。Electronならここから永続保存できる）
    const legacyPhotoUrl = (placeId: string) => new Promise<string | null>(resolve => {
      service.getDetails({ placeId, fields: ['photos'] }, (result, status) => {
        resolve(status === google.maps.places.PlacesServiceStatus.OK && result?.photos?.[0]
          ? result.photos[0].getUrl({ maxWidth: 600 }) : null);
      });
    });
    let fixed = 0, failed = 0, noPhoto = 0;
    let newApiDenied = false, aborted = false;
    for (let i = 0; i < targets.length; i++) {
      const lm = targets[i];
      setRestoreProgress(`${i + 1} / ${targets.length} — ${lm.name}`);
      try {
        let r = newApiDenied ? null : await persistLandmarkPhoto(userId, lm.id!, { placeId: lm.placeId });
        if (r?.reason === 'places-new-denied') newApiDenied = true;
        if (r?.reason === 'no-photo') { noPhoto++; continue; }
        if (!r?.persisted) {
          const url = await legacyPhotoUrl(lm.placeId!);
          if (!url) { noPhoto++; continue; }
          r = await persistLandmarkPhoto(userId, lm.id!, { googleUrl: url });
        }
        if (r.persisted && r.photo) {
          // 永続保存できた時だけ書き換える。既存の保存済み写真（カメラで撮った写真など）は残す
          await updateLandmark(lm.id!, { photos: [r.photo, ...lm.photos.filter(p => p.storagePath)] });
          fixed++;
        } else {
          failed++;
          // 1件目から永続保存できない環境なら、残りも同じなので料金をかけずに止める
          if (fixed === 0 && newApiDenied) { aborted = true; break; }
        }
      } catch { failed++; }
    }
    setRestoring(false);
    setRestoreProgress('');
    const noPlaceIdCount = landmarks.filter(lm => !lm.placeId && (lm.photos.length === 0 || lm.photos.some(p => !p.url.includes('firebasestorage.googleapis.com')))).length;
    if (aborted) {
      alert(`写真を永続保存できないため中止しました（このブラウザからは Google の写真を保存できません）。\n${PHOTO_PERSIST_HELP}`);
      return;
    }
    alert(`完了！\n永続保存: ${fixed}件　失敗: ${failed}件${noPhoto > 0 ? `　写真なしの施設: ${noPhoto}件` : ''}`
      + (newApiDenied && failed > 0 ? `\n\n${PHOTO_PERSIST_HELP}` : '')
      + (noPlaceIdCount > 0 ? `\n\n※ ${noPlaceIdCount}件はplaceIDがなく復元不可（手動登録スポット）` : ''));
  };

  const handleDeduplicateAllVisits = async () => {
    if (!confirm('全スポットの訪問ログから重複（同日・同メモ）を一括削除します。\n続けますか？')) return;
    setDeduping(true);
    const landmarks = await getUserLandmarks(userId);
    let totalDeleted = 0;
    let affectedSpots = 0;
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      setDedupProgress(`${i + 1} / ${landmarks.length} — ${lm.name}`);
      const visits = await getVisits(lm.id!);
      const seen = new Set<string>();
      const toDelete: string[] = [];
      for (const v of visits) {
        const key = `${new Date(v.timestamp).toDateString()}__${v.notes ?? ''}`;
        if (seen.has(key)) toDelete.push(v.id!);
        else seen.add(key);
      }
      if (toDelete.length > 0) {
        for (const id of toDelete) await deleteVisit(lm.id!, id);
        const remaining = await getVisits(lm.id!);
        await updateLandmark(lm.id!, { visitCount: remaining.length });
        totalDeleted += toDelete.length;
        affectedSpots++;
      }
    }
    setDeduping(false);
    setDedupProgress('');
    alert(`完了！\n${affectedSpots}スポット / ${totalDeleted}件の重複ログを削除しました`);
  };

  return (
    <>
      <div style={s.overlay} onClick={onClose} />
      <div style={s.panel}>
        <div style={s.header}>
          <span style={s.title}>⚙️ 設定</span>
          <button style={s.closeBtn} onClick={onClose}>✕</button>
        </div>

        {/* 地図タイル */}
        <section style={s.section}>
          <p style={s.sectionTitle}>地図の種類</p>
          <div style={s.tileGrid}>
            {TILE_OPTIONS.map(opt => (
              <button
                key={opt.key}
                style={{ ...s.tileBtn, ...(settings.tileKey === opt.key ? s.tileBtnActive : {}) }}
                onClick={() => set({ tileKey: opt.key })}
              >
                <span style={{ fontSize: 22 }}>{opt.preview}</span>
                <span style={s.tileName}>{opt.label}</span>
                <span style={s.tileDesc}>{opt.desc}</span>
              </button>
            ))}
          </div>
        </section>

        {/* ルートライン */}
        <section style={s.section}>
          <p style={s.sectionTitle}>ルートラインの色</p>
          <div style={s.row}>
            {(['solid', 'speed'] as ColorMode[]).map(m => (
              <button
                key={m}
                style={{ ...s.toggleBtn, ...(settings.colorMode === m ? s.toggleBtnActive : {}) }}
                onClick={() => set({ colorMode: m })}
              >
                {m === 'solid' ? '単色（シアン）' : '速度カラー'}
              </button>
            ))}
          </div>
          {settings.colorMode === 'speed' && (
            <div style={s.legend}>
              {(['#2196f3','#4caf50','#ff9800','#ef4444'] as const).map((c, i) => (
                <span key={c} style={{ color: c }}>● {['低速 〜20km/h','中速 〜60km/h','高速 〜100km/h','超高速 100km/h〜'][i]}</span>
              ))}
            </div>
          )}
          <p style={s.sectionTitle}>ライン太さ</p>
          <div style={s.row}>
            {[3,5,7].map(w => (
              <button
                key={w}
                style={{ ...s.toggleBtn, ...(settings.lineWidth === w ? s.toggleBtnActive : {}) }}
                onClick={() => set({ lineWidth: w })}
              >
                {w === 3 ? '細' : w === 5 ? '中' : '太'}
              </button>
            ))}
          </div>
        </section>

        {/* インポート */}
        <section style={s.section}>
          <p style={s.sectionTitle}>インポート</p>
          <input ref={csvInputRef}  type="file" accept=".csv"  style={{ display: 'none' }} onChange={handleCsvImport} />
          <input ref={jsonInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleJsonImport} />
          <button
            style={{ ...s.importBtn, marginBottom: 8 }}
            onClick={() => csvInputRef.current?.click()} disabled={importing}
          >
            📂 CSVインポート
          </button>
          <button
            style={s.importBtn}
            onClick={() => jsonInputRef.current?.click()} disabled={importing}
          >
            🗺️ Google Timelineインポート（.json）
          </button>
          {importing && <p style={{ color: 'var(--accent)', fontSize: 12, marginTop: 8 }}>{importProgress}</p>}
        </section>

        {/* エクスポート */}
        <section style={s.section}>
          <p style={s.sectionTitle}>エクスポート（バックアップ）</p>
          <button
            style={{ ...s.importBtn, marginBottom: 8 }}
            onClick={handleExport('gpx')} disabled={exporting || routes.length === 0}
          >
            📤 GPX形式でエクスポート（{routes.length}件）
          </button>
          <button
            style={s.importBtn}
            onClick={handleExport('csv')} disabled={exporting || routes.length === 0}
          >
            📤 CSV形式でエクスポート（再インポート可能）
          </button>
          {exporting && <p style={{ color: 'var(--accent)', fontSize: 12, marginTop: 8 }}>{exportProgress}</p>}
        </section>

        {/* データ管理 */}
        <section style={s.section}>
          <p style={s.sectionTitle}>データ管理</p>
          <button
            style={{ ...s.deleteBtn, background: 'var(--tint)', color: 'var(--accent)', borderColor: 'var(--line)', marginBottom: 8, opacity: migrating ? 0.6 : 1 }}
            onClick={handleMigrateChunks}
            disabled={migrating}
          >
            {migrating ? `📦 最適化中... ${migrateProgress}` : '📦 ストレージ最適化（ルートを軽量形式に移行）'}
          </button>
          <p style={s.deleteNote}>GPS点列をルート本体から分離して保存。一覧の読み込みが速く・安くなります（1回でOK）</p>
          <button
            style={{ ...s.deleteBtn, background: 'var(--warn-bg)', color: 'var(--warn)', borderColor: 'var(--warn-bg)', marginBottom: 8 }}
            onClick={handleDedupeRoutes}
            disabled={routeCount === 0}
          >
            👯 重複ルートを検出・削除
          </button>
          <p style={s.deleteNote}>電波不安定時の保存リトライ等で二重になった記録（開始時刻2分以内・距離ほぼ同一）を検出して片方を削除します</p>
          <button style={s.deleteBtn} onClick={handleDeleteAllRoutes} disabled={routeCount === 0}>
            🗑 全ルートを削除（{routeCount}件）
          </button>
          <button style={{ ...s.deleteBtn, marginTop: 8 }} onClick={handleDeleteAllLandmarks} disabled={landmarkCount === 0}>
            🗑 全スポットを削除（{landmarkCount}件）
          </button>
          <p style={s.deleteNote}>削除後にCSVを再インポートすると速度・スポット検出が正しく処理されます</p>
        </section>

        {/* デバッグ */}
        <section style={s.section}>
          <p style={s.sectionTitle}>🛠 デバッグ</p>
          <button
            style={{ ...s.deleteBtn, background: 'var(--warn-bg)', color: 'var(--warn)', borderColor: 'var(--warn-bg)', opacity: deduping ? 0.6 : 1 }}
            onClick={handleDeduplicateAllVisits}
            disabled={deduping}
          >
            {deduping ? `🧹 処理中... ${dedupProgress}` : '🧹 全スポットの重複訪問ログを一括削除'}
          </button>
          <p style={s.deleteNote}>同日・同メモの重複ログを全スポット一括で削除し、来訪回数を補正します</p>
          <button
            style={{ ...s.deleteBtn, background: 'var(--tint)', color: 'var(--accent)', borderColor: 'var(--line)', marginTop: 8, opacity: restoring ? 0.6 : 1 }}
            onClick={handleRestorePhotos}
            disabled={restoring}
          >
            {restoring ? `🖼 復元中... ${restoreProgress}` : '🖼 期限切れ写真を自動復元（Places API）'}
          </button>
          <p style={s.deleteNote}>placeIdが保存されているスポットの写真をPlaces APIで取得し直してFirebase Storageに永続保存します</p>
          <button
            style={{ ...s.deleteBtn, background: 'var(--ok-bg)', color: 'var(--ok)', borderColor: 'var(--ok-bg)', marginTop: 8 }}
            onClick={() => {
              resetDensityCache();
              try { localStorage.removeItem('prefVisit_v1'); } catch { /* ignore */ }
              alert('全ルート表示と都道府県マップのキャッシュをリセットしました。\n次に開いた時に最新データで再構成されます。');
            }}
          >
            🔄 全ルートマージデータをリセット
          </button>
          <p style={s.deleteNote}>全ルート表示（密度マップ）と都道府県制覇の集計キャッシュを破棄し、次回表示時に最新のルートデータから作り直します。ルートを修復・削除した後に使ってください</p>
        </section>
      </div>
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  overlay:  { position:'fixed', inset:0, background:'rgba(0,0,0,0.25)', zIndex:2000 },
  panel:    { position:'fixed', top:0, right:0, width:400, height:'100vh', background:'var(--panel)', zIndex:2001, display:'flex', flexDirection:'column', boxShadow:'-4px 0 24px rgba(0,0,0,0.12)', overflowY:'auto', borderLeft:'1px solid var(--edge)' },
  header:   { display:'flex', justifyContent:'space-between', alignItems:'center', padding:'20px 24px', borderBottom:'1px solid var(--edge)' },
  title:    { color:'var(--fg)', fontSize:17, fontWeight:700 },
  closeBtn: { background:'none', border:'none', color:'var(--sub)', fontSize:18, cursor:'pointer' },
  section:  { padding:'20px 24px', borderBottom:'1px solid var(--edge)' },
  sectionTitle: { color:'var(--sub)', fontSize:11, textTransform:'uppercase' as const, letterSpacing:1, marginBottom:12, fontWeight:600 },
  tileGrid: { display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 },
  tileBtn:  { background:'var(--box)', border:'2px solid var(--edge)', borderRadius:10, padding:'12px 8px', cursor:'pointer', display:'flex', flexDirection:'column' as const, alignItems:'center', gap:4, color:'var(--sub)', transition:'all 0.12s' },
  tileBtnActive: { borderColor:'var(--accent)', background:'var(--tint)', color:'var(--fg)' },
  tileName: { fontSize:11, fontWeight:600 as const, textAlign:'center' as const, color:'var(--fg)' },
  tileDesc: { fontSize:10, color:'var(--sub)', textAlign:'center' as const },
  row:      { display:'flex', gap:8, marginBottom:12 },
  toggleBtn: { flex:1, background:'var(--box)', border:'2px solid var(--edge)', borderRadius:8, padding:'8px', color:'var(--sub)', cursor:'pointer', fontSize:13 },
  toggleBtnActive: { borderColor:'var(--accent)', background:'var(--tint)', color:'var(--accent)', fontWeight:700 as const },
  legend:   { display:'flex', flexDirection:'column' as const, gap:4, fontSize:12, marginBottom:12, padding:'8px 12px', background:'var(--box)', borderRadius:8 },
  importBtn: { width:'100%', background:'var(--box)', color:'var(--fg)', border:'1.5px solid var(--edge)', borderRadius:8, padding:'12px', cursor:'pointer', fontSize:14, textAlign:'left' as const },
  deleteBtn: { width:'100%', background:'var(--danger-bg)', color:'var(--danger)', border:'1px solid var(--danger-bg)', borderRadius:8, padding:'12px', cursor:'pointer', fontSize:14 },
  deleteNote: { color:'var(--sub)', fontSize:11, marginTop:8, lineHeight:1.6 },
};
