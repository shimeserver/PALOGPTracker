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
  onOpenYearReview: () => void;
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
  onSelect, onDelete, onShowAll, onCreateRoute, onOpenSettings, onOpenCars, onOpenActivity, onOpenPrefs, onOpenGapScan, onOpenStats, onOpenYearReview,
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
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* ツールバー */}
      <div style={{ padding: '10px 16px', borderBottom: '1px solid #e8eaed', display: 'flex', gap: 8, alignItems: 'center' }}>
        {activeCar && (
          <span style={{ flex: 1, fontSize: 12, color: '#2563eb', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            🚗 {activeCar.nickname}
          </span>
        )}
        {!activeCar && <div style={{ flex: 1 }} />}
        <button style={styles.iconBtn} onClick={onOpenYearReview} title="年間ふりかえり（総距離・最長移動日・ガソリン代・新しく走った道）">🎉</button>
        <button style={styles.iconBtn} onClick={onOpenStats} title="走行ダッシュボード（高速走破率・カレンダー・時間帯・車種別）">📊</button>
        <button style={styles.iconBtn} onClick={onOpenGapScan} title="ギャップ点検（飛びが残っているルートを一覧・一括修復）">🩹</button>
        <button style={styles.iconBtn} onClick={onOpenActivity} title="活動統計">🏃</button>
        <button style={styles.iconBtn} onClick={onOpenPrefs} title="都道府県制覇マップ">🗾</button>
        <button style={styles.iconBtn} onClick={onOpenCars} title="愛車管理">{carWarning ? '⚠️' : '🚗'}</button>
        <button style={styles.iconBtn} onClick={() => setShowTagManager(true)} title="タグ管理">🏷️</button>
        <button style={styles.iconBtn} onClick={onOpenSettings} title="設定">⚙️</button>
      </div>

      {/* 全ルート表示 / 新規作成 */}
      <div style={{ padding: '8px 16px', borderBottom: '1px solid #e8eaed', display: 'flex', gap: 8 }}>
        <button
          style={{ ...styles.allRoutesBtn, ...(showAllRoutes ? styles.allRoutesBtnActive : {}), flex: 1, width: 'auto' }}
          onClick={onShowAll}
        >
          🌐 全ルートを地図に表示（{routes.length}件）
        </button>
        <button
          style={{ ...styles.allRoutesBtn, width: 'auto', flexShrink: 0, whiteSpace: 'nowrap' }}
          onClick={onCreateRoute}
          title="ルートを一から作成: スタート地点をクリックし、➕延長で行き先をクリックして道なりに伸ばします"
        >
          ✏️ 作成
        </button>
      </div>

      {/* 複数選択アクションバー */}
      {selectedIds.size > 0 && (
        <div style={styles.actionBar}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ color: '#2563eb', fontSize: 13, fontWeight: 600 }}>{selectedIds.size}件選択中</span>
            <button onClick={() => setSelectedIds(new Set())} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer', fontSize: 12 }}>
              解除
            </button>
          </div>
          {tags.length === 0 ? (
            <p style={{ color: '#9ca3af', fontSize: 12 }}>🏷️ でタグを作成してから割り当てられます</p>
          ) : (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {tags.map(tag => (
                <button
                  key={tag.id}
                  onClick={() => handleAssignTag(tag)}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: `1.5px solid ${tag.color}`, borderRadius: 20, padding: '4px 10px', cursor: 'pointer', fontSize: 12, color: tag.color, fontWeight: 500 }}
                >
                  ● {tag.name}
                </button>
              ))}
              <button
                onClick={handleClearTags}
                style={{ background: '#fff', border: '1.5px solid #e8eaed', borderRadius: 20, padding: '4px 10px', cursor: 'pointer', fontSize: 12, color: '#6b7280' }}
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
            style={{ ...styles.filterInput, flex: '1 1 90px', color: carFilter ? '#2563eb' : '#6b7280', fontWeight: carFilter ? 600 : 400 }}
            title="車両で絞り込み"
          >
            <option value="">🚗 全車両</option>
            {cars.map(c => <option key={c.id} value={c.id}>{c.nickname}</option>)}
          </select>
          <input
            type="date" value={dateFrom} onChange={e => onDateFrom(e.target.value)}
            style={{ ...styles.filterInput, flex: '1 1 110px', color: dateFrom ? '#2563eb' : '#6b7280' }}
            title="この日以降"
          />
          <span style={{ color: '#9ca3af', fontSize: 11 }}>〜</span>
          <input
            type="date" value={dateTo} onChange={e => onDateTo(e.target.value)}
            style={{ ...styles.filterInput, flex: '1 1 110px', color: dateTo ? '#2563eb' : '#6b7280' }}
            title="この日まで"
          />
          {(carFilter || dateFrom || dateTo) && (
            <button
              onClick={() => { onCarFilter(''); onDateFrom(''); onDateTo(''); }}
              style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 12, padding: '2px 4px', fontWeight: 600 }}
              title="フィルタを解除"
            >✕ 解除</button>
          )}
        </div>
        <p style={styles.count}>
          {loading ? '読み込み中...' : `${filtered.length}件`}
          {selectedIds.size > 0 && <span style={{ color: '#f59e0b', marginLeft: 8 }}>{selectedIds.size}件選択</span>}
          {selectedIds.size === 0 && <span style={{ color: '#9ca3af', fontSize: 11, marginLeft: 8 }}>Ctrl+クリックで複数選択</span>}
        </p>
      </div>

      {/* リスト */}
      <div style={{ flex: 1, overflowY: 'auto' }}>
        {!loading && filtered.length === 0 && (
          <p style={{ color: '#9ca3af', textAlign: 'center', marginTop: 40, fontSize: 14, lineHeight: 1.8 }}>
            ルートがありません<br />CSVをインポートしてください
          </p>
        )}
        {filtered.map(route => {
          const isSelected = selectedIds.has(route.id!);
          return (
            <div
              key={route.id}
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
                    style={{ flex: 1, background: '#f8f9fa', border: '1.5px solid #2563eb', borderRadius: 6, padding: '2px 8px', fontSize: 14, color: '#1f2937', outline: 'none', marginRight: 8 }}
                  />
                ) : (
                  <><span style={{ marginRight: 4 }}>
                    {route.mode === 'walk' ? '🚶' : route.mode === 'bicycle' ? '🚲' : '🚗'}
                  </span>
                  <span style={styles.cardName}>{route.name || '（無名）'}</span></>

                )}
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                  {isSelected && <span style={{ fontSize: 14 }}>✓</span>}
                  <span className={route.source === 'imported' ? 'badge-imported' : 'badge-recorded'}>
                    {route.source === 'imported' ? 'インポート' : '記録'}
                  </span>
                  <button style={styles.deleteBtn} onClick={e => startEditName(route, e)} title="名前を変更">✏️</button>
                  <button style={styles.deleteBtn} onClick={e => openEditMode(route, e)} title="モード変更">
                    {route.mode === 'walk' ? '🚶' : route.mode === 'bicycle' ? '🚲' : '🚗'}
                  </button>
                  <button
                    style={styles.deleteBtn}
                    onClick={e => { e.stopPropagation(); onDelete(route); }}
                    title="削除"
                  >🗑</button>
                </div>
              </div>
              <div style={styles.cardDate}>{formatDate(route.startTime)}</div>
              <div style={styles.cardMetrics}>
                <span>📏 {route.totalDistance.toFixed(1)}km</span>
                <span>⚡ {route.avgSpeed.toFixed(0)}km/h</span>
                <span>⏱ {formatDuration(route.startTime, route.endTime)}</span>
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
                        background: tag.color, color: '#fff', border: 'none',
                      }}>
                        {tag.name}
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
            style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', background: '#fff', borderRadius: 14, padding: 24, width: 320, maxHeight: '75vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ color: '#1f2937', fontSize: 16, fontWeight: 700 }}>🏷️ タグ管理</h3>
              <button onClick={() => setShowTagManager(false)} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer', fontSize: 18 }}>✕</button>
            </div>

            {/* 既存タグ一覧 */}
            {tags.length === 0 ? (
              <p style={{ color: '#9ca3af', fontSize: 13, textAlign: 'center', padding: '12px 0' }}>タグがありません</p>
            ) : (
              <div style={{ marginBottom: 16 }}>
                {tags.map(tag => (
                  <div key={tag.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid #f3f4f6' }}>
                    <span style={{ width: 14, height: 14, borderRadius: '50%', background: tag.color, flexShrink: 0, display: 'inline-block' }} />
                    <span style={{ flex: 1, fontSize: 14, color: '#1f2937' }}>{tag.name}</span>
                    <button
                      onClick={() => handleDeleteTag(tag)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 14, padding: '2px 4px' }}
                    >🗑</button>
                  </div>
                ))}
              </div>
            )}

            {/* 新規タグ作成 */}
            <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 16 }}>
              <p style={{ color: '#9ca3af', fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600, marginBottom: 10 }}>新規タグを作成</p>
              <input
                value={newTagName}
                onChange={e => setNewTagName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleCreateTag(); }}
                placeholder="タグ名（例：仕事、プライベート）"
                style={{ width: '100%', background: '#f8f9fa', color: '#1f2937', border: '1.5px solid #e8eaed', borderRadius: 8, padding: '10px 12px', fontSize: 14, outline: 'none', marginBottom: 12, boxSizing: 'border-box' }}
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {TAG_COLORS.map(c => (
                  <button
                    key={c}
                    onClick={() => setNewTagColor(c)}
                    style={{
                      width: 28, height: 28, borderRadius: '50%', background: c, cursor: 'pointer',
                      border: newTagColor === c ? '3px solid #1f2937' : '2px solid transparent',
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
          <div style={{ background: '#fff', borderRadius: 14, padding: 24, width: 320, boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>移動モードを変更</div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
              {([['car', '🚗 車'], ['walk', '🚶 徒歩'], ['bicycle', '🚲 自転車']] as [TrackingMode, string][]).map(([m, label]) => (
                <button key={m} onClick={() => setEditMode(m)}
                  style={{ flex: 1, padding: '8px 4px', borderRadius: 8, border: '1.5px solid', cursor: 'pointer', fontSize: 13, fontWeight: 600, borderColor: editMode === m ? '#2563eb' : '#e8eaed', background: editMode === m ? '#eff6ff' : '#fff', color: editMode === m ? '#2563eb' : '#374151' }}>
                  {label}
                </button>
              ))}
            </div>
            {tags.length > 0 && (
              <>
                <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 8 }}>タグ</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 20 }}>
                  <button onClick={() => setEditTagId(null)}
                    style={{ padding: '4px 12px', borderRadius: 20, border: '1.5px solid', cursor: 'pointer', fontSize: 12, borderColor: !editTagId ? '#2563eb' : '#e8eaed', background: !editTagId ? '#eff6ff' : '#fff', color: !editTagId ? '#2563eb' : '#374151' }}>
                    なし
                  </button>
                  {tags.map(tag => (
                    <button key={tag.id} onClick={() => setEditTagId(tag.id!)}
                      style={{ padding: '4px 12px', borderRadius: 20, border: '2px solid', cursor: 'pointer', fontSize: 12, borderColor: tag.color, background: editTagId === tag.id ? tag.color : '#fff', color: editTagId === tag.id ? '#fff' : '#374151' }}>
                      {tag.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setEditModeRoute(null)} style={{ flex: 1, padding: '9px', background: '#f3f4f6', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: '#374151' }}>キャンセル</button>
              <button onClick={handleSaveMode} disabled={savingMode}
                style={{ flex: 1, padding: '9px', background: '#2563eb', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: '#fff', fontWeight: 600 }}>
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
    width: '100%', background: '#f8f9fa', color: '#1f2937', border: '1.5px solid #e8eaed',
    borderRadius: 8, padding: '8px 12px', fontSize: 14, outline: 'none', marginBottom: 4,
  },
  count: { color: '#9ca3af', fontSize: 12 },
  filterInput: {
    background: '#f8f9fa', border: '1.5px solid #e8eaed', borderRadius: 6,
    padding: '4px 6px', fontSize: 12, outline: 'none', minWidth: 0,
  },
  allRoutesBtn: {
    width: '100%', background: '#f8f9fa', color: '#6b7280',
    border: '1.5px solid #e8eaed', borderRadius: 8, padding: '8px 12px',
    cursor: 'pointer', fontSize: 13, textAlign: 'left',
  },
  allRoutesBtnActive: { background: '#eff6ff', color: '#2563eb', borderColor: '#2563eb' },
  iconBtn: {
    background: '#f8f9fa', color: '#374151',
    border: '1.5px solid #e8eaed', borderRadius: 8,
    padding: '9px 11px', cursor: 'pointer', fontSize: 15, whiteSpace: 'nowrap' as const,
  },
  actionBar: {
    padding: '10px 16px',
    background: '#eff6ff',
    borderBottom: '1px solid #bfdbfe',
  },
  card: {
    padding: '12px 16px', cursor: 'pointer', borderBottom: '1px solid #f3f4f6',
    transition: 'background 0.12s',
  },
  cardSelected: { background: '#eff6ff', borderLeft: '3px solid #2563eb' },
  cardChecked:  { background: '#fefce8', borderLeft: '3px solid #f59e0b' },
  cardHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 },
  cardName: { color: '#1f2937', fontSize: 14, fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 8 },
  cardDate: { color: '#9ca3af', fontSize: 12, marginBottom: 5 },
  cardMetrics: { display: 'flex', gap: 12, color: '#6b7280', fontSize: 12, flexWrap: 'wrap' },
  deleteBtn: {
    background: 'none', border: 'none', cursor: 'pointer', fontSize: 14,
    padding: '2px 4px', borderRadius: 4, opacity: 0.5,
  },
};
