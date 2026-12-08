import { describe, it, expect, beforeEach } from 'vitest';
import { Notice, type FakeEl } from '../mocks/obsidian';
import { ReportModal } from '../../src/shell/ReportModal';
import { NewDealModal } from '../../src/shell/NewDealModal';
import { NewEngagementModal } from '../../src/shell/NewEngagementModal';
import { FolderModal } from '../../src/shell/FolderModal';
import { OpenFolderModal } from '../../src/shell/OpenFolderModal';
import { BaseUpdateModal } from '../../src/shell/BaseUpdateModal';
import { DealIdentityModal } from '../../src/shell/DealIdentityModal';
import { StageChangeModal } from '../../src/shell/StageChangeModal';
import { BaselineModal } from '../../src/shell/BaselineModal';

/** UI-06:四个弹窗共用「头 / 体 / 尾」结构与样式作用域类;每个弹窗恰有一个主按钮;取消可关闭;忙碌与失败的处理一致。 */
const deals = [{ id: 'd-1', name: '示例项目甲', aliases: [], path: '项目/甲.md' }];
const tick = () => new Promise(r => setTimeout(r, 0));
const has = (c: FakeEl, cls: string) => c.cls.split(/\s+/).includes(cls);
const buttons = (el: FakeEl) => el.all().filter(c => c.tag === 'button');
const primaries = (el: FakeEl) => buttons(el).filter(b => has(b, 'df-primary'));
type Opened = { modalEl: FakeEl; contentEl: FakeEl; opened: boolean };

const make = {
  report: () => new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => undefined),
  deal: () => new NewDealModal({} as never, new Map(), async () => undefined),
  engagement: () => new NewEngagementModal({} as never, deals, ['主基金'], null, async () => undefined),
  folder: () => new FolderModal({} as never, deals, null, () => null, async () => undefined),
  openFolder: () => new OpenFolderModal({} as never, deals, null, () => '/x', async () => undefined),
  baseline: () => new BaselineModal({} as never, [{ engagement: { id: 'eng-a', dealId: 'd-1', fund: '主基金', stage: '尽调', outcome: null, started: '2026-11-01', path: '跟进/eng-a.md' }, label: '示例项目甲 · 主基金 · 当前「尽调」', problem: '没有任何记录', absorbedEventIds: [], dealId: 'd-1', dropReason: null, baseline: null, baselineEvents: null, noteText: '', eventTexts: [] }], async () => undefined),
  stage: () => new StageChangeModal({} as never, deals, [{ id: 'eng-a', dealId: 'd-1', fund: '主基金', stage: '线索', outcome: null, started: '2026-11-01', path: '跟进/eng-a.md' }], null, '作者甲', async () => undefined),
  alias: () => new DealIdentityModal({} as never, 'alias', deals, null, async () => undefined),
  rename: () => new DealIdentityModal({} as never, 'rename', deals, null, async () => undefined),
};
beforeEach(() => Notice.reset());

describe.each(Object.entries(make))('dialog structure: %s', (_name, build) => {
  it('scopes its styles with df-modal and has a head, a body and a foot', () => {
    const m = build(); m.open();
    const { modalEl, contentEl } = m as unknown as Opened;
    expect(has(modalEl, 'df-modal')).toBe(true);
    expect(contentEl.children.map(c => c.cls.split(' ')[0])).toEqual(['df-head', 'df-body', 'df-foot']);
  });
  it('has exactly one primary button, and a cancel that closes the dialog', () => {
    const m = build(); m.open();
    const { contentEl } = m as unknown as Opened;
    expect(primaries(contentEl)).toHaveLength(1);
    const foot = contentEl.children.at(-1)!;
    const order = foot.children.filter(c => c.tag === 'button').map(c => c.cls.split(' ').at(-1));
    expect(order.at(-1)).toMatch(/^(submit|save)$/); // 主按钮在最右,Tab 顺序与视觉一致
    const cancel = buttons(foot).find(b => has(b, 'cancel'));
    if (_name === 'report') { expect(cancel).toBeUndefined(); return; } // 周报弹窗用 Obsidian 自带的关闭按钮与 Esc
    expect(cancel).toBeDefined();
    cancel!.fire('click');
    expect((m as unknown as Opened).opened).toBe(false);
  });
  it('puts the error area inside the body, where the foot cannot hide it', () => {
    const m = build(); m.open();
    const { contentEl } = m as unknown as Opened;
    const body = contentEl.children[1]!;
    const msg = body.all().find(c => has(c, 'df-msg'));
    expect(msg).toBeDefined();
    expect(contentEl.children[2]!.all().some(c => has(c, 'df-msg'))).toBe(false);
  });
});

describe('empty project list', () => {
  it.each([['report', () => new ReportModal({} as never, [], '2026-11-30', '2026-12-03', '', async () => ({ add: [], keep: [], remove: [], files: [] }), async () => undefined)],
    ['engagement', () => new NewEngagementModal({} as never, [], [], null, async () => undefined)],
    ['folder', () => new FolderModal({} as never, [], null, () => null, async () => undefined)]] as const)('%s dialog says so, has no author/inputs, and can be closed', (_n, build) => {
    const m = build(); m.open();
    const { contentEl } = m as unknown as Opened;
    expect(contentEl.all().some(c => c.text.includes('还没有项目'))).toBe(true);
    expect(contentEl.all().filter(c => c.tag === 'input' || c.tag === 'select')).toHaveLength(0);
    const close = buttons(contentEl).find(b => b.text === '关闭')!;
    close.fire('click');
    expect((m as unknown as Opened).opened).toBe(false);
  });
});

describe('accessibility hooks', () => {
  it('wraps each labelled control in its label, so clicking the label focuses it', () => {
    const m = make.engagement(); m.open();
    const { contentEl } = m as unknown as Opened;
    const fields = contentEl.all().filter(c => c.tag === 'label');
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) expect(f.all().some(c => c.tag === 'select' || c.tag === 'input')).toBe(true);
  });
  it('gives the weekly-report row controls and the icon-only delete button accessible names', () => {
    const m = make.report(); m.open();
    const { contentEl } = m as unknown as Opened;
    const row = contentEl.find('div', 'deal-flow-row')!;
    const names = row.all().filter(c => ['select', 'input', 'button'].includes(c.tag)).map(c => c.attrs['aria-label']);
    expect(names).toEqual(['按名字或别名筛选公司', '公司', '上移这一行', '下移这一行', '在下方插入一行', '删除这一行', '类型', '内容', '日期']);
  });
  it('announces errors as alerts and the preview as a polite status', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: ['周报/x.md'] }), async () => undefined);
    m.open();
    const { contentEl } = m as unknown as Opened;
    expect(contentEl.find('div', 'deal-flow-msg')!.attrs.role).toBe('alert');
    expect(contentEl.find('div', 'deal-flow-plan')).toBeUndefined();
    contentEl.find('button', 'preview')!.fire('click'); await tick();
    const plan = contentEl.find('div', 'deal-flow-plan')!;
    expect(plan.attrs.role).toBe('status');
    expect(plan.attrs['aria-live']).toBe('polite');
  });
  it('only a real error in the new-project dialog is an alert; the same-name hint is a status', async () => {
    const files = new Map([['项目/甲.md', '---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n---\n']]);
    const m = new NewDealModal({} as never, files, async () => undefined); m.open();
    const { contentEl } = m as unknown as Opened;
    const warning = contentEl.find('div', 'deal-flow-warning')!;
    contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(warning.attrs.role).toBe('alert');
    contentEl.find('input')!.value = '示例项目甲';
    contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(warning.attrs.role).toBe('status');
  });
  it('keeps field hints outside the <label> so they do not become the control\'s accessible name', () => {
    const m = make.folder(); m.open();
    const { contentEl } = m as unknown as Opened;
    for (const label of contentEl.all().filter(c => c.tag === 'label')) {
      expect(label.all().some(c => has(c, 'df-hint'))).toBe(false);
    }
    expect(contentEl.find('div', 'deal-flow-hint')!.parent!.cls).toContain('df-field');
  });
});

describe('busy and failure handling in the small dialogs', () => {
  it('the open-folder dialog says 打开中… (not 保存中…) while opening, and restores 打开 after a failure (Codex r2 low)', async () => {
    let fail: (e: Error) => void = () => undefined;
    const m = new OpenFolderModal({} as never, deals, null, () => '/x', () => new Promise<void>((_r, rej) => { fail = rej; }));
    m.open();
    const { contentEl } = m as unknown as Opened;
    const primary = contentEl.find('button', 'submit')!;
    primary.fire('click');
    expect(primary.text).toBe('打开中…');
    expect(contentEl.all().filter(c => ['select', 'button'].includes(c.tag)).every(c => c.disabled)).toBe(true);
    fail(new Error('路径不存在:/x')); await tick();
    expect(contentEl.find('button', 'submit')!.text).toBe('打开');
    expect(contentEl.find('div', 'deal-flow-error')!.text).toContain('路径不存在');
  });
  it('disables every control and writes 保存中… on the primary button while submitting, then closes on success', async () => {
    let release: () => void = () => undefined;
    const m = new FolderModal({} as never, deals, null, () => null, () => new Promise<void>(r => { release = r; }));
    m.open();
    const { contentEl } = m as unknown as Opened;
    contentEl.find('input')!.value = '/x';
    const primary = contentEl.find('button', 'submit')!;
    primary.fire('click');
    const controls = contentEl.all().filter(c => ['input', 'select', 'button'].includes(c.tag));
    expect(controls.every(c => c.disabled)).toBe(true);
    expect(primary.text).toBe('保存中…');
    release(); await tick();
    expect((m as unknown as Opened).opened).toBe(false);
  });
  it('restores every control and the primary text after a failed submit', async () => {
    let fail: (e: Error) => void = () => undefined;
    const m = new FolderModal({} as never, deals, null, () => null, () => new Promise<void>((_r, rej) => { fail = rej; }));
    m.open();
    const { contentEl } = m as unknown as Opened;
    contentEl.find('input')!.value = '/x';
    contentEl.find('button', 'submit')!.fire('click');
    fail(new Error('路径不存在:/x')); await tick();
    const controls = contentEl.all().filter(c => ['input', 'select', 'button'].includes(c.tag));
    expect(controls.some(c => c.disabled)).toBe(false);
    expect(contentEl.find('button', 'submit')!.text).toBe('登记');
  });
  it('keeps the dialog open with the reason in the error bar when a submit fails', async () => {
    const m = new FolderModal({} as never, deals, null, () => null, async () => { throw new Error('路径不存在:/x'); });
    m.open();
    const { contentEl } = m as unknown as Opened;
    contentEl.find('input')!.value = '/x';
    contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect((m as unknown as Opened).opened).toBe(true);
    expect(contentEl.find('div', 'deal-flow-error')!.text).toBe('路径不存在:/x');
    expect(contentEl.find('input')!.value).toBe('/x'); // 输入保留
    expect(contentEl.find('button', 'submit')!.disabled).toBe(false);
    expect(contentEl.find('button', 'submit')!.text).toBe('登记');
  });
  it('tells the user by notice when the dialog was closed before a submit failed', async () => {
    let fail: (e: Error) => void = () => undefined;
    const m = new NewEngagementModal({} as never, deals, ['主基金'], null, () => new Promise<void>((_r, rej) => { fail = rej; }));
    m.open();
    (m as unknown as Opened).contentEl.find('button', 'submit')!.fire('click');
    m.close();
    fail(new Error('基金列表读不出来')); await tick();
    expect(Notice.messages.join('\n')).toContain('基金列表读不出来');
  });
  it('shows a duplicate-name hint as a plain bar, but an empty name as an error bar', async () => {
    const files = new Map([['项目/甲.md', '---\ndeal_id: d-1\nname: 示例项目甲\naliases: []\ntags: [deal]\n---\n']]);
    const m = new NewDealModal({} as never, files, async () => undefined); m.open();
    const { contentEl } = m as unknown as Opened;
    const warning = contentEl.find('div', 'deal-flow-warning')!;
    contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(has(warning, 'df-error')).toBe(true);
    contentEl.find('input')!.value = '示例项目甲';
    contentEl.find('button', 'submit')!.fire('click'); await tick();
    expect(warning.text).toContain('已有相似项目');
    expect(has(warning, 'df-error')).toBe(false);
  });
});

describe('weekly report busy states', () => {
  it('keeps the primary button text on 预览 and only says 保存中… while saving', async () => {
    let release: () => void = () => undefined;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      () => new Promise(r => { release = () => r({ add: [], keep: [], remove: [], files: ['周报/x.md'] }); }), async () => undefined);
    m.open();
    const { contentEl } = m as unknown as Opened;
    const save = contentEl.find('button', 'save')!;
    contentEl.find('button', 'preview')!.fire('click');
    expect(save.text).toBe('保存周报');
    release(); await tick();
  });
  it('writes 保存中… on the primary button and disables every control while saving, then closes on success', async () => {
    let finish: () => void = () => undefined;
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), () => new Promise<void>(r => { finish = r; }));
    m.open();
    const { contentEl } = m as unknown as Opened;
    const save = contentEl.find('button', 'save')!;
    save.fire('click');
    expect(save.text).toBe('保存中…');
    const controls = contentEl.all().filter(c => ['input', 'select', 'button'].includes(c.tag));
    expect(controls.every(c => c.disabled)).toBe(true);
    finish(); await tick();
    expect((m as unknown as Opened).opened).toBe(false);
  });
  it('re-enables the controls and restores 保存周报 when saving fails, keeping the typed author', async () => {
    const m = new ReportModal({} as never, deals, '2026-11-30', '2026-12-03', '作者甲',
      async () => ({ add: [], keep: [], remove: [], files: [] }), async () => { throw new Error('已有周报正在保存,请稍后再试。'); });
    m.open();
    const { contentEl } = m as unknown as Opened;
    const who = contentEl.find('input', 'author')!;
    who.value = '作者乙'; who.fire('input'); // 用户改过的作者,失败后必须还在
    contentEl.find('button', 'save')!.fire('click'); await tick();
    expect(contentEl.find('div', 'deal-flow-msg')!.text).toBe('已有周报正在保存,请稍后再试。');
    expect(contentEl.find('button', 'save')!.text).toBe('保存周报');
    expect(contentEl.all().filter(c => ['input', 'select', 'button'].includes(c.tag)).some(c => c.disabled)).toBe(false);
    expect(contentEl.find('input', 'author')!.value).toBe('作者乙');
  });
});

describe('BaseUpdateModal uses the same dialog structure (UI-06, VIEW-12)', () => {
  const update = {
    path: '视图/项目.base', label: '项目.base', currentVersion: 0, latestVersion: 1, whatsNew: '新增跟进汇总列',
    modified: true, currentContent: 'a\n', latestContent: 'a\nb\n',
  };
  const build = () => new BaseUpdateModal({} as never, [update], async () => ({ backupPath: '视图/项目.base.bak' }), async () => undefined);

  it('has df-modal scope, head/body/foot and exactly one primary button', () => {
    const m = build(); m.open();
    const { modalEl, contentEl } = m as unknown as Opened;
    expect(has(modalEl, 'df-modal')).toBe(true);
    expect(contentEl.children.map(c => c.cls.split(' ')[0])).toEqual(['df-head', 'df-body', 'df-foot']);
    expect(primaries(contentEl)).toHaveLength(1);
  });
  it('marks a user-edited file with a 你改过它 pill and an inline note, and 稍后 closes without recording a choice', () => {
    const closes: string[] = [];
    const m = new BaseUpdateModal({} as never, [update], async () => ({ backupPath: 'x' }), async () => { closes.push('keep'); });
    m.open();
    const { contentEl } = m as unknown as Opened;
    expect(contentEl.all().some(c => has(c, 'df-pill') && c.text === '你改过它')).toBe(true);
    expect(contentEl.find('div', 'deal-flow-warn')!.text).toContain('你改过它');
    buttons(contentEl).find(b => has(b, 'later'))!.fire('click');
    expect((m as unknown as Opened).opened).toBe(false);
    expect(closes).toEqual([]);
  });
  it('shows the diff as one element per line, with added lines marked', () => {
    const m = build(); m.open();
    const { contentEl } = m as unknown as Opened;
    contentEl.find('button', 'diff')!.fire('click');
    const pre = contentEl.find('pre', 'deal-flow-diff')!;
    expect(pre.children.length).toBeGreaterThan(1);
    expect(pre.children.some(l => has(l, 'add') && l.text.startsWith('+'))).toBe(true);
  });
});

describe('BaseUpdateModal busy and failure states (#33 M2, L1)', () => {
  const update = {
    path: '视图/项目.base', label: '项目.base', currentVersion: 0, latestVersion: 1, whatsNew: '新增跟进汇总列',
    modified: false, currentContent: 'a\n', latestContent: 'a\nb\n',
  };
  const actionsOf = (m: unknown) => (m as Opened).contentEl.find('div', 'deal-flow-actions')!;

  it('writes 更新中… and disables every control while updating, then restores them after a failure and shows the reason', async () => {
    let fail: (e: Error) => void = () => undefined;
    const m = new BaseUpdateModal({} as never, [update], () => new Promise((_r, rej) => { fail = rej; }), async () => undefined);
    m.open();
    const { contentEl } = m as unknown as Opened;
    const primary = actionsOf(m).find('button', 'update')!;
    primary.fire('click');
    expect(primary.text).toBe('更新中…');
    expect(contentEl.all().filter(c => c.tag === 'button').every(b => b.disabled)).toBe(true);
    fail(new Error('磁盘已满')); await tick();
    const again = actionsOf(m).find('button', 'update')!;
    expect(again.text).toBe('更新');
    expect(again.disabled).toBe(false);
    expect(contentEl.find('div', 'deal-flow-msg')!.text).toBe('磁盘已满');
    expect((m as unknown as Opened).opened).toBe(true);
  });
  it('tells the user by notice when the dialog was closed before an update failed', async () => {
    let fail: (e: Error) => void = () => undefined;
    const m = new BaseUpdateModal({} as never, [update], () => new Promise((_r, rej) => { fail = rej; }), async () => undefined);
    m.open();
    actionsOf(m).find('button', 'update')!.fire('click');
    m.close();
    fail(new Error('文件在提示弹出之后被改动过')); await tick();
    expect(Notice.messages.join('\n')).toContain('被改动过');
  });
  it('keeps the dialog open with the reason when saving the 「保留我的版本」 choice fails', async () => {
    const m = new BaseUpdateModal({} as never, [update], async () => ({ backupPath: 'x' }), async () => { throw new Error('写不进插件数据'); });
    m.open();
    actionsOf(m).find('button', 'keep')!.fire('click'); await tick();
    expect((m as unknown as Opened).contentEl.find('div', 'deal-flow-msg')!.text).toBe('写不进插件数据');
    expect((m as unknown as Opened).opened).toBe(true);
  });
});
