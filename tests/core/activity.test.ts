import { describe, it, expect } from 'vitest';
import {
  STALE_DAYS, activityEdits, dealStatuses, deriveActivity, isStale, staleEngagements,
} from '../../src/core/activity';
import { applyNoteEdit } from '../../src/core/stages';
import { parseFrontmatter } from '../../src/core/frontmatter';

// 全部是虚构数据。「今天」由测试注入,不读系统时钟。
const deal = (id: string, name: string): [string, string] =>
  [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\nengagement_summary: []\n---\n# ${name}\n`];
const eng = (id: string, dealId: string, o: { stage?: string | null; outcome?: string | null; started?: string; fund?: string; extra?: string } = {}): [string, string] =>
  [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: ${o.fund ?? '主基金'}\nstage: ${o.stage === undefined ? '尽调' : o.stage ?? ''}\noutcome: ${o.outcome ?? ''}\nstarted: ${o.started ?? '2026-09-01'}\n${o.extra ?? ''}---\n跟进\n`];
let evn = 0;
const ev = (dealId: string, engagementId: string | null, type: string, day: string, extra = ''): [string, string] => {
  const id = `ev-${String(++evn).padStart(4, '0')}`;
  return [`事件/${id}.md`, `---\nevent_id: ${id}\ndeal_id: ${dealId}\nengagement_id: ${engagementId ?? ''}\ntype: ${type}\nweek: 2026-11-30\nday: ${day}\nauthor: 作者甲\n${extra}---\n内容\n`];
};
const vaultOf = (...entries: Array<[string, string]>): Map<string, string> => new Map(entries);
const TODAY = '2026-12-07';

describe('「最近一次」只取进展与决策(VIEW-06)', () => {
  it('engagement: latest 进展/决策 attributed to it; 待办 and other engagements do not count', () => {
    const v = vaultOf(
      deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'), eng('eng-b', 'd-1', { fund: '专项基金' }),
      ev('d-1', 'eng-a', '进展', '2026-10-01'),
      ev('d-1', 'eng-a', '决策', '2026-10-20'),
      ev('d-1', 'eng-a', '待办', '2026-12-01'),
      ev('d-1', 'eng-b', '进展', '2026-11-30'),
    );
    const a = deriveActivity(v);
    expect(a.engagements.get('eng-a')!.lastActivity).toBe('2026-10-20');
    expect(a.engagements.get('eng-b')!.lastActivity).toBe('2026-11-30');
  });

  it('deal: latest 进展/决策 of the whole project, including 仅项目 events, never 待办', () => {
    const v = vaultOf(
      deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'),
      ev('d-1', 'eng-a', '进展', '2026-10-01'),
      ev('d-1', null, '进展', '2026-11-02'),
      ev('d-1', null, '待办', '2026-12-05'),
    );
    expect(deriveActivity(v).deals.get('d-1')!.lastActivity).toBe('2026-11-02');
  });

  it('no 进展/决策 at all: 最近一次 is empty', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'), ev('d-1', 'eng-a', '待办', '2026-11-01'));
    expect(deriveActivity(v).engagements.get('eng-a')!.lastActivity).toBeNull();
    expect(deriveActivity(v).deals.get('d-1')!.lastActivity).toBeNull();
  });

  it('ignores events with an invalid day instead of guessing', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'), ev('d-1', 'eng-a', '进展', '2026-13-40'), ev('d-1', 'eng-a', '进展', '2026-10-01'));
    expect(deriveActivity(v).engagements.get('eng-a')!.lastActivity).toBe('2026-10-01');
  });
});

describe('超期未动(VIEW-04,ADR-0005):距归属于它的最近进展或决策超过 30 天', () => {
  const base = (...events: Array<[string, string]>) => vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { started: '2026-06-01' }), ...events);
  const staleOf = (v: Map<string, string>, today = TODAY) => staleEngagements(v, today).map(s => s.engagement.id);

  it('exactly 30 days is not stale; 31 days is', () => {
    expect(STALE_DAYS).toBe(30);
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-11-07')))).toEqual([]);        // 30 天
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-11-06')))).toEqual(['eng-a']); // 31 天
    expect(staleOf(base(ev('d-1', 'eng-a', '决策', '2026-11-06')))).toEqual(['eng-a']);
  });

  it('crosses month and year boundaries on the local calendar', () => {
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-12-01')), '2026-12-31')).toEqual([]);
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-12-01')), '2027-01-01')).toEqual(['eng-a']);
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2028-01-30')), '2028-02-29')).toEqual([]);     // 闰年:30 天
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2028-01-30')), '2028-03-01')).toEqual(['eng-a']); // 31 天
  });

  it('with no 进展/决策 the clock starts at the engagement start date', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { started: '2026-11-07' }));
    expect(staleOf(v)).toEqual([]);
    const w = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { started: '2026-11-06' }));
    expect(staleOf(w)).toEqual(['eng-a']);
  });

  it('a new 待办 does not reset the clock', () => {
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', 'eng-a', '待办', '2026-12-06')))).toEqual(['eng-a']);
  });

  it('a planned day on a 待办 does not reset the clock (whatever it is called or set to)', () => {
    const v = base(ev('d-1', 'eng-a', '进展', '2026-10-01'),
      ev('d-1', 'eng-a', '待办', '2026-10-02', 'planned: 2026-12-08\nplanned_day: 2026-12-08\n'));
    expect(staleOf(v)).toEqual(['eng-a']);
  });

  it('a 仅项目 event (even 进展/决策) does not reset any engagement', () => {
    const v = base(ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', null, '决策', '2026-12-06'), ev('d-1', null, '进展', '2026-12-06'));
    expect(staleOf(v)).toEqual(['eng-a']);
  });

  it('an event attributed to another engagement of the same project does not reset this one', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { started: '2026-06-01' }), eng('eng-b', 'd-1', { started: '2026-06-01' }),
      ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', 'eng-b', '进展', '2026-12-06'));
    expect(staleOf(v)).toEqual(['eng-a']);
  });

  it('a 进展 or 决策 attributed to it does reset the clock', () => {
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', 'eng-a', '进展', '2026-12-01')))).toEqual([]);
    expect(staleOf(base(ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', 'eng-a', '决策', '2026-12-01')))).toEqual([]);
  });

  it('engagements with an outcome never appear (已投、放弃、观察池)', () => {
    for (const outcome of ['已投', '放弃', '观察池']) {
      const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { stage: null, outcome, started: '2025-01-01' }));
      expect(staleOf(v)).toEqual([]);
      expect(deriveActivity(v).engagements.get('eng-a')!.staleFrom).toBeNull();
    }
  });

  it('lists stale engagements oldest first', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'),
      eng('eng-a', 'd-1', { started: '2026-08-01' }), eng('eng-b', 'd-2', { started: '2026-07-01' }));
    expect(staleOf(v)).toEqual(['eng-b', 'eng-a']);
  });

  it('isStale compares the derived start-of-stale day with today', () => {
    expect(isStale('2026-12-07', '2026-12-07')).toBe(true);
    expect(isStale('2026-12-08', '2026-12-07')).toBe(false);
    expect(isStale(null, '2026-12-07')).toBe(false);
  });

  it('staleFrom is the first day the engagement counts as stale (last activity + 31 days)', () => {
    const v = base(ev('d-1', 'eng-a', '进展', '2026-11-06'));
    expect(deriveActivity(v).engagements.get('eng-a')!.staleFrom).toBe('2026-12-07');
  });
});

describe('并行状态(DEAL-04)', () => {
  it('shows every engagement of the project and marks which one is stale', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'),
      eng('eng-a', 'd-1', { stage: null, outcome: '已投', fund: '主基金', started: '2025-01-01' }),
      eng('eng-b', 'd-1', { stage: '尽调', fund: '专项基金', started: '2026-06-01' }),
      ev('d-1', 'eng-b', '进展', '2026-10-01'));
    const [s] = dealStatuses(v, TODAY);
    expect(s!.untouched).toBe(false);
    expect(s!.items.map(i => [i.label, i.stale, i.staleDays])).toEqual([
      ['主基金 · 已投', false, null],
      ['专项基金 · 尽调', true, 67],
    ]);
  });

  it('a project without engagements is 未接触', () => {
    const [s] = dealStatuses(vaultOf(deal('d-1', '示例项目甲')), TODAY);
    expect(s).toMatchObject({ untouched: true, items: [] });
  });
});

describe('derived properties written to notes (rebuildable from events)', () => {
  const fmOf = (v: Map<string, string>, path: string) => parseFrontmatter(v.get(path)!).data;
  const applied = (v: Map<string, string>) => {
    const out = new Map(v);
    for (const e of activityEdits(v)) out.set(e.path, applyNoteEdit(out.get(e.path)!, e));
    return out;
  };

  it('writes last_activity, stale_from and a link to the project on engagements, and the summary fields on deals', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'),
      eng('eng-a', 'd-1', { started: '2026-06-01' }), eng('eng-b', 'd-1', { stage: '初聊', fund: '专项基金', started: '2026-11-20' }),
      ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-1', null, '决策', '2026-11-15'));
    const out = applied(v);
    expect(fmOf(out, '跟进/eng-a.md')).toMatchObject({ deal: '[[项目/示例项目甲]]', last_activity: '2026-10-01', stale_from: '2026-11-01' });
    expect(fmOf(out, '跟进/eng-b.md')).toMatchObject({ deal: '[[项目/示例项目甲]]', stale_from: '2026-12-21' });
    expect(fmOf(out, '跟进/eng-b.md').last_activity ?? null).toBeNull();
    expect(fmOf(out, '项目/示例项目甲.md')).toMatchObject({ last_activity: '2026-11-15', stale_from: '2026-11-01', stale_next: '主基金 · 尽调' });
  });

  it('is idempotent: nothing to write once the notes match the events', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'), ev('d-1', 'eng-a', '进展', '2026-10-01'));
    expect(activityEdits(applied(v))).toEqual([]);
  });

  it('rebuilds after an event is deleted', () => {
    const late = ev('d-1', 'eng-a', '进展', '2026-12-01');
    const v = applied(vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1'), ev('d-1', 'eng-a', '进展', '2026-10-01'), late));
    expect(fmOf(v, '跟进/eng-a.md').last_activity).toBe('2026-12-01');
    v.delete(late[0]);
    const again = applied(v);
    expect(fmOf(again, '跟进/eng-a.md').last_activity).toBe('2026-10-01');
    expect(fmOf(again, '项目/示例项目甲.md').last_activity).toBe('2026-10-01');
  });

  it('only touches the derived keys, leaving everything else byte for byte', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { extra: '# 用户注释\nmy_note: 保留\n' }), ev('d-1', 'eng-a', '进展', '2026-10-01'));
    const before = v.get('跟进/eng-a.md')!;
    const after = applied(v).get('跟进/eng-a.md')!;
    expect(after.startsWith(before.slice(0, before.indexOf('---\n跟进')))).toBe(true);
    expect(after).toContain('# 用户注释\nmy_note: 保留\n');
  });

  it('engagements with an outcome get an empty stale_from; a deal with nothing in progress too', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), eng('eng-a', 'd-1', { stage: null, outcome: '放弃', extra: 'drop_reason: 团队不稳\n' }));
    const out = applied(v);
    expect(fmOf(out, '跟进/eng-a.md').stale_from ?? null).toBeNull();
    expect(fmOf(out, '项目/示例项目甲.md').stale_from ?? null).toBeNull();
    expect(fmOf(out, '项目/示例项目甲.md').stale_next ?? null).toBeNull();
  });

  it('can be limited to some projects (a save only touches the projects it changed)', () => {
    const v = vaultOf(deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), eng('eng-a', 'd-1'), eng('eng-b', 'd-2'),
      ev('d-1', 'eng-a', '进展', '2026-10-01'), ev('d-2', 'eng-b', '进展', '2026-10-01'));
    const paths = activityEdits(v, { dealIds: new Set(['d-1']) }).map(e => e.path).sort();
    expect(paths).toEqual(['跟进/eng-a.md', '项目/示例项目甲.md']);
    const only = activityEdits(v, { dealIds: new Set(['d-1']), engagementIds: new Set<string>() }).map(e => e.path);
    expect(only).toEqual(['项目/示例项目甲.md']);
  });

  it('skips a note it cannot safely edit (mixed line endings) instead of failing everything', () => {
    const [p, c] = eng('eng-a', 'd-1');
    const mixed = c.replace('\nstage:', '\r\nstage:');
    const v = vaultOf(deal('d-1', '示例项目甲'), [p, mixed], ev('d-1', 'eng-a', '进展', '2026-10-01'));
    const r = activityEdits(v);
    expect(r.map(e => e.path)).toEqual(['项目/示例项目甲.md']);
  });
});
