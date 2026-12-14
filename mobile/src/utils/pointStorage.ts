import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TrackPoint } from '../types';
import * as FileSystem from 'expo-file-system/legacy';

// Commit a small manifest last. Until it succeeds, the previous snapshot remains readable.
const CHUNK_SIZE = 500;
const chunkDirectory = () => {
  if (!FileSystem.documentDirectory) throw new Error('端末内の保存先を利用できません');
  return FileSystem.documentDirectory + 'gps-point-chunks/';
};
// Do not use %2F in a file URI: Android decodes it into a directory separator.
// Escape the escape character too, so different keys cannot share a filename.
// '_' always starts an escape, so the encoding is prefix-free: escapeName(key + '/') is a
// prefix of exactly the chunk files that belong to that key.
export const escapeName = (key: string) => key.replace(/[^a-zA-Z0-9-]/g, char => '_' + char.charCodeAt(0).toString(16) + '_');
const chunkPath = (key: string) => chunkDirectory() + escapeName(key) + '.json';
async function deleteChunks(keys: string[]) {
  for (const key of keys) await FileSystem.deleteAsync(chunkPath(key), { idempotent: true });
}
// Delete every chunk file of a key that is not in keep. This works without a readable
// manifest (corrupt data must still be discardable) and also removes orphans left by
// writes that were interrupted before or after the manifest switch.
async function deleteStrayChunks(key: string, keep: string[] = []) {
  const dir = chunkDirectory();
  if (!(await FileSystem.getInfoAsync(dir)).exists) return;
  const prefix = escapeName(key + '/');
  const kept = new Set(keep.map(chunk => escapeName(chunk) + '.json'));
  for (const name of await FileSystem.readDirectoryAsync(dir)) {
    if (name.startsWith(prefix) && !kept.has(name)) await FileSystem.deleteAsync(dir + name, { idempotent: true });
  }
}
type PointData = { points: TrackPoint[] };
type Manifest = { version: 1; meta: Record<string, unknown>; chunks: string[]; tail: TrackPoint[]; count: number };
let chain: Promise<unknown> = Promise.resolve();
export function storageOperation<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function manifest(key: string): Promise<Manifest | null> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  const value = JSON.parse(raw) as Manifest;
  if (value.version !== 1 || !Array.isArray(value.chunks) || !Array.isArray(value.tail)
    || value.count !== value.chunks.length * CHUNK_SIZE + value.tail.length) {
    throw new Error('端末内の記録情報を読み込めません。データは削除していません。');
  }
  return value;
}

export async function readPointData<T extends PointData>(key: string): Promise<T | null> {
  const saved = await manifest(key);
  if (!saved) return null;
  const points: TrackPoint[] = [];
  // Bound transient memory rather than loading every JSON string simultaneously.
  for (const chunk of saved.chunks) {
    const raw = await FileSystem.readAsStringAsync(chunkPath(chunk));
    if (!raw) throw new Error('記録の一部を読み込めません。データは削除していません。');
    const data = JSON.parse(raw);
    if (!Array.isArray(data) || data.length !== CHUNK_SIZE) throw new Error('記録データが不完全です');
    points.push(...data);
  }
  points.push(...saved.tail);
  return { ...saved.meta, points } as T;
}

// Metadata only (no chunk files are read). Throws like readPointData on a corrupt manifest.
export async function readPointMeta<T>(key: string): Promise<T | null> {
  const saved = await manifest(key);
  return saved ? saved.meta as T : null;
}

// Best-effort read after readPointData failed: keep every chunk that still parses
// (e.g. one chunk torn by a power cut) instead of losing the whole recording.
// Returns null when nothing usable is left; throws only if the manifest row itself is unreadable.
export async function salvagePointData<T extends PointData>(key: string): Promise<{ data: T; lost: number } | null> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  let saved: Partial<Manifest>;
  try { saved = JSON.parse(raw); } catch { return null; }
  if (!saved || typeof saved !== 'object') return null;
  const points: TrackPoint[] = [];
  let lost = 0;
  for (const chunk of Array.isArray(saved.chunks) ? saved.chunks : []) {
    try {
      const data = JSON.parse(await FileSystem.readAsStringAsync(chunkPath(chunk)));
      if (Array.isArray(data) && data.length > 0) { points.push(...data); continue; }
    } catch { /* counted as lost below */ }
    lost += CHUNK_SIZE;
  }
  if (Array.isArray(saved.tail)) points.push(...saved.tail);
  const valid = points.filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Number.isFinite(p.timestamp));
  if (!valid.length) return null;
  return { data: { ...(saved.meta ?? {}), points: valid } as unknown as T, lost: lost + points.length - valid.length };
}

// append=true is only for an append-only recording with the same startTime.
export async function writePointData<T extends PointData>(key: string, data: T, append = false): Promise<void> {
  // An unreadable previous manifest blocks appends (they would reuse its chunks), but a full
  // rewrite does not depend on it: replace it and sweep its files afterwards.
  const previous = append ? await manifest(key) : await manifest(key).catch(() => null);
  const { points, ...meta } = data;
  const reuse = append && previous && previous.meta.startTime === (meta as Record<string, unknown>).startTime
    && previous.count <= points.length;
  const chunks = reuse ? [...previous.chunks] : [];
  const created: string[] = [];
  const generation = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await FileSystem.makeDirectoryAsync(chunkDirectory(), { intermediates: true });
  try {
    for (let offset = chunks.length * CHUNK_SIZE; offset + CHUNK_SIZE <= points.length; offset += CHUNK_SIZE) {
      const chunk = `${key}/points/${generation}/${offset}`;
      created.push(chunk);
      await FileSystem.writeAsStringAsync(chunkPath(chunk), JSON.stringify(points.slice(offset, offset + CHUNK_SIZE)));
      chunks.push(chunk);
    }
    const next: Manifest = { version: 1, meta, chunks, tail: points.slice(chunks.length * CHUNK_SIZE), count: points.length };
    await AsyncStorage.setItem(key, JSON.stringify(next));
  } catch (error) {
    // A failed write must never remove chunks belonging to the last committed manifest.
    if (created.length) await deleteChunks(created).catch(() => {});
    throw error;
  }
  if (previous && !reuse && previous.chunks.length) {
    await deleteChunks(previous.chunks).catch(() => {});
  }
  // A full rewrite owns every file of the key: sweep orphans (and an unreadable predecessor's files).
  if (!append) await deleteStrayChunks(key, chunks).catch(() => {});
}

// Must succeed even when the stored data is corrupt, so the user can always discard it.
export async function removePointData(key: string): Promise<void> {
  await AsyncStorage.removeItem(key);
  await deleteStrayChunks(key).catch(() => {});
}
