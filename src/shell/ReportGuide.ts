import type { EventType } from '../core/reports';
export interface ReportExample { type: EventType; text: string }
/** Templates contain no company or stage decision; users bind and edit before saving. */
const examples: Array<ReportExample & { cls: string; title: string }> = [
  { type: '进展', text: '与团队交流，补充需求并明确下一步沟通安排。', cls: 'example-progress', title: '进展示范' },
  { type: '决策', text: '讨论后决定继续核实关键问题，并记录判断依据。', cls: 'example-decision', title: '决策示范' },
  { type: '待办', text: '补充所需资料，并约定下一次沟通。', cls: 'example-todo', title: '待办示范' },
];
export function mountReportGuide(parent: HTMLElement, onExample: (example: ReportExample, start: boolean) => void, disabled: () => boolean): void {
  const guide = parent.createDiv({ cls: 'report-guide' });
  guide.createEl('h4', { text: '三步写好周报' });
  const steps = guide.createEl('ol');
  for (const text of ['说一说：选择项目，记录真实内容。', '确认：核对归属、日期与原因，查看保存预览。', '保存：确认无误后点「保存周报」，写入正式记录。']) steps.createEl('li', { text });
  guide.createDiv({ cls: 'df-hint', text: '示范只填写未绑定的草稿文字；请按实际情况改写，不会自动创建项目或事件。' });
  for (const example of examples) {
    const button = guide.createEl('button', { cls: `df-btn report-example ${example.cls}`, text: example.title });
    button.disabled = disabled();
    button.addEventListener('click', () => { if (!disabled()) onExample(example, false); });
  }
  const start = guide.createEl('button', { cls: 'df-btn guide-start', text: '照着示范走一遍' });
  start.disabled = disabled();
  start.addEventListener('click', () => { if (!disabled()) onExample(examples[0]!, true); });
}
