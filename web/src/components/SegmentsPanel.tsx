import { useEffect, useMemo, useState } from 'react';
import type { Route, Car, TagDef, Landmark, SegmentDef, SegmentGateDef, SegmentBest } from '../firebase/data';
import { getUserSegments, createSegment, updateSegment, deleteSegment, getUserLandmarks } from '../firebase/data';
import {
  findSegmentAttempts, attemptPath, formatLap, gateDistanceM, longestStopMs, isRunExcluded, runKey,
  attemptTimeline, positionOnTimeline, DEFAULT_STOP_FILTER_MIN, type SegmentAttempt, type TimelinePoint,
} from '../utils/segmentTimes';
import { carForRoute } from '../utils/carMetrics';

// 区間タイム: スタート/ゴール地点（円）を決めると、全ルートからその区間を走った記録を探してタイム順に並べる。
// 区間の定義だけ Firestore に保存し、タイムは手元のルート点列から毎回計算する（過去の記録も即反映）。

export interface GhostMarker { key: string; lat: number; lng: number; color: string; label: string; finished: boolean; best: boolean; }

export interface SegmentOverlay {
  start: SegmentGateDef | null;
  end: SegmentGateDef | null;
  highlight: { lat: number; lng: number }[] | null;
  fitKey: string; // 変わったら地図をこの表示に合わせる
  // ゴースト対決: 全記録の現在位置と、それぞれが通った道（薄く）
  ghosts?: GhostMarker[];
  ghostPaths?: { color: string; path: { lat: number; lng: number }[] }[];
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
  onClearRoute: () => void;            // 地図のルート表示を消す（ゴースト対決中）
  getPlacesService: () => google.maps.places.PlacesService | null;
}

type Row = SegmentAttempt & { route: Route; carId?: string; carName?: string; key: string; stopMs: number; excluded: boolean; manual?: 'in' | 'out' };
type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'edit'; id: string | null };
type Draft = { name: string; start: SegmentGateDef | null; end: SegmentGateDef | null; stopAtEnd: boolean };

const RADII = [50, 100, 150, 200, 300, 500];
const STOP_FILTER_OPTIONS = [0, 3, 5, 10];
const GHOST_COLORS = ['#ef4444', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16', '#06b6d4', '#e11d48', '#a855f7'];
const GHOST_MAX = 60;
const RACE_SPEEDS = [5, 10, 30, 60];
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
    attempts.forEach(a => rows.push({
      ...a, route, carId: car?.car.id, carName: car && !car.assumed ? car.car.nickname : undefined,
      key: runKey(route.id, a.startTime), stopMs: longestStopMs(route.points, a), excluded: false,
    }));
  }
  return rows.sort((a, b) => a.durationMs - b.durationMs);
}

// 途中停車・手動指定で、ランキングから外す記録に印をつける
function markExcluded(rows: Row[], seg: Pick<SegmentDef, 'stopFilterMin' | 'runOverrides'>): Row[] {
  return rows.map(r => ({
    ...r,
    manual: seg.runOverrides?.[r.key],
    excluded: isRunExcluded(r.stopMs, r.key, seg.stopFilterMin, seg.runOverrides),
  }));
}

// 区間の記録（順位対象だけ）
function rankedRows(seg: SegmentDef, reverse: boolean, routes: Route[], cars: Car[], tags: TagDef[]): Row[] {
  const g = gateOf(seg, reverse);
  return markExcluded(computeRows(g.start, g.end, !!seg.stopAtEnd, routes, cars, tags), seg).filter(r => !r.excluded);
}

function formatStop(ms: number) {
  return ms >= 3600000 ? `${Math.floor(ms / 3600000)}時間${Math.round((ms % 3600000) / 60000)}分` : `${Math.round(ms / 60000)}分`;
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

export default function SegmentsPanel({ userId, active, routes, cars, tags, startMapPick, stopMapPick, onOverlay, onShowRoute, onOpenRoute, onClearRoute, getPlacesService }: Props) {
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
  const [showExcluded, setShowExcluded] = useState(false);
  // ゴースト対決
  const [race, setRace] = useState<{ rows: Row[]; timelines: TimelinePoint[][]; maxMs: number } | null>(null);
  const [raceT, setRaceT] = useState(0);
  const [racePlaying, setRacePlaying] = useState(false);
  const [raceSpeed, setRaceSpeed] = useState(10);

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
    return markExcluded(computeRows(g.start, g.end, !!current.stopAtEnd, routes, cars, tags), current);
  }, [active, current, reverse, routes, cars, tags]);
  const carRows = carFilter ? rows.filter(r => r.carId === carFilter) : rows;
  const visibleRows = carRows.filter(r => !r.excluded);
  const excludedRows = carRows.filter(r => r.excluded);
  const best = visibleRows[0];
  const stopFilterMin = current?.stopFilterMin ?? DEFAULT_STOP_FILTER_MIN;

  // 一覧の各区間のベスト・回数（順方向）
  const summaries = useMemo(() => {
    if (!active || view.kind !== 'list') return {};
    const out: Record<string, { best?: number; count: number }> = {};
    for (const s of segments) {
      const r = rankedRows(s, false, routes, cars, tags);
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
        // 途中で止まった記録・手動で除外した記録はベストにしない
        const best = toBest(rankedRows(seg, false, routes, cars, tags)[0]);
        const bestRev = toBest(rankedRows(seg, true, routes, cars, tags)[0]);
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
  // ゴースト対決: 再生中は一定間隔で時計を進める
  useEffect(() => {
    if (!race || !racePlaying) return;
    const iv = setInterval(() => {
      setRaceT(t => {
        const next = t + 100 * raceSpeed;
        if (next >= race.maxMs) { setRacePlaying(false); return race.maxMs; }
        return next;
      });
    }, 100);
    return () => clearInterval(iv);
  }, [race, racePlaying, raceSpeed]);

  // 区間・向き・絞り込みが変わったら対決は終了
  useEffect(() => { setRace(null); setRacePlaying(false); }, [current?.id, reverse, carFilter, active]);

  const raceStandings = useMemo(() => {
    if (!race || !current) return [];
    const goal = gateOf(current, reverse).end;
    return race.rows.map((r, i) => {
      const pos = positionOnTimeline(race.timelines[i], raceT);
      const finished = raceT >= r.durationMs;
      const remainKm = finished ? 0 : Math.max(0, gateDistanceM(goal, pos) - goal.radiusM) / 1000;
      return { row: r, idx: i, pos, finished, remainKm, color: i === 0 ? '#f59e0b' : GHOST_COLORS[(i - 1) % GHOST_COLORS.length] };
    }).sort((a, b) => (a.finished === b.finished
      ? (a.finished ? a.row.durationMs - b.row.durationMs : a.remainKm - b.remainKm)
      : (a.finished ? -1 : 1)));
  }, [race, raceT, current, reverse]);

  useEffect(() => {
    if (!active) return;
    if (race && current) {
      const g = gateOf(current, reverse);
      onOverlay({
        start: g.start, end: g.end, highlight: null, fitKey: `f${fitNonce}`,
        ghosts: raceStandings.map(st => ({
          key: st.row.key, lat: st.pos.lat, lng: st.pos.lng, color: st.color,
          label: String(st.idx + 1), finished: st.finished, best: st.idx === 0,
        })),
        ghostPaths: race.rows.map((r, i) => ({ color: i === 0 ? '#f59e0b' : GHOST_COLORS[(i - 1) % GHOST_COLORS.length], path: attemptPath(r.route.points, r) })),
      });
      return;
    }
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
  }, [active, view.kind, draft.start, draft.end, current, reverse, selectedRow, fitNonce, onOverlay, race, raceStandings]);

  const selectRow = (row: Row | undefined) => {
    setSelectedKey(row?.key ?? null);
    if (row) onShowRoute(row.route);
    setFitNonce(n => n + 1);
  };

  const openDetail = (seg: SegmentDef) => {
    setView({ kind: 'detail', id: seg.id });
    setReverse(false);
    setCarFilter('');
    setShowExcluded(false);
    selectRow(rankedRows(seg, false, routes, cars, tags)[0]);
  };

  const toggleReverse = () => {
    if (!current) return;
    const next = !reverse;
    setReverse(next);
    const r = rankedRows(current, next, routes, cars, tags);
    selectRow(carFilter ? r.find(x => x.carId === carFilter) : r[0]);
  };

  // 区間の設定を保存（失敗したら元に戻す）
  const patchCurrent = async (patch: Partial<Pick<SegmentDef, 'stopFilterMin' | 'runOverrides'>>) => {
    if (!current) return;
    const before = current;
    setSegments(prev => prev.map(x => x.id === before.id ? { ...x, ...patch } : x));
    try {
      await updateSegment(before.id, patch);
    } catch (e) {
      setSegments(prev => prev.map(x => x.id === before.id ? before : x));
      alert(`保存できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const setOverride = (key: string, value: 'in' | 'out' | null) => {
    if (!current) return;
    const next = { ...(current.runOverrides ?? {}) };
    if (value) next[key] = value; else delete next[key];
    void patchCurrent({ runOverrides: next });
  };

  const startRace = () => {
    const raceRows = visibleRows.slice(0, GHOST_MAX);
    if (raceRows.length < 2) return;
    const timelines = raceRows.map(r => attemptTimeline(r.route.points, r));
    setRace({ rows: raceRows, timelines, maxMs: Math.max(...raceRows.map(r => r.durationMs)) });
    setRaceT(0);
    setRacePlaying(true);
    setSelectedKey(null);
    onClearRoute();
    setFitNonce(n => n + 1);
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
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--fg)' }}>{title}</span>
          <span style={{ flex: 1, fontSize: 12, color: g ? 'var(--accent)' : 'var(--sub)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12, color: 'var(--sub)' }}>
            判定の半径
            <select
              value={g.radiusM}
              onChange={e => setGate(which, { ...g, radiusM: Number(e.target.value) }, false)}
              style={{ ...s.input, padding: '3px 6px' }}
            >
              {RADII.map(r => <option key={r} value={r}>{r}m</option>)}
            </select>
            <span style={{ fontSize: 11, color: 'var(--sub)' }}>{which === 'start' ? 'この円を出た時刻から' : 'この円に入った時刻まで'}</span>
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
        <div style={{ padding: '6px 16px', fontSize: 12, color: '#d97706', borderBottom: '1px solid var(--edge)' }}>
          ⏳ {loadingCount}件のルートの点データを読み込み中（読み込み後に記録が増えることがあります）
        </div>
      )}

      {view.kind === 'list' && (
        <>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--edge)' }}>
            <button style={s.primaryBtn} onClick={() => openEditor(null)}>＋ 新しい区間</button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {segments.length === 0 ? (
              <div style={{ padding: '28px 20px', color: 'var(--sub)', fontSize: 13, lineHeight: 1.8 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--fg)', marginBottom: 6 }}>⏱ 区間タイム</div>
                「家 → 大黒PA」のようにスタートとゴールを決めると、これまでの全ルートからその区間を走った記録を探して、タイム順に並べます。<br />
                スタートの円を出てからゴールの円に入るまでの時間で、通った道は問いません。
              </div>
            ) : segments.map(seg => {
              const sum = summaries[seg.id];
              return (
                <div key={seg.id} style={s.card} onClick={() => openDetail(seg)}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--fg)', marginBottom: 3 }}>{seg.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--sub)', display: 'flex', gap: 12 }}>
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
            <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--fg)' }}>{view.id ? '区間を編集' : '新しい区間'}</span>
            <button style={s.linkBtn} onClick={closeEditor}>キャンセル</button>
          </div>
          {gateEditor('start')}
          {gateEditor('end')}
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: 'var(--fg)', marginBottom: 10, cursor: 'pointer', lineHeight: 1.5 }}>
            <input type="checkbox" checked={draft.stopAtEnd} onChange={e => setDraft(d => ({ ...d, stopAtEnd: e.target.checked }))} style={{ marginTop: 2 }} />
            <span>
              ゴールで停車した記録だけ数える
              <span style={{ display: 'block', color: 'var(--sub)', fontSize: 11 }}>SA/PA の横を本線で素通りしただけの記録を除きます（ゴールの円に1分以上いた or そこで記録が終わった時だけ到着）</span>
            </span>
          </label>
          <input
            placeholder={draft.start && draft.end ? `${draft.start.label ?? 'スタート'} → ${draft.end.label ?? 'ゴール'}` : '区間の名前（空欄なら自動）'}
            value={draft.name}
            onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
            style={{ ...s.input, width: '100%', boxSizing: 'border-box', marginBottom: 10 }}
          />
          {overlapping && <p style={{ color: 'var(--danger)', fontSize: 12, margin: '0 0 8px' }}>スタートとゴールの円が重なっています。離すか半径を小さくしてください。</p>}
          {preview && !overlapping && (
            <p style={{ color: 'var(--ok)', fontSize: 12, margin: '0 0 8px' }}>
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
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--edge)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button style={s.linkBtn} onClick={() => { setView({ kind: 'list' }); setSelectedKey(null); }}>← 一覧</button>
              <span style={{ flex: 1 }} />
              <button style={s.linkBtn} onClick={() => openEditor(current)}>✏️ 編集</button>
              <button style={{ ...s.linkBtn, color: 'var(--danger)' }} onClick={() => handleDelete(current)}>🗑</button>
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--fg)', margin: '6px 0 2px' }}>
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
              <select
                value={stopFilterMin}
                onChange={e => void patchCurrent({ stopFilterMin: Number(e.target.value) })}
                title="途中で長く止まった記録（コンビニに寄った等）をランキングから外す"
                style={{ ...s.input, padding: '5px 8px' }}
              >
                {STOP_FILTER_OPTIONS.map(m => <option key={m} value={m}>{m === 0 ? '途中停車も含める' : `途中で${m}分以上止まった記録を除外`}</option>)}
              </select>
            </div>
            {!race && visibleRows.length >= 2 && (
              <button onClick={startRace} style={{ ...s.primaryBtn, marginTop: 8, background: '#7c3aed' }}>
                👻 ゴースト対決（{Math.min(visibleRows.length, GHOST_MAX)}件を同時に再生）
              </button>
            )}
          </div>

          {race && (
            <div style={{ flex: 1, overflowY: 'auto' }}>
              <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--edge)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 20, fontWeight: 800, color: 'var(--fg)', fontVariantNumeric: 'tabular-nums', minWidth: 70 }}>{formatLap(raceT)}</span>
                <button style={s.smallBtn} onClick={() => { if (raceT >= race.maxMs) setRaceT(0); setRacePlaying(p => !p); }}>{racePlaying ? '⏸ 一時停止' : '▶ 再生'}</button>
                <button style={s.smallBtn} onClick={() => { setRaceT(0); setRacePlaying(false); }}>⟲ 最初から</button>
                <select value={raceSpeed} onChange={e => setRaceSpeed(Number(e.target.value))} style={{ ...s.input, padding: '4px 6px' }}>
                  {RACE_SPEEDS.map(v => <option key={v} value={v}>×{v}</option>)}
                </select>
                <span style={{ flex: 1 }} />
                <button style={{ ...s.linkBtn, color: 'var(--sub)' }} onClick={() => { setRace(null); setRacePlaying(false); setFitNonce(n => n + 1); }}>✕ 終了</button>
              </div>
              <input type="range" min={0} max={race.maxMs} step={1000} value={raceT}
                onChange={e => { setRaceT(Number(e.target.value)); setRacePlaying(false); }}
                style={{ width: 'calc(100% - 32px)', margin: '6px 16px 2px' }} />
              {raceStandings.map((st, pos) => (
                <div key={st.row.key} style={{ ...s.row, cursor: 'default', opacity: st.finished ? 1 : 0.9 }}>
                  <span style={{ width: 22, fontSize: 12, color: 'var(--sub)', textAlign: 'center', flexShrink: 0 }}>{pos + 1}</span>
                  <span style={{ width: 20, height: 20, borderRadius: 10, background: st.color, color: '#fff', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, border: '2px solid var(--panel)', boxShadow: '0 0 0 1px #e5e7eb' }}>{st.idx + 1}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fg)', fontVariantNumeric: 'tabular-nums' }}>
                      {st.finished ? `🏁 ${formatLap(st.row.durationMs)}` : `残り ${st.remainKm.toFixed(1)}km`}
                      {st.idx === 0 && <span style={{ fontSize: 11, color: '#d97706', marginLeft: 6 }}>ベスト</span>}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--sub)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {formatWhen(st.row.startTime)}{st.row.carName ? ` ・ ${st.row.carName}` : ''}
                    </div>
                  </div>
                </div>
              ))}
              {visibleRows.length > GHOST_MAX && <p style={{ color: 'var(--sub)', fontSize: 11, padding: '8px 16px' }}>速い順に{GHOST_MAX}件まで表示しています</p>}
            </div>
          )}

          {!race && best && (
            <div style={s.bestBox}>
              <div style={{ fontSize: 11, color: 'var(--warn)', fontWeight: 600 }}>🏆 ベスト</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <span style={{ fontSize: 26, fontWeight: 800, color: 'var(--fg)', fontVariantNumeric: 'tabular-nums' }}>{formatLap(best.durationMs)}</span>
                <span style={{ fontSize: 12, color: 'var(--sub)' }}>{best.avgKmh.toFixed(0)}km/h ・ {best.distanceKm.toFixed(1)}km</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--sub)' }}>
                {formatWhen(best.startTime)}{best.carName ? ` ・ ${best.carName}` : ''} ・ 全{visibleRows.length}回
                {visibleRows.length >= 2 && ` ・ 平均 ${formatLap(visibleRows.reduce((t, r) => t + r.durationMs, 0) / visibleRows.length)}`}
              </div>
            </div>
          )}

          {!race && (
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {visibleRows.length === 0 ? (
              <p style={{ color: 'var(--sub)', fontSize: 13, textAlign: 'center', padding: '24px 16px', lineHeight: 1.7 }}>
                この区間を走った記録が見つかりません。<br />円が道から外れている場合は「✏️ 編集」で半径を大きくしてみてください。
              </p>
            ) : visibleRows.map((r, i) => {
              const sel = r.key === selectedKey;
              return (
                <div key={r.key} style={{ ...s.row, ...(sel ? s.rowSelected : {}) }} onClick={() => selectRow(r)}>
                  <span style={{ width: 28, fontSize: i < 3 ? 16 : 12, color: 'var(--sub)', textAlign: 'center', flexShrink: 0 }}>
                    {i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--fg)', fontVariantNumeric: 'tabular-nums' }}>{formatLap(r.durationMs)}</span>
                      {i > 0 && best && <span style={{ fontSize: 11, color: 'var(--danger)' }}>+{formatLap(r.durationMs - best.durationMs)}</span>}
                      <span style={{ fontSize: 11, color: 'var(--sub)' }}>{r.avgKmh.toFixed(0)}km/h ・ {r.distanceKm.toFixed(1)}km</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--sub)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.stopMs >= 60000 && <span style={{ color: '#d97706' }}>⏸ 途中{formatStop(r.stopMs)}停車 ・ </span>}
                      {formatWhen(r.startTime)}{r.carName ? ` ・ ${r.carName}` : ''} ・ {r.route.name || '（無名）'}
                    </div>
                  </div>
                  {sel && (
                    <>
                      <button style={s.smallBtn} title="ランキングから外す" onClick={e => { e.stopPropagation(); setOverride(r.key, 'out'); setSelectedKey(null); }}>除外</button>
                      <button style={s.smallBtn} title="このルート全体をルートタブで開く" onClick={e => { e.stopPropagation(); onOpenRoute(r.route); }}>開く</button>
                    </>
                  )}
                </div>
              );
            })}

            {excludedRows.length > 0 && (
              <div style={{ borderTop: '1px solid var(--edge)' }}>
                <button onClick={() => setShowExcluded(v => !v)} style={{ ...s.linkBtn, color: 'var(--sub)', padding: '10px 16px', fontSize: 12 }}>
                  {showExcluded ? '▾' : '▸'} 除外した記録 {excludedRows.length}件
                </button>
                {showExcluded && excludedRows.map(r => (
                  <div key={r.key} style={{ ...s.row, opacity: 0.6 }} onClick={() => selectRow(r)}>
                    <span style={{ width: 28, textAlign: 'center', color: 'var(--sub)', flexShrink: 0 }}>—</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--sub)', fontVariantNumeric: 'tabular-nums' }}>{formatLap(r.durationMs)}</span>
                        <span style={{ fontSize: 11, color: '#d97706' }}>{r.manual === 'out' ? '手動で除外' : `途中${formatStop(r.stopMs)}停車`}</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--sub)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatWhen(r.startTime)} ・ {r.route.name || '（無名）'}
                      </div>
                    </div>
                    <button style={s.smallBtn} title="ランキングに戻す" onClick={e => { e.stopPropagation(); setOverride(r.key, r.manual === 'out' ? null : 'in'); }}>含める</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}
          <p style={{ color: 'var(--sub)', fontSize: 11, padding: '8px 16px', margin: 0, borderTop: '1px solid var(--edge)', lineHeight: 1.6 }}>
            スタートの円を出てからゴールの円に入るまでの時間（信号待ち等の停車も含む）。通った道は問いません。
            {current.stopAtEnd && ' ゴールで停車した記録だけを数えています。'}
          </p>
        </>
      )}
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  primaryBtn: { width: '100%', padding: '9px 12px', fontSize: 13, fontWeight: 600, background: 'var(--accent)', color: 'var(--ink)', border: 'none', borderRadius: 8, cursor: 'pointer' },
  smallBtn: { padding: '5px 10px', fontSize: 12, background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--edge)', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap' },
  smallBtnActive: { background: 'var(--tint)', color: 'var(--accent)', borderColor: 'var(--accent)' },
  linkBtn: { background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13, padding: '2px 4px' },
  input: { padding: '6px 9px', fontSize: 13, border: '1.5px solid var(--edge)', borderRadius: 6, outline: 'none', color: 'var(--fg)', background: 'var(--panel)' },
  gateBox: { border: '1.5px solid var(--edge)', borderRadius: 10, padding: '10px 12px', marginBottom: 10 },
  card: { padding: '12px 16px', borderBottom: '1px solid var(--edge)', cursor: 'pointer' },
  bestBox: { margin: '10px 16px', padding: '10px 14px', background: 'var(--warn-bg)', border: '1px solid var(--warn-bg)', borderRadius: 10 },
  row: { display: 'flex', alignItems: 'center', gap: 8, padding: '9px 16px 9px 10px', borderBottom: '1px solid var(--edge)', cursor: 'pointer' },
  rowSelected: { background: 'var(--warn-bg)', boxShadow: 'inset 3px 0 0 #f97316' },
  notice: { margin: '10px 16px 0', padding: '10px 12px', background: 'var(--danger-bg)', border: '1px solid var(--danger-bg)', borderRadius: 8, color: 'var(--danger)', fontSize: 12, lineHeight: 1.6 },
};
