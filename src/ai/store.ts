/**
 * AI 工作台的本机原文(#97 AC-2):一段口述/键入的原文按「库 · 作者 · 目标周」各存一格,
 * 只写本机单键存储(localStorage),不写 vault、不写插件数据、不随同步离开本机。
 * 每格独立:切换作者或周、关闭面板都不会把一格的文字写进另一格。
 * 本模块不引用 obsidian,存储由外壳注入,测试用内存替身。
 */
import { isValidDate, mondayOf } from '../core/weeks';

export interface WorkbenchStorage { keys(): string[]; get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
export interface WorkbenchScope { vault: string; author: string; week: string }
export interface WorkbenchRecord<T = unknown> {
  /** 原文,原样保存(不去空白、不改写) */ text: string;
  /** 参考日期:相对日期(昨天、下周一)按它解析;必须落在目标周 */ refDay: string;
  /** 最近一次整理的待确认条目(#99);只是草稿,不是记录 */ items?: T[] | null;
  /** 已放入周报的次数与时间:再次放入时提醒(重复提交) */ handed?: number[];
  updated: number;
}

const PREFIX = 'deal-flow:ai-workbench:v1:';

export class WorkbenchStoreError extends Error {}

export class WorkbenchStore<T = unknown> {
  constructor(private readonly storage: WorkbenchStorage, private readonly now: () => number = Date.now) {}

  private key(s: WorkbenchScope): string {
    if (!isValidDate(s.week) || mondayOf(s.week) !== s.week) throw new WorkbenchStoreError(`目标周不是周一:${s.week}`);
    return PREFIX + JSON.stringify([s.vault, s.author.trim(), s.week]);
  }

  /** 没有记录返回 null;记录损坏时抛错,原始内容保留在本机不动。 */
  read(scope: WorkbenchScope): WorkbenchRecord<T> | null {
    const raw = this.storage.get(this.key(scope));
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw) as { version?: number; record?: WorkbenchRecord<T> };
      const r = v.record;
      if (v.version !== 1 || typeof r?.text !== 'string' || typeof r.refDay !== 'string' || typeof r.updated !== 'number') throw new Error();
      if (r.items !== undefined && r.items !== null && !Array.isArray(r.items)) throw new Error();
      if (r.handed !== undefined && !Array.isArray(r.handed)) throw new Error();
      return r;
    } catch {
      throw new WorkbenchStoreError('本机暂存的工作台原文损坏,原始内容已保留,没有覆盖。请先复制要保留的文字,再点「清除这份原文」。');
    }
  }

  /** 写一格。原文为空且没有条目时删除这一格,不留空壳。 */
  write(scope: WorkbenchScope, record: Omit<WorkbenchRecord<T>, 'updated'>): void {
    const key = this.key(scope);
    if (record.text === '' && !(record.items?.length) && !(record.handed?.length)) { this.storage.remove(key); return; }
    this.storage.set(key, JSON.stringify({ version: 1, record: { ...record, updated: this.now() } }));
  }

  clear(scope: WorkbenchScope): void { this.storage.remove(this.key(scope)); }

  /** 本库里存有原文的格(作者、周),新的在前;损坏的格也列出,好让用户找到并清除。 */
  list(vault: string): Array<{ author: string; week: string; updated: number | null }> {
    const out: Array<{ author: string; week: string; updated: number | null }> = [];
    for (const k of this.storage.keys()) {
      if (!k.startsWith(PREFIX)) continue;
      let parts: unknown;
      try { parts = JSON.parse(k.slice(PREFIX.length)); } catch { continue; }
      if (!Array.isArray(parts) || parts[0] !== vault || typeof parts[1] !== 'string' || typeof parts[2] !== 'string') continue;
      let updated: number | null = null;
      try { updated = this.read({ vault, author: parts[1], week: parts[2] })?.updated ?? null; } catch { updated = null; }
      out.push({ author: parts[1], week: parts[2], updated });
    }
    return out.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  }
}

/** 外壳用:浏览器的 localStorage;不可用时返回 undefined(原文只留在面板里,关闭即失)。 */
export function localWorkbenchStorage(): WorkbenchStorage | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  return {
    keys: () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => k !== null),
    get: key => localStorage.getItem(key),
    set: (key, value) => localStorage.setItem(key, value),
    remove: key => localStorage.removeItem(key),
  };
}

/** localStorage 不可用时的退路:只在内存里,面板关闭即丢失(界面如实提示)。 */
export function memoryWorkbenchStorage(): WorkbenchStorage {
  const map = new Map<string, string>();
  return { keys: () => [...map.keys()], get: k => map.get(k) ?? null, set: (k, v) => { map.set(k, v); }, remove: k => { map.delete(k); } };
}
