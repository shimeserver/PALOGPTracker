const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

test('route detail refuses partial snapshots and retries from the server, keeping legacy data readable', async () => {
  const env = environment();
  const ts = ms => ({ toMillis: () => ms });
  const meta = { pointCount: 3, startTime: ts(1), endTime: ts(3), createdAt: ts(4) };
  const snapshot = () => ({ id: 'r', data: () => meta, exists: () => true, metadata: {} });
  const page = list => ({ metadata: {}, docs: list.map((points, i) => ({ data: () => ({ i, points }) })) });
  const complete = points(3);
  let reads = 0;
  const extra = {
    './config': { db: {} },
    'firebase/firestore': {
      doc() {}, query() {}, collection() {}, orderBy() {},
      getDoc: snapshot, getDocFromServer: snapshot,
      getDocs: () => page([complete.slice(0, 2)]),
      getDocsFromServer: () => { reads++; return page([complete.slice(0, 2), complete.slice(2)]); },
    },
  };
  const { getRoute } = loadWithExtraMocks(env, 'firebase/routes.ts', extra);
  await assert.rejects(getRoute('r'), /GPSデータ/);
  assert.deepEqual((await getRoute('r', { serverOnly: true })).points, complete);
  delete meta.pointCount;
  meta.points = complete;
  assert.deepEqual((await getRoute('r')).points, complete);
  assert.equal(reads, 1);
});

function environment() {
  const values = new Map(), files = new Map(), cache = new Map();
  const calls = { writes: 0, failKey: null, failFile: false, offline: true, uploaded: [] };
  const storage = {
    async getItem(key) { if (calls.failRead === key) throw Error('read failed'); return values.get(key) ?? null; },
    async setItem(key, value) { if (calls.failKey === key) throw Error('disk full'); values.set(key, value); },
    async removeItem(key) { values.delete(key); },
  };
  const mocks = {
    'react-native': { Platform: { OS: 'ios' } },
    '@react-native-async-storage/async-storage': storage,
    'expo-file-system/legacy': {
      documentDirectory: 'file:///documents/',
      async makeDirectoryAsync() {},
      async writeAsStringAsync(key, value) {
        // Native file:// handling decodes URI escapes before opening the file.
        const filename = decodeURIComponent(key).slice('file:///documents/gps-point-chunks/'.length);
        assert.ok(!filename.includes('/'), 'chunk filename must not decode into nested directories');
        if (calls.failFile) throw Error('disk full'); calls.writes++; files.set(key, value);
      },
      async readAsStringAsync(key) { if (!files.has(key)) throw Error('missing'); return files.get(key); },
      async deleteAsync(key) { files.delete(key); },
      async getInfoAsync() { return { exists: true }; },
      async readDirectoryAsync(dir) { return [...files.keys()].filter(k => k.startsWith(dir)).map(k => k.slice(dir.length)); },
    },
    '../firebase/routes': { async saveRoute(route) {
      if (calls.offline) throw Error('offline');
      calls.onUpload?.();
      if (calls.uploadWait) await calls.uploadWait;
      calls.uploaded.push(route); return route.userId + '_' + route.startTime;
    } },
    '../utils/gapBridge': { bridgeGaps: async points => points },
    'expo-location': {
      Accuracy: { BestForNavigation: 6 },
      requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
      requestBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
      hasStartedLocationUpdatesAsync: async () => true,
      startLocationUpdatesAsync: async () => {}, stopLocationUpdatesAsync: async () => {},
    },
    'expo-task-manager': { defineTask() {} },
    zustand: { create(init) {
      let state;
      const listeners = new Set();
      const get = () => state;
      const set = update => {
        const prev = state;
        state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
        listeners.forEach(listener => listener(state, prev));
      };
      state = init(set, get);
      return { getState: get, setState: set, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
    } },
  };
  function load(file) {
    file = path.resolve(__dirname, '../src', file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    new Function('require', 'module', 'exports', code)(name => {
      if (mocks[name]) return mocks[name];
      if (name.endsWith('.json')) return require(path.resolve(path.dirname(file), name));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name + '.ts'));
      throw Error('Unexpected import: ' + name);
    }, module, module.exports);
    return module.exports;
  }
  return { values, files, calls, load, hasMock: name => name in mocks, mock: name => { if (mocks[name]) return mocks[name]; throw Error('Unexpected import: ' + name); } };
}
function loadWithExtraMocks(env, file, extra) {
  return makeLoader(env, extra)(file);
}
function makeLoader(env, extra) {
  const cache = new Map();
  const load = target => {
    const resolved = path.resolve(__dirname, '../src', target);
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const module = { exports: {} }; cache.set(resolved, module);
    const code = ts.transpileModule(fs.readFileSync(resolved, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    new Function('require', 'module', 'exports', code)(name => {
      if (extra[name]) return extra[name];
      if (name.endsWith('.json')) return require(path.resolve(path.dirname(resolved), name));
      if (env.hasMock(name)) return env.mock(name);
      if (name.startsWith('.')) return load(path.relative(path.resolve(__dirname, '../src'), path.resolve(path.dirname(resolved), name + '.ts')));
      return env.mock(name);
    }, module, module.exports);
    return module.exports;
  };
  return load;
}

const points = count => Array.from({ length: count }, (_, i) => ({ lat: 35 + i * 0.000001, lng: 139, speed: 4, timestamp: 100000 + i * 100 }));
const route = count => ({ userId: 'user', startTime: 100000, endTime: 100000 + count * 100, points: points(count), name: 'test', mode: 'walk', tags: [], totalDistance: 1, avgSpeed: 4, maxSpeed: 4, createdAt: 100000, source: 'recorded' });

test('progress: only new highway samples and slow first visits count, including repeat trips', () => {
  const { progressFor, progressIndex } = environment().load('utils/driveProgress.ts');
  const a = { lat: 35.68, lng: 139.72, timestamp: 1, speed: 90 };
  const b = { lat: 34.68, lng: 135.50, timestamp: 2, speed: 6 };
  const past = { ...route(1), mode: 'car', points: [a] };
  const trip = { ...past, points: [a, b] };
  const roads = [{ name: 'Test', samples: [[a.lng, a.lat], [b.lng, b.lat]] }];
  const stops = [a, b].map((p, i) => ({ name: 'PA' + i, pts: [[p.lng, p.lat]] }));
  const row = r => ({ route: r, ...progressIndex(r) });
  const progress = progressFor(trip, [row(past)], roads, stops);
  assert.deepEqual(progress.changes, [{ name: 'Test', before: 50, after: 100 }]);
  assert.deepEqual(progress.sapa, ['PA1']);
  assert.deepEqual(progress.first, ['大阪府']);
  const repeat = progressFor(trip, [row(trip)], roads, stops);
  assert.deepEqual([repeat.first, repeat.sapa, repeat.changes], [[], [], []]);
  const walk = progressFor({ ...trip, mode: 'walk' }, [], roads, stops);
  assert.deepEqual([walk.sapa, walk.changes], [[], []]);
  const unknown = { ...trip, points: [b, b].map(p => ({ ...p, speed: 0 })) };
  assert.deepEqual(progressFor(unknown, [], [], stops).sapa, []);
});

test('progress: a saved car tag or alias is required for mileage and territory', () => {
  const env = environment();
  const { territory } = env.load('../../shared/src/exploration.ts');
  const { milestones } = env.load('utils/driveProgress.ts');
  const car = { id: 'car', nickname: 'F430', tagId: 'f' };
  const tags = [{ id: 'f', name: 'F430' }, { id: 'old', name: 'F430' }];
  const row = (tag, km, pref, mode = 'car') => ({
    route: { tags: tag ? [tag] : [], totalDistance: km, mode }, prefs: [pref],
  });
  const records = [row('old', 9950, '東京都'), row('', 400, '大阪府'), row('f', 36, '山梨県', 'bicycle')];
  const current = row('f', 51, '神奈川県');
  const scope = territory([...records, current], car, tags);
  assert.equal(scope.all.size, 4);
  assert.deepEqual([...scope.visited], ['東京都', '神奈川県']);
  assert.deepEqual(new Set(scope.elsewhere), new Set(['大阪府', '山梨県']));
  assert.deepEqual(milestones({ records, current }, [car], tags), [{ car, target: 10000 }]);
  assert.deepEqual(milestones({ records: [...records, current], current }, [car], tags), []);
  assert.deepEqual(milestones({ records, current: row('', 500, '東京都') }, [car], tags), []);
});

test('result: known roads, GPS gaps and return travel are excluded from new distance', () => {
  const { footprint, discover } = environment().load('utils/driveResult.ts');
  const line = Array.from({ length: 101 }, (_, i) => ({
    lat: 35.00001 + i * 0.0002, lng: 139.1, speed: 50, timestamp: 1000 * i,
  }));
  const first = discover(line, []);
  assert.ok(first.km > 2.2 && first.km < 2.3);
  assert.equal(first.paths.length, 1);
  assert.equal(discover([...line].reverse(), [footprint(line)]).km, 0);
  const partial = discover(line, [footprint(line.slice(0, 49))]);
  assert.ok(partial.km > 1 && partial.km < 1.2);
  assert.equal(discover([line[0], line.at(-1)], []).km, 0);
  const roundTrip = discover([...line, ...line.slice().reverse()], []).km;
  assert.ok(roundTrip >= first.km && roundTrip < first.km + 0.03);
});

test('result: first registered visits and genuinely new, deduplicated stop candidates stay separate', () => {
  const { visitedSpots, newCandidates } = environment().load('utils/driveResult.ts');
  const stops = [35, 35, 35.01, 35.02, 35.0201, 35.03].map(lat => ({ lat, lng: 139 }));
  const spots = visitedSpots(stops, [
    { id: 'a', name: 'known', lat: 35, lng: 139, visitCount: 2, firstVisit: 100 },
    { id: 'b', name: 'first', lat: 35.01, lng: 139, visitCount: 1, firstVisit: 1500 },
  ], 1000, 2000);
  assert.deepEqual(spots.known.map(s => [s.id, s.first]), [['a', false], ['b', true]]);
  assert.equal(spots.candidates.length, 2);
  assert.deepEqual(newCandidates(spots, { previousStops: [[35.0202, 139]] }), [stops[5]]);
});

test('result: current and future routes are excluded, earlier footprints are reused and invalidated', async () => {
  const env = environment(), files = new Map();
  const trip = { ...route(2), id: 'now', points: [
    { lat: 35, lng: 139, timestamp: 100000 }, { lat: 35.01, lng: 139, timestamp: 180000 },
  ] };
  const meta = { userId: trip.userId, startTime: trip.startTime, id: trip.id, pointCount: 2, updateTime: 'v1' };
  const past = { ...meta, id: 'past', startTime: 1000 };
  let history = [past, meta, { ...meta, id: 'later', startTime: 300000 }];
  let reads = 0;
  const { compareHistory } = loadWithExtraMocks(env, 'utils/driveHistory.ts', {
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///cache/', readAsStringAsync: async file => files.get(file),
      writeAsStringAsync: async (file, content) => files.set(file, content),
    },
    '../firebase/routes': {
      getUserRoutesMetadata: async () => history,
      getRoute: async id => { reads++; assert.equal(id, 'past'); return { ...trip, ...past }; },
    },
  });
  const run = async (confirmed = false) => {
    let last;
    await compareHistory(trip, confirmed, () => true, v => last = v);
    return last;
  };
  assert.equal((await run()).discoveries.km, 0);
  assert.equal((await run()).discoveries.km, 0);
  assert.equal(reads, 1);
  past.updateTime = 'v2';
  assert.equal((await run()).status, 'ready');
  assert.equal(reads, 2);
  past.pointCount = 50000;
  past.updateTime = 'v3';
  assert.equal((await run()).status, 'confirm');
  assert.equal(reads, 2);
  assert.equal((await run(true)).status, 'failed'); // truncated history cannot make a route look new
  history = history.slice(1);
  const first = await run();
  assert.equal(first.first, true);
  assert.ok(first.discoveries.km > 1);
});

test('result: stale open detail cannot seed a newer same-size Web edit into history', async () => {
  const env = environment(), files = new Map();
  const open = { ...route(3), id: 'edited', points: [
    { lat: 35, lng: 139, timestamp: 100000 }, { lat: 35, lng: 139, timestamp: 300000 },
    { lat: 35.01, lng: 139, timestamp: 400000 },
  ] };
  const edited = { ...open, points: open.points.map(p => ({ ...p, lng: 140 })) };
  const later = { ...edited, id: 'later', startTime: 500000 };
  const meta = { userId: open.userId, id: open.id, startTime: open.startTime, pointCount: 3, updateTime: 'v1' };
  let reads = 0;
  const { compareHistory } = loadWithExtraMocks(env, 'utils/driveHistory.ts', {
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///cache/', readAsStringAsync: async file => files.get(file),
      writeAsStringAsync: async (file, content) => files.set(file, content),
    },
    '../firebase/routes': {
      getUserRoutesMetadata: async () => [meta],
      getRoute: async (id, options) => {
        reads++;
        assert.equal(id, open.id);
        assert.equal(options.serverOnly, true);
        return meta.updateTime === 'v1' ? open : edited;
      },
    },
  });
  const run = async trip => {
    let last;
    await compareHistory(trip, false, () => true, v => last = v);
    assert.equal(last.status, 'ready');
    return last.discoveries;
  };
  assert.ok((await run(later)).km > 1);
  meta.updateTime = 'v2';
  await run(open);
  const result = await run(later);
  assert.equal(result.km, 0);
  assert.deepEqual(result.previousStops, [[35, 140]]);
  await run(open);
  assert.equal((await run(later)).km, 0);
  assert.equal(reads, 2);
});

test('result: offline or earlier queued recordings never cause false first drives', async () => {
  const env = environment();
  const queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(2));
  assert.equal(await queue.hasEarlierPendingRoute('user', 100000), false);
  assert.equal(await queue.hasEarlierPendingRoute('user', 100001), true);
  assert.equal(await queue.hasEarlierPendingRoute('other', 100001), false);
  const { compareHistory } = env.load('utils/driveHistory.ts');
  let last;
  for (const trip of [route(4), { ...route(4), startTime: 100001, id: 'saved' }]) {
    await compareHistory(trip, true, () => true, value => last = value);
    assert.equal(last.status, 'pending');
  }
});

test('route labels: resolve the saved ids and color, never assume the active or only car', () => {
  const { routeLabels, routeLabelIndex } = environment().load('utils/routeLabels.ts');
  const tags = [{ id: 'red', name: 'F430', color: '#c00' }, { id: 'old', name: '旧車', color: '#666' }];
  const index = routeLabelIndex(tags, [{ nickname: 'F430', tagId: 'red' }]);
  assert.deepEqual(routeLabels(['red'], index), [tags[0]]);
  assert.deepEqual(routeLabels(['old', 'red', 'red', 'missing'], index), [tags[1], tags[0]]);
  assert.deepEqual(routeLabels([], index), []);
  assert.deepEqual(routeLabels(undefined, index), []);
  const cars = [{ nickname: 'F430', tagId: 'a' }];
  assert.equal(routeLabels(['a'], routeLabelIndex([], cars))[0].name, 'F430');
  const custom = [{ id: 'a', name: '週末用', color: '#bb0' }];
  assert.equal(routeLabels(['a'], routeLabelIndex(custom, cars))[0].name, 'F430 · 週末用');
  assert.deepEqual(routeLabels(['a'], routeLabelIndex(custom, [...cars, { nickname: 'B', tagId: 'a' }])), custom);
});

test('all screens follow the selected skin and independent accent colors', () => {
  const env = environment();
  const { defaults, driveTheme } = env.load('utils/driveDisplay.ts');
  let prefs = { ...defaults, nightTone: 3, dayTone: 5 };
  const { useScreenStyles } = loadWithExtraMocks(env, 'components/drive/screenTheme.ts', {
    react: { useMemo: fn => fn() },
    '../../store/driveStore': { useDriveStore: select => select({ prefs }) },
  });
  const render = () => useScreenStyles(c => ({ panel: c.panel, button: c.accent, label: c.onAccent }));
  const night = render();
  assert.equal(night.styles.button, driveTheme(prefs).accent);
  assert.equal(night.styles.panel, night.colors.box);
  assert.equal(night.styles.label, night.colors.bg);
  prefs = { ...prefs, day: true };
  const day = render();
  assert.equal(day.styles.button, driveTheme(prefs).accent);
  assert.notEqual(day.styles.button, night.styles.button);
  assert.equal(day.styles.panel, day.colors.bg);
  assert.notEqual(day.styles.panel, night.styles.panel);
});

test('drive display: Night starts mint with instruments on the left, Day has its own color', () => {
  const { readPreferences, driveTheme, defaults } = environment().load('utils/driveDisplay.ts');
  assert.equal(driveTheme(defaults).accent, '#4af2a4');
  assert.equal(defaults.metersLeft, true);
  assert.equal(driveTheme({ ...defaults, day: true }).accent, '#1456e7');
  assert.deepEqual(readPreferences('{'), defaults);
  assert.deepEqual(readPreferences('{"day":1,"metersLeft":"no","dayTone":-1,"nightHue":360}'), defaults);
});

test('drive display: restore side, mode and independent custom hues after restart', async () => {
  const env = environment();
  const store = env.load('store/driveStore.ts').useDriveStore;
  const { driveTheme } = env.load('utils/driveDisplay.ts');
  const loading = store.getState().load();
  store.getState().change({ metersLeft: false, nightHue: 260 });
  await loading;
  const night = driveTheme(store.getState().prefs);
  store.getState().change({ day: true, dayTone: 6, dayHue: 50 });
  const next = environment();
  env.values.forEach((v, k) => next.values.set(k, v));
  const restarted = next.load('store/driveStore.ts').useDriveStore;
  await restarted.getState().load();
  const prefs = restarted.getState().prefs;
  assert.equal(prefs.metersLeft, false);
  assert.equal(prefs.day, true);
  assert.equal(driveTheme(prefs).hue, 50);
  assert.equal(night.hue, 260);
  assert.equal(driveTheme({ ...prefs, day: false }).accent, night.accent);
});

test('drive display: graph uses only last 60 seconds and preserves gaps and source data', () => {
  const { speedSeries, formatDuration, speedReading } = environment().load('utils/driveDisplay.ts');
  const pts = Object.freeze([
    { timestamp: 999, speed: 200 }, { timestamp: 1000, speed: 40 },
    { timestamp: 60001, speed: 42 }, { timestamp: 60007, speed: 63.99 },
  ]);
  const { values, ceiling } = speedSeries(pts, 60999);
  assert.equal(values.length, 60);
  assert.equal(values[0], 40);
  assert.ok(values.slice(1, -1).every(v => v === null));
  assert.equal(values[59], 63.99);
  assert.equal(ceiling, 80);
  assert.equal(speedReading(63.99, 60007, 60999, true), '64.0');
  assert.equal(speedReading(63.99, 60007, 60999, false), '0.0');
  assert.equal(speedReading(63.99, 60007, 72000, true), '0.0');
  assert.equal(formatDuration(-500), '00:00:00');
  assert.equal(formatDuration(90061000), '25:01:01');
});

test('25Hz input produces 10Hz, handles gaps, duplicates and rate changes', () => {
  const { FixSampler } = environment().load('utils/fixSampler.ts');
  for (const hz of [1, 2, 5, 10]) {
    const sampler = new FixSampler();
    const selected = Array.from({ length: 250 }, (_, i) => 100000 + i * 40).filter(t => sampler.accept(t, hz));
    assert.equal(selected.length, hz * 10);
    assert.equal(sampler.accept(selected.at(-1), hz), false);
    assert.equal(sampler.accept(200000, hz), true);
    assert.equal(sampler.accept(200040, hz === 10 ? 5 : 10), true);
  }
});

test('10Hz hour round-trips; append only writes new full chunks', async () => {
  const env = environment(), store = env.load('utils/pointStorage.ts');
  const data = route(36000);
  await store.writePointData('recovery', data, true);
  assert.equal(env.calls.writes, 72);
  await store.writePointData('recovery', route(36300), true);
  assert.equal(env.calls.writes, 72);
  assert.deepEqual((await store.readPointData('recovery')).points, points(36300));
  await store.writePointData('recovery', route(36600), true);
  assert.equal(env.calls.writes, 73);
  assert.ok(env.values.get('recovery').length < 100000);
});

test('failed data/manifest writes preserve the last readable snapshot', async () => {
  const env = environment(), store = env.load('utils/pointStorage.ts');
  await store.writePointData('recovery', route(600), true);
  env.calls.failFile = true;
  await assert.rejects(store.writePointData('recovery', route(1200), true));
  env.calls.failFile = false; env.calls.failKey = 'recovery';
  await assert.rejects(store.writePointData('recovery', route(1200), true));
  assert.deepEqual((await store.readPointData('recovery')).points, points(600));
  env.calls.failKey = null;
  await store.writePointData('recovery', route(1200), true);
  assert.equal((await store.readPointData('recovery')).points.length, 1200);
  await store.removePointData('recovery');
  assert.equal(env.files.size, 0);
});

test('missing chunks raise errors instead of returning an empty recording', async () => {
  const env = environment(), store = env.load('utils/pointStorage.ts');
  await store.writePointData('recovery', route(1000));
  env.files.delete(env.files.keys().next().value);
  await assert.rejects(store.readPointData('recovery'));
  assert.ok(env.values.has('recovery'));
});

test('legacy queue migration and repeated upload failures never drop routes', async () => {
  const env = environment();
  env.values.set('pending_routes', JSON.stringify([route(1600)]));
  const queue = env.load('utils/uploadQueue.ts');
  assert.equal((await queue.getPendingRoutes())[0].points.length, 1600);
  assert.equal(env.values.has('pending_routes'), false);
  for (let i = 0; i < 7; i++) assert.deepEqual(await queue.flushPendingRoutes(), { uploaded: 0, remaining: 1, dropped: 0, unreadable: 0 });
  env.calls.offline = false;
  await Promise.all([queue.flushPendingRoutes(), queue.flushPendingRoutes()]);
  assert.equal(env.calls.uploaded.length, 1);
  assert.equal((await queue.getPendingRoutes()).length, 0);
  assert.equal(env.files.size, 0);
});

test('failed queue migration keeps the original; read failure blocks overwrite', async () => {
  const env = environment();
  const raw = JSON.stringify([route(1600)]);
  env.values.set('pending_routes', raw);
  env.calls.failKey = 'pending_routes_v2';
  const queue = env.load('utils/uploadQueue.ts');
  await assert.rejects(queue.getPendingRoutes());
  assert.equal(env.values.get('pending_routes'), raw);
  env.calls.failKey = null;
  await queue.getPendingRoutes();
  env.calls.failRead = 'pending_routes_v2';
  await assert.rejects(queue.enqueuePendingRoute({ ...route(5), startTime: 999 }));
  assert.equal(JSON.parse(env.values.get('pending_routes_v2')).length, 1);
});

test('recording buffers preserve all points on pause/stop and restore old recovery', async () => {
  const env = environment();
  env.values.set('route_recovery', JSON.stringify({ points: points(600), startTime: 100000, mode: 'walk', savedAt: 1 }));
  const tracking = env.load('store/trackingStore.ts');
  assert.equal((await tracking.loadRecovery()).points.length, 600);
  await tracking.clearRecovery();
  const store = tracking.useTrackingStore;
  await store.getState().startTracking();
  store.getState().setTrackingMode('walk');
  const locations = points(100).map(p => ({ timestamp: p.timestamp, coords: { latitude: p.lat, longitude: p.lng, speed: 1, accuracy: 1 } }));
  store.getState().addPoints(locations);
  await store.getState().pauseTracking();
  assert.equal(store.getState().currentPoints.length, 100);
  assert.ok(store.getState().currentDistance > 0);
  assert.equal((await tracking.loadRecovery()).points.length, 100);
  const saved = await store.getState().stopTracking('user');
  assert.equal(saved.id, undefined);
  assert.equal(saved.points.length, 100);
  assert.ok(saved.totalDistance > 0);
  const queue = env.load('utils/uploadQueue.ts');
  assert.equal((await queue.getPendingRoutes())[0].points.length, 100);
  assert.equal(await tracking.loadRecovery(), null);
});

test('result: successful save returns the uploaded track and its deterministic route id', async () => {
  const env = environment();
  env.calls.offline = false;
  const store = env.load('store/trackingStore.ts').useTrackingStore;
  store.setState({ currentPoints: points(12), startTime: 100000, trackingMode: 'car' });
  const saved = await store.getState().stopTracking('user', '朝のドライブ');
  assert.equal(saved.id, 'user_100000');
  assert.equal(saved.name, '朝のドライブ');
  assert.deepEqual(saved.points, env.calls.uploaded[0].points);
  assert.equal(store.getState().currentPoints.length, 0);
});

test('map preview bounds display size and preserves endpoints without mutating recording', () => {
  const { mapPreview } = environment().load('utils/mapPreview.ts');
  const data = points(36000), preview = mapPreview(data);
  assert.equal(preview.length, 2000);
  assert.deepEqual(preview[0], [data[0].lat, data[0].lng]);
  assert.deepEqual(preview.at(-1), [data.at(-1).lat, data.at(-1).lng]);
  assert.equal(data.length, 36000);
});

test('enqueue during an in-flight upload is not blocked or removed by its completion', async () => {
  const env = environment(), queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(600));
  env.calls.offline = false;
  let finish;
  env.calls.uploadWait = new Promise(resolve => { finish = resolve; });
  const upload = queue.flushPendingRoutes();
  await queue.enqueuePendingRoute({ ...route(800), startTime: 200000 });
  assert.equal(await queue.getPendingRouteCount(), 2);
  finish();
  await upload;
  assert.equal(await queue.getPendingRouteCount(), 1);
  assert.equal((await queue.getPendingRoutes())[0].startTime, 200000);
});

test('new recording cannot silently overwrite a previous recovery', async () => {
  const env = environment();
  env.values.set('route_recovery', JSON.stringify({ points: points(600), startTime: 100000, mode: 'walk', savedAt: 1 }));
  const tracking = env.load('store/trackingStore.ts');
  await assert.rejects(tracking.useTrackingStore.getState().startTracking());
  assert.equal((await tracking.loadRecovery()).points.length, 600);
});

test('failed final save keeps all points and allows retry', async () => {
  const env = environment(), tracking = env.load('store/trackingStore.ts');
  const store = tracking.useTrackingStore;
  await store.getState().startTracking();
  store.getState().setTrackingMode('walk');
  store.getState().addPoints(points(100).map(p => ({ timestamp: p.timestamp, coords: { latitude: p.lat, longitude: p.lng, speed: 1, accuracy: 1 } })));
  env.calls.failKey = 'route_recovery_v2';
  await assert.rejects(store.getState().stopTracking('user'));
  assert.equal(store.getState().currentPoints.length, 100);
  assert.equal(store.getState().isSaving, false);
  env.calls.failKey = null;
  assert.equal((await store.getState().stopTracking('user')).id, undefined);
  assert.equal((await env.load('utils/uploadQueue.ts').getPendingRoutes())[0].points.length, 100);
});

test('resumed recovery replaces an older queued snapshot without losing added points', async () => {
  const env = environment(), queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(600));
  env.values.set('route_recovery', JSON.stringify({ points: points(600), startTime: 100000, mode: 'walk', savedAt: 1 }));
  const tracking = env.load('store/trackingStore.ts');
  await tracking.useTrackingStore.getState().resumeFromRecovery(await tracking.loadRecovery());
  tracking.useTrackingStore.getState().addPoints(points(700).slice(600).map(p => ({ timestamp: p.timestamp, coords: { latitude: p.lat, longitude: p.lng, speed: 1, accuracy: 1 } })));
  assert.equal((await tracking.useTrackingStore.getState().stopTracking('user')).id, undefined);
  assert.equal((await queue.getPendingRoutes())[0].points.length, 700);
  await queue.enqueuePendingRoute(route(600));
  assert.equal((await queue.getPendingRoutes())[0].points.length, 700);
  assert.equal(await tracking.loadRecovery(), null);
});

test('completion of an older upload cannot delete a resumed queued recording', async () => {
  const env = environment(), queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(600));
  env.calls.offline = false;
  let finish, started;
  const began = new Promise(resolve => { started = resolve; });
  env.calls.onUpload = started;
  env.calls.uploadWait = new Promise(resolve => { finish = resolve; });
  const upload = queue.flushPendingRoutes();
  await began;
  await queue.enqueuePendingRoute(route(700));
  finish();
  await upload;
  assert.equal((await queue.getPendingRoutes())[0].points.length, 700);
  env.calls.uploadWait = null;
  await queue.flushPendingRoutes();
  assert.equal(env.calls.uploaded.at(-1).points.length, 700);
  assert.equal((await queue.getPendingRoutes()).length, 0);
});

const locs = pts => pts.map(p => ({ timestamp: p.timestamp, coords: { latitude: p.lat, longitude: p.lng, speed: 1, accuracy: 1 } }));

test('unreadable legacy recovery can be discarded so recording can start again', async () => {
  const env = environment();
  env.values.set('route_recovery', 'too big');
  env.calls.failRead = 'route_recovery'; // CursorWindow: a >2MB row cannot be read
  const tracking = env.load('store/trackingStore.ts');
  await assert.rejects(tracking.loadRecovery());
  await assert.rejects(tracking.useTrackingStore.getState().startTracking(), /破棄/);
  await tracking.clearRecovery();
  assert.equal(env.values.has('route_recovery'), false);
  env.calls.failRead = null;
  await tracking.useTrackingStore.getState().startTracking();
  assert.equal(tracking.useTrackingStore.getState().isTracking, true);
});

test('a torn chunk is salvaged, rewritten cleanly, and still blocks silent overwrite', async () => {
  const env = environment();
  const store = env.load('utils/pointStorage.ts');
  const tracking = env.load('store/trackingStore.ts');
  await store.writePointData('route_recovery_v2', { points: points(1200), startTime: 100000, mode: 'car', savedAt: 1 }, true);
  env.files.set([...env.files.keys()][0], ''); // power cut: manifest durable, chunk data not
  const recovered = await tracking.loadRecovery();
  assert.equal(recovered.points.length, 700);
  assert.equal(recovered.lostPoints, 500);
  assert.deepEqual(recovered.points, points(1200).slice(500));
  const again = await tracking.loadRecovery(); // the rewrite is readable without salvage
  assert.equal(again.points.length, 700);
  assert.equal(again.lostPoints, undefined);
  await assert.rejects(tracking.useTrackingStore.getState().startTracking(), /前回の記録/);
  await tracking.clearRecovery();
  assert.equal(env.files.size, 0);
  await tracking.useTrackingStore.getState().startTracking();
});

test('a corrupt manifest can still be removed together with its files', async () => {
  const env = environment(), store = env.load('utils/pointStorage.ts');
  await store.writePointData('route_recovery_v2', route(1200));
  const m = JSON.parse(env.values.get('route_recovery_v2'));
  env.values.set('route_recovery_v2', JSON.stringify({ ...m, count: 5 }));
  await assert.rejects(store.readPointData('route_recovery_v2'));
  await store.removePointData('route_recovery_v2');
  assert.equal(env.values.has('route_recovery_v2'), false);
  assert.equal(env.files.size, 0);
});

test('a full rewrite sweeps orphaned chunk files of the same key only', async () => {
  const env = environment(), store = env.load('utils/pointStorage.ts');
  await store.writePointData('pending_routes_v2/user_1', route(600));
  await store.writePointData('pending_routes_v2/user_10', route(600));
  const orphan = 'file:///documents/gps-point-chunks/pending_5f_routes_5f_v2_2f_user_5f_1_2f_points_2f_old_2f_0.json';
  env.files.set(orphan, '[]');
  await store.writePointData('pending_routes_v2/user_1', route(1100));
  assert.equal(env.files.has(orphan), false);
  assert.equal((await store.readPointData('pending_routes_v2/user_1')).points.length, 1100);
  assert.equal((await store.readPointData('pending_routes_v2/user_10')).points.length, 600);
});

test('unreadable legacy queue no longer blocks stopping and saving', async () => {
  const env = environment();
  env.values.set('pending_routes', '[]');
  env.calls.failRead = 'pending_routes';
  const tracking = env.load('store/trackingStore.ts');
  const queue = env.load('utils/uploadQueue.ts');
  const store = tracking.useTrackingStore;
  await store.getState().startTracking();
  store.getState().setTrackingMode('walk');
  store.getState().addPoints(locs(points(100)));
  assert.equal((await store.getState().stopTracking('user')).id, undefined);
  assert.equal(queue.isLegacyQueueUnreadable(), true);
  assert.equal(env.values.get('pending_routes'), '[]', 'legacy data is kept, not deleted');
  await store.getState().startTracking();
});

test('one unreadable queued route does not stop the others from uploading', async () => {
  const env = environment(), queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(600));
  await queue.enqueuePendingRoute({ ...route(700), startTime: 200000 });
  const brokenChunk = [...env.files.keys()].find(k => k.includes('user_5f_100000'));
  env.files.delete(brokenChunk);
  env.calls.offline = false;
  assert.deepEqual(await queue.flushPendingRoutes(), { uploaded: 1, remaining: 1, dropped: 0, unreadable: 1 });
  assert.equal(env.calls.uploaded[0].startTime, 200000);
  assert.equal(await queue.getPendingRouteCount(), 1, 'the unreadable route is kept');
});

test('a corrupt queued entry is replaced by the full recording of the same trip', async () => {
  const env = environment(), queue = env.load('utils/uploadQueue.ts');
  await queue.enqueuePendingRoute(route(600));
  env.files.delete([...env.files.keys()][0]);
  await queue.enqueuePendingRoute(route(600));
  assert.equal((await queue.getPendingRoutes())[0].points.length, 600);
  assert.equal(await queue.getPendingRouteCount(), 1);
});

test('legacy migration keeps the longer of two snapshots of the same trip', async () => {
  const env = environment();
  env.values.set('pending_routes', JSON.stringify([route(600), route(900)]));
  const queue = env.load('utils/uploadQueue.ts');
  const routes = await queue.getPendingRoutes();
  assert.equal(routes.length, 1);
  assert.equal(routes[0].points.length, 900);
});

test('disabling RaceBox while a connect is in flight cancels it and never subscribes', async () => {
  const env = environment();
  let resolveConnect;
  const ble = { cancelled: [], monitored: 0 };
  const fakeDevice = {
    id: 'rb1',
    requestMTU: async () => fakeDevice,
    discoverAllServicesAndCharacteristics: async () => {},
    monitorCharacteristicForService: () => { ble.monitored++; return { remove() {} }; },
  };
  class BleManager {
    async state() { return 'PoweredOn'; }
    connectToDevice() { return new Promise(resolve => { resolveConnect = () => resolve(fakeDevice); }); }
    async cancelDeviceConnection(id) { ble.cancelled.push(id); }
    async requestConnectionPriorityForDevice() {}
    onDeviceDisconnected() { return { remove() {} }; }
  }
  const mocks = {
    'react-native': {
      Platform: { OS: 'android', Version: 34 },
      PermissionsAndroid: {
        PERMISSIONS: { BLUETOOTH_SCAN: 's', BLUETOOTH_CONNECT: 'c', ACCESS_FINE_LOCATION: 'l' },
        RESULTS: { GRANTED: 'granted' },
        requestMultiple: async () => ({ s: 'granted', c: 'granted' }),
      },
    },
    'react-native-ble-plx': { BleManager },
  };
  const ext = loadWithExtraMocks(env, 'store/externalGpsStore.ts', mocks);
  const store = ext.useExternalGpsStore;
  store.setState({ loaded: true });
  const selecting = store.getState().selectDevice({ id: 'rb1', name: 'RaceBox Mini 123', rssi: -50 });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(store.getState().status, 'connecting');
  await store.getState().setEnabled(false); // user turns it off mid-connect
  resolveConnect();
  await selecting;
  await new Promise(r => setTimeout(r, 0));
  assert.equal(ble.monitored, 0, 'no notifications subscribed after disable');
  assert.equal(store.getState().status, 'off');
  assert.ok(ble.cancelled.includes('rb1'), 'pending/finished connection is cancelled');
});

// RaceBox mock that is never in range: every connect attempt fails
function absentRaceBoxMocks() {
  const ble = { connects: 0, cancelled: [] };
  class BleManager {
    async state() { return 'PoweredOn'; }
    connectToDevice() { ble.connects++; return Promise.reject(new Error('Operation timed out')); }
    async cancelDeviceConnection(id) { ble.cancelled.push(id); }
    async requestConnectionPriorityForDevice() {}
    onDeviceDisconnected() { return { remove() {} }; }
  }
  return {
    ble,
    mocks: {
      'react-native': {
        Platform: { OS: 'android', Version: 34 },
        PermissionsAndroid: {
          PERMISSIONS: { BLUETOOTH_SCAN: 's', BLUETOOTH_CONNECT: 'c', ACCESS_FINE_LOCATION: 'l' },
          RESULTS: { GRANTED: 'granted' },
          requestMultiple: async () => ({ s: 'granted', c: 'granted' }),
        },
      },
      'react-native-ble-plx': { BleManager },
    },
  };
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

test('RaceBox is searched only while recording and given up after the search window', async t => {
  const env = environment();
  env.values.set('external_gps_settings', JSON.stringify({ enabled: true, deviceId: 'rb1', deviceName: 'RaceBox Mini', recordHz: 1 }));
  const { ble, mocks } = absentRaceBoxMocks();
  let now = 1000000;
  const realNow = Date.now;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async ms => { now += ms; t.mock.timers.tick(ms); await settle(); };
  const load = makeLoader(env, mocks);
  const ext = load('store/externalGpsStore.ts').useExternalGpsStore;
  const tracking = load('store/trackingStore.ts').useTrackingStore;

  await ext.getState().init();
  await settle();
  assert.equal(ble.connects, 0, 'no Bluetooth use at app start');

  await tracking.getState().startTracking();
  await settle();
  assert.equal(ble.connects, 1, 'recording start begins the search');
  assert.equal(ext.getState().status, 'reconnecting');

  for (let i = 0; i < 100 && ext.getState().status !== 'notFound'; i++) await advance(5000);
  assert.equal(ext.getState().status, 'notFound');
  const attempts = ble.connects;
  assert.ok(attempts >= 4 && attempts <= 12, `backoff keeps attempts modest (${attempts})`);
  await advance(10 * 60 * 1000);
  assert.equal(ble.connects, attempts, 'no more attempts after giving up');

  await ext.getState().connect(); // manual 再検索 restarts the search window
  await settle();
  assert.equal(ble.connects, attempts + 1);
  assert.equal(ext.getState().status, 'reconnecting');

  assert.equal(await tracking.getState().stopTracking('user'), null);
  await settle();
  assert.equal(ext.getState().status, 'off', 'stopping the recording disconnects');
  const afterStop = ble.connects;
  await advance(10 * 60 * 1000);
  assert.equal(ble.connects, afterStop, 'no retries once recording has stopped');
});

test('enabling RaceBox outside a recording does not connect until the next recording', async () => {
  const env = environment();
  env.values.set('external_gps_settings', JSON.stringify({ enabled: false, deviceId: 'rb1', deviceName: 'RaceBox Mini', recordHz: 1 }));
  const { ble, mocks } = absentRaceBoxMocks();
  const load = makeLoader(env, mocks);
  const ext = load('store/externalGpsStore.ts').useExternalGpsStore;
  await ext.getState().init();
  await ext.getState().setEnabled(true);
  await settle();
  assert.equal(ble.connects, 0);
});

test('maintenance due: only the latest log of each kind counts; km and calendar months', () => {
  const m = environment().load('utils/carMetrics.ts');
  const DAY = 86400000, now = new Date(2026, 11, 5).getTime();
  const car = { id: 'c1', userId: 'u', nickname: 'ハチロク', tagId: 't1', createdAt: 0 };
  const tags = [{ id: 't1', userId: 'u', name: 'GR86', color: '#f00' }];
  const old = { id: 'old', carId: 'c1', type: 'oil', timestamp: now - 400 * DAY, nextDueMonths: 6 };
  const cur = { id: 'cur', carId: 'c1', type: 'oil', timestamp: new Date(2026, 5, 15).getTime(), nextDueMonths: 6 };
  assert.deepEqual([...m.latestMaintLogIds([old, cur])], ['cur']);
  const items = m.maintenanceDueItems([car], { c1: [old, cur] }, [], tags, now);
  assert.equal(items.length, 1);
  assert.equal(items[0].detail, '期限まであと10日');
  assert.equal(items[0].overdue, false);
  // オドメーター未記録: 整備後のルート距離で数える
  const km = { id: 'km', carId: 'c1', type: 'tire', timestamp: now - 30 * DAY, nextDueKm: 1000 };
  const routes = [{ tags: ['t1'], startTime: now - 10 * DAY, endTime: now - 10 * DAY + 3600000, totalDistance: 1100 }];
  const st = m.maintenanceDueItems([car], { c1: [km] }, routes, tags, now)[0];
  assert.equal(st.overdue, true);
  assert.equal(st.detail, '100km超過');
});

test('fuel cost estimate: distance / avg km/L x price at route time', () => {
  const m = environment().load('utils/carMetrics.ts');
  const car = { id: 'c1', userId: 'u', nickname: 'ハチロク', tagId: 't1', createdAt: 0 };
  const tags = [{ id: 't1', userId: 'u', name: 'GR86', color: '#f00' }];
  const logs = [
    { carId: 'c1', timestamp: 1000, liters: 35, isFull: true, pricePerLiter: 170 },
    { carId: 'c1', timestamp: 5000, liters: 20, isFull: true, totalCost: 3600 },
  ];
  const routes = [{ tags: ['t1'], startTime: 2000, endTime: 3000, totalDistance: 300 }];
  const r = { tags: ['t1'], startTime: 6000, endTime: 7000, totalDistance: 45 };
  const hit = m.carForRoute(r, [car], tags);
  assert.deepEqual(hit, { car, assumed: false });
  const e = m.estimateFuelCost(r, hit.car, hit.assumed, logs, routes, tags);
  assert.ok(Math.abs(e.kmPerL - 15) < 1e-9);
  assert.ok(Math.abs(e.yen - 540) < 1e-6); // 3L × 180円
  assert.equal(m.formatYen(1234), '1,230円');
  assert.equal(m.carForRoute({ ...r, tags: [] }, [car], tags).assumed, true);
  assert.equal(m.carForRoute({ ...r, mode: 'walk' }, [car], tags), null);
});

test('photo album: photos go to the nearest spot within its radius; imported/skipped are excluded', () => {
  const m = environment().load('utils/photoAlbum.ts');
  const off = (lat, lng, dx, dy) => ({ lat: lat + dy / 110574, lng: lng + dx / (111320 * Math.cos(lat * Math.PI / 180)) });
  const pa = { id: 'pa', name: '大黒PA', category: 'SA/PA', lat: 35.46, lng: 139.68, photos: [{ sourceId: 'old' }] };
  const cafe = { id: 'cafe', name: 'カフェ', category: 'カフェ', lat: 35.46, lng: 139.6845 }; // 約400m東
  const photo = (id, dx, t) => ({ id, uri: 'file:///' + id, takenAt: t, width: 4000, height: 3000, ...off(35.46, 139.68, dx, 0) });
  const photos = [
    photo('p1', 50, 1), photo('p2', -350, 2), // PA（半径400m）の中（p2は西側）
    photo('p3', 380, 3),                      // PAの380m・カフェの約30m → 半径比でカフェ
    photo('old', 10, 4),                      // 取り込み済み
    photo('skip', 20, 5),                     // スキップ済み
    photo('far', 2000, 6),                    // どこにも入らない
  ];
  const exclude = m.importedSourceIds([pa, cafe]);
  exclude.add('skip');
  const groups = m.matchPhotosToSpots(photos, [pa, cafe], exclude);
  assert.deepEqual(groups.map(g => [g.spot.id, g.photos.map(p => p.id)]), [['pa', ['p2', 'p1']], ['cafe', ['p3']]]);
  assert.equal(m.spotRadiusM('コンビニ'), 200);
  assert.deepEqual(m.resizeTarget(4000, 3000), { width: 1600 });
  assert.deepEqual(m.resizeTarget(3000, 4000), { height: 1600 });
  assert.equal(m.resizeTarget(1200, 900), null);
  // サムネイルは長辺640px。一覧はサムネイルがあればそちら
  assert.deepEqual(m.fitTarget(1600, 1200, m.THUMB_MAX_EDGE), { width: 640 });
  assert.deepEqual(m.fitTarget(1200, 1600, m.THUMB_MAX_EDGE), { height: 640 });
  assert.equal(m.fitTarget(600, 400, m.THUMB_MAX_EDGE), null);
  assert.equal(m.thumbOf({ url: 'full', thumbUrl: 'small' }), 'small');
  assert.equal(m.thumbOf({ url: 'full' }), 'full');
});

test('segment results after recording: fastest pass per direction, new personal best vs stored best', () => {
  const m = environment().load('utils/segmentResults.ts');
  const LAT = 35, K = 111320 * Math.cos(LAT * Math.PI / 180);
  const D = 0.1 * K; // 約9.1km
  const pts = [];
  // 家 → PA を 20m/s、PAで2分停車、PA → 家 を 25m/s
  for (let x = 0, t = 0; x <= D; x += 20, t += 1000) pts.push({ lat: LAT, lng: 139 + x / K, timestamp: t, speed: 0 });
  const t1 = pts.at(-1).timestamp;
  for (let i = 1; i <= 120; i++) pts.push({ lat: LAT, lng: 139.1, timestamp: t1 + i * 1000, speed: 0 });
  const t2 = pts.at(-1).timestamp;
  for (let x = D, i = 1; x >= 0; x -= 25, i++) pts.push({ lat: LAT, lng: 139 + x / K, timestamp: t2 + i * 1000, speed: 0 });
  const seg = {
    id: 's1', userId: 'u', name: '家 → 大黒PA', stopAtEnd: true,
    start: { lat: LAT, lng: 139.0, radiusM: 100, label: '家' },
    end: { lat: LAT, lng: 139.1, radiusM: 200, label: '大黒PA' },
    best: { ms: 600000, at: 0 },        // 保存済みベスト 10:00 → 今回の約7:30が新ベスト
    bestRev: { ms: 300000, at: 0 },     // 逆方向ベスト 5:00 → 今回は遅い
  };
  const r = m.computeSegmentResults(pts, [seg]);
  assert.equal(r.length, 2);
  const fwd = r.find(x => !x.reverse), rev = r.find(x => x.reverse);
  assert.ok(Math.abs(fwd.ms / 1000 - (D - 300) / 20) < 2);
  assert.equal(fwd.isNewBest, true);
  assert.equal(rev.isNewBest, false);
  assert.equal(rev.label, '大黒PA → 家');
  assert.match(m.formatSegmentResult(fwd), /🏆 自己ベスト！（前 10:00）/);
  assert.match(m.formatSegmentResult(rev), /（ベスト 5:00 ＋/);
  // ベスト未計算（Web でまだ開いていない）なら比較しない
  const noBest = m.computeSegmentResults(pts, [{ ...seg, best: undefined, bestRev: undefined }]);
  assert.equal(noBest.some(x => x.isNewBest), false);
  assert.doesNotMatch(m.formatSegmentResult(noBest[0]), /ベスト/);
});

test('route photos: position by time along the route, album photos in the drive window, device copy wins', () => {
  const m = environment().load('utils/routePhotos.ts');
  const pts = [
    { lat: 35.0, lng: 139.0, timestamp: 1_000_000 },
    { lat: 35.1, lng: 139.0, timestamp: 1_100_000 },
  ];
  assert.deepEqual(m.positionAt(pts, 1_050_000), { lat: 35.05, lng: 139.0 });
  assert.deepEqual(m.positionAt(pts, 900_000), { lat: 35.0, lng: 139.0 });      // 出発前15分以内 → 始点
  assert.equal(m.positionAt(pts, 1_100_000 + 16 * 60_000), null);               // 到着後15分より後 → 対象外
  const spots = [
    { name: '大黒PA', lat: 35.46, lng: 139.68, photos: [
      { url: 'u1', thumbUrl: 't1', storagePath: 'p1', takenAt: 1_050_000, sourceId: 'dev-1' },
      { url: 'u2', storagePath: 'p2', takenAt: 5_000_000 },                    // 別の日 → 対象外
    ] },
  ];
  const album = m.albumPhotosForRoute(pts, spots);
  assert.equal(album.length, 1);
  assert.equal(album[0].thumb, 't1');
  assert.equal(album[0].spotName, '大黒PA');
  const device = [
    { key: 'd:dev-1', url: 'file:///a.jpg', thumb: 'file:///a.jpg', takenAt: 1_050_000, lat: 35.46, lng: 139.68, source: 'device', sourceId: 'dev-1' },
    { key: 'd:dev-2', url: 'file:///b.jpg', thumb: 'file:///b.jpg', takenAt: 1_020_000, lat: 35.02, lng: 139.0, source: 'device', sourceId: 'dev-2' },
  ];
  const merged = m.mergeRoutePhotos(album, device);
  assert.deepEqual(merged.map(p => p.key), ['d:dev-2', 'd:dev-1']); // 撮影順・同じ写真は端末側
  assert.equal(merged[1].spotName, '大黒PA');                         // スポット名は引き継ぐ
});

test('segment results: a run with a long stop midway is not a personal best', () => {
  const m = environment().load('utils/segmentResults.ts');
  const LAT = 35, K = 111320 * Math.cos(LAT * Math.PI / 180), D = 0.1 * K;
  const pts = [];
  let t = 0;
  for (let x = 0; x <= D / 2; x += 20, t += 1000) pts.push({ lat: LAT, lng: 139 + x / K, timestamp: t, speed: 0 });
  for (let i = 0; i < 400; i++, t += 1000) pts.push({ lat: LAT, lng: 139 + (D / 2) / K, timestamp: t, speed: 0 }); // 途中で6分40秒
  for (let x = D / 2; x <= D; x += 40, t += 1000) pts.push({ lat: LAT, lng: 139 + x / K, timestamp: t, speed: 0 }); // 後半は速い
  const seg = {
    id: 's', userId: 'u', name: '家 → PA',
    start: { lat: LAT, lng: 139.0, radiusM: 100 }, end: { lat: LAT, lng: 139.1, radiusM: 100 },
    best: { ms: 60 * 60000, at: 0 }, // 1時間（どんな記録でも速い）
  };
  const [r] = m.computeSegmentResults(pts, [seg], 'route1');
  assert.equal(r.excluded, true);
  assert.equal(r.isNewBest, false);
  assert.match(m.formatSegmentResult(r), /途中7分停車のためベスト対象外/);
  // 除外しない設定なら自己ベスト
  const [r2] = m.computeSegmentResults(pts, [{ ...seg, stopFilterMin: 0 }], 'route1');
  assert.equal(r2.isNewBest, true);
});

function phoneEnvironment() {
  const env = environment();
  const actions = [];
  let receive;
  const native = {
    data: null, failRead: false,
    async start(session, mode) {
      actions.push('start');
      if (native.failStart) throw Error('start failed');
      if (!native.data) native.data = { startTime: session, mode, points: [] };
    },
    async stop() { actions.push('stop'); },
    async clear() { actions.push('clear'); native.data = null; },
    async read() { if (native.failRead) throw Error('journal failed'); return JSON.stringify(native.data); },
  };
  const { mocks, ble } = absentRaceBoxMocks();
  Object.assign(mocks['react-native'], {
    NativeModules: { PaloPhoneGps: native },
    DeviceEventEmitter: { addListener(_, cb) { receive = data => cb(JSON.stringify(data)); } },
  });
  mocks['react-native'].PermissionsAndroid.check = async () => false;
  mocks['react-native'].PermissionsAndroid.request = async () => 'denied';
  mocks['expo-location'] = {
    ...env.mock('expo-location'), hasServicesEnabledAsync: async () => true,
    stopLocationUpdatesAsync: async () => { actions.push('legacy-stop'); },
    startLocationUpdatesAsync: async () => assert.fail('Android must not start the Expo job'),
  };
  const load = makeLoader(env, mocks);
  const tracking = load('store/trackingStore.ts');
  const store = tracking.useTrackingStore;
  function fix(ms, deliver = true) {
    const session = native.data.startTime;
    const p = { lat: 35 + ms / 1e7, lng: 139, timestamp: session + ms, speed: 10, accuracy: 5 };
    native.data.points.push(p);
    if (deliver) receive({ session, ...p });
    return p;
  }
  return { env, load, store, tracking, actions, native, fix, ble, emit: v => receive(v) };
}

test('Android: no RaceBox in range, stop recovers 3h26 from native fixes even with no JS delivery', async () => {
  const { env, load, store, tracking, native, actions, fix, ble } = phoneEnvironment();
  env.values.set('external_gps_settings', JSON.stringify({ enabled: true, deviceId: 'missing' }));
  await load('store/externalGpsStore.ts').useExternalGpsStore.getState().init();
  await store.getState().startTracking();
  await settle();
  assert.equal(ble.connects, 1);
  assert.deepEqual(actions, ['clear', 'legacy-stop', 'start']);
  for (let i = 0; i < 4120; i++) fix(i * 3000, false);
  assert.equal(store.getState().currentPoints.length, 0);
  const recovered = await tracking.loadRecovery();
  assert.equal(recovered.points.length, 4120);
  await assert.rejects(store.getState().startTracking());
  const route = await store.getState().stopTracking('user');
  assert.deepEqual(route.points, recovered.points);
  assert.equal(route.points[0].speed, 36);
  assert.equal(native.data, null);
  assert.deepEqual(actions.slice(-2), ['stop', 'clear']);
  assert.equal((await load('utils/uploadQueue.ts').getPendingRoutes())[0].points.length, 4120);
});

test('Android: missing middle and tail are restored, JS and phone samples never double count', async () => {
  const { store, fix, emit } = phoneEnvironment();
  await store.getState().startTracking();
  const t = store.getState().startTime;
  emit({ session: t - 10000, lat: 35, lng: 139, timestamp: t + 50000, accuracy: 4 });
  for (let i = 0; i < 8; i++) fix(i * 3000, i < 2 || i === 5);
  const saved = await store.getState().stopTracking('user');
  assert.deepEqual(saved.points.map(p => p.timestamp - t), [0, 3000, 6000, 9000, 12000, 15000, 18000, 21000]);
});

test('Android: RaceBox priority only for accepted fixes, followed by automatic phone fallback', async t => {
  const { tracking, store, fix } = phoneEnvironment();
  const start = Date.now();
  t.mock.method(Date, 'now', () => start);
  await store.getState().startTracking();
  fix(0);
  const external = (ms, lat) => tracking.addExternalFix({
    validFix: true, hAcc: 1, timestamp: start + ms, speed: 20, lat, lng: 139, altitude: 3,
  });
  external(2000, 35.0002);
  fix(3000);
  external(4000, 35.0004);
  external(5000, 40); // impossible jump must not extend priority
  external(86400000, 35.0005); // bad GNSS clock cannot silence the phone
  fix(7500);
  fix(10500);
  store.getState().backupNow();
  assert.deepEqual(store.getState().currentPoints.map(p => p.timestamp - start), [0, 2000, 4000, 7500, 10500]);
  const route = await store.getState().stopTracking('user');
  assert.deepEqual(route.points.map(p => p.speed), [36, 72, 72, 36, 36]);
});

test('Android: a failed start or resume never shows recording, stop after a read failure can retry', async () => {
  const { store, native, fix } = phoneEnvironment();
  native.failStart = true;
  await assert.rejects(store.getState().startTracking(), /start failed/);
  assert.equal(store.getState().isTracking, false);
  native.failStart = false;
  await store.getState().startTracking();
  fix(0, false); fix(3000, false);
  await store.getState().pauseTracking();
  native.failStart = true;
  await store.getState().resumeTracking();
  assert.ok(store.getState().isPaused && store.getState().gpsError);
  native.failStart = false;
  await store.getState().resumeTracking();
  fix(60000, false);
  native.failRead = true;
  await assert.rejects(store.getState().stopTracking('user'), /journal failed/);
  assert.ok(store.getState().isTracking && store.getState().isPaused);
  native.failRead = false;
  assert.equal((await store.getState().stopTracking('user')).points.length, 3);
});

test('Android: cold recovery after process death blocks overwrite and survives a failed queue write', async () => {
  const { store, tracking, native, env } = phoneEnvironment();
  native.data = { startTime: 100000, mode: 'walk', points: [
    { lat: 35, lng: 139, speed: 1, accuracy: 3, timestamp: 100000 },
    { lat: 35.0001, lng: 139, speed: 1, accuracy: 120, timestamp: 104000 },
    { lat: 35.0002, lng: 139, speed: 1, accuracy: 3, timestamp: 108000 },
  ] };
  await assert.rejects(store.getState().startTracking(), /前回/);
  const rec = await tracking.loadRecovery();
  assert.equal(rec.mode, 'walk');
  assert.equal(rec.points.length, 2);
  await store.getState().resumeFromRecovery(rec);
  env.calls.failKey = 'pending_routes_v2';
  await assert.rejects(store.getState().stopTracking('user'));
  assert.ok(native.data);
  env.calls.failKey = null;
  assert.equal((await store.getState().stopTracking('user')).points.length, 2);
  assert.equal(native.data, null);
});

test('Android: recovery inserts a missing fix before an existing 500-point chunk, including interval jitter', async () => {
  const { store, tracking, native, env, fix } = phoneEnvironment();
  await store.getState().startTracking();
  for (let i = 0; i < 620; i++) fix(2998 * i, i !== 12);
  store.getState().backupNow();
  env.calls.failKey = 'pending_routes_v2';
  await assert.rejects(store.getState().stopTracking('user'));
  assert.ok(native.data);
  const recovery = await tracking.loadRecovery();
  assert.equal(recovery.points.length, 620);
  assert.deepEqual(recovery.points.map(p => p.timestamp), native.data.points.map(p => p.timestamp));
  const raw = await env.load('utils/pointStorage.ts').readPointData('route_recovery_v2');
  assert.deepEqual(raw.points, recovery.points);
});
