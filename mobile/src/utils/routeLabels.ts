import type { Car } from '../types';
import type { TagDef } from '../firebase/cars';

type CarLabel = Pick<Car, 'nickname' | 'tagId'>;
type Tag = Pick<TagDef, 'id' | 'name' | 'color'>;
export type RouteLabel = { id: string; name: string; color?: string };

// タグだけ残っている過去の記録も表示。車が1台だけでも、タグのないルートには補完しない。
export function routeLabelIndex(tags: Tag[], cars: CarLabel[]) {
  const index = new Map<string, RouteLabel>();
  for (const { id, name, color } of tags) {
    if (id && name?.trim()) index.set(id, { id, name: name.trim(), color });
  }
  // 複数の車が同じ統計タグを使うときは車名を断定しない。
  const nicknames = new Map<string, string | null>();
  for (const { tagId, nickname } of cars) {
    if (tagId) nicknames.set(tagId, nicknames.has(tagId) ? null : nickname?.trim());
  }
  for (const [id, car] of nicknames) {
    if (!car) continue;
    const tag = index.get(id);
    const name = tag && tag.name !== car ? car + ' · ' + tag.name : car;
    index.set(id, { id, name, color: tag?.color });
  }
  return index;
}

export function routeLabels(ids: string[] | undefined, index: ReadonlyMap<string, RouteLabel>) {
  const labels: RouteLabel[] = [];
  for (const id of new Set(ids)) {
    const label = index.get(id);
    if (label) labels.push(label);
  }
  return labels;
}
