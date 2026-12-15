import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hydrateRoutePoints, getRoute, restoreRoutePoints, updateRoutePoints, type Route, type TrackPoint } from '../../firebase/data';
import { exportRoutesGpx } from '../exportRoutes';
import { getCachedPoints, putCachedPoints, routeFingerprint } from '../pointsCache';
import { IncompleteRouteError } from '../../../../shared/src/routePoints';

const db = vi.hoisted(() => ({
  getDocsFromServer: vi.fn(), getDocFromServer: vi.fn(), writeBatch: vi.fn(),
  query: vi.fn(), doc: vi.fn(), collection: vi.fn(), orderBy: vi.fn(),
}));
vi.mock('firebase/firestore', () => db);
vi.mock('../../firebase/config', () => ({ db: {} }));

const route: Route = {
  id: 'test', name: 'test', userId: 'user', tags: [], startTime: 1, endTime: 203925,
  totalDistance: 90, avgSpeed: 0, maxSpeed: 0, points: [], pointCount: 203925,
  createdAt: 1, source: 'recorded',
};
const point = (timestamp: number): TrackPoint => ({ timestamp, lat: 0, lng: 0, speed: 0 });
const partial = Array<TrackPoint>(180000).fill(point(1));
const page = (...chunks: TrackPoint[][]) => ({
  docs: chunks.map((points, i) => ({ data: () => ({ i, points }) })),
});
const full = () => page(...Array.from({ length: 136 }, (_, i) =>
  Array.from({ length: i === 135 ? 1425 : 1500 }, (_, j) => point(i * 1500 + j + 1))));

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('invalidates earlier edits even if distance, time and count are unchanged', () => {
  expect(routeFingerprint({ ...route, backupAt: 2 })).not.toBe(routeFingerprint({ ...route, backupAt: 1 }));
});

it('publishes exactly once when the last chunk arrives during retry', async () => {
  vi.useFakeTimers();
  db.getDocsFromServer.mockResolvedValueOnce(page([point(1)])).mockResolvedValueOnce(page([point(1), point(2)]));
  const publish = vi.fn();
  const load = hydrateRoutePoints([{ ...route, pointCount: 2 }], publish);
  await vi.runAllTimersAsync();
  await load;
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith(route.id, [point(1), point(2)]);
});

it('discards a short cache with the correct fingerprint, then publishes and caches all 136 chunks', async () => {
  const get = vi.fn().mockResolvedValue(partial);
  const put = vi.fn().mockResolvedValue(undefined);
  const publish = vi.fn();
  db.getDocsFromServer.mockResolvedValue(full());
  await hydrateRoutePoints([route], publish, { get, put });
  const result = publish.mock.calls[0][1];
  expect(result).toHaveLength(203925);
  expect(result[180000].timestamp).toBe(180001);
  expect(result.at(-1).timestamp).toBe(route.endTime);
  expect(put.mock.calls[0][1]).toBe(result);
  await hydrateRoutePoints([route], publish, { get: async () => result, put });
  expect(db.getDocsFromServer).toHaveBeenCalledTimes(1);
});

it('rejects a partial IndexedDB entry even if its metadata matches and never writes it back', async () => {
  const read = { result: { fp: routeFingerprint(route), points: partial }, onsuccess: () => {} };
  const transaction = vi.fn(() => ({ objectStore: () => ({ get: () => {
    queueMicrotask(() => read.onsuccess());
    return read;
  } }) }));
  const open = { result: { transaction }, onsuccess: () => {} };
  vi.stubGlobal('indexedDB', { open: () => { queueMicrotask(() => open.onsuccess()); return open; } });
  expect(await getCachedPoints(route)).toBeNull();
  await putCachedPoints(route, partial);
  expect(transaction).toHaveBeenCalledTimes(1);
});

it('retries an upload in progress once and never exposes an incomplete response', async () => {
  vi.useFakeTimers();
  const put = vi.fn().mockResolvedValue(undefined);
  const publish = vi.fn(), failed = vi.fn();
  db.getDocsFromServer.mockResolvedValue(page(partial));
  const load = hydrateRoutePoints([route], publish, { get: async () => null, put }, failed);
  await vi.runAllTimersAsync();
  await load;
  expect(db.getDocsFromServer).toHaveBeenCalledTimes(2);
  expect(failed).toHaveBeenCalledWith(route.id);
  expect(put).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  await expect(exportRoutesGpx([{ ...route, points: partial }])).rejects.toThrow(IncompleteRouteError);
});

it('blocks edits from a truncated base and refuses to overwrite an incomplete server copy', async () => {
  const replacement = [point(1), point(2)];
  await expect(updateRoutePoints({ ...route, points: partial }, replacement)).rejects.toThrow(IncompleteRouteError);
  expect(db.getDocFromServer).not.toHaveBeenCalled();
  db.getDocFromServer.mockResolvedValue({ exists: () => true, data: () => route });
  db.getDocsFromServer.mockResolvedValue(page(partial));
  await expect(updateRoutePoints({ ...route, points: Array(203925).fill(point(1)) }, replacement))
    .rejects.toThrow(IncompleteRouteError);
  expect(db.writeBatch).not.toHaveBeenCalled();
});

it('supports legacy inline points and rejects missing chunks even if the total matches', async () => {
  const legacy = { ...route, points: [point(1), point(2)], pointCount: undefined };
  db.getDocFromServer.mockResolvedValueOnce({ exists: () => true, data: () => legacy });
  expect((await getRoute('test'))?.points).toEqual(legacy.points);
  db.getDocFromServer.mockResolvedValue({ exists: () => true, data: () => ({ pointCount: 2 }) });
  db.getDocsFromServer.mockResolvedValue({ docs: [{ data: () => ({ i: 1, points: legacy.points }) }] });
  await expect(getRoute('test')).rejects.toThrow(IncompleteRouteError);
});

it('rejects truncated backups and same-length concurrent changes before writing', async () => {
  const base = { ...route, points: [point(1), point(2)], pointCount: 2, endTime: 2 };
  db.getDocFromServer.mockResolvedValue({ exists: () => true, data: () => base });
  db.getDocsFromServer.mockResolvedValue({ docs: [{ data: () => ({ i: 0, points: base.points, pointCount: 3 }) }] });
  await expect(restoreRoutePoints(base)).rejects.toThrow(IncompleteRouteError);
  const stale = { ...base, points: [{ ...point(1), lng: 1 }, point(2)] };
  await expect(updateRoutePoints(stale, base.points)).rejects.toThrow(/更新されました/);
  expect(db.writeBatch).not.toHaveBeenCalled();
});
