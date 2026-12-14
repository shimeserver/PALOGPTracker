import { Icon } from './Cockpit';
import { useRef, useState } from 'react';
import type { Route, TagDef, TrackingMode } from '../firebase/data';
import { createTag, deleteTag, updateRouteTags, updateRouteName, updateRouteMode } from '../firebase/data';

const TAG_COLORS = ['#ef4444','#f97316','#f59e0b','#22c55e','#2563eb','#8b5cf6','#ec4899','#06b6d4'];

import type { Car } from '../firebase/data';
import { formatYen, fuelCostTitle, type FuelCostEstimate } from '../utils/carMetrics';

interface Props {
  userId: string;
  routes: Route[];
  loading: boolean;
  selectedRoute: Route | null;
  showAllRoutes: boolean;
  onSelect: (route: Route) => void;
  onDelete: (route: Route) => void;
  onShowAll: () => void;
  onCreateRoute: () => void;
  onOpenSettings: () => void;
  onOpenCars: () => void;
  onOpenActivity: () => void;
  onOpenPrefs: () => void;
  onOpenGapScan: () => void;
  onOpenStats: () => void;
  carWarning?: boolean;
  tags: TagDef[];
  onUpdateRoute: (route: Route) => void;
  onTagsChange: () => void;
  activeCar: Car | null;
  // 車両・日付フィルタ（状態はMainPageが持ち、一覧と全ルート表示の両方に効く）
  cars: Car[];
  carFilter: string;
  dateFrom: string;
  dateTo: string;
  onCarFilter: (id: string) => void;
  onDateFrom: (d: string) => void;
  onDateTo: (d: string) => void;
  // ガソリン代の目安（車・燃費・単価が揃わなければ null）
  fuelCostOf?: (route: Route) => FuelCostEstimate | null;
}

function formatDate(ms: number) {
  return new Date(ms).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' });
}
function formatDuration(start: number, end: number) {
  const mins = Math.round((end - start) / 60000);
  return mins < 60 ? `${mins}分` : `${Math.floor(mins / 60)}h${mins % 60}m`;
}

export default function RoutesPanel({
  userId, routes, loading, selectedRoute, showAllRoutes,
  onSelect, onDelete, onShowAll, onCreateRoute, onOpenSettings, onOpenCars, onOpenActivity, onOpenPrefs, onOpenGapScan, onOpenStats,
  tags, onUpdateRoute, onTagsChange, activeCar, carWarning,
  cars, carFilter, dateFrom, dateTo, onCarFilter, onDateFrom, onDateTo, fuelCostOf,
}: Props) {
  const [search, setSearch]               = useState('');
  const [editingId, setEditingId]         = useState<string | null>(null);
  const [editingName, setEditingName]     = useState('');
  const editInputRef                      = useRef<HTMLInputElement>(null);
  const [selectedIds, setSelectedIds]     = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  const [showTagManager, setShowTagManager] = useState(false);
  const [newTagName, setNewTagName]   = useState('');
  const [newTagColor, setNewTagColor] = useState(TAG_COLORS[4]);
  const [creatingTag, setCreatingTag] = useState(false);
  const [editModeRoute, setEditModeRoute] = useState<Route | null>(null);
  const [editMode, setEditMode] = useState<TrackingMode>('car');
  const [editTagId, setEditTagId] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState(false);

  const startEditName = (route: Route, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(route.id!);
    setEditingName(route.name);
    setTimeout(() => editInputRef.current?.select(), 30);
  };

  const saveEditName = async (route: Route) => {
    const name = editingName.trim();
    if (name && name !== route.name) {
      await updateRouteName(route.id!, name);
      onUpdateRoute({ ...route, name });
    }
    setEditingId(null);
  };

  const handleRouteClick = (route: Route, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+クリック：トグル選択
      setSelectedIds(prev => {
        const next = new Set(prev);
        if (next.has(route.id!)) next.delete(route.id!);
        else next.add(route.id!);
        return next;
      });
      setLastClickedId(route.id!);
    } else if (e.shiftKey && lastClickedId) {
      // Shift+クリック：範囲選択
      const ids = filtered.map(r => r.id!);
      const a = ids.indexOf(lastClickedId);
      const b = ids.indexOf(route.id!);
      if (a !== -1 && b !== -1) {
        const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
        setSelectedIds(new Set(ids.slice(lo, hi + 1)));
      }
    } else {
      // 通常クリック
      setSelectedIds(new Set());
      setLastClickedId(route.id!);
      onSelect(route);
    }
  };

  const handleAssignTag = async (tag: TagDef) => {
    // 検索で非表示中のルートに誤ってタグを付けないよう、表示中(filtered)のみを対象にする
    const targets = filtered.filter(r => selectedIds.has(r.id!));
    await Promise.all(targets.map(r => {
      if (r.tags.includes(tag.id!)) return Promise.resolve();
      const newTags = [...r.tags, tag.id!];
      return updateRouteTags(r.id!, newTags).then(() => onUpdateRoute({ ...r, tags: newTags }));
    }));
    setSelectedIds(new Set());
  };

  const handleClearTags = async () => {
    const targets = filtered.filter(r => selectedIds.has(r.id!));
    if (targets.length === 0) return;
    if (!confirm(`${targets.length}件のルートからタグをすべて削除しますか？`)) return;
    await Promise.all(targets.map(r =>
      updateRouteTags(r.id!, []).then(() => onUpdateRoute({ ...r, tags: [] }))
    ));
    setSelectedIds(new Set());
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;
    setCreatingTag(true);
    try {
      await createTag({ userId, name: newTagName.trim(), color: newTagColor });
      setNewTagName('');
      onTagsChange();
    } finally {
      setCreatingTag(false);
    }
  };

  const openEditMode = (route: Route, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditModeRoute(route);
    setEditMode((route.mode ?? 'car') as TrackingMode);
    setEditTagId(route.tags[0] ?? null);
  };

  const handleSaveMode = async () => {
    if (!editModeRoute?.id) return;
    setSavingMode(true);
    try {
      const newTags = editTagId ? [editTagId] : [];
      await updateRouteMode(editModeRoute.id, editMode, newTags);
      onUpdateRoute({ ...editModeRoute, mode: editMode, tags: newTags });
      setEditModeRoute(null);
    } finally {
      setSavingMode(false);
    }
  };

  const handleDeleteTag = async (tag: TagDef) => {
    if (!confirm(`タグ「${tag.name}」を削除しますか？\n（ルートのタグ割り当ては別途解除が必要です）`)) return;
    await deleteTag(tag.id!);
    onTagsChange();
  };

  const filtered = routes.filter(r => {
    const nameMatch = r.name.toLowerCase().includes(search.toLowerCase());
    const tagMatch = r.tags.some(tagId => {
      const tag = tags.find(t => t.id === tagId);
      return tag?.name.toLowerCase().includes(search.toLowerCase());
    });
    return nameMatch || tagMatch;
  });

  return (
    <div className="route-column" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="log-actions">
        <div className="log-totals">
          <div>
            <div className="eyebrow">表示中の走行距離</div>
            <strong>{loading ? '—' : filtered.reduce((km, r) => km + r.totalDistance, 0)
              .toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</strong> km
          </div>
          <div className="log-links">
            <button onClick={onShowAll} aria-pressed={showAllRoutes} title="全ルートを地図に表示"><Icon name="routes" />全{routes.length}件</button>
            <button onClick={onCreateRoute} title="地図をクリックしてルートを作成">＋ 作成</button>
          </div>
        </div>
        {activeCar && <button className="current-car" onClick={onOpenCars}><Icon name="car" size={14} />選択中　{activeCar.nickname}</button>}
        <div className="tools">
          <button onClick={onOpenStats} title="走行ダッシュボード"><Icon name="stats" />実績</button>
          <button onClick={onOpenPrefs} title="都道府県制覇マップ"><Icon name="map" />制覇</button>
          <button onClick={onOpenCars} title={activeCar ? '愛車管理 · ' + activeCar.nickname : '愛車管理'}>
            <Icon name="car" />{carWarning ? '愛車 ⚠' : '愛車'}</button>
          <button onClick={onOpenActivity} title="活動統計"><Icon name="activity" />活動</button>
          <button onClick={() => setShowTagManager(true)} title="タグ管理"><Icon name="tag" />タグ</button>
          <button onClick={onOpenGapScan} title="ギャップ点検"><Icon name="scan" />点検</button>
          <button onClick={onOpenSettings} title="設定"><Icon name="settings" />設定</button>
        </div>
      </div>

      {/* 複数選択アクションバー */}
      {selectedIds.size > 0 && (
        <div style={styles.actionBar}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ color: 'var(--accent)', fontSize: 13, fontWeight: 600 }}>{selectedIds.size}件選択中</span>
            <button onClick={() => setSelectedIds(new Set())} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 12 }}>
              解除
            </button>
          </div>
          {tags.length === 0 ? (
            <p style={{ color: 'var(--sub)', fontSize: 12 }}>「タグ」でタグを作成してから割り当てられます</p>
          ) : (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {tags.map(tag => (
                <button
                  key={tag.id}
                  onClick={() => handleAssignTag(tag)}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'var(--panel)', border: `1.5px solid ${tag.color}`, borderRadius: 20, padding: '4px 10px', cursor: 'pointer', fontSize: 12, color: tag.color, fontWeight: 500 }}
                >
                  ● {tag.name}
                </button>
              ))}
              <button
                onClick={handleClearTags}
                style={{ background: 'var(--panel)', border: '1.5px solid var(--edge)', borderRadius: 20, padding: '4px 10px', cursor: 'pointer', fontSize: 12, color: 'var(--sub)' }}
              >
                🗑 タグをクリア
              </button>
            </div>
          )}
        </div>
      )}

      {/* 検索 */}
      <div style={{ padding: '8px 16px 4px' }}>
        <input
          style={styles.search} placeholder="ルートやタグ名を検索..."
          value={search} onChange={e => setSearch(e.target.value)}
        />
        {/* 車両・日付フィルタ（全ルート表示にも効く） */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
          <select
            value={carFilter}
            onChange={e => onCarFilter(e.target.value)}
            style={{ ...styles.filterInput, flex: '1 1 90px', color: carFilter ? 'var(--accent)' : 'var(--sub)', fontWeight: carFilter ? 600 : 400 }}
            title="車両で絞り込み"
          >
            <option value="">全車両</option>
            {cars.map(c => <option key={c.id} value={c.id}>{c.nickname}</option>)}
          </select>
          <input
            type="date" value={dateFrom} onChange={e => onDateFrom(e.target.value)}
            style={{ ...styles.filterInput, flex: '1 1 110px', color: dateFrom ? 'var(--accent)' : 'var(--sub)' }}
            title="この日以降"
          />
          <span style={{ color: 'var(--sub)', fontSize: 11 }}>〜</span>
          <input
            type="date" value={dateTo} onChange={e => onDateTo(e.target.value)}
            style={{ ...styles.filterInput, flex: '1 1 110px', color: dateTo ? 'var(--accent)' : 'var(--sub)' }}
            title="この日まで"
          />
          {(carFilter || dateFrom || dateTo) && (
            <button
              onClick={() => { onCarFilter(''); onDateFrom(''); onDateTo(''); }}
              style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: 12, padding: '2px 4px', fontWeight: 600 }}
              title="フィルタを解除"
            >✕ 解除</button>
          )}
        </div>
        <p style={styles.count}>
          {loading ? '読み込み中...' : `${filtered.length}件`}
          {selectedIds.size > 0 && <span style={{ color: '#f59e0b', marginLeft: 8 }}>{selectedIds.size}件選択</span>}
          {selectedIds.size === 0 && <span style={{ color: 'var(--sub)', fontSize: 11, marginLeft: 8 }}>Ctrl+クリックで複数選択</span>}
        </p>
      </div>

      {/* リスト */}
      <div style={{ flex: 1, overflowY: 'auto' }}>
        {!loading && filtered.length === 0 && (
          <p style={{ color: 'var(--sub)', textAlign: 'center', marginTop: 40, fontSize: 14, lineHeight: 1.8 }}>
            {routes.length ? '該当するルートがありません' : 'アプリで記録するか、設定からルートをインポートしてください'}
          </p>
        )}
        {filtered.map(route => {
          const isSelected = selectedIds.has(route.id!);
          return (
            <div
              key={route.id} className="trip"
              style={{
                ...styles.card,
                ...(selectedRoute?.id === route.id && !isSelected ? styles.cardSelected : {}),
                ...(isSelected ? styles.cardChecked : {}),
              }}
              onClick={e => handleRouteClick(route, e)}
            >
              <div style={styles.cardHeader}>
                {editingId === route.id ? (
                  <input
                    ref={editInputRef}
                    value={editingName}
                    onChange={e => setEditingName(e.target.value)}
                    onBlur={() => saveEditName(route)}
                    onKeyDown={e => { if (e.key === 'Enter') saveEditName(route); if (e.key === 'Escape') setEditingId(null); }}
                    onClick={e => e.stopPropagation()}
                    style={{ flex: 1, background: 'var(--box)', border: '1.5px solid var(--accent)', borderRadius: 6, padding: '2px 8px', fontSize: 14, color: 'var(--fg)', outline: 'none', marginRight: 8 }}
                  />
                ) : (
                  <span style={styles.cardName}>{route.name || '（無名）'}</span>

                )}
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                  {isSelected && <span style={{ fontSize: 14 }}>✓</span>}
                  <span className={route.source === 'imported' ? 'badge-imported' : 'badge-recorded'}>
                    {route.source === 'imported' ? 'インポート' : '記録'}
                  </span>
                  <button style={styles.deleteBtn} onClick={e => startEditName(route, e)} title="名前を変更"><Icon name="edit" size={15}/></button>
                  <button style={styles.deleteBtn} onClick={e => openEditMode(route, e)} title="モード変更">
                    {route.mode === 'walk' ? '🚶' : route.mode === 'bicycle' ? '🚲' : <Icon name="car" size={16}/>}
                  </button>
                  <button
                    style={styles.deleteBtn}
                    onClick={e => { e.stopPropagation(); onDelete(route); }}
                    title="削除"
                  ><Icon name="trash" size={15}/></button>
                </div>
              </div>
              <div style={styles.cardDate}>{formatDate(route.startTime)}</div>
              <div style={styles.cardMetrics}>
                <span><b>{route.totalDistance.toFixed(1)}</b> km</span>
                <span>平均 {route.avgSpeed.toFixed(0)} km/h</span>
                <span>{formatDuration(route.startTime, route.endTime)}</span>
                {(() => {
                  const fc = fuelCostOf?.(route);
                  return fc ? <span title={fuelCostTitle(fc)}>⛽ 約{formatYen(fc.yen)}</span> : null;
                })()}
              </div>
              {route.tags.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                  {route.tags.map(tagId => {
                    const tag = tags.find(t => t.id === tagId);
                    if (!tag) return null;
                    return (
                      <span key={tagId} style={{
                        fontSize: 11, fontWeight: 500, padding: '2px 8px', borderRadius: 20,
                        background: 'var(--box)', color: 'var(--fg)', border: '1px solid var(--edge)',
                      }}>
                        <span style={{ color: tag.color }}>●</span> {tag.name}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* タグ管理モーダル */}
      {showTagManager && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.3)' }}
          onClick={() => setShowTagManager(false)}
        >
          <div
            style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', background: 'var(--panel)', borderRadius: 14, padding: 24, width: 320, maxHeight: '75vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ color: 'var(--fg)', fontSize: 16, fontWeight: 700 }}>🏷️ タグ管理</h3>
              <button onClick={() => setShowTagManager(false)} style={{ background: 'none', border: 'none', color: 'var(--sub)', cursor: 'pointer', fontSize: 18 }}>✕</button>
            </div>

            {/* 既存タグ一覧 */}
            {tags.length === 0 ? (
              <p style={{ color: 'var(--sub)', fontSize: 13, textAlign: 'center', padding: '12px 0' }}>タグがありません</p>
            ) : (
              <div style={{ marginBottom: 16 }}>
                {tags.map(tag => (
                  <div key={tag.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--edge)' }}>
                    <span style={{ width: 14, height: 14, borderRadius: '50%', background: tag.color, flexShrink: 0, display: 'inline-block' }} />
                    <span style={{ flex: 1, fontSize: 14, color: 'var(--fg)' }}>{tag.name}</span>
                    <button
                      onClick={() => handleDeleteTag(tag)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--sub)', fontSize: 14, padding: '2px 4px' }}
                    >🗑</button>
                  </div>
                ))}
              </div>
            )}

            {/* 新規タグ作成 */}
            <div style={{ borderTop: '1px solid var(--edge)', paddingTop: 16 }}>
              <p style={{ color: 'var(--sub)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600, marginBottom: 10 }}>新規タグを作成</p>
              <input
                value={newTagName}
                onChange={e => setNewTagName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleCreateTag(); }}
                placeholder="タグ名（例：仕事、プライベート）"
                style={{ width: '100%', background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--edge)', borderRadius: 8, padding: '10px 12px', fontSize: 14, outline: 'none', marginBottom: 12, boxSizing: 'border-box' }}
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {TAG_COLORS.map(c => (
                  <button
                    key={c}
                    onClick={() => setNewTagColor(c)}
                    style={{
                      width: 28, height: 28, borderRadius: '50%', background: c, cursor: 'pointer',
                      border: newTagColor === c ? '3px solid var(--fg)' : '2px solid transparent',
                      outline: newTagColor === c ? '2px solid #fff' : 'none',
                      outlineOffset: -4,
                    }}
                  />
                ))}
              </div>
              <button
                className="btn-primary"
                style={{ width: '100%', padding: '10px' }}
                onClick={handleCreateTag}
                disabled={creatingTag || !newTagName.trim()}
              >
                {creatingTag ? '作成中...' : '作成'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* モード変更モーダル */}
      {editModeRoute && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setEditModeRoute(null)}>
          <div style={{ background: 'var(--panel)', borderRadius: 14, padding: 24, width: 320, boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>移動モードを変更</div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
              {([['car', '🚗 車'], ['walk', '🚶 徒歩'], ['bicycle', '🚲 自転車']] as [TrackingMode, string][]).map(([m, label]) => (
                <button key={m} onClick={() => setEditMode(m)}
                  style={{ flex: 1, padding: '8px 4px', borderRadius: 8, border: '1.5px solid', cursor: 'pointer', fontSize: 13, fontWeight: 600, borderColor: editMode === m ? 'var(--accent)' : 'var(--edge)', background: editMode === m ? 'var(--tint)' : 'var(--panel)', color: editMode === m ? 'var(--accent)' : 'var(--fg)' }}>
                  {label}
                </button>
              ))}
            </div>
            {tags.length > 0 && (
              <>
                <div style={{ fontSize: 12, color: 'var(--sub)', marginBottom: 8 }}>タグ</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 20 }}>
                  <button onClick={() => setEditTagId(null)}
                    style={{ padding: '4px 12px', borderRadius: 20, border: '1.5px solid', cursor: 'pointer', fontSize: 12, borderColor: !editTagId ? 'var(--accent)' : 'var(--edge)', background: !editTagId ? 'var(--tint)' : 'var(--panel)', color: !editTagId ? 'var(--accent)' : 'var(--fg)' }}>
                    なし
                  </button>
                  {tags.map(tag => (
                    <button key={tag.id} onClick={() => setEditTagId(tag.id!)}
                      style={{ padding: '4px 12px', borderRadius: 20, border: '2px solid', cursor: 'pointer', fontSize: 12, borderColor: tag.color, background: editTagId === tag.id ? tag.color : 'var(--panel)', color: editTagId === tag.id ? '#fff' : 'var(--fg)' }}>
                      {tag.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setEditModeRoute(null)} style={{ flex: 1, padding: '9px', background: 'var(--box)', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: 'var(--fg)' }}>キャンセル</button>
              <button onClick={handleSaveMode} disabled={savingMode}
                style={{ flex: 1, padding: '9px', background: 'var(--accent)', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: 'var(--ink)', fontWeight: 600 }}>
                {savingMode ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  search: {
    width: '100%', background: 'var(--box)', color: 'var(--fg)', border: '1.5px solid var(--edge)',
    borderRadius: 8, padding: '8px 12px', fontSize: 14, outline: 'none', marginBottom: 4,
  },
  count: { color: 'var(--sub)', fontSize: 12 },
  filterInput: {
    background: 'var(--box)', border: '1.5px solid var(--edge)', borderRadius: 6,
    padding: '4px 6px', fontSize: 12, outline: 'none', minWidth: 0,
  },
  actionBar: {
    padding: '10px 16px',
    background: 'var(--tint)',
    borderBottom: '1px solid var(--line)',
  },
  card: {
    padding: '12px 16px', cursor: 'pointer', borderBottom: '1px solid var(--edge)',
    transition: 'background 0.12s',
  },
  cardSelected: { background: 'var(--tint)', borderLeft: '3px solid var(--accent)' },
  cardChecked:  { background: 'var(--warn-bg)', borderLeft: '3px solid #f59e0b' },
  cardHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 },
  cardName: { color: 'var(--fg)', fontSize: 15, fontWeight: 650, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 8 },
  cardDate: { color: 'var(--sub)', fontSize: 12, marginBottom: 5 },
  cardMetrics: { display: 'flex', gap: 12, color: 'var(--sub)', fontSize: 12, flexWrap: 'wrap' },
  deleteBtn: {
    background: 'none', border: 'none', cursor: 'pointer', fontSize: 14,
    padding: '2px 4px', borderRadius: 4, color: 'var(--sub)',
  },
};
