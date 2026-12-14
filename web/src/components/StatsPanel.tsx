import { buildDrivenGrid, buildSapaGrid, coverageOf, sapaVisited, routeMatchesCarTag } from '../../../shared/src/exploration';
import { useEffect, useMemo, useState } from 'react';
import type { Route, Car, TagDef, FuelLog } from '../firebase/data';
import YearReviewSection from './YearReviewSection';
import { ElevationCard } from './ElevationCard';
import { elevationRecords, type ElevationRecords } from '../utils/elevation';
import type { FuelCostEstimate } from '../utils/carMetrics';
import type { HighwayGeom } from '../data/highways';
import type { SapaGeom } from '../data/sapa';

// 走行ダッシュボード:
//  1) 高速道路走破率（メジャー路線・OSMサンプル点×走行軌跡の近接判定）
//  2) カレンダー草（日別走行距離ヒートマップ・GitHub風）
//  3) 時間帯分布（何時に走っているか）
//  4) 車種別統計（距離・回数・時間帯プロファイル。色は車のタグ色=エンティティ固定色）

interface Props {
  open: boolean;
  onClose: () => void;
  routes: Route[];
  cars: Car[];
  tags: TagDef[];
  // 年間ふりかえり用
  userId: string;
  fuelCostOf: (route: Route) => FuelCostEstimate | null;
  fuelLogsByCar: Record<string, FuelLog[]>;
  onShowRoute: (route: Route) => void;
  onShowPaths: (paths: { lat: number; lng: number }[][], label: string) => void;
}

// ルートの走行時間を1時間バケツに配分（開始〜終了の区間を時刻の壁で分割）
function addHourHistogram(hist: number[], startMs: number, endMs: number) {
  if (endMs <= startMs) return;
  let t = startMs;
  const LIMIT = 48 * 3600_000; // 異常データ保険
  if (endMs - startMs > LIMIT) return;
  while (t < endMs) {
    const d = new Date(t);
    const hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    const chunkEnd = Math.min(hourEnd, endMs);
    hist[d.getHours()] += (chunkEnd - t) / 3600_000;
    t = chunkEnd;
  }
}

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default function StatsPanel({ open, onClose, routes, cars, tags, userId, fuelCostOf, fuelLogsByCar, onShowRoute, onShowPaths }: Props) {
  // 年間ふりかえり: 12月はダッシュボードの一番上に開いて出す。それ以外の月は一番下に畳んで置き、開くと前年分
  const nowDate = new Date();
  const isDecember = nowDate.getMonth() === 11;
  const [reviewOpen, setReviewOpen] = useState(false);
  // 標高の記録（全期間）。点の多いルートが多いと重いので、開いて落ち着いてから計算
  const [elev, setElev] = useState<ElevationRecords | null>(null);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setElev(elevationRecords(routes)), 400);
    return () => clearTimeout(t);
  }, [open, routes]);
  const [highways, setHighways] = useState<HighwayGeom[] | null>(null);
  const [sapas, setSapas] = useState<SapaGeom[] | null>(null);
  const [year, setYear] = useState(() => new Date().getFullYear());

  // 路線・SA/PAデータは重いので初回オープン時に遅延ロード
  useEffect(() => {
    if (!open || highways) return;
    import('../data/highways').then(m => setHighways(m.HIGHWAYS)).catch(() => setHighways([]));
    import('../data/sapa').then(m => setSapas(m.SAPAS)).catch(() => setSapas([]));
  }, [open, highways]);

  const drivenGrid = useMemo(() => (open ? buildDrivenGrid(routes) : new Set<number>()), [open, routes]);

  const coverage = useMemo(() => {
    if (!open || !highways) return [];
    return highways
      .map(hw => ({ ...hw, pct: coverageOf(hw, drivenGrid) }))
      .sort((a, b) => b.pct - a.pct);
  }, [open, highways, drivenGrid]);

  // SA/PA踏破（細グリッドで施設近傍の通過を判定）
  const sapaGrid = useMemo(() => (open && sapas && sapas.length > 0 ? buildSapaGrid(routes) : new Set<number>()), [open, sapas, routes]);
  const sapaResult = useMemo(() => {
    if (!open || !sapas) return { visited: [] as SapaGeom[], total: 0, saVisited: 0, saTotal: 0, paVisited: 0, paTotal: 0 };
    const visited = sapas.filter(s2 => sapaVisited(s2, sapaGrid));
    return {
      visited,
      total: sapas.length,
      saVisited: visited.filter(s2 => s2.type === 'SA').length,
      saTotal: sapas.filter(s2 => s2.type === 'SA').length,
      paVisited: visited.filter(s2 => s2.type === 'PA').length,
      paTotal: sapas.filter(s2 => s2.type === 'PA').length,
    };
  }, [open, sapas, sapaGrid]);

  // カレンダー草: 日別距離
  const daily = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of routes) {
      const k = dayKey(r.startTime);
      m.set(k, (m.get(k) ?? 0) + r.totalDistance);
    }
    return m;
  }, [routes]);

  const years = useMemo(
    () => Array.from(new Set(routes.map(r => new Date(r.startTime).getFullYear()))).sort((a, b) => b - a),
    [routes]
  );

  // 時間帯分布（全体）
  const hourHist = useMemo(() => {
    const h = new Array(24).fill(0);
    for (const r of routes) addHourHistogram(h, r.startTime, r.endTime);
    return h as number[];
  }, [routes]);

  // 車種別（タグ色をエンティティ色として使用）
  const carStats = useMemo(() => {
    return cars
      .filter(c => c.tagId)
      .map(c => {
        const cr = routes.filter(r => routeMatchesCarTag(r.tags, tags, c.tagId));
        const km = cr.reduce((s, r) => s + r.totalDistance, 0);
        const hours = new Array(24).fill(0) as number[];
        for (const r of cr) addHourHistogram(hours, r.startTime, r.endTime);
        return {
          car: c,
          color: tags.find(t => t.id === c.tagId)?.color ?? 'var(--accent)',
          km, count: cr.length, hours,
          maxSpeed: cr.reduce((m, r) => Math.max(m, r.maxSpeed), 0),
        };
      })
      .filter(s => s.count > 0)
      .sort((a, b) => b.km - a.km);
  }, [cars, tags, routes]);

  if (!open) return null;

  // ---- カレンダー草の描画データ（year の 1/1 を含む週の日曜〜12/31）----
  const calStart = new Date(year, 0, 1);
  calStart.setDate(calStart.getDate() - calStart.getDay());
  const weeks: { key: string; km: number; inYear: boolean }[][] = [];
  const cursor = new Date(calStart);
  while (cursor.getFullYear() <= year) {
    const col: { key: string; km: number; inYear: boolean }[] = [];
    for (let d = 0; d < 7; d++) {
      const k = dayKey(cursor.getTime());
      col.push({ key: k, km: daily.get(k) ?? 0, inYear: cursor.getFullYear() === year });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(col);
    if (cursor.getFullYear() > year) break;
  }
  const maxDayKm = Math.max(1, ...weeks.flat().filter(c => c.inYear).map(c => c.km));
  // 単一色相ブルーの4段階（0は極薄グレー）
  const cellColor = (km: number) =>
    km <= 0 ? '#f3f4f6'
      : km < maxDayKm * 0.15 ? '#bfdbfe'
      : km < maxDayKm * 0.4 ? '#60a5fa'
      : km < maxDayKm * 0.75 ? '#2563eb'
      : '#1e3a8a';

  const maxHour = Math.max(1, ...hourHist);
  const yearKm = weeks.flat().filter(c => c.inYear).reduce((s, c) => s + c.km, 0);
  const complete = coverage.filter(c => c.pct >= 0.995);           // 完全走破 → バッジ表示
  const partial = coverage.filter(c => c.pct > 0.005 && c.pct < 0.995); // 走行中 → バー表示
  const uncovered = coverage.filter(c => c.pct <= 0.005);
  const pointsLoading = routes.some(r => (!r.points || r.points.length === 0) && (r.pointCount ?? 0) > 0);

  // サマリータイル用
  const totalKm = routes.reduce((s2, r) => s2 + r.totalDistance, 0);
  const totalHours = hourHist.reduce((a, b) => a + b, 0);

  return (
    <>
      <div style={s.overlay} onClick={onClose} />
      <div style={s.panel}>
        <div style={s.header}>
          <h3 style={{ color: 'var(--fg)', fontSize: 17, fontWeight: 700 }}>走行ダッシュボード</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>
        <div style={s.body}>
          <div style={{ maxWidth: 1040, margin: '0 auto' }}>
            {isDecember && (
              <YearReviewSection
                visible={open}
                defaultYear={nowDate.getFullYear()}
                userId={userId}
                routes={routes}
                fuelCostOf={fuelCostOf}
                fuelLogsByCar={fuelLogsByCar}
                onShowRoute={r => { onShowRoute(r); onClose(); }}
                onShowPaths={(paths, label) => { onShowPaths(paths, label); onClose(); }}
              />
            )}

            {/* サマリータイル */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12, marginBottom: 16 }}>
              <div style={s.tile}>
                <div style={s.tileValue}>{Math.round(totalKm).toLocaleString()}<span style={s.tileUnit}> km</span></div>
                <div style={s.tileLabel}>総走行距離</div>
              </div>
              <div style={s.tile}>
                <div style={s.tileValue}>{routes.length.toLocaleString()}<span style={s.tileUnit}> 回</span></div>
                <div style={s.tileLabel}>記録数</div>
              </div>
              <div style={s.tile}>
                <div style={s.tileValue}>{Math.round(totalHours).toLocaleString()}<span style={s.tileUnit}> 時間</span></div>
                <div style={s.tileLabel}>総走行時間</div>
              </div>
              <div style={s.tile}>
                <div style={s.tileValue}>{complete.length}<span style={s.tileUnit}> / {coverage.length}路線</span></div>
                <div style={s.tileLabel}>高速 完全走破</div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(360px, 1fr) minmax(400px, 1.1fr)', gap: 16, alignItems: 'start' }}>

              {/* 左: 高速道路走破率 + SA/PA踏破 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={s.card}>
                <p style={s.sectionTitle}>🛣️ 高速道路走破率</p>
                {pointsLoading && <p style={{ color: '#d97706', fontSize: 12, marginBottom: 8 }}>⏳ 点データ読み込み中のため低めに出ることがあります</p>}
                {!highways ? (
                  <p style={{ color: 'var(--sub)', fontSize: 13 }}>路線データを読み込み中...</p>
                ) : highways.length === 0 ? (
                  <p style={{ color: 'var(--sub)', fontSize: 13 }}>路線データが未生成です（node tools/gen-highways.mjs）</p>
                ) : (
                  <>
                    {/* 完全走破はバッジで畳む（同じ100%バーを並べない） */}
                    {complete.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: partial.length > 0 ? 14 : 0 }}>
                        {complete.map(hw => (
                          <span key={hw.name} title={`${hw.name} 全線走破（約${hw.lenKm}km）`}
                            style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ok)', background: 'var(--ok-bg)', borderRadius: 20, padding: '3px 10px', whiteSpace: 'nowrap' }}>
                            ✓ {hw.name}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      {partial.map(hw => (
                        <div key={hw.name} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}
                          title={`${hw.name}: 全長約${hw.lenKm}kmのうち約${Math.round(hw.lenKm * hw.pct)}kmを走行`}>
                          <span style={{ fontSize: 12, color: 'var(--fg)', fontWeight: 600, width: 128, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0 }}>{hw.name}</span>
                          <div style={{ flex: 1, height: 6, background: 'var(--box)', borderRadius: 3, overflow: 'hidden' }}>
                            <div style={{ width: `${Math.max(1.5, hw.pct * 100)}%`, height: '100%', background: 'var(--accent)', borderRadius: 3 }} />
                          </div>
                          <span style={{ fontSize: 11, color: 'var(--sub)', width: 96, textAlign: 'right', flexShrink: 0 }}>
                            <span style={{ color: 'var(--accent)', fontWeight: 700, fontSize: 12 }}>{Math.round(hw.pct * 100)}%</span>
                            {' '}{Math.round(hw.lenKm * hw.pct)}/{hw.lenKm}km
                          </span>
                        </div>
                      ))}
                    </div>
                    {complete.length === 0 && partial.length === 0 && <p style={{ color: 'var(--sub)', fontSize: 13 }}>まだ走行した路線がありません</p>}
                    {uncovered.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 12 }}>
                        <span style={{ fontSize: 11, color: 'var(--sub)', fontWeight: 600 }}>未走行</span>
                        {uncovered.map(hw => (
                          <span key={hw.name} title={`${hw.name}（約${hw.lenKm}km）`}
                            style={{ fontSize: 11.5, color: 'var(--sub)', background: 'var(--box)', borderRadius: 20, padding: '3px 10px', whiteSpace: 'nowrap' }}>
                            {hw.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* SA/PA踏破図鑑 */}
              <div style={s.card}>
                <p style={s.sectionTitle}>
                  🅿️ SA/PA踏破 — {sapaResult.visited.length} / {sapaResult.total}
                  <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, marginLeft: 8 }}>
                    （SA {sapaResult.saVisited}/{sapaResult.saTotal} ・ PA {sapaResult.paVisited}/{sapaResult.paTotal}）
                  </span>
                </p>
                {!sapas ? (
                  <p style={{ color: 'var(--sub)', fontSize: 13 }}>データを読み込み中...</p>
                ) : sapas.length === 0 ? (
                  <p style={{ color: 'var(--sub)', fontSize: 13 }}>SA/PAデータが未生成です（node tools/gen-sapa.mjs）</p>
                ) : (
                  <>
                    {sapaResult.visited.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {sapaResult.visited.map(sp => (
                          <span key={sp.name}
                            style={{ fontSize: 11.5, fontWeight: 600, borderRadius: 20, padding: '3px 10px', whiteSpace: 'nowrap',
                              color: sp.type === 'SA' ? '#7c3aed' : '#0369a1',
                              background: sp.type === 'SA' ? '#f3e8ff' : '#e0f2fe' }}>
                            {sp.type === 'SA' ? '🅂' : '🅿'} {sp.name}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p style={{ color: 'var(--sub)', fontSize: 13 }}>まだ踏破したSA/PAがありません</p>
                    )}
                    <details style={{ fontSize: 12, marginTop: 10 }}>
                      <summary style={{ color: 'var(--sub)', cursor: 'pointer' }}>
                        未踏破 {sapaResult.total - sapaResult.visited.length}か所を表示
                      </summary>
                      <p style={{ color: 'var(--sub)', marginTop: 6, lineHeight: 1.9 }}>
                        {sapas.filter(sp => !sapaResult.visited.includes(sp)).map(sp => sp.name).join('・')}
                      </p>
                    </details>
                    <p style={{ color: '#c4c9d1', fontSize: 10.5, marginTop: 8 }}>
                      判定: 施設の敷地近くで低速（15km/h未満）だった記録がある = 立ち寄り。本線の高速通過はカウントしません
                    </p>
                  </>
                )}
              </div>
              </div>

              {/* 右: カレンダー草・時間帯・車種別 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

                <div style={s.card}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <p style={{ ...s.sectionTitle, marginBottom: 0 }}>📅 日別走行 — {year}年 {Math.round(yearKm).toLocaleString()}km</p>
                    <select value={year} onChange={e => setYear(Number(e.target.value))}
                      style={{ background: 'var(--box)', border: 'none', borderRadius: 6, padding: '3px 8px', fontSize: 12, cursor: 'pointer', color: 'var(--fg)' }}>
                      {years.map(y => <option key={y} value={y}>{y}年</option>)}
                    </select>
                  </div>
                  {/* 上半期/下半期の2段組み（横スクロールを出さずセルも大きく） */}
                  {[weeks.slice(0, Math.ceil(weeks.length / 2)), weeks.slice(Math.ceil(weeks.length / 2))].map((half, hi) => (
                    <div key={hi} style={{ marginBottom: hi === 0 ? 10 : 0 }}>
                      <div style={{ fontSize: 10, color: '#c4c9d1', fontWeight: 600, marginBottom: 3 }}>{hi === 0 ? '1月〜6月' : '7月〜12月'}</div>
                      <div style={{ display: 'flex', gap: 3 }}>
                        {half.map((col, wi) => (
                          <div key={wi} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {col.map(c => (
                              <div
                                key={c.key}
                                title={c.inYear ? `${c.key}: ${c.km > 0 ? c.km.toFixed(1) + 'km' : '走行なし'}` : ''}
                                style={{ width: 12, height: 12, borderRadius: 3, background: c.inYear ? cellColor(c.km) : 'transparent' }}
                              />
                            ))}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 8, fontSize: 11, color: 'var(--sub)' }}>
                    少 {['#f3f4f6', '#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a'].map(c => (
                      <span key={c} style={{ width: 9, height: 9, borderRadius: 2, background: c, display: 'inline-block' }} />
                    ))} 多
                  </div>
                </div>

                <ElevationCard rec={elev} onShowRoute={r => { onShowRoute(r); onClose(); }} />

                <div style={s.card}>
                  <p style={s.sectionTitle}>🕐 走行時間帯 — 合計{Math.round(totalHours).toLocaleString()}時間</p>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 52 }}>
                    {hourHist.map((v, h) => (
                      <div key={h} title={`${h}時台: ${v.toFixed(1)}時間`}
                        style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' }}>
                        <div style={{ height: `${Math.max(v > 0 ? 5 : 2, (v / maxHour) * 100)}%`, background: h >= 6 && h < 18 ? '#60a5fa' : 'var(--accent)', borderRadius: 2 }} />
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--sub)', marginTop: 4 }}>
                    <span>0時</span><span>6時</span><span>12時</span><span>18時</span><span>23時</span>
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--sub)', marginTop: 6 }}>
                    <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: '#60a5fa', marginRight: 4 }} />昼（6-18時）
                    <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: 'var(--accent)', margin: '0 4px 0 12px' }} />夜
                  </p>
                </div>

                {carStats.length > 0 && (
                  <div style={s.card}>
                    <p style={s.sectionTitle}>🚗 車種別</p>
                    {carStats.map((cs, i) => {
                      const maxKm = carStats[0].km || 1;
                      const carMaxHour = Math.max(1, ...cs.hours);
                      return (
                        <div key={cs.car.id} style={{ marginBottom: i < carStats.length - 1 ? 16 : 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                            <span style={{ width: 9, height: 9, borderRadius: '50%', background: cs.color, flexShrink: 0 }} />
                            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--fg)', flex: 1 }}>{cs.car.nickname}</span>
                            <span style={{ fontSize: 12, color: 'var(--sub)' }}>
                              {Math.round(cs.km).toLocaleString()}km ・ {cs.count}回 ・ 最高{Math.round(cs.maxSpeed)}km/h
                            </span>
                          </div>
                          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                            <div style={{ flex: 2, height: 6, background: 'var(--box)', borderRadius: 3, overflow: 'hidden' }}
                              title={`走行距離 ${Math.round(cs.km).toLocaleString()}km`}>
                              <div style={{ width: `${(cs.km / maxKm) * 100}%`, height: '100%', background: cs.color, borderRadius: 3 }} />
                            </div>
                            <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: 1.5, height: 20 }}
                              title={`${cs.car.nickname} の走行時間帯（0〜23時）`}>
                              {cs.hours.map((v, h) => (
                                <div key={h} style={{ flex: 1, height: `${Math.max(v > 0 ? 12 : 4, (v / carMaxHour) * 100)}%`, background: cs.color, opacity: v > 0 ? 0.85 : 0.15, borderRadius: 1 }} />
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {!isDecember && (
              <div style={{ marginTop: 16 }}>
                {!reviewOpen ? (
                  <button onClick={() => setReviewOpen(true)} style={{ width: '100%', padding: '12px', background: 'var(--panel)', border: '1px dashed #c4b5fd', borderRadius: 12, color: '#7c3aed', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                    🎉 年間ふりかえりを見る
                  </button>
                ) : (
                  <YearReviewSection
                    visible={open}
                    defaultYear={routes.some(r => new Date(r.startTime).getFullYear() === nowDate.getFullYear() - 1) ? nowDate.getFullYear() - 1 : nowDate.getFullYear()}
                    userId={userId}
                    routes={routes}
                    fuelCostOf={fuelCostOf}
                    fuelLogsByCar={fuelLogsByCar}
                    onShowRoute={r => { onShowRoute(r); onClose(); }}
                    onShowPaths={(paths, label) => { onShowPaths(paths, label); onClose(); }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 2000 },
  panel: { position: 'fixed', top: 0, left: 'var(--sheet-offset)', right: 0, height: '100vh', background: 'var(--box)', zIndex: 2001, display: 'flex', flexDirection: 'column', boxShadow: '0 4px 32px rgba(0,0,0,0.18)', borderLeft: '1px solid var(--edge)' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 24px', borderBottom: '1px solid var(--edge)', flexShrink: 0, background: 'var(--panel)' },
  body: { flex: 1, overflowY: 'auto', padding: 20 },
  card: { background: 'var(--panel)', borderRadius: 12, padding: '16px 18px', border: '1px solid var(--edge)' },
  tile: { background: 'var(--panel)', borderRadius: 12, padding: '14px 16px', border: '1px solid var(--edge)' },
  tileValue: { color: 'var(--fg)', fontSize: 24, fontWeight: 800, lineHeight: 1.2 },
  tileUnit: { fontSize: 13, fontWeight: 600, color: 'var(--sub)' },
  tileLabel: { color: 'var(--sub)', fontSize: 11, fontWeight: 600, marginTop: 2 },
  sectionTitle: { color: 'var(--sub)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, fontWeight: 700, marginBottom: 10 },
};
