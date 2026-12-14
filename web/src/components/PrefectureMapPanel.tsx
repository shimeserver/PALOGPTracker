import { useEffect, useMemo, useRef, useState } from 'react';
import type { Car, Route, TagDef } from '../firebase/data';
import { cachedPrefsByRoute } from '../utils/prefectures';
import { prefecturePaths, territory } from '../../../shared/src/exploration';

interface Props {
  open: boolean;
  onClose: () => void;
  routes: Route[];
  cars: Car[];
  tags: TagDef[];
}

export default function PrefectureMapPanel({ open, onClose, routes, cars, tags }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, select] = useState('');
  const [hover, setHover] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    if (open) el.showModal();
    return () => el.close();
  }, [open]);

  const vehicles = cars.filter(c => c.tagId && c.vehicleType !== 'bicycle');
  const vehicle = vehicles.find(c => c.id === id);
  const { paths, viewBox } = useMemo(prefecturePaths, []);
  const records = useMemo(() => {
    if (!open) return [];
    const byRoute = cachedPrefsByRoute(routes);
    return routes.map(route => ({ route, prefs: byRoute.get(route.id!) ?? [] }));
  }, [open, routes]);
  const { visited, elsewhere } = useMemo(() => territory(records, vehicle, tags), [records, vehicle, tags]);
  const incomplete = routes.some(r => (r.pointCount ?? 0) > (r.points?.length ?? 0));
  const status = (name: string) => visited.has(name) ? '訪問済み' : elsewhere.includes(name) ? 'この車では未訪問' : '未訪問';
  return <dialog className="territory" ref={dialog} onCancel={onClose}
    onClick={e => { if (e.target === dialog.current) onClose(); }} aria-label="都道府県制覇">
    <section>
      <header>
        <div><div className="eyebrow">EXPLORATION</div><h2>都道府県制覇</h2></div>
        <button aria-label="閉じる" onClick={onClose}>×</button>
      </header>
      <div className="choices">
        {[{ id: '', nickname: '全体' }, ...vehicles].map(c =>
          <button key={c.id} aria-pressed={c.id === (vehicle?.id ?? '')} onClick={() => select(c.id)}>{c.nickname}</button>)}
      </div>
      <div className="atlas">
        <div className="atlas-count"><strong>{visited.size}</strong> / 47
          {hover && <div>{hover}　{status(hover)}</div>}
        </div>
        <svg viewBox={viewBox} aria-label="都道府県ごとの訪問状況" onMouseLeave={() => setHover('')}>
          {paths.map(({ name, d }) => <path key={name} d={d}
            fill={visited.has(name) ? 'var(--accent)' : elsewhere.includes(name) ? 'var(--sub)' : 'var(--edge)'}
            stroke="var(--panel)" strokeWidth={0.02}
            onMouseEnter={() => setHover(name)} onClick={() => setHover(name)} />)}
        </svg>
      </div>
      <div className="visited">訪問済み　{[...visited].join('・') || 'なし'}</div>
      {!!elsewhere.length && <p>この車では未訪問　{elsewhere.join('・')}</p>}
      {incomplete && <p role="status">GPS点を読み込めたルートのみ集計しています。</p>}
      <small>全期間の記録が対象です。全体はすべての移動、愛車別は車タグのついたドライブで判定します。県境付近は誤差があります。</small>
    </section>
  </dialog>;
}
