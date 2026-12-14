import type { Route } from '../firebase/data';
import type { ElevationRecords } from '../utils/elevation';

function formatDaySlash(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  return `${y}/${m}/${d}`;
}

// 標高の記録カード（ダッシュボード・年間ふりかえりで共用）
export function ElevationCard({ rec, onShowRoute, title = '⛰ 標高の記録' }: {
  rec: ElevationRecords | null;
  onShowRoute: (route: Route) => void;
  title?: string;
}) {
  const box: React.CSSProperties = { background: 'var(--panel)', borderRadius: 12, padding: '16px 18px', border: '1px solid var(--edge)' };
  const label: React.CSSProperties = { color: 'var(--sub)', fontSize: 11, letterSpacing: 1, fontWeight: 700, marginBottom: 10 };
  if (!rec) return <div style={box}><p style={label}>{title}</p><div style={{ color: 'var(--sub)', fontSize: 13 }}>計算中…</div></div>;
  if (!rec.highest) return <div style={box}><p style={label}>{title}</p><div style={{ color: 'var(--sub)', fontSize: 13 }}>標高データのあるルートがありません</div></div>;
  const h = rec.highest;
  const d = new Date(h.at);
  return (
    <div style={box}>
      <p style={label}>{title}</p>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={{ fontSize: 12, color: 'var(--sub)', minWidth: 92 }}>最高地点</span>
        <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--fg)' }}>{Math.round(h.alt).toLocaleString()}<span style={{ fontSize: 13, color: 'var(--sub)', fontWeight: 600 }}> m</span></span>
        <button onClick={() => onShowRoute(h.route)} title="このルートを地図で開く"
          style={{ fontSize: 12, padding: '3px 10px', border: '1.5px solid var(--edge)', borderRadius: 14, background: 'var(--panel)', color: 'var(--fg)', cursor: 'pointer' }}>
          {d.getFullYear()}/{d.getMonth() + 1}/{d.getDate()} {h.route.name || '（無名）'}
        </button>
      </div>
      {rec.climbDay && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--sub)', minWidth: 92 }}>一番登った日</span>
          <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--fg)' }}>+{Math.round(rec.climbDay.gain).toLocaleString()}<span style={{ fontSize: 13, color: 'var(--sub)', fontWeight: 600 }}> m</span></span>
          <span style={{ fontSize: 12, color: 'var(--sub)' }}>{formatDaySlash(rec.climbDay.day)}（{rec.climbDay.routes.length}ルート）</span>
        </div>
      )}
      <div style={{ fontSize: 11, color: 'var(--sub)' }}>GPSの標高なので数十m程度の誤差があります（標高データのあるルート {rec.routesWithAlt}件）</div>
    </div>
  );
}
