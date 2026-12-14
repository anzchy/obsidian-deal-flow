import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiWorkbenchView } from '../../src/ai/AiWorkbenchView';
import type { Transport, WireRequest, WireResponse } from '../../src/ai/client';
import { DEFAULT_AI, type AiSettings } from '../../src/ai/settings';
import { WorkspaceLeaf, type FakeEl } from '../mocks/obsidian';
import type { Deal } from '../../src/core/deals';
import { memoryStorage } from './ai-helpers';

// 全部为虚构数据;只有替身网络,没有真实请求与真实 key。
const KEY = 'sk-fake-test-only';
const LATE = JSON.stringify({ items: [{ kind: '进展', company: null, text: '迟到的结果', day: '2026-12-09', quote: '一段话' }] });
const tick = () => new Promise(r => setTimeout(r, 10));
const deals: Deal[] = [{ id: 'd1', name: '示例项目甲', aliases: ['甲公司'], path: '项目/示例项目甲.md' }];
const views: AiWorkbenchView[] = [];
afterEach(async () => { for (const v of views.splice(0)) await v.onClose(); });
let secretsMap: Map<string, string>;
beforeEach(() => { secretsMap = new Map(); });

function setup(o: { settings?: Partial<AiSettings>; transport?: Transport; secrets?: unknown; storage?: ReturnType<typeof memoryStorage> } = {}) {
  const saved: AiSettings[] = [];
  const calls: WireRequest[] = [];
  const reply: { next: (r: WireRequest) => Promise<WireResponse> } = { next: async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: '{"items":[]}' } }] }) }) };
  const transport: Transport = o.transport ?? (r => { calls.push(r); return reply.next(r); });
  const secrets = o.secrets === undefined ? { setSecret: (k: string, v: string) => { secretsMap.set(k, v); }, getSecret: (k: string) => secretsMap.get(k) ?? null, deleteSecret: (k: string) => { secretsMap.delete(k); } } : o.secrets;
  const view = new AiWorkbenchView(new WorkspaceLeaf({}) as never, {
    getAuthor: async () => '作者甲', readDeals: async () => deals, openReport: () => {},
    storage: o.storage ?? memoryStorage(), vault: '/虚构/库', today: () => '2026-12-09',
    loadAi: async () => ({ ...DEFAULT_AI, ...o.settings }), saveAi: async s => { saved.push(s); },
    secrets: secrets as never, transport,
  });
  views.push(view);
  const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
  const find = (tag: string, cls: string) => el().find(tag, cls);
  const click = (cls: string) => find('button', cls)!.fire('click');
  const type = (text: string) => { const ta = find('textarea', 'ai-input')!; ta.value = text; ta.fire('input'); };
  const saveKey = (key = KEY) => { const i = find('input', 'ai-key-input')!; i.value = key; click('ai-key-save'); };
  const msg = () => el().all().filter(e => e.cls.includes('ai-msg')).map(e => e.text).join('\n');
  return { view, saved, calls, reply, el, find, click, type, saveKey, msg };
}

describe('AI 设置与发送确认 (#98)', () => {
  it('off by default: the AI button is disabled and nothing is ever sent', async () => {
    const t = setup(); await t.view.onOpen();
    t.type('和示例项目甲通话');
    expect(t.find('button', 'ai-organize')!.disabled).toBe(true);
    t.click('ai-organize'); await tick();
    t.find('textarea', 'ai-input')!.fire('keydown', { key: 'Enter', metaKey: true, preventDefault() {} }); await tick();
    expect(t.calls).toHaveLength(0);
    expect(t.find('details', 'ai-settings')!.all().some(e => e.text.includes('已关闭'))).toBe(true);
  });

  it('enabling persists settings without the key; the key goes only to secure storage', async () => {
    const t = setup(); await t.view.onOpen();
    const on = t.find('input', 'ai-enabled')! as FakeEl & { checked: boolean }; on.checked = true; on.fire('change'); await tick();
    expect(t.saved.at(-1)!.enabled).toBe(true);
    t.saveKey();
    expect([...secretsMap.values()]).toEqual([KEY]);
    expect(JSON.stringify(t.saved)).not.toContain(KEY);
    expect(t.find('input', 'ai-key-input')!.value).toBe('');
    expect(t.find('div', 'ai-key-status')!.text).toContain('已保存');
    t.click('ai-key-clear');
    expect(secretsMap.size).toBe(0);
  });

  it('without secure storage there is no key field and AI cannot be used (no plaintext fallback)', async () => {
    const t = setup({ settings: { enabled: true }, secrets: null }); await t.view.onOpen();
    expect(t.find('input', 'ai-key-input')).toBeUndefined();
    expect(t.find('div', 'ai-key-status')!.text).toContain('安全存储不可用');
    t.type('和示例项目甲通话'); t.click('ai-organize'); await tick();
    expect(t.msg()).toContain('离线');
    expect(t.calls).toHaveLength(0);
  });

  it('shows target, model, exact outgoing text and redaction before sending; sends exactly that only after consent', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey();
    t.type('周一和甲公司通话');
    t.click('ai-organize'); await tick();
    expect(t.calls).toHaveLength(0);
    expect(t.find('div', 'ai-target')!.text).toContain('api.openai.com/v1/chat/completions');
    expect(t.find('div', 'ai-redaction')!.text).toContain('项目A=示例项目甲');
    const outgoing = t.find('textarea', 'ai-outgoing')!.value;
    expect(outgoing).toBe('周一和项目A通话');
    const body = t.find('textarea', 'ai-body-json')!.value;
    t.click('ai-send'); await tick();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body).toBe(body);
    expect(t.calls[0]!.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(t.calls[0]!.body).not.toContain('示例项目甲');
    expect(t.calls[0]!.body).not.toContain('甲公司');
  });

  it('declining sends nothing; editing the text withdraws the pending consent', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    t.click('ai-organize'); await tick();
    t.click('ai-decline'); await tick();
    expect(t.find('div', 'ai-consent')).toBeUndefined();
    t.click('ai-organize'); await tick();
    const send = t.find('button', 'ai-send')!;
    t.type('一段话,改了');
    expect(t.find('div', 'ai-consent')).toBeUndefined();
    send.fire('click'); await tick();
    expect(t.calls).toHaveLength(0);
  });

  it('a changed redaction outcome between preview and click is not sent; the new body is shown again', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('和新公司丁通话');
    t.click('ai-organize'); await tick();
    deals.push({ id: 'd9', name: '新公司丁', aliases: [], path: '项目/丁.md' });
    try {
      t.click('ai-send'); await tick();
      expect(t.calls).toHaveLength(0);
      expect(t.msg()).toContain('有变化');
      expect(t.find('textarea', 'ai-outgoing')!.value).toBe('和项目A通话');
    } finally { deals.pop(); }
  });

  it('changing the address needs the key again', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey();
    const url = t.find('input', 'ai-base-url')!; url.value = 'https://proxy.example.invalid/v1'; url.fire('change'); await tick();
    expect(t.find('div', 'ai-key-status')!.text).toContain('未保存');
    t.type('一段话'); t.click('ai-organize'); await tick();
    expect(t.find('div', 'ai-consent')).toBeUndefined();
    expect(t.msg()).toContain('key');
    expect(t.calls).toHaveLength(0);
  });

  it('cancel, author switch and text edits discard late responses', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    let release!: (r: WireResponse) => void;
    t.reply.next = () => new Promise(r => { release = r; });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    expect(t.find('div', 'ai-pending')).toBeDefined();
    t.click('ai-cancel');
    release({ status: 200, text: JSON.stringify({ choices: [{ message: { content: LATE } }] }) }); await tick();
    expect(t.find('div', 'ai-items')).toBeUndefined();
    expect(t.msg()).toContain('撤销');

    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    const a = t.find('input', 'ai-author')!; a.value = '作者乙'; a.fire('change');
    release({ status: 200, text: JSON.stringify({ choices: [{ message: { content: LATE } }] }) }); await tick();
    expect(t.find('div', 'ai-items')).toBeUndefined();
  });

  it('errors are shown with the offline fallback, never with the key', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    t.reply.next = async () => ({ status: 429, text: JSON.stringify({ error: { message: `quota for ${KEY}` } }) });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    expect(t.msg()).toContain('额度');
    expect(t.msg()).toContain('离线');
    expect(t.msg()).not.toContain(KEY);
  });

  it('turning AI off while a request is in flight discards it', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    let release!: (r: WireResponse) => void;
    t.reply.next = () => new Promise(r => { release = r; });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    const on = t.find('input', 'ai-enabled')! as FakeEl & { checked: boolean }; on.checked = false; on.fire('change'); await tick();
    release({ status: 200, text: JSON.stringify({ choices: [{ message: { content: LATE } }] }) }); await tick();
    expect(t.find('div', 'ai-items')).toBeUndefined();
    expect(t.find('button', 'ai-organize')!.disabled).toBe(true);
  });

  it('a successful reply becomes items that are stored locally and restored after reopening', async () => {
    const storage = memoryStorage();
    const t = setup({ settings: { enabled: true }, storage }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    t.reply.next = async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: LATE } }] }) });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    expect(t.find('div', 'ai-items')).toBeDefined();
    await t.view.onClose();
    const again = setup({ settings: { enabled: true }, storage }); await again.view.onOpen();
    expect(again.find('textarea', 'ai-text')!.value).toBe('迟到的结果');
  });

  it('M4: a quick double click sends once; failures and cancel restore the buttons; the empty-reply retry is kept', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    t.click('ai-organize'); t.click('ai-organize'); await tick();
    expect(t.el().all().filter(e => e.cls.split(' ').includes('ai-consent'))).toHaveLength(1);
    const send = t.find('button', 'ai-send')!;
    send.fire('click'); send.fire('click'); await tick();
    expect(t.calls).toHaveLength(1);
    // 失败后可再整理
    t.reply.next = async () => ({ status: 500, text: '' });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    expect(t.calls).toHaveLength(2);
    expect(t.find('button', 'ai-organize')!.disabled).toBe(false);
    // 撤销后可再整理
    let release!: (r: WireResponse) => void;
    t.reply.next = () => new Promise(r => { release = r; });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    t.click('ai-cancel'); await tick();
    expect(t.find('button', 'ai-organize')!.disabled).toBe(false);
    release({ status: 200, text: '{}' }); await tick();
    // 空返回仍重试一次:一次同意,两次请求
    const before = t.calls.length;
    let n = 0;
    t.reply.next = async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: n++ === 0 ? '' : LATE } }] }) });
    t.click('ai-organize'); await tick(); t.click('ai-send'); await tick();
    expect(t.calls.length - before).toBe(2);
    expect(t.find('div', 'ai-items')).toBeDefined();
  });

  it('M5: changing the reference day inside the week discards an in-flight request', async () => {
    const t = setup({ settings: { enabled: true } }); await t.view.onOpen();
    t.saveKey(); t.type('一段话');
    let release!: (r: WireResponse) => void;
    t.reply.next = () => new Promise(r => { release = r; });
    t.click('ai-organize'); await tick();
    expect(t.find('div', 'ai-consent-day')!.text).toContain('2026-12-09');
    t.click('ai-send'); await tick();
    const day = t.find('input', 'ai-ref-day')!; day.value = '2026-12-08'; day.fire('change');
    release({ status: 200, text: JSON.stringify({ choices: [{ message: { content: LATE } }] }) }); await tick();
    expect(t.find('div', 'ai-items')).toBeUndefined();
    expect(t.msg()).toContain('参考日期改了');
  });

  it('M4: double clicks on offline organize and hand-over open the report once; a failing open restores the button', async () => {
    let opens = 0; let fail = false;
    const view = new AiWorkbenchView(new WorkspaceLeaf({}) as never, {
      getAuthor: async () => '作者甲', readDeals: async () => deals,
      openReport: async () => { opens++; await tick(); if (fail) throw new Error('打不开(模拟)'); },
      storage: memoryStorage(), vault: '/虚构/库', today: () => '2026-12-09',
    });
    views.push(view); await view.onOpen();
    const el = () => (view as unknown as { contentEl: FakeEl }).contentEl;
    const ta = el().find('textarea', 'ai-input')!; ta.value = '和示例项目甲通话'; ta.fire('input');
    el().find('button', 'ai-manual')!.fire('click'); el().find('button', 'ai-manual')!.fire('click');
    await tick(); await tick();
    expect(opens).toBe(1);
    fail = true;
    el().find('button', 'ai-manual')!.fire('click'); await tick(); await tick();
    expect(opens).toBe(2);
    expect(el().find('button', 'ai-manual')!.disabled).toBe(false);
    expect(el().all().map(e => e.text).join()).toContain('打不开');
  });
});
