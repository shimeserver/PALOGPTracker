import { Appearance, Brand, Icon } from '../components/Cockpit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { signOut, type User } from 'firebase/auth';
import { auth } from '../firebase/config';
import RoutesPanel from '../components/RoutesPanel';
import RouteMapView from '../components/RouteMapView';
import LandmarksPanel from '../components/LandmarksPanel';
import SettingsPanel from '../components/SettingsPanel';
import CarsPanel from '../components/CarsPanel';
import ActivityPanel from '../components/ActivityPanel';
import PrefectureMapPanel from '../components/PrefectureMapPanel';
import GapScanPanel from '../components/GapScanPanel';
import StatsPanel from '../components/StatsPanel';
import SegmentsPanel, { type SegmentOverlay } from '../components/SegmentsPanel';
import { getUserRoutes, getRoute, deleteRoute, getUserTags, hydrateRoutePoints, getUserCars, getFuelLogs } from '../firebase/data';
import { getCachedPoints, putCachedPoints, deleteCachedPoints, clearPointsCache } from '../utils/pointsCache';
import { completePoints } from '../../../shared/src/routePoints';
import type { Route, TagDef, Car, FuelLog } from '../firebase/data';
import { buildFuelProfiles, estimateFuelCost, type MaintDueItem } from '../utils/carMetrics';
import type { MapSettings } from '../components/SettingsPanel';
import type { RouteMapViewHandle } from '../components/RouteMapView';
import type { Landmark } from '../firebase/data';

type Tab = 'routes' | 'landmarks' | 'segments';

interface Props { user: User; }

const DEFAULT_SETTINGS: MapSettings = { tileKey: 'roadmap', colorMode: 'solid', lineWidth: 5 };

export default function MainPage({ user }: Props) {
  const [tab, setTab]                       = useState<Tab>('routes');
  const [routes, setRoutes]                 = useState<Route[]>([]);
  const [routesLoading, setRoutesLoading]   = useState(true);
  const [selectedId, setSelectedId] = useState<string>();
  const setSelectedRoute = useCallback((r: Route | null) => setSelectedId(r?.id), []);
  const selectedRoute = routes.find(r => r.id === selectedId) ?? null;
  const waiting = selectedRoute && !completePoints(selectedRoute.points, selectedRoute.pointCount);
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const generation = useRef(0);
  const [showAllRoutes, setShowAllRoutes]   = useState(false);
  const [mapSettings, setMapSettings]       = useState<MapSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen]     = useState(false);
  const [carsOpen, setCarsOpen]             = useState(false);
  const [activityOpen, setActivityOpen]     = useState(false);
  const [prefsOpen, setPrefsOpen]           = useState(false);
  const [gapScanOpen, setGapScanOpen]       = useState(false);
  const [statsOpen, setStatsOpen]           = useState(false);
  // 地図への重ね表示（年間ふりかえりの「新しく走った道」）
  const [highlightPaths, setHighlightPaths] = useState<{ key: string; label: string; paths: { lat: number; lng: number }[][] } | null>(null);
  // ルート絞り込み（車両・日付）。一覧と「全ルート表示」の両方に効く
  const [carFilter, setCarFilter]           = useState<string>('');   // Car.id
  const [dateFrom, setDateFrom]             = useState<string>('');   // YYYY-MM-DD
  const [dateTo, setDateTo]                 = useState<string>('');
  const [landmarkCount, setLandmarkCount]   = useState(0);
  const [tags, setTags]                     = useState<TagDef[]>([]);
  const [cars, setCars]                     = useState<Car[]>([]);
  const [activeCar, setActiveCar]           = useState<Car | null>(null);
  const [carWarning, setCarWarning]         = useState(false);
  const [mapRightClickCb, setMapPickCallback] = useState<((lat: number, lng: number, placeId?: string) => void) | null>(null);
  const [mapPickHint, setMapPickHint] = useState<string | undefined>(undefined);
  // 区間タイム: 地図に出す円とハイライト（区間タブを開いている間だけ表示）
  const [segmentOverlay, setSegmentOverlay] = useState<SegmentOverlay | null>(null);
  // ルート新規作成の開始要求（値が変わるたびに地図側が作成モードに入る）
  const [createToken, setCreateToken] = useState(0);
  const [pinDragMode, setPinDragMode] = useState<{ id: string; originalLat: number; originalLng: number; onDragEnd: (lat: number, lng: number) => void } | null>(null);
  const mapViewRef = useRef<RouteMapViewHandle>(null);
  // 整備の時期（CarsPanel が計算して通知）。✕で今回の起動中だけ隠せる
  const [maintDue, setMaintDue] = useState<MaintDueItem[]>([]);
  const [maintBannerHidden, setMaintBannerHidden] = useState(false);
  // ガソリン代の目安用: 全車の給油記録（愛車パネルを閉じた時・地図から給油記録した時に読み直す）
  const [fuelLogsByCar, setFuelLogsByCar] = useState<Record<string, FuelLog[]>>({});
  const [fuelReload, setFuelReload] = useState(0);

  // チャンク形式ルートの points をバックグラウンドで補充（一覧表示は先に出す）。
  // IndexedDBキャッシュ優先: 点列が変わっていないルートはFirestore読み取りゼロで即復元。
  const reloadRoutes = useCallback(() => {
    const request = ++generation.current;
    setRoutesLoading(true);
    void getUserRoutes(user.uid).then(list => {
      if (request !== generation.current) return;
      setRoutes(list);
      setRoutesLoading(false);
      setFailed(new Set());
      return hydrateRoutePoints(list, (routeId, points) => {
        if (request !== generation.current) return;
        setRoutes(prev => prev.map(r => r.id === routeId ? { ...r, points } : r));
      }, {
        get: getCachedPoints,
        put: (r, points) => request === generation.current ? putCachedPoints(r, points) : Promise.resolve(),
      }, id => {
        if (request === generation.current) setFailed(prev => new Set(prev).add(id));
      });
    }).catch(() => { if (request === generation.current) setRoutesLoading(false); });
  }, [user.uid]);

  const retryRoute = async (id: string) => {
    const request = generation.current;
    setFailed(prev => { const next = new Set(prev); next.delete(id); return next; });
    try {
      const fresh = await getRoute(id);
      if (!fresh) throw new Error('ルートが見つかりません');
      if (request !== generation.current) return;
      setRoutes(prev => prev.map(r => r.id === id ? fresh : r));
      void putCachedPoints(fresh, fresh.points);
    } catch {
      if (request === generation.current) setFailed(prev => new Set(prev).add(id));
    }
  };

  useEffect(() => {
    reloadRoutes();
    getUserTags(user.uid).then(setTags);
    getUserCars(user.uid).then(setCars).catch(() => {}); // 車両フィルタ用（CarsPanelを開かなくても必要）
    return () => { generation.current++; };
  }, [user.uid, reloadRoutes]);

  const carIdsKey = cars.map(c => c.id).join(',');
  useEffect(() => {
    if (!carIdsKey) return;
    let alive = true;
    Promise.all(cars.map(c => getFuelLogs(c.id).then(logs => [c.id, logs] as const).catch(() => [c.id, [] as FuelLog[]] as const)))
      .then(pairs => { if (alive) setFuelLogsByCar(Object.fromEntries(pairs)); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carIdsKey, fuelReload]);
  const fuelProfiles = useMemo(() => buildFuelProfiles(cars, fuelLogsByCar, routes, tags), [cars, fuelLogsByCar, routes, tags]);
  const fuelCostOf = useCallback((r: Route) => estimateFuelCost(r, cars, tags, fuelProfiles), [cars, tags, fuelProfiles]);
  const reloadFuelLogs = useCallback(() => setFuelReload(n => n + 1), []);

  // 車両・日付フィルタを適用した表示対象ルート（一覧・全ルート表示の両方で使用）
  const visibleRoutes = useMemo(() => {
    let list = routes;
    if (carFilter) {
      const car = cars.find(c => c.id === carFilter);
      const carTagName = car?.tagId ? tags.find(t => t.id === car.tagId)?.name : undefined;
      list = list.filter(r => car?.tagId && r.tags.some(id =>
        id === car.tagId || (carTagName != null && tags.find(t => t.id === id)?.name === carTagName)
      ));
    }
    if (dateFrom) {
      const from = new Date(dateFrom).getTime();
      if (!isNaN(from)) list = list.filter(r => r.startTime >= from);
    }
    if (dateTo) {
      const to = new Date(dateTo).getTime() + 86400000; // 終了日を含む
      if (!isNaN(to)) list = list.filter(r => r.startTime < to);
    }
    return list;
  }, [routes, carFilter, dateFrom, dateTo, cars, tags]);

  const reloadTags = () => getUserTags(user.uid).then(setTags);

  const handleDelete = async (route: Route) => {
    if (!confirm(`「${route.name || '（無名）'}」を削除しますか？`)) return;
    await deleteRoute(route.id!);
    deleteCachedPoints(route.id!).catch(() => {});
    setRoutes(r => r.filter(x => x.id !== route.id));
    if (selectedRoute?.id === route.id) setSelectedRoute(null);
  };

  const handleUpdateRoute = (route: Route) => {
    setRoutes(prev => prev.map(r => r.id === route.id ? route : r));
    // 修復・区間修正後の点列をキャッシュにも反映（次回起動時の再フェッチを防ぐ）
    void putCachedPoints(route, route.points);
  };

  const startCreateRoute = () => {
    setShowAllRoutes(false);
    setSelectedRoute(null);
    setTab('routes');
    setCreateToken(t => t + 1);
  };

  // 地図で一から作成したルートが保存された: 一覧に加えて選択状態にする
  const handleRouteCreated = (route: Route) => {
    setRoutes(prev => [route, ...prev.filter(r => r.id !== route.id)].sort((a, b) => b.startTime - a.startTime));
    setSelectedRoute(route);
    setShowAllRoutes(false);
    void putCachedPoints(route, route.points);
  };

  const handleFocusLandmark = (lm: Landmark) => {
    mapViewRef.current?.focusLandmark(lm.lat, lm.lng, lm.id!);
  };

  const startMapPickMode = (cb: (lat: number, lng: number, placeId?: string) => void) => {
    setMapPickHint(undefined);
    setMapPickCallback(() => cb);
  };
  const stopMapPickMode = useCallback(() => { setMapPickCallback(null); setMapPickHint(undefined); }, []);
  // 区間タブ用: 案内文つきの地図クリック待ち
  const startSegmentPick = useCallback((hint: string, cb: (lat: number, lng: number, placeId?: string) => void) => {
    setMapPickHint(hint);
    setMapPickCallback(() => cb);
  }, []);
  const showRouteOnMap = useCallback((r: Route) => { setSelectedRoute(r); setShowAllRoutes(false); setHighlightPaths(null); }, []);

  const startPinDragMode = (id: string, originalLat: number, originalLng: number, onDragEnd: (lat: number, lng: number) => void) => {
    setPinDragMode({ id, originalLat, originalLng, onDragEnd });
  };
  const stopPinDragMode = () => setPinDragMode(null);
  // タブ切替時にドラッグモードをリセット（マーカーを元の位置に戻す）
  const handleTabChange = (next: Tab) => {
    if (next !== 'landmarks' && pinDragMode) {
      mapViewRef.current?.revertLandmarkPosition(pinDragMode.id, pinDragMode.originalLat, pinDragMode.originalLng);
      setPinDragMode(null);
    }
    setTab(next);
  };
  const revertLandmarkPosition = (id: string, lat: number, lng: number) => {
    mapViewRef.current?.revertLandmarkPosition(id, lat, lng);
  };

  const getPlacesService = (): google.maps.places.PlacesService | null => {
    const map = mapViewRef.current?.getMap();
    if (!map || !window.google?.maps?.places) return null;
    return new google.maps.places.PlacesService(map);
  };

  return (
    <div className="workspace">
      <aside className="sidebar">
        <header className="masthead">
          <Brand />
          <Appearance />
          <button className="logout" title="ログアウト" aria-label="ログアウト" onClick={() => signOut(auth)}><Icon name="logout" /></button>
        </header>
        <nav className="tabs">
          {([['routes', 'routes', 'ルート'], ['landmarks', 'pin', 'スポット'], ['segments', 'time', '区間']] as const)
            .map(([key, icon, label]) => <button key={key} aria-pressed={tab === key} onClick={() => handleTabChange(key)}>
              <Icon name={icon} />{label}
            </button>)}
        </nav>

        {maintDue.length > 0 && !maintBannerHidden && (
          <div
            onClick={() => setCarsOpen(true)}
            title="愛車管理を開く"
            style={{ ...styles.maintBanner, ...(maintDue.some(d => d.overdue) ? styles.maintBannerOver : {}) }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>
              🔧 <strong>{maintDue[0].label}</strong>の時期（{maintDue[0].carName}）: {maintDue[0].detail}
              {maintDue.length > 1 && <span style={{ opacity: 0.75, marginLeft: 8 }}>ほか{maintDue.length - 1}件</span>}
            </span>
            <button
              onClick={e => { e.stopPropagation(); setMaintBannerHidden(true); }}
              title="今回は隠す"
              style={styles.maintBannerClose}
            >✕</button>
          </div>
        )}

        <div style={styles.panelContent}>
          <div style={{ display: tab === 'routes' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}>
            <RoutesPanel
              userId={user.uid}
              routes={visibleRoutes}
              loading={routesLoading}
              selectedRoute={selectedRoute}
              showAllRoutes={showAllRoutes}
              onSelect={r => { setSelectedRoute(r); setShowAllRoutes(false); setHighlightPaths(null); }}
              onDelete={handleDelete}
              onShowAll={() => { setShowAllRoutes(true); setSelectedRoute(null); setHighlightPaths(null); }}
              onCreateRoute={startCreateRoute}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenCars={() => setCarsOpen(true)}
              onOpenActivity={() => setActivityOpen(true)}
              onOpenPrefs={() => setPrefsOpen(true)}
              onOpenGapScan={() => setGapScanOpen(true)}
              onOpenStats={() => setStatsOpen(true)}
              tags={tags}
              onUpdateRoute={route => setRoutes(prev => prev.map(r => r.id === route.id
                ? { ...r, name: route.name, tags: route.tags, mode: route.mode } : r))}
              onTagsChange={reloadTags}
              activeCar={activeCar}
              carWarning={carWarning}
              cars={cars}
              carFilter={carFilter}
              dateFrom={dateFrom}
              dateTo={dateTo}
              onCarFilter={setCarFilter}
              onDateFrom={setDateFrom}
              onDateTo={setDateTo}
              fuelCostOf={fuelCostOf}
            />
          </div>
          <div style={{ display: tab === 'landmarks' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}>
            <LandmarksPanel
              userId={user.uid}
              active={tab === 'landmarks'}
              onFocus={handleFocusLandmark}
              onCountChange={setLandmarkCount}
              getPlacesService={getPlacesService}
              startMapPickMode={startMapPickMode}
              stopMapPickMode={stopMapPickMode}
              startPinDragMode={startPinDragMode}
              stopPinDragMode={stopPinDragMode}
              revertLandmarkPosition={revertLandmarkPosition}
              activePinDragId={pinDragMode?.id ?? null}
            />
          </div>
          <div style={{ display: tab === 'segments' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}>
            <SegmentsPanel
              userId={user.uid}
              active={tab === 'segments'}
              routes={routes}
              cars={cars}
              tags={tags}
              startMapPick={startSegmentPick}
              stopMapPick={stopMapPickMode}
              onOverlay={setSegmentOverlay}
              onShowRoute={showRouteOnMap}
              onOpenRoute={r => { showRouteOnMap(r); handleTabChange('routes'); }}
              onClearRoute={() => setSelectedRoute(null)}
              getPlacesService={getPlacesService}
            />
          </div>
        </div>
      </aside>

      <div className="map-area">
        {waiting && selectedId && (
          <div className="route-sync" role="status">
            {failed.has(selectedId) ? <>
              GPSデータをすべて取得できませんでした。同期状況や通信環境を確認してください。
              <button className="btn-primary" onClick={() => void retryRoute(selectedId)}>再読み込み</button>
            </> : 'GPSデータを同期中…'}
          </div>
        )}
        <RouteMapView
          ref={mapViewRef}
          route={waiting ? null : selectedRoute}
          allRoutes={showAllRoutes ? visibleRoutes : []}
          userId={user.uid}
          mapSettings={mapSettings}
          onMapSettings={setMapSettings}
          tags={tags}
          cars={cars}
          onMapRightClick={mapRightClickCb ?? undefined}
          pinDragMode={tab === 'landmarks' ? pinDragMode : null}
          onUpdateRoute={handleUpdateRoute}
          createToken={createToken}
          onRouteCreated={handleRouteCreated}
          fuelCostOf={fuelCostOf}
          onFuelLogged={reloadFuelLogs}
          segmentOverlay={tab === 'segments' ? segmentOverlay : null}
          mapPickHint={mapPickHint}
          highlightPaths={highlightPaths}
          onClearHighlight={() => setHighlightPaths(null)}
        />
      </div>

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={mapSettings}
        onSettings={setMapSettings}
        userId={user.uid}
        routeCount={routes.length}
        landmarkCount={landmarkCount}
        onDeleteAllRoutes={() => { setRoutes([]); setSelectedRoute(null); setShowAllRoutes(false); clearPointsCache().catch(() => {}); }}
        onDeleteAllLandmarks={() => setLandmarkCount(0)}
        onImportDone={reloadRoutes}
        getPlacesService={getPlacesService}
        routes={routes}
      />

      <ActivityPanel
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        routes={routes}
      />

      <PrefectureMapPanel cars={cars} tags={tags}
        open={prefsOpen}
        onClose={() => setPrefsOpen(false)}
        routes={routes}
      />

      <GapScanPanel
        open={gapScanOpen}
        onClose={() => setGapScanOpen(false)}
        routes={routes}
        onSelectRoute={r => { setSelectedRoute(r); setShowAllRoutes(false); setTab('routes'); }}
        onUpdateRoute={handleUpdateRoute}
      />

      <StatsPanel
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
        routes={routes}
        cars={cars}
        tags={tags}
        userId={user.uid}
        fuelCostOf={fuelCostOf}
        fuelLogsByCar={fuelLogsByCar}
        onShowRoute={showRouteOnMap}
        onShowPaths={(paths, label) => {
          // 地図を空けて重ね表示だけを見せる
          setSelectedRoute(null);
          setShowAllRoutes(false);
          setTab('routes');
          setHighlightPaths({ key: `${label}:${Date.now()}`, label, paths });
        }}
      />

      <CarsPanel
        open={carsOpen}
        onClose={() => { setCarsOpen(false); reloadFuelLogs(); }}
        userId={user.uid}
        routes={routes}
        tags={tags}
        activeCar={activeCar}
        onSetActiveCar={setActiveCar}
        onTagsChange={reloadTags}
        onCarsChange={setCars}
        onRefreshRoutes={async () => { reloadRoutes(); }}
        onWarningChange={setCarWarning}
        onMaintenanceDue={setMaintDue}
      />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panelContent:  { flex: 1, overflow: 'auto' },
  maintBanner:   { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px 8px 16px', background: 'var(--warn-bg)', borderBottom: '1px solid var(--warn-bg)', color: 'var(--warn)', fontSize: 12, cursor: 'pointer', lineHeight: 1.5 },
  maintBannerOver: { background: 'var(--danger-bg)', borderBottom: '1px solid var(--danger-bg)', color: 'var(--danger)' },
  maintBannerClose: { background: 'none', border: 'none', color: 'inherit', opacity: 0.6, cursor: 'pointer', fontSize: 13, padding: '0 4px', flexShrink: 0 },
};
