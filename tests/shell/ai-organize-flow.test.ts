import { beforeEach, expect, it, vi } from 'vitest';
import { AI_WORKBENCH_VIEW } from '../../src/ai/AiWorkbenchView';
import { ReportModal } from '../../src/shell/ReportModal';
import { createDealAndOpen } from '../../src/shell/actions';
import { listDeals } from '../../src/core/deals';
import { makeTodayApp } from '../fakes/today-app';
import { Modal, Notice, type Command, type FakeEl } from '../mocks/obsidian';

// 端到端(替身网络,虚构口述):工作台 → 发送确认 → 本机核对条目 → 放进「写周报」→ 预览 → 保存。
// requestUrl 是替身:只记录请求并按请求里的参考日期回一份虚构的整理结果,不联网。
const KEY = 'sk-fake-e2e';
const sent: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
let respond: (body: { messages: Array<{ content: string }> }) => unknown = () => ({ items: [] });
vi.mock('obsidian', async importOriginal => ({
  ...(await importOriginal<object>()),
  requestUrl: async (req: { url: string; body: string; headers: Record<string, string> }) => {
    sent.push(req);
    const content = JSON.stringify(respond(JSON.parse(req.body)));
    return { status: 200, text: JSON.stringify({ choices: [{ message: { content } }] }) };
  },
}));
const tick = () => new Promise(r => setTimeout(r, 30));
beforeEach(() => { sent.length = 0; Modal.instances.length = 0; Notice.reset(); });

async function boot() {
  const t = makeTodayApp();
  await createDealAndOpen(t.app as never, { name: '示例项目甲', aliases: ['甲公司'] });
  await createDealAndOpen(t.app as never, { name: '示例项目乙' });
  const secrets = new Map<string, string>();
  const app = t.app as Record<string, unknown> & { workspace: Record<string, unknown> };
  app.secretStorage = { setSecret: (k: string, v: string) => { secrets.set(k, v); }, getSecret: (k: string) => secrets.get(k) ?? null, deleteSecret: (k: string) => { secrets.delete(k); } };
  app.workspace.getRightLeaf = () => (app.workspace.getLeaf as (f: boolean) => unknown)(true);
  const { default: DealFlowPlugin } = await import('../../src/main');
  const plugin = new DealFlowPlugin(t.app as never, {} as never);
  await plugin.onload(); await t.runLayoutReady();
  t.bindViews((plugin as unknown as { views: Map<string, never> }).views);
  await (plugin as unknown as { commands: Command[] }).commands.find(c => c.id === 'open-ai-workbench')!.callback!(); await tick();
  const view = t.leaves.find(l => l.type === AI_WORKBENCH_VIEW)!.view!;
  const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
  const click = async (cls: string) => { el().find('button', cls)!.fire('click'); await tick(); };
  const refDay = el().find('input', 'ai-ref-day')!.value;
  return { t, plugin, view, el, click, refDay, secrets };
}

it('dictated text → consent → editable items → report preview → save; old rows kept; unknown company never created', async () => {
  const s = await boot();
  const deals = listDeals(s.t.store);
  const ids = Object.fromEntries(deals.map(d => [d.name, d.id]));
  // 设置:开启、存 key(只进安全存储)
  const on = s.el().find('input', 'ai-enabled')! as FakeEl & { checked: boolean }; on.checked = true; on.fire('change'); await tick();
  const k = s.el().find('input', 'ai-key-input')!; k.value = KEY; await s.click('ai-key-save');
  expect([...s.secrets.values()]).toEqual([KEY]);
  const author = s.el().find('input', 'ai-author')!; author.value = '作者甲'; author.fire('change');
  const text = '今天和甲公司创始人通了电话,对方会补充材料。今天和新公司戊见面。今天决定示例项目乙推进到深入。公司事务:今天内部分享改期';
  const ta = s.el().find('textarea', 'ai-input')!; ta.value = text; ta.fire('input');

  respond = body => {
    const user = body.messages[1]!.content;
    const code = (/(?:项目|代号)[A-Z]+/.exec(user) ?? [''])[0];
    return { items: [
      { kind: '进展', company: code, text: `与${code}创始人通话,对方会补充材料`, day: null, quote: `今天和${code}创始人通了电话` },
      { kind: '进展', company: '新公司戊', text: '和新公司戊见面', day: null, quote: '今天和新公司戊见面' },
      { kind: '决策', company: '示例项目乙', text: '推进到深入', day: null, stage: { to: '深入' }, quote: '今天决定示例项目乙推进到深入' },
      { kind: '公司事务', company: null, text: '内部分享改期', day: null, quote: '公司事务:今天内部分享改期' },
      { kind: '进展', company: code, text: '编造的签约', day: null, quote: '签约了' },
    ] };
  };
  await s.click('ai-organize');
  expect(sent).toHaveLength(0);
  expect(s.el().find('textarea', 'ai-outgoing')!.value).not.toContain('甲公司');
  await s.click('ai-send');
  expect(sent).toHaveLength(1);
  expect(sent[0]!.headers.Authorization).toBe(`Bearer ${KEY}`);
  for (const leak of ['甲公司', '示例项目甲', '作者甲', '项目/']) expect(sent[0]!.body).not.toContain(leak);

  // 条目:公司在本机匹配、代号换回;未知公司未建档;虚构的那条被标出
  const items = s.el().all().filter(e => e.cls.split(' ').includes('ai-item'));
  expect(items).toHaveLength(5);
  const flags = (i: number) => items[i]!.all().filter(e => e.cls === 'ai-flag').map(e => e.text).join('\n');
  expect(items[0]!.find('select', 'ai-company')!.value).toBe(ids['示例项目甲']);
  expect(items[0]!.find('textarea', 'ai-text')!.value).toBe('与示例项目甲创始人通话,对方会补充材料');
  expect(flags(1)).toContain('新建项目');
  expect(flags(4)).toContain('原文里找不到');
  expect(listDeals(s.t.store)).toHaveLength(2);
  // 用户核对:排除虚构的那条;未知公司手选为示例项目乙;采用阶段建议
  const include = items[4]!.find('input', 'ai-include')! as FakeEl & { checked: boolean }; include.checked = false; include.fire('change');
  let now = s.el().all().filter(e => e.cls.split(' ').includes('ai-item') || e.cls.includes('ai-excluded'));
  const company = now[1]!.find('select', 'ai-company')!; company.value = ids['示例项目乙']!; company.fire('change');
  now = s.el().all().filter(e => e.cls.split(' ').includes('ai-item') || e.cls.includes('ai-excluded'));
  const accept = now[2]!.find('input', 'ai-accept-stage')! as FakeEl & { checked: boolean };
  expect(accept.checked).toBe(false);
  accept.checked = true; accept.fire('change');

  const before = new Map(s.t.store);
  await s.click('ai-handover'); await tick();
  expect(new Map(s.t.store)).toEqual(before); // 工作台自己不写 vault
  const report = Modal.instances.find(m => m instanceof ReportModal)!;
  const rows = (report as unknown as { rows: Array<{ dealId: string; type: string; text: string; stage?: unknown }> }).rows;
  expect(rows.map(r => [r.dealId, r.type, r.text, !!r.stage])).toEqual([
    [ids['示例项目甲'], '进展', '与示例项目甲创始人通话,对方会补充材料', false],
    [ids['示例项目乙'], '进展', '和新公司戊见面', false],
    [ids['示例项目乙'], '决策', '推进到深入', true],
  ]);
  expect((report as unknown as { affairs: string }).affairs).toBe('内部分享改期');
  // 示例项目乙没有跟进:阶段变化保存时被拒绝,不会悄悄写入——去掉阶段建议后保存
  const rel = () => report.contentEl as unknown as FakeEl;
  const beforeSave = new Map(s.t.store);
  rel().find('button', 'save')!.fire('click'); await tick(); await tick();
  expect(new Map(s.t.store)).toEqual(beforeSave);
  // 界面上能看到这条建议落不到跟进,并能用按钮去掉它(M3,不再直接改内部状态)
  const orphan = rel().find('div', 'stage-orphan')!;
  expect(orphan.text).toContain('没有可归属的跟进');
  rel().find('button', 'drop-stage')!.fire('click'); await tick();
  expect(rows[2]!.stage).toBeUndefined();
  expect(rel().find('div', 'stage-orphan')).toBeUndefined();
  rel().find('button', 'preview')!.fire('click'); await tick();
  rel().find('button', 'save')!.fire('click'); await tick(); await tick();
  const reportPath = [...s.t.store.keys()].find(p => p.startsWith('周报/'))!;
  expect(reportPath).toBeDefined();
  const saved = s.t.store.get(reportPath)!;
  expect(saved).toContain('与示例项目甲创始人通话,对方会补充材料');
  expect(saved).toContain('内部分享改期');
  expect(saved).not.toContain('编造的签约');
  const eventsAfterFirst = [...s.t.store.keys()].filter(p => p.startsWith('事件/')).length;
  expect(eventsAfterFirst).toBe(3);

  // 重复提交:再放一次同样的条目,已存的行原样保留、相同的跳过
  Modal.instances.length = 0;
  await s.click('ai-handover'); await tick(); await tick();
  const again = Modal.instances.find(m => m instanceof ReportModal)!;
  const rows2 = (again as unknown as { rows: Array<{ eventId?: string; text: string }> }).rows;
  expect(rows2.filter(r => r.eventId)).toHaveLength(3);
  expect((again.contentEl as unknown as FakeEl).find('div', 'deal-flow-msg')!.text).toContain('跳过');
  expect(s.el().all().map(e => e.text).join('\n')).toContain('第 2 次');
});

it('re-organizing replaces the items; without local storage the panel says so; a broken reply creates nothing', async () => {
  const s = await boot();
  const on = s.el().find('input', 'ai-enabled')! as FakeEl & { checked: boolean }; on.checked = true; on.fire('change'); await tick();
  const k = s.el().find('input', 'ai-key-input')!; k.value = KEY; await s.click('ai-key-save');
  const author = s.el().find('input', 'ai-author')!; author.value = '作者乙'; author.fire('change');
  const ta = s.el().find('textarea', 'ai-input')!; ta.value = '今天看了示例项目乙'; ta.fire('input');
  respond = () => ({ items: [{ kind: '进展', company: '示例项目乙', text: '第一次', quote: '今天看了示例项目乙' }] });
  await s.click('ai-organize'); await s.click('ai-send');
  respond = () => ({ items: [{ kind: '进展', company: '示例项目乙', text: '第二次', quote: '今天看了示例项目乙' }, { kind: '待办', company: '示例项目乙', text: '跟进', quote: '今天看了示例项目乙' }] });
  await s.click('ai-organize'); await s.click('ai-send');
  const texts = () => s.el().all().filter(e => e.cls === 'ai-text').map(e => e.value);
  expect(texts()).toEqual(['第二次', '跟进']);
  expect(s.el().all().map(e => e.text).join('\n')).toContain('已替换上一次');
  await s.view.onClose(); await s.view.onOpen(); await tick();
  // 测试环境没有 localStorage:改用面板内存并如实提示(真机用 localStorage,集成测试见 ai-workbench.test.ts)
  expect(s.el().all().map(e => e.text).join('\n')).toContain('本机暂存不可用');
  respond = () => 'not json at all' as unknown;
  const a2 = s.el().find('input', 'ai-author')!; a2.value = '作者乙'; a2.fire('change');
  const ta2 = s.el().find('textarea', 'ai-input')!; ta2.value = '今天看了示例项目乙'; ta2.fire('input');
  await s.click('ai-organize'); await s.click('ai-send');
  expect(texts()).toEqual(['第二次', '跟进']); // 坏返回不替换、不新增条目
  expect(s.el().all().map(e => e.text).join('\n')).toContain('没有生成任何条目');
});

it('M3: an accepted stage suggestion on a company with an engagement shows in the picker and is saved; an illegal one can be removed in the UI', async () => {
  const { createEngagementAndOpen } = await import('../../src/shell/actions');
  const s = await boot();
  const deals = listDeals(s.t.store);
  const yi = deals.find(d => d.name === '示例项目乙')!;
  const { engagement } = await createEngagementAndOpen(s.t.app as never, { dealId: yi.id, fund: '主基金' }, () => '33333333', s.refDay);
  // 重新打开工作台,让它读到新的跟进
  const on = s.el().find('input', 'ai-enabled')! as FakeEl & { checked: boolean }; on.checked = true; on.fire('change'); await tick();
  const k = s.el().find('input', 'ai-key-input')!; k.value = KEY; await s.click('ai-key-save');
  const author = s.el().find('input', 'ai-author')!; author.value = '作者丁'; author.fire('change');
  const ta = s.el().find('textarea', 'ai-input')!; ta.value = '今天决定示例项目乙推进到初聊。今天决定示例项目乙推进到线索。'; ta.fire('input');
  respond = () => ({ items: [
    { kind: '决策', company: '示例项目乙', text: '推进到初聊', stage: { to: '初聊' }, quote: '今天决定示例项目乙推进到初聊' },
    { kind: '决策', company: '示例项目乙', text: '退回线索', stage: { to: '线索' }, quote: '今天决定示例项目乙推进到线索' },
  ] });
  await s.click('ai-organize'); await s.click('ai-send');
  for (const box of s.el().all().filter(e => e.cls === 'ai-accept-stage')) { (box as FakeEl & { checked: boolean }).checked = true; box.fire('change'); await tick(); }
  await s.click('ai-handover'); await tick(); await tick();
  const report = Modal.instances.find(m => m instanceof ReportModal)!;
  const rel = () => report.contentEl as unknown as FakeEl;
  const rows = (report as unknown as { rows: Array<{ text: string; stage?: { toStage?: string } }> }).rows;
  expect(rows.map(r => r.stage?.toStage)).toEqual(['初聊', '线索']);
  expect(rel().find('select', 'stage-choice')!.value).toBe('to:初聊');
  // 第二条「线索」不是当前「线索」跟进的合法选项:界面说明并可去掉
  const orphans = rel().all().filter(e => e.cls.includes('stage-orphan'));
  expect(orphans).toHaveLength(1);
  expect(orphans[0]!.text).toContain('不在这条跟进');
  orphans[0]!.find('button', 'drop-stage')!.fire('click'); await tick();
  rel().find('button', 'preview')!.fire('click'); await tick();
  rel().find('button', 'save')!.fire('click'); await tick(); await tick();
  const engNote = s.t.store.get(engagement.path)!;
  expect(engNote).toMatch(/stage: 初聊/);
  const events = [...s.t.store.entries()].filter(([p]) => p.startsWith('事件/')).map(([, t]) => t);
  expect(events).toHaveLength(2);
  expect(events.filter(t => /stage_to: 初聊/.test(t))).toHaveLength(1);
});
