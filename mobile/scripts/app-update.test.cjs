const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Evaluate the actual RN store with a fake native bridge and foreground state.
function load(file, mocks = {}) {
  const code = fs.readFileSync(path.join(__dirname, '../src', file + '.ts'), 'utf8');
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', js)(name => {
    if (mocks[name]) return mocks[name];
    throw Error('Unexpected import ' + name);
  }, module, module.exports);
  return module.exports;
}

const api = load('utils/appRelease');
const makeRelease = (version = '2.1.0') => {
  const tag = 'v' + version;
  const name = 'PALOGPTracker-' + tag + '.apk';
  return { tag_name: tag, draft: false, prerelease: false, assets: [{
    name, state: 'uploaded', size: 94000000, digest: 'sha256:' + 'a'.repeat(64),
    browser_download_url: api.RELEASES + '/download/' + tag + '/' + name,
  }] };
};

test('Android releases: numeric ordering, including two-digit versions, independent of GitHub list order', () => {
  assert.equal(api.androidRelease([makeRelease('2.9.0'), makeRelease('2.10.0'), makeRelease('2.0.11')]).version, '2.10.0');
  assert.equal(api.newer('2.0.10', '2.0.9'), true);
  for (const value of ['2.0.2', '2.0.1', '1.22.0', '2.1', '2.0.3-beta', '3.0.00', '3.1.2/invalid']) {
    assert.equal(api.newer(value, '2.0.2'), false);
  }
});

test('Android releases: ignore drafts, prereleases and unrelated assets', () => {
  const valid = makeRelease();
  assert.equal(api.androidRelease([null, { ...makeRelease('9.0.0'), draft: true },
    { ...makeRelease('8.0.0'), prerelease: true }, makeRelease('3.0.0-rc.1'),
    { ...makeRelease('4.0.0'), assets: [{ name: 'web.zip' }] }, valid]).version, '2.1.0');
  for (const data of [null, {}, [], [makeRelease('2.0.3-rc1')]]) assert.throws(() => api.androidRelease(data));
});

test('Android releases: fail closed on untrusted host, filename, digest, size or partial upload', () => {
  for (const patch of [{ browser_download_url: 'https://example.org/test.apk' },
    { name: '../other.apk' }, { name: 'PALOGPTracker-v2.1.1.apk' },
    { digest: null }, { digest: 'sha256:foo' }, { digest: '1'.repeat(64) },
    { size: 0 }, { size: 0.25 }, { size: 268435457 }, { state: 'open' }]) {
    const row = makeRelease();
    Object.assign(row.assets[0], patch);
    assert.throws(() => api.androidRelease([row]));
  }
});

function setup(storage = new Map(), installed = '2.0.2') {
  const calls = { checks: 0, downloads: 0, install: 0, permission: 0, cancels: 0 };
  const tracking = { currentPoints: [] };
  const app = { currentState: 'active' };
  const release = api.androidRelease([makeRelease()]);
  const native = {
    version: installed, build: 19,
    cached: async () => false,
    allowed: async () => false,
    download: async (...args) => {
      assert.deepEqual(args, [release.version, release.size, release.hash]);
      calls.downloads++;
    },
    install: async () => { calls.install++; },
    cancel: () => { calls.cancels++; },
    openSettings: async () => { calls.permission++; },
  };
  const emitter = { addListener(name, callback) {
    assert.equal(name, 'PaloUpdateProgress');
    emitter.progress = callback;
    return { remove: () => { delete emitter.progress; } };
  } };
  const store = load('store/appUpdateStore', {
    'react-native': { Platform: { OS: 'android' }, NativeModules: { PaloAppUpdate: native }, AppState: app, DeviceEventEmitter: emitter },
    '@react-native-async-storage/async-storage': {
      getItem: async k => storage.get(k) ?? null, setItem: async (k, v) => storage.set(k, v),
    },
    zustand: require('zustand'),
    '../utils/appRelease': { ...api, fetchAndroidRelease: async () => {
      calls.checks++;
      if (calls.offline) throw Error('offline');
      return release;
    } },
    './trackingStore': { useTrackingStore: { getState: () => tracking } },
  }).useAppUpdateStore;
  return { get: store.getState, calls, native, tracking, app, storage, emitter, release };
}

test('Automatic checks coalesce, persist for 12 hours and never download or open a system UI', async t => {
  let time = 1780000000000;
  t.mock.method(Date, 'now', () => time);
  const { get, calls, storage } = setup();
  await Promise.all([get().check(), get().check(), get().check()]);
  assert.deepEqual(calls, { checks: 1, downloads: 0, install: 0, permission: 0, cancels: 0 });
  get().dismiss();
  const next = setup(storage);
  time += 11 * 3600000;
  await next.get().check();
  assert.equal(next.calls.checks, 0);
  assert.equal(next.get().dismissed, '2.1.0');
  assert.equal(next.get().release.version, '2.1.0');
  time += 3600000;
  await next.get().check();
  assert.equal(next.calls.checks, 1);
  await next.get().check(true);
  assert.equal(next.calls.checks, 2);
});

test('Auto-check opt-out survives a restart, manual checks still work, no downgrade after installing', async () => {
  const { get, storage } = setup();
  await get().check();
  get().setAutomatic(false);
  const next = setup(storage, '2.1.0');
  await next.get().check();
  assert.equal(next.calls.checks, 0);
  await next.get().check(true);
  assert.equal(next.calls.checks, 1);
  assert.equal(next.get().release, null);
  await next.get().download();
  assert.equal(next.calls.downloads, 0);
});

test('Recording, paused, saving, GPS transitions, unsaved points and background all defer updating', async () => {
  const { get, calls, tracking, app } = setup();
  await get().check();
  for (const flag of ['isTracking', 'isSaving', 'switchingGps']) {
    tracking[flag] = true;
    await get().download();
    await get().check(true);
    tracking[flag] = false;
  }
  tracking.currentPoints = [{}, {}];
  await get().download();
  tracking.currentPoints = [];
  app.currentState = 'background';
  await get().download();
  assert.equal(calls.checks, 1);
  assert.equal(calls.downloads, 0);
  app.currentState = 'active';
  await get().download();
  tracking.isTracking = true;
  tracking.isPaused = true;
  await get().install();
  assert.equal(calls.permission, 0);
  assert.equal(calls.install, 0);
});

test('Returning from permission settings never launches installer until user confirms', async () => {
  const { get, native, calls } = setup();
  await get().check();
  await get().download();
  assert.equal(get().ready, true);
  assert.equal(calls.permission, 0);
  await get().install();
  assert.equal(calls.permission, 1);
  native.allowed = async () => true;
  await get().check();
  assert.equal(get().allowed, true);
  assert.equal(calls.install, 0);
  await get().install();
  assert.equal(calls.install, 1);
  native.install = async () => { throw { code: 'INVALID' }; };
  await get().install();
  assert.equal(get().ready, false);
  assert.match(get().error, /ダウンロード/);
});

test('Canceled or failed downloads never become installable and always release progress subscriptions', async () => {
  const { get, emitter, native, calls } = setup();
  await get().check();
  let reject;
  native.download = () => new Promise((_, fail) => { reject = fail; });
  const result = get().download();
  emitter.progress(32);
  assert.equal(get().progress, 32);
  get().cancel();
  reject({ code: 'CANCELLED' });
  await result;
  assert.equal(calls.cancels, 1);
  assert.equal(emitter.progress, undefined);
  assert.equal(get().error, null);
  native.download = async () => { throw { code: 'INVALID' }; };
  await get().download();
  assert.match(get().error, /検証/);
  await get().install();
  assert.equal(calls.permission + calls.install, 0);
});

test('Offline retry is throttled, keeps a valid cached download, and leaves manual retry available', async () => {
  const { get, calls, storage } = setup();
  calls.offline = true;
  await get().check();
  await get().check();
  assert.equal(calls.checks, 1);
  assert.equal(get().checkedAt, null);
  calls.offline = false;
  await get().check(true);
  assert.equal(get().error, null);
  const next = setup(storage);
  next.native.cached = async () => true;
  next.calls.offline = true;
  await next.get().check(true);
  assert.ok(next.get().error);
  assert.equal(next.get().ready, true);
});
