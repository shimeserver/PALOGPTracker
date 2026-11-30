import { useEffect, useMemo, useState } from 'react';
import type { Route, FuelLog, Landmark } from '../firebase/data';
import { getUserLandmarks } from '../firebase/data';
import { routesInYear, yearsWithData, yearRange, longestDay, monthlyKm, newRoads, type NewRoads } from '../utils/yearReview';
import { cachedPrefsByRoute } from '../utils/prefectures';
import { formatYen, logPricePerLiter, type FuelCostEstimate } from '../utils/carMetrics';

// 年間ふりかえり: 総距離・最長移動日・ガソリン代・新しく走った場所（道・都道府県・スポット）

interface Props {
  open: boolean;
  onClose: () => void;
  userId: string;
  routes: Route[];
  fuelCostOf: (route: Route) => FuelCostEstimate | null;
  fuelLogsByCar: Record<string, FuelLog[]>;
  onShowRoute: (route: Route) => void;
  onShowPaths: (paths: { lat: number; lng: number }[][], label: string) => void;
}

const JAPAN_LENGTH_KM = 3000; // 北海道〜九州のおおよその長さ（比較用）

function formatDayJa(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  const wd = '日月火水木金土'[new Date(y, m - 1, d).getDay()];
  return `${m}月${d}日(${wd})`;
}

function formatHours(ms: number) {
  const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
  return h > 0 ? `${h}時間${m}分` : `${m}分`;
}

export default function YearReviewPanel({ open, onClose, userId, routes, fuelCostOf, fuelLogsByCar, onShowRoute, onShowPaths }: Props) {
  const years = useMemo(() => yearsWithData(routes), [routes]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [roads, setRoads] = useState<NewRoads | null>(null);
  const [newPrefs, setNewPrefs] = useState<{ name: string; first: number }[] | null>(null);

  useEffect(() => {
    if (!open) return;
    getUserLandmarks(userId).then(setLandmarks).catch(() => {});
  }, [open, userId]);

  const pointsLoading = routes.some(r => (!r.points || r.points.length === 0) && (r.pointCount ?? 0) > 0);

  // 重い計算（新しく走った道・都道府県）はパネルを先に出してから
  useEffect(() => {
    if (!open) return;
    setRoads(null);
    setNewPrefs(null);
    const t = setTimeout(() => {
      setRoads(newRoads(routes, year));
      const [from, to] = yearRange(year);
      const byRoute = cachedPrefsByRoute(routes);
      const before = new Set<string>();
      const firstIn = new Map<string, number>();
      for (const r of [...routes].sort((a, b) => a.startTime - b.startTime)) {
        const prefs = (r.id && byRoute.get(r.id)) || [];
        if (r.startTime < from) prefs.forEach(p => before.add(p));
        else if (r.startTime < to) prefs.forEach(p => { if (!before.has(p) && !firstIn.has(p)) firstIn.set(p, r.startTime); });
      }
      setNewPrefs([...firstIn.entries()].map(([name, first]) => ({ name, first })).sort((a, b) => a.first - b.first));
    }, pointsLoading ? 1500 : 60); // 読み込み中は落ち着いてから（何度も重い計算をしない）
    return () => clearTimeout(t);
  }, [open, routes, year, pointsLoading]);

  const yr = useMemo(() => routesInYear(routes, year), [routes, year]);
  const totalKm = yr.reduce((s, r) => s + r.totalDistance, 0);
  const totalMs = yr.reduce((s, r) => s + Math.max(0, r.endTime - r.startTime), 0);
  const driveDays = new Set(yr.map(r => new Date(r.startTime).toDateString())).size;
  const byMode = { car: 0, walk: 0, bicycle: 0 };
  yr.forEach(r => { byMode[r.mode ?? 'car'] += r.totalDistance; });
  const day = useMemo(() => longestDay(yr), [yr]);
  const months = useMemo(() => monthlyKm(yr, year), [yr, year]);
  const maxMonth = Math.max(1, ...months);

  // ガソリン代: 走った分の目安（燃費×単価）と、実際の給油記録の合計
  const fuel = useMemo(() => {
    let est = 0, estCount = 0, missing = 0;
    for (const r of yr) {
      if (r.mode === 'walk' || r.mode === 'bicycle') continue;
      const e = fuelCostOf(r);
      if (e) { est += e.yen; estCount++; } else missing++;
    }
    const [from, to] = yearRange(year);
    let paid = 0, liters = 0, fills = 0;
    Object.values(fuelLogsByCar).flat().forEach(l => {
      if (l.timestamp < from || l.timestamp >= to) return;
      const cost = l.totalCost ?? ((logPricePerLiter(l) ?? 0) * l.liters);
      paid += cost; liters += l.liters; fills++;
    });
    return { est, estCount, missing, paid, liters, fills };
  }, [yr, year, fuelCostOf, fuelLogsByCar]);

  const newSpots = useMemo(() => {
    const [from, to] = yearRange(year);
    return landmarks
      .filter(l => { const t = l.firstVisit ?? l.createdAt; return t >= from && t < to; })
      .sort((a, b) => (a.firstVisit ?? a.createdAt) - (b.firstVisit ?? b.createdAt));
  }, [landmarks, year]);

  if (!open) return null;
  const yearOptions = years.includes(year) ? years : [year, ...years];

  return (
    <>
      <div style={s.overlay} onClick={e => { if (e.clientX < 360) onClose(); }} />
      <div style={s.panel}>
        <div style={s.header}>
          <h3 style={{ color: '#1f2937', fontSize: 17, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 10 }}>
            🎉
            <select value={year} onChange={e => setYear(Number(e.target.value))} style={s.yearSelect}>
              {yearOptions.map(y => <option key={y} value={y}>{y}年</option>)}
            </select>
            のふりかえり
          </h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>

        <div style={s.body}>
          <div style={{ maxWidth: 960, margin: '0 auto' }}>
            {pointsLoading && <p style={{ color: '#d97706', fontSize: 12, marginBottom: 10 }}>⏳ ルートの点データを読み込み中です。「新しく走った道」は読み込み後に増えることがあります。</p>}
            {yr.length === 0 ? (
              <div style={{ ...s.card, textAlign: 'center', color: '#9ca3af', padding: 40 }}>{year}年の記録はありません</div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 14, marginBottom: 14 }}>
                  {/* 総距離 */}
                  <div style={{ ...s.hero, background: 'linear-gradient(135deg, #eff6ff, #ffffff)' }}>
                    <div style={s.heroLabel}>🛣️ 総距離</div>
                    <div style={s.heroValue}>{Math.round(totalKm).toLocaleString()}<span style={s.heroUnit}> km</span></div>
                    <div style={s.heroSub}>
                      日本縦断（約{JAPAN_LENGTH_KM.toLocaleString()}km）の{(totalKm / JAPAN_LENGTH_KM).toFixed(1)}回分 ・ {driveDays}日 ・ {yr.length}回 ・ {formatHours(totalMs)}
                    </div>
                    {(byMode.walk > 0 || byMode.bicycle > 0) && (
                      <div style={s.heroSub}>
                        🚗 {Math.round(byMode.car).toLocaleString()}km{byMode.bicycle > 0 && ` ・ 🚲 ${Math.round(byMode.bicycle).toLocaleString()}km`}{byMode.walk > 0 && ` ・ 🚶 ${Math.round(byMode.walk).toLocaleString()}km`}
                      </div>
                    )}
                  </div>

                  {/* 最長移動日 */}
                  <div style={{ ...s.hero, background: 'linear-gradient(135deg, #fff7ed, #ffffff)' }}>
                    <div style={s.heroLabel}>🏁 最長移動日</div>
                    {day && (
                      <>
                        <div style={s.heroValue}>{formatDayJa(day.day)}<span style={s.heroUnit}> {Math.round(day.km).toLocaleString()} km</span></div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                          {day.routes.map(r => (
                            <button key={r.id} onClick={() => { onShowRoute(r); onClose(); }} style={s.chipBtn} title="地図で開く">
                              {r.name || '（無名）'} <span style={{ color: '#9ca3af' }}>{r.totalDistance.toFixed(0)}km</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  {/* ガソリン代 */}
                  <div style={{ ...s.hero, background: 'linear-gradient(135deg, #f0fdf4, #ffffff)' }}>
                    <div style={s.heroLabel}>⛽ ガソリン代</div>
                    {fuel.estCount > 0 ? (
                      <div style={s.heroValue}>約{formatYen(fuel.est)}<span style={s.heroUnit}> （走った分の目安）</span></div>
                    ) : (
                      <div style={{ ...s.heroValue, fontSize: 18, color: '#9ca3af' }}>目安を出せるルートがありません</div>
                    )}
                    {fuel.fills > 0 && (
                      <div style={s.heroSub}>給油記録の合計 {formatYen(fuel.paid)}（{fuel.fills}回・{Math.round(fuel.liters).toLocaleString()}L）</div>
                    )}
                    {fuel.missing > 0 && (
                      <div style={s.heroSub}>※ 車・燃費・単価が分からない {fuel.missing}件 のルートは目安に入っていません</div>
                    )}
                  </div>

                  {/* 新しく走った道 */}
                  <div style={{ ...s.hero, background: 'linear-gradient(135deg, #faf5ff, #ffffff)' }}>
                    <div style={s.heroLabel}>✨ 新しく走った道</div>
                    {roads == null ? (
                      <div style={{ ...s.heroValue, fontSize: 16, color: '#9ca3af' }}>計算中…</div>
                    ) : (
                      <>
                        <div style={s.heroValue}>{Math.round(roads.km).toLocaleString()}<span style={s.heroUnit}> km</span></div>
                        <div style={s.heroSub}>
                          {roads.firstYear ? '記録を始めた年なので、走った道はすべて新しい道です' : `それまで一度も通ったことのない場所を走った距離（今年の${totalKm > 0 ? Math.round(roads.km / totalKm * 100) : 0}%）`}
                        </div>
                        {roads.paths.length > 0 && (
                          <button
                            onClick={() => { onShowPaths(roads.paths, `${year}年に新しく走った道`); onClose(); }}
                            style={{ ...s.chipBtn, marginTop: 8, background: '#7c3aed', color: '#fff', borderColor: '#7c3aed' }}
                          >🗺 地図で見る</button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* 新しく行った場所 */}
                <div style={{ ...s.card, marginBottom: 14 }}>
                  <div style={s.sectionTitle}>📍 新しく行った場所</div>
                  <div style={{ fontSize: 13, color: '#374151', marginBottom: 10 }}>
                    <strong>初めての都道府県</strong>
                    {newPrefs == null ? <span style={{ color: '#9ca3af' }}> 計算中…</span>
                      : newPrefs.length === 0 ? <span style={{ color: '#9ca3af' }}> なし</span>
                      : (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                          {newPrefs.map(p => (
                            <span key={p.name} style={s.prefChip}>
                              {p.name} <span style={{ color: '#9ca3af', fontWeight: 400 }}>{new Date(p.first).getMonth() + 1}/{new Date(p.first).getDate()}</span>
                            </span>
                          ))}
                        </div>
                      )}
                  </div>
                  <div style={{ fontSize: 13, color: '#374151' }}>
                    <strong>初めて行ったスポット</strong>
                    <span style={{ color: '#9ca3af' }}> {newSpots.length}か所</span>
                    {newSpots.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        {newSpots.map(l => (
                          <span key={l.id} style={s.spotChip}>
                            {l.name} <span style={{ color: '#9ca3af' }}>{new Date(l.firstVisit ?? l.createdAt).getMonth() + 1}/{new Date(l.firstVisit ?? l.createdAt).getDate()}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* 月別 */}
                <div style={s.card}>
                  <div style={s.sectionTitle}>📅 月ごとの距離</div>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 140 }}>
                    {months.map((km, i) => (
                      <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                        <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 3 }}>{km > 0 ? Math.round(km) : ''}</div>
                        <div title={`${i + 1}月: ${Math.round(km)}km`} style={{ width: '100%', height: `${(km / maxMonth) * 100}%`, minHeight: km > 0 ? 3 : 0, background: '#3b82f6', borderRadius: '4px 4px 0 0' }} />
                        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>{i + 1}月</div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 2000 },
  panel: { position: 'fixed', top: 0, left: 360, right: 0, height: '100vh', background: '#f4f6f9', zIndex: 2001, display: 'flex', flexDirection: 'column', boxShadow: '0 4px 32px rgba(0,0,0,0.18)', borderLeft: '1px solid #e8eaed' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 24px', borderBottom: '1px solid #e8eaed', flexShrink: 0, background: '#fff' },
  yearSelect: { fontSize: 16, fontWeight: 700, color: '#1f2937', border: '1.5px solid #e8eaed', borderRadius: 8, padding: '4px 8px', background: '#fff' },
  body: { flex: 1, overflowY: 'auto', padding: 20 },
  card: { background: '#fff', borderRadius: 12, padding: '16px 18px', border: '1px solid #e8eaed' },
  hero: { borderRadius: 14, padding: '18px 20px', border: '1px solid #e8eaed', minHeight: 120 },
  heroLabel: { fontSize: 13, fontWeight: 700, color: '#6b7280', marginBottom: 6 },
  heroValue: { fontSize: 32, fontWeight: 800, color: '#1f2937', lineHeight: 1.2 },
  heroUnit: { fontSize: 14, fontWeight: 600, color: '#6b7280' },
  heroSub: { fontSize: 12, color: '#6b7280', marginTop: 6, lineHeight: 1.5 },
  chipBtn: { fontSize: 12, padding: '4px 10px', border: '1.5px solid #e8eaed', borderRadius: 14, background: '#fff', color: '#374151', cursor: 'pointer' },
  prefChip: { fontSize: 12, fontWeight: 600, padding: '3px 10px', borderRadius: 12, background: '#eef2ff', color: '#4338ca' },
  spotChip: { fontSize: 12, padding: '3px 10px', borderRadius: 12, background: '#f3f4f6', color: '#374151' },
  sectionTitle: { color: '#9ca3af', fontSize: 11, letterSpacing: 1, fontWeight: 700, marginBottom: 10 },
};
