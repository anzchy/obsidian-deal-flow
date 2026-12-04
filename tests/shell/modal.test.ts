import { describe, it, expect } from 'vitest';
import { NewDealModal } from '../../src/shell/NewDealModal';
import type { FakeEl } from '../mocks/obsidian';

const open = (files: Record<string, string>, submitted: string[]) => {
  const modal = new NewDealModal({} as never, new Map(Object.entries(files)), async n => { submitted.push(n); });
  modal.open();
  const el = (modal as unknown as { contentEl: FakeEl }).contentEl;
  return { modal, input: el.find('input')!, warning: el.find('div', 'deal-flow-warning')!, button: el.find('button', 'submit')! };
};
const type = (input: FakeEl, v: string) => { input.value = v; };
const tick = () => new Promise(r => setTimeout(r, 0));
const existing = { '项目/甲.md': '---\ndeal_id: d-11111111\nname: 示例项目甲\naliases: [甲]\n---\n' };

describe('NewDealModal', () => {
  it('asks for a name when empty', async () => {
    const out: string[] = []; const { input, button, warning } = open({}, out);
    type(input, '  '); button.fire('click'); await tick();
    expect(warning.text).toBe('请输入公司名称'); expect(out).toEqual([]);
  });

  it('submits a fresh name straight away', async () => {
    const out: string[] = []; const { input, button, modal } = open({}, out);
    type(input, '示例项目乙'); button.fire('click'); await tick();
    expect(out).toEqual(['示例项目乙']); expect((modal as unknown as { opened: boolean }).opened).toBe(false);
  });

  it('warns about a same-name project first and only creates on the second click', async () => {
    const out: string[] = []; const { input, button, warning } = open(existing, out);
    type(input, '甲'); button.fire('click'); await tick();
    expect(out).toEqual([]); expect(warning.text).toContain('示例项目甲'); expect(button.text).toBe('仍然新建');
    button.fire('click'); await tick();
    expect(out).toEqual(['甲']);
  });

  it('keeps the dialog open and shows the reason when creating fails (audit #11)', async () => {
    const m = new NewDealModal({} as never, new Map(), async () => { throw new Error('项目名里没有可用于文件名的字符'); });
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('input')!.value = '...'; el.find('button', 'submit')!.fire('click'); await tick();
    expect((m as unknown as { opened: boolean }).opened).toBe(true);
    expect(el.find('div', 'deal-flow-warning')!.text).toContain('没有可用于文件名');
  });
  it('submits on Enter', async () => {
    const out: string[] = []; const { input } = open({}, out);
    type(input, '示例项目丙'); input.fire('keydown', { key: 'Enter' }); await tick();
    expect(out).toEqual(['示例项目丙']);
  });
});

describe('NewDealModal duplicate warning with several same-name projects (audit medium)', () => {
  it('names each existing project unambiguously', async () => {
    const files = new Map([
      ['项目/甲.md', '---\ndeal_id: d-1aaaaaaa\nname: 示例项目庚\naliases: []\n---\n'],
      ['项目/甲 (2).md', '---\ndeal_id: d-2bbbbbbb\nname: 示例项目庚\naliases: []\n---\n'],
    ]);
    const m = new NewDealModal({} as never, files, async () => undefined);
    m.open();
    const el = (m as unknown as { contentEl: FakeEl }).contentEl;
    el.find('input')!.value = '示例项目庚'; el.find('button', 'submit')!.fire('click'); await tick();
    const text = el.find('div', 'deal-flow-warning')!.text;
    expect(text).toContain('1aaaaaaa');
    expect(text).toContain('2bbbbbbb');
  });
});
