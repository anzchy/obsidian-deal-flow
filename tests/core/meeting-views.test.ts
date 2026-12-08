import { describe, it, expect } from 'vitest';
import {
  BASE_SPECS,
  ENDED_BASE_PATH,
  EVENT_BASE_PATH,
  REPORTS_BASE_PATH,
  effectiveBaseVersion,
  ensureBaseFiles,
  findOutdatedBases,
  isBaseModified,
  managedBaseWarning,
  parseBaseVersion,
} from '../../src/core/bases';
import { groupByProperties, parseBaseYaml, sameBaseMeaning } from '../../src/core/base-yaml';

// 周报列表(VIEW-07)、已结束(VIEW-05)、时间线「原因」列(#14 验收 5)的视图模板。数据全部虚构。

const spec = (path: string) => BASE_SPECS.find(s => s.path === path)!;
type Obj = Record<string, unknown>;
const parsed = (path: string): Obj => parseBaseYaml(spec(path).content) as Obj;
const view = (path: string): Obj => (parsed(path).views as Obj[])[0]!;
const filters = (path: string): string[] => ((parsed(path).filters as Obj).and as string[]);

/**
 * 按 T11 真机样本(tests/fixtures/bases-rewritten-by-obsidian/)观察到的规则,模拟 Obsidian 的 Bases 打开视图后重写文件:
 * 丢掉首行版本注释;单引号去掉(以 `!` 开头的改成双引号);列与排序里的 `note.xxx` 写成 `xxx`。
 * 这两个新视图还没有真机重写样本,这里是合成的(真机清单里列为待取证)。
 */
function rewriteLikeObsidian(text: string): string {
  return text
    .replace(/^# deal-flow-base-version: \d+\n/, '')
    .replace(/'([^'\n]*)'/g, (_m, inner: string) => (inner.startsWith('!') ? `"${inner}"` : inner))
    .replace(/^( {6}- (?:property: )?)note\./gm, '$1'); // 只在列(order)与排序(sort)里;筛选里的 note. 不动(T11 样本如此)
}

describe('周报列表 视图/周报.base(VIEW-07)', () => {
  it('lists only weekly reports, by week (newest first) and then author', () => {
    expect(REPORTS_BASE_PATH).toBe('视图/周报.base');
    expect(filters(REPORTS_BASE_PATH)).toEqual(['file.inFolder("周报")', 'note.type == "weekly"']);
    expect(view(REPORTS_BASE_PATH)).toMatchObject({
      type: 'table',
      name: '周报',
      order: ['file.name', 'note.week', 'note.author'],
      sort: [{ property: 'note.week', direction: 'DESC' }, { property: 'note.author', direction: 'ASC' }],
    });
    expect(parsed(REPORTS_BASE_PATH).properties).toMatchObject({ 'note.week': { displayName: '周(周一)' }, 'note.author': { displayName: '作者' } });
  });

  it('is read-only: no grouping at all, so nothing in it can rewrite week or author', () => {
    expect(groupByProperties(spec(REPORTS_BASE_PATH).content)).toEqual([]);
  });
});

describe('已结束 视图/已结束.base(VIEW-05)', () => {
  it('lists only engagements that have an outcome', () => {
    expect(ENDED_BASE_PATH).toBe('视图/已结束.base');
    expect(filters(ENDED_BASE_PATH)).toEqual(['file.inFolder("跟进")', '!note.engagement_id.isEmpty()', '!note.outcome.isEmpty()']);
  });

  it('groups by a formula in the order 已投、放弃、观察池 (never directly by the outcome property)', () => {
    expect(view(ENDED_BASE_PATH).groupBy).toEqual({ property: 'formula.outcome_group', direction: 'ASC' });
    const f = (parsed(ENDED_BASE_PATH).formulas as Obj).outcome_group as string;
    const groups = [...f.matchAll(/"(\d) (已投|放弃|观察池)"/g)].map(m => `${m[1]} ${m[2]}`);
    expect(groups).toEqual(['1 已投', '2 放弃', '3 观察池']);
    expect(f).toContain('"? 结局无法识别"'); // 手工写坏的结局单独一组,不混进三组里
  });

  it('shows the drop reason only for 放弃, and flags a 放弃 without one instead of showing a blank', () => {
    expect((parsed(ENDED_BASE_PATH).formulas as Obj).reason).toBe('if(note.outcome == "放弃", if(note.drop_reason.isEmpty(), "(缺放弃原因)", note.drop_reason), "")');
    expect(parsed(ENDED_BASE_PATH).properties).toMatchObject({ 'formula.reason': { displayName: '放弃原因' }, 'note.outcome': { displayName: '结局' } });
  });

  it('columns: 项目、基金、结局、放弃原因、起始、最近一次; most recently active first within a group', () => {
    expect(view(ENDED_BASE_PATH)).toMatchObject({
      type: 'table',
      name: '已结束',
      order: ['note.deal', 'note.fund_id', 'note.outcome', 'formula.reason', 'note.started', 'note.last_activity'],
      sort: [{ property: 'note.last_activity', direction: 'DESC' }],
    });
  });
});

describe('项目页时间线 视图/事件.base 第 2 版:「原因」列(#14 验收 5,J5 看历史放弃原因)', () => {
  it('adds the event reason as the last column, displayed as 原因', () => {
    expect(spec(EVENT_BASE_PATH).version).toBe(2);
    expect(view(EVENT_BASE_PATH).order).toEqual(['file.name', 'note.day', 'note.type', 'note.author', 'note.source', 'note.reason']);
    expect(parsed(EVENT_BASE_PATH).properties).toEqual({ 'note.reason': { displayName: '原因' } });
  });

  it('keeps the same rows: the filter is unchanged from version 1', () => {
    expect(filters(EVENT_BASE_PATH)).toEqual(['file.inFolder("事件")', 'deal_id == this.deal_id']);
  });

  it('a pristine v1 file is offered 1 → 2 unmodified (VIEW-12 prompt, not overwritten), and says what is new', () => {
    const v1 = spec(EVENT_BASE_PATH).historical[1]![0]!;
    expect(parseBaseVersion(v1)).toBe(1);
    const [u] = findOutdatedBases(new Map([[EVENT_BASE_PATH, v1]]));
    expect(u).toMatchObject({ currentVersion: 1, latestVersion: 2, modified: false });
    expect(u!.whatsNew).toContain('原因');
    expect(ensureBaseFiles(new Map([[EVENT_BASE_PATH, v1]])).some(w => w.path === EVENT_BASE_PATH)).toBe(false);
  });

  it('a v1 file rewritten by Bases (marker lost) is still v1 and unmodified', () => {
    const v1 = rewriteLikeObsidian(spec(EVENT_BASE_PATH).historical[1]![0]!);
    expect(parseBaseVersion(v1)).toBe(0);
    const [u] = findOutdatedBases(new Map([[EVENT_BASE_PATH, v1]]));
    expect(u).toMatchObject({ currentVersion: 1, latestVersion: 2, modified: false });
  });

  it('the v0 files (#26/#28 and #36) are still recognised and offered the update', () => {
    for (const t of spec(EVENT_BASE_PATH).historical[0]!) {
      expect(findOutdatedBases(new Map([[EVENT_BASE_PATH, t]]))[0]).toMatchObject({ currentVersion: 0, latestVersion: 2, modified: false });
    }
  });
});

describe('the new views go through VIEW-12: never silently overwritten, and a Bases rewrite is not a user edit', () => {
  const NEW = [REPORTS_BASE_PATH, ENDED_BASE_PATH];

  it('are created on a vault that lacks them, with a version marker', () => {
    const vault = new Map(BASE_SPECS.filter(s => !NEW.includes(s.path)).map(s => [s.path, s.content]));
    const writes = ensureBaseFiles(vault);
    expect(writes.map(w => w.path).sort()).toEqual([...NEW].sort());
    for (const w of writes) expect(parseBaseVersion(w.content)).toBe(1);
  });

  it('a user file of the same name is never overwritten; it is offered the update as hand-modified', () => {
    for (const path of NEW) {
      const mine = 'filters:\n  and:\n    - file.inFolder("周报")\nviews:\n  - type: table\n    name: 我的\n';
      expect(ensureBaseFiles(new Map([[path, mine]])).some(w => w.path === path)).toBe(false);
      expect(findOutdatedBases(new Map([[path, mine]]))[0]).toMatchObject({ path, currentVersion: 0, latestVersion: 1, modified: true });
      expect(managedBaseWarning(spec(path), mine)).toMatch(/不是插件的受管版本/);
    }
  });

  it('after Bases rewrites them (marker gone, quotes changed, note. dropped) they are still the managed current version', () => {
    for (const path of NEW) {
      const rewritten = rewriteLikeObsidian(spec(path).content);
      expect(rewritten).not.toBe(spec(path).content);
      expect(parseBaseVersion(rewritten)).toBe(0);
      expect(sameBaseMeaning(rewritten, spec(path).content)).toBe(true);
      expect(effectiveBaseVersion(spec(path), rewritten)).toBe(1);
      expect(isBaseModified(spec(path), rewritten, 1)).toBe(false);
      expect(managedBaseWarning(spec(path), rewritten)).toBeNull();
      expect(findOutdatedBases(new Map([[path, rewritten]]))).toEqual([]);
    }
    const ev = rewriteLikeObsidian(spec(EVENT_BASE_PATH).content);
    expect(managedBaseWarning(spec(EVENT_BASE_PATH), ev)).toBeNull();
    expect(findOutdatedBases(new Map([[EVENT_BASE_PATH, ev]]))).toEqual([]);
  });

  it('a real change in meaning on top of the rewrite still warns', () => {
    const cases: Array<[string, string, string]> = [
      [REPORTS_BASE_PATH, 'direction: DESC', 'direction: ASC'],
      [REPORTS_BASE_PATH, '      - author\n', ''],
      [ENDED_BASE_PATH, '"(缺放弃原因)"', '""'],
      [ENDED_BASE_PATH, '"!note.outcome.isEmpty()"', 'note.outcome.isEmpty()'],
    ];
    for (const [path, from, to] of cases) {
      const rewritten = rewriteLikeObsidian(spec(path).content);
      expect(rewritten, `${path}: ${from}`).toContain(from);
      expect(managedBaseWarning(spec(path), rewritten.replace(from, to)), `${path}: ${from}`).toMatch(/不是插件的受管版本/);
    }
  });

  it('a user who regrouped the ended view by the outcome property is told it rewrites data', () => {
    const byOutcome = spec(ENDED_BASE_PATH).content.replace('property: formula.outcome_group', 'property: note.outcome');
    expect(managedBaseWarning(spec(ENDED_BASE_PATH), byOutcome)).toMatch(/按属性「note\.outcome」直接分组/);
  });
});

describe('guard: no plugin view groups directly by a property (S0 C3a: property grouping lets a drag rewrite data)', () => {
  it('every groupBy in every template is a formula, checked on the parsed structure', () => {
    for (const s of BASE_SPECS) {
      const groups = groupByProperties(s.content);
      expect(groups, s.path).not.toBeNull();
      for (const g of groups!) expect(g, s.path).toMatch(/^formula\./);
    }
  });

  it('the guard itself catches a property grouping', () => {
    expect(groupByProperties('views:\n  - type: table\n    name: x\n    groupBy:\n      property: note.outcome\n      direction: ASC\n')).toEqual(['note.outcome']);
  });
});
