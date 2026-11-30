import { useEffect, useMemo, useState } from 'react';
import type { Route, Car, TagDef, Landmark, SegmentDef, SegmentGateDef, SegmentBest } from '../firebase/data';
import { getUserSegments, createSegment, updateSegment, deleteSegment, getUserLandmarks } from '../firebase/data';
import { findSegmentAttempts, attemptPath, formatLap, gateDistanceM, type SegmentAttempt } from '../utils/segmentTimes';
import { carForRoute } from '../utils/carMetrics';

// 区間タイム: スタート/ゴール地点（円）を決めると、全ルートからその区間を走った記録を探してタイム順に並べる。
// 区間の定義だけ Firestore に保存し、タイムは手元のルート点列から毎回計算する（過去の記録も即反映）。

export interface SegmentOverlay {
  start: SegmentGateDef | null;
  end: SegmentGateDef | null;
  highlight: { lat: number; lng: number }[] | null;
  fitKey: string; // 変わったら地図をこの表示に合わせる
}

interface Props {
  userId: string;
  active: boolean;
  routes: Route[];
  cars: Car[];
  tags: TagDef[];
  startMapPick: (hint: string, cb: (lat: number, lng: number, placeId?: string) => void) => void;
  stopMapPick: () => void;
  onOverlay: (o: SegmentOverlay | null) => void;
  onShowRoute: (route: Route) => void; // 地図にそのルートを表示
  onOpenRoute: (route: Route) => void; // ルートタブで開く
  getPlacesService: () => google.maps.places.PlacesService | null;
}

type Row = SegmentAttempt & { route: Route; carId?: string; carName?: string; key: string };
type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'edit'; id: string | null };
type Draft = { name: string; start: SegmentGateDef | null; end: SegmentGateDef | null; stopAtEnd: boolean };

const RADII = [50, 100, 150, 200, 300, 500];
const RULES_HELP =
  '区間を保存するには Firestore のルールに「segments」の許可が必要です。\n'
  + 'Firebase コンソール → Firestore Database → ルール に、リポジトリの firestore.rules にある\n'
  + '「match /segments/{segmentId} { … }」の4行を追記して「公開」してください。';

function isPermissionDenied(e: unknown): boolean {
  return typeof e === 'object' && e != null && (e as { code?: string }).code === 'permission-denied';
}

function computeRows(start: SegmentGateDef, end: SegmentGateDef, stopAtEnd: boolean, routes: Route[], cars: Car[], tags: TagDef[]): Row[] {
  const rows: Row[] = [];
  for (const route of routes) {
    if (!route.points || route.points.length < 2) continue;
    const attempts = findSegmentAttempts(route.points, start, end, { stopAtEnd });
    if (attempts.length === 0) continue;
    const car = carForRoute(route, cars, tags);
    attempts.forEach((a, i) => rows.push({
      ...a, route, carId: car?.car.id, carName: car && !car.assumed ? car.car.nickname : undefined,
      key: `${route.id}:${i}`,
    }));
  }
  return rows.sort((a, b) => a.durationMs - b.durationMs);
}

function gateOf(seg: SegmentDef, reverse: boolean) {
  return reverse ? { start: seg.end, end: seg.start } : { start: seg.start, end: seg.end };
}

function formatWhen(ms: number) {
  const d = new Date(ms);
  const wd = '日月火水木金土'[d.getDay()];
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${wd}) ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}発`;
}

function defaultRadius(lm?: Landmark): number {
  return lm?.category === 'SA/PA' ? 200 : 100;
}

export default function SegmentsPanel({ userId, active, routes, cars, tags, startMapPick, stopMapPick, onOverlay, onShowRoute, onOpenRoute, getPlacesService }: Props) {
  const [segments, setSegments] = useState<SegmentDef[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [rulesMissing, setRulesMissing] = useState(false);
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [draft, setDraft] = useState<Draft>({ name: '', start: null, end: null, stopAtEnd: false });
  const [picking, setPicking] = useState<'start' | 'end' | null>(null);
  const [saving, setSaving] = useState(false);
  const [reverse, setReverse] = useState(false);
  const [carFilter, setCarFilter] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fitNonce, setFitNonce] = useState(0);

  // 初めて開いた時に読み込む
  useEffect(() => {
    if (!active || loaded) return;
    setLoaded(true);
    getUserSegments(userId).then(setSegments).catch(e => { if (isPermissionDenied(e)) setRulesMissing(true); });
    getUserLandmarks(userId).then(setLandmarks).catch(() => {});
  }, [active, loaded, userId]);

  // 他のタブへ移ったら地図クリック待ちをやめる
  useEffect(() => {
    if (!active && picking) { setPicking(null); stopMapPick(); }
  }, [active, picking, stopMapPick]);

  const loadingCount = useMemo(
    () => routes.filter(r => (!r.points || r.points.length === 0) && (r.pointCount ?? 0) > 0).length,
    [routes]
  );

  const current = view.kind === 'detail' ? segments.find(s => s.id === view.id) ?? null : null;

  const rows = useMemo(() => {
    if (!active || !current) return [];
    const g = gateOf(current, reverse);
    return computeRows(g.start, g.end, !!current.stopAtEnd, routes, cars, tags);
  }, [active, current, reverse, routes, cars, tags]);
  const visibleRows = carFilter ? rows.filter(r => r.carId === carFilter) : rows;
  const best = visibleRows[0];

  // 一覧の各区間のベスト・回数（順方向）
  const summaries = useMemo(() => {
    if (!active || view.kind !== 'list') return {};
    const out: Record<string, { best?: number; count: number }> = {};
    for (const s of segments) {
      const r = computeRows(s.start, s.end, !!s.stopAtEnd, routes, cars, tags);
      out[s.id] = { best: r[0]?.durationMs, count: r.length };
    }
    return out;
  }, [active, view.kind, segments, routes, cars, tags]);

  // ベスト（順方向・逆方向）を区間に保存しておく。スマホは記録の保存時にこの値と比べて自己ベストを判定する。
  // 全ルートの点が揃ってから計算し、変わった時だけ書く
  useEffect(() => {
    if (!active || loadingCount > 0 || rulesMissing || segments.length === 0) return;
    const t = setTimeout(() => {
      const toBest = (r: Row | undefined): SegmentBest | undefined =>
        r ? { ms: Math.round(r.durationMs), at: Math.round(r.startTime), ...(r.route.id ? { routeId: r.route.id } : {}) } : undefined;
      const differs = (a?: SegmentBest, b?: SegmentBest) =>
        !!b && (!a || Math.abs(a.ms - b.ms) >= 500 || a.routeId !== b.routeId);
      for (const seg of segments) {
        const best = toBest(computeRows(seg.start, seg.end, !!seg.stopAtEnd, routes, cars, tags)[0]);
        const bestRev = toBest(computeRows(seg.end, seg.start, !!seg.stopAtEnd, routes, cars, tags)[0]);
        const patch: Partial<Pick<SegmentDef, 'best' | 'bestRev'>> = {};
        if (differs(seg.best, best)) patch.best = best;
        if (differs(seg.bestRev, bestRev)) patch.bestRev = bestRev;
        if (Object.keys(patch).length === 0) continue;
        updateSegment(seg.id, patch)
          .then(() => setSegments(prev => prev.map(x => x.id === seg.id ? { ...x, ...patch } : x)))
          .catch(() => {});
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [active, loadingCount, rulesMissing, segments, routes, cars, tags]);

  // 編集中のプレビュー（保存前に何回該当するか）
  const preview = useMemo(() => {
    if (view.kind !== 'edit' || !draft.start || !draft.end) return null;
    return computeRows(draft.start, draft.end, draft.stopAtEnd, routes, cars, tags);
  }, [view.kind, draft.start, draft.end, draft.stopAtEnd, routes, cars, tags]);

  // 地図の表示（円とハイライト）
  const selectedRow = visibleRows.find(r => r.key === selectedKey) ?? null;
  useEffect(() => {
    if (!active) return;
    if (view.kind === 'edit') {
      onOverlay({ start: draft.start, end: draft.end, highlight: null, fitKey: `f${fitNonce}` });
    } else if (current) {
      const g = gateOf(current, reverse);
      onOverlay({
        start: g.start, end: g.end,
        highlight: selectedRow ? attemptPath(selectedRow.route.points, selectedRow) : null,
        fitKey: `f${fitNonce}`,
      });
    } else {
      onOverlay(null);
    }
  }, [active, view.kind, draft.start, draft.end, current, reverse, selectedRow, fitNonce, onOverlay]);

  const selectRow = (row: Row | undefined) => {
    setSelectedKey(row?.key ?? null);
    if (row) onShowRoute(row.route);
    setFitNonce(n => n + 1);
  };

  const openDetail = (seg: SegmentDef) => {
    setView({ kind: 'detail', id: seg.id });
    setReverse(false);
    setCarFilter('');
    selectRow(computeRows(seg.start, seg.end, !!seg.stopAtEnd, routes, cars, tags)[0]);
  };

  const toggleReverse = () => {
    if (!current) return;
    const next = !reverse;
    setReverse(next);
    const g = gateOf(current, next);
    const r = computeRows(g.start, g.end, !!current.stopAtEnd, routes, cars, tags);
    selectRow(carFilter ? r.find(x => x.carId === carFilter) : r[0]);
  };

  const openEditor = (seg: SegmentDef | null) => {
    setDraft(seg
      ? { name: seg.name, start: seg.start, end: seg.end, stopAtEnd: !!seg.stopAtEnd }
      : { name: '', start: null, end: null, stopAtEnd: false });
    setView({ kind: 'edit', id: seg?.id ?? null });
    setFitNonce(n => n + 1);
  };

  const cancelPick = () => { setPicking(null); stopMapPick(); };

  const closeEditor = () => {
    cancelPick();
    setView(view.kind === 'edit' && view.id ? { kind: 'detail', id: view.id } : { kind: 'list' });
  };

  const setGate = (which: 'start' | 'end', gate: SegmentGateDef, fit: boolean) => {
    setDraft(d => ({ ...d, [which]: gate }));
    if (fit) setFitNonce(n => n + 1);
  };

  const pickOnMap = (which: 'start' | 'end') => {
    setPicking(which);
    startMapPick(which === 'start' ? '🟢 スタート地点を地図でクリック（施設アイコンでもOK）' : '🏁 ゴール地点を地図でクリック（施設アイコンでもOK）', (lat, lng, placeId) => {
      setPicking(null);
      stopMapPick();
      const radiusM = draft[which]?.radiusM ?? 100;
      // 名前: 近くの登録スポット → クリックした施設名 → 座標
      const near = landmarks
        .map(lm => ({ lm, d: gateDistanceM({ lat, lng }, lm) }))
        .filter(x => x.d <= 150)
        .sort((a, b) => a.d - b.d)[0];
      const fallback = `地点 ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
      setGate(which, { lat, lng, radiusM, label: near?.lm.name ?? fallback }, false);
      const svc = !near && placeId ? getPlacesService() : null;
      svc?.getDetails({ placeId: placeId!, fields: ['name'] }, (place, status) => {
        if (status === google.maps.places.PlacesServiceStatus.OK && place?.name) {
          setDraft(d => d[which]?.lat === lat && d[which]?.lng === lng ? { ...d, [which]: { ...d[which]!, label: place.name } } : d);
        }
      });
    });
  };

  const chooseSpot = (which: 'start' | 'end', name: string) => {
    const lm = landmarks.find(l => l.name === name);
    if (!lm) return;
    setGate(which, { lat: lm.lat, lng: lm.lng, radiusM: defaultRadius(lm), label: lm.name }, true);
    // SA/PA は本線のすぐ横にあるので、素通りを除く設定を既定でオン
    if (which === 'end' && lm.category === 'SA/PA') setDraft(d => ({ ...d, stopAtEnd: true }));
  };

  const overlapping = draft.start && draft.end
    ? gateDistanceM(draft.start, draft.end) <= draft.start.radiusM + draft.end.radiusM
    : false;

  const handleSave = async () => {
    if (!draft.start || !draft.end || overlapping || saving) return;
    const name = draft.name.trim() || `${draft.start.label ?? 'スタート'} → ${draft.end.label ?? 'ゴール'}`;
    setSaving(true);
    try {
      if (view.kind === 'edit' && view.id) {
        await updateSegment(view.id, { name, start: draft.start, end: draft.end, stopAtEnd: draft.stopAtEnd });
        const updated = { ...segments.find(s => s.id === view.id)!, name, start: draft.start, end: draft.end, stopAtEnd: draft.stopAtEnd };
        setSegments(prev => prev.map(s => s.id === view.id ? updated : s));
        cancelPick();
        openDetail(updated);
      } else {
        const seg = await createSegment({ userId, name, start: draft.start, end: draft.end, stopAtEnd: draft.stopAtEnd, createdAt: Date.now() });
        setSegments(prev => [...prev, seg]);
        setRulesMissing(false);
        cancelPick();
        openDetail(seg);
      }
    } catch (e) {
      if (isPermissionDenied(e)) { setRulesMissing(true); alert(RULES_HELP); }
      else alert(`保存できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (seg: SegmentDef) => {
    if (!confirm(`区間「${seg.name}」を削除しますか？\n（ルートの記録は消えません）`)) return;
    try {
      await deleteSegment(seg.id);
      setSegments(prev => prev.filter(s => s.id !== seg.id));
      setView({ kind: 'list' });
    } catch (e) {
      alert(`削除できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const spotOptions = (
    <datalist id="segment-spot-list">
      {landmarks.map(lm => <option key={lm.id} value={lm.name} />)}
    </datalist>
  );

  const gateEditor = (which: 'start' | 'end') => {
    const g = draft[which];
    const title = which === 'start' ? '🟢 スタート' : '🏁 ゴール';
    return (
      <div style={s.gateBox}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#1f2937' }}>{title}</span>
          <span style={{ flex: 1, fontSize: 12, color: g ? '#2563eb' : '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {g ? g.label ?? '地図で指定した地点' : '未設定'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            list="segment-spot-list"
            placeholder="⭐ スポット名で選ぶ"
            onChange={e => chooseSpot(which, e.target.value)}
            style={{ ...s.input, flex: 1, minWidth: 0 }}
          />
          <button
            onClick={() => picking === which ? cancelPick() : pickOnMap(which)}
            style={{ ...s.smallBtn, ...(picking === which ? s.smallBtnActive : {}) }}
          >
            {picking === which ? 'クリック待ち…' : '🗺 地図で指定'}
          </button>
        </div>
        {g && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12, color: '#6b7280' }}>
            判定の半径
            <select
              value={g.radiusM}
              onChange={e => setGate(which, { ...g, radiusM: Number(e.target.value) }, false)}
              style={{ ...s.input, padding: '3px 6px' }}
            >
              {RADII.map(r => <option key={r} value={r}>{r}m</option>)}
            </select>
            <span style={{ fontSize: 11, color: '#9ca3af' }}>{which === 'start' ? 'この円を出た時刻から' : 'この円に入った時刻まで'}</span>
          </div>
        )}
      </div>
    );
  };

  // ── 表示 ──
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {spotOptions}

      {rulesMissing && (
        <div style={s.notice}>
          ⚠️ {RULES_HELP.split('\n').map((l, i) => <div key={i}>{l}</div>)}
        </div>
      )}
      {loadingCount > 0 && (
        <div style={{ padding: '6px 16px', fontSize: 12, color: '#d97706', borderBottom: '1px solid #f3f4f6' }}>
          ⏳ {loadingCount}件のルートの点データを読み込み中（読み込み後に記録が増えることがあります）
        </div>
      )}

      {view.kind === 'list' && (
        <>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid #e8eaed' }}>
            <button style={s.primaryBtn} onClick={() => openEditor(null)}>＋ 新しい区間</button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {segments.length === 0 ? (
              <div style={{ padding: '28px 20px', color: '#6b7280', fontSize: 13, lineHeight: 1.8 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#1f2937', marginBottom: 6 }}>⏱ 区間タイム</div>
                「家 → 大黒PA」のようにスタートとゴールを決めると、これまでの全ルートからその区間を走った記録を探して、タイム順に並べます。<br />
                スタートの円を出てからゴールの円に入るまでの時間で、通った道は問いません。
              </div>
            ) : segments.map(seg => {
              const sum = summaries[seg.id];
              return (
                <div key={seg.id} style={s.card} onClick={() => openDetail(seg)}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#1f2937', marginBottom: 3 }}>{seg.name}</div>
                  <div style={{ fontSize: 12, color: '#6b7280', display: 'flex', gap: 12 }}>
                    <span>🏆 {sum?.best != null ? formatLap(sum.best) : '—'}</span>
                    <span>{sum ? `${sum.count}回` : ''}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {view.kind === 'edit' && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
            <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: '#1f2937' }}>{view.id ? '区間を編集' : '新しい区間'}</span>
            <button style={s.linkBtn} onClick={closeEditor}>キャンセル</button>
          </div>
          {gateEditor('start')}
          {gateEditor('end')}
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: '#374151', marginBottom: 10, cursor: 'pointer', lineHeight: 1.5 }}>
            <input type="checkbox" checked={draft.stopAtEnd} onChange={e => setDraft(d => ({ ...d, stopAtEnd: e.target.checked }))} style={{ marginTop: 2 }} />
            <span>
              ゴールで停車した記録だけ数える
              <span style={{ display: 'block', color: '#9ca3af', fontSize: 11 }}>SA/PA の横を本線で素通りしただけの記録を除きます（ゴールの円に1分以上いた or そこで記録が終わった時だけ到着）</span>
            </span>
          </label>
          <input
            placeholder={draft.start && draft.end ? `${draft.start.label ?? 'スタート'} → ${draft.end.label ?? 'ゴール'}` : '区間の名前（空欄なら自動）'}
            value={draft.name}
            onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
            style={{ ...s.input, width: '100%', boxSizing: 'border-box', marginBottom: 10 }}
          />
          {overlapping && <p style={{ color: '#dc2626', fontSize: 12, margin: '0 0 8px' }}>スタートとゴールの円が重なっています。離すか半径を小さくしてください。</p>}
          {preview && !overlapping && (
            <p style={{ color: '#16a34a', fontSize: 12, margin: '0 0 8px' }}>
              {preview.length > 0 ? `これまでに ${preview.length} 回 走っています（ベスト ${formatLap(preview[0].durationMs)}）` : 'この区間を走った記録はまだありません'}
            </p>
          )}
          <button
            style={{ ...s.primaryBtn, opacity: !draft.start || !draft.end || overlapping || saving ? 0.5 : 1 }}
            disabled={!draft.start || !draft.end || overlapping || saving}
            onClick={handleSave}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      )}

      {view.kind === 'detail' && current && (
        <>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid #e8eaed' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button style={s.linkBtn} onClick={() => { setView({ kind: 'list' }); setSelectedKey(null); }}>← 一覧</button>
              <span style={{ flex: 1 }} />
              <button style={s.linkBtn} onClick={() => openEditor(current)}>✏️ 編集</button>
              <button style={{ ...s.linkBtn, color: '#dc2626' }} onClick={() => handleDelete(current)}>🗑</button>
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#1f2937', margin: '6px 0 2px' }}>
              {reverse ? `${current.end.label ?? 'ゴール'} → ${current.start.label ?? 'スタート'}（逆方向）` : current.name}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
              <button style={{ ...s.smallBtn, ...(reverse ? s.smallBtnActive : {}) }} onClick={toggleReverse}>⇄ 逆方向</button>
              {cars.length > 1 && (
                <select value={carFilter} onChange={e => { setCarFilter(e.target.value); setSelectedKey(null); }} style={{ ...s.input, padding: '5px 8px' }}>
                  <option value="">すべての車</option>
                  {cars.map(c => <option key={c.id} value={c.id}>{c.nickname}</option>)}
                </select>
              )}
            </div>
          </div>

          {best && (
            <div style={s.bestBox}>
              <div style={{ fontSize: 11, color: '#92400e', fontWeight: 600 }}>🏆 ベスト</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <span style={{ fontSize: 26, fontWeight: 800, color: '#1f2937', fontVariantNumeric: 'tabular-nums' }}>{formatLap(best.durationMs)}</span>
                <span style={{ fontSize: 12, color: '#6b7280' }}>{best.avgKmh.toFixed(0)}km/h ・ {best.distanceKm.toFixed(1)}km</span>
              </div>
              <div style={{ fontSize: 12, color: '#6b7280' }}>
                {formatWhen(best.startTime)}{best.carName ? ` ・ ${best.carName}` : ''} ・ 全{visibleRows.length}回
                {visibleRows.length >= 2 && ` ・ 平均 ${formatLap(visibleRows.reduce((t, r) => t + r.durationMs, 0) / visibleRows.length)}`}
              </div>
            </div>
          )}

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {visibleRows.length === 0 ? (
              <p style={{ color: '#9ca3af', fontSize: 13, textAlign: 'center', padding: '24px 16px', lineHeight: 1.7 }}>
                この区間を走った記録が見つかりません。<br />円が道から外れている場合は「✏️ 編集」で半径を大きくしてみてください。
              </p>
            ) : visibleRows.map((r, i) => {
              const sel = r.key === selectedKey;
              return (
                <div key={r.key} style={{ ...s.row, ...(sel ? s.rowSelected : {}) }} onClick={() => selectRow(r)}>
                  <span style={{ width: 28, fontSize: i < 3 ? 16 : 12, color: '#9ca3af', textAlign: 'center', flexShrink: 0 }}>
                    {i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 700, color: '#1f2937', fontVariantNumeric: 'tabular-nums' }}>{formatLap(r.durationMs)}</span>
                      {i > 0 && best && <span style={{ fontSize: 11, color: '#dc2626' }}>+{formatLap(r.durationMs - best.durationMs)}</span>}
                      <span style={{ fontSize: 11, color: '#6b7280' }}>{r.avgKmh.toFixed(0)}km/h ・ {r.distanceKm.toFixed(1)}km</span>
                    </div>
                    <div style={{ fontSize: 11, color: '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {formatWhen(r.startTime)}{r.carName ? ` ・ ${r.carName}` : ''} ・ {r.route.name || '（無名）'}
                    </div>
                  </div>
                  {sel && (
                    <button
                      style={s.smallBtn}
                      title="このルート全体をルートタブで開く"
                      onClick={e => { e.stopPropagation(); onOpenRoute(r.route); }}
                    >開く</button>
                  )}
                </div>
              );
            })}
          </div>
          <p style={{ color: '#9ca3af', fontSize: 11, padding: '8px 16px', margin: 0, borderTop: '1px solid #f3f4f6', lineHeight: 1.6 }}>
            スタートの円を出てからゴールの円に入るまでの時間（途中の停車も含む）。通った道は問いません。
            {current.stopAtEnd && ' ゴールで停車した記録だけを数えています。'}
          </p>
        </>
      )}
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  primaryBtn: { width: '100%', padding: '9px 12px', fontSize: 13, fontWeight: 600, background: '#2563eb', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' },
  smallBtn: { padding: '5px 10px', fontSize: 12, background: '#f3f4f6', color: '#374151', border: '1.5px solid #e8eaed', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap' },
  smallBtnActive: { background: '#eff6ff', color: '#2563eb', borderColor: '#2563eb' },
  linkBtn: { background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: 13, padding: '2px 4px' },
  input: { padding: '6px 9px', fontSize: 13, border: '1.5px solid #e8eaed', borderRadius: 6, outline: 'none', color: '#1f2937', background: '#fff' },
  gateBox: { border: '1.5px solid #e8eaed', borderRadius: 10, padding: '10px 12px', marginBottom: 10 },
  card: { padding: '12px 16px', borderBottom: '1px solid #f3f4f6', cursor: 'pointer' },
  bestBox: { margin: '10px 16px', padding: '10px 14px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10 },
  row: { display: 'flex', alignItems: 'center', gap: 8, padding: '9px 16px 9px 10px', borderBottom: '1px solid #f3f4f6', cursor: 'pointer' },
  rowSelected: { background: '#fff7ed', boxShadow: 'inset 3px 0 0 #f97316' },
  notice: { margin: '10px 16px 0', padding: '10px 12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#991b1b', fontSize: 12, lineHeight: 1.6 },
};
