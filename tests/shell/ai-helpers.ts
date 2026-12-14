import type { WorkbenchStorage } from '../../src/ai/store';

/** 内存里的本机单键存储替身(只给 AI 工作台测试用)。 */
export const memoryStorage = (): WorkbenchStorage & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, keys: () => [...map.keys()], get: k => map.get(k) ?? null, set: (k, v) => { map.set(k, v); }, remove: k => { map.delete(k); } };
};
