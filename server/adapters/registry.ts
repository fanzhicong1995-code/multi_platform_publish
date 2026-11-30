import { douyinAdapter } from './douyin.ts';
import { stubAdapters } from './stubs.ts';
import type { PlatformAdapter, PlatformId } from './types.ts';

export function createRegistry(extra?: PlatformAdapter[]): Map<PlatformId, PlatformAdapter> {
  const list = extra ?? [douyinAdapter, ...stubAdapters];
  const map = new Map<PlatformId, PlatformAdapter>();
  for (const adapter of list) {
    if (map.has(adapter.id)) throw new Error(`平台重复：${adapter.id}`);
    map.set(adapter.id, adapter);
  }
  return map;
}

export function listAdapters(registry: Map<PlatformId, PlatformAdapter>): PlatformAdapter[] {
  const order: PlatformId[] = ['douyin', 'xiaohongshu', 'channels', 'bilibili', 'weibo', 'kuaishou'];
  return order.map((id) => registry.get(id)).filter((item): item is PlatformAdapter => Boolean(item));
}
