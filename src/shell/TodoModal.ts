import { Modal, Notice, type App } from 'obsidian';
import { readTodos, type Todo } from '../core/todos';
import { listDeals, dealSuggestionLabels } from '../core/deals';
import { listEngagements, engagementLabels } from '../core/engagements';
import { isValidDate, isoWeekKey } from '../core/weeks';
import { completeTodo, rescheduleTodo } from './todos';
import { CommitPendingError } from './journal';
import { WritesPausedError } from './lock';
import { localToday } from './actions';
import { readVaultFiles } from './vault-port';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, styleModal } from './dialog';

type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement;

/** All entry points share explicit author/week/project completion confirmation. */
class TodoModal extends Modal {
  private busy = false;
  private closed = false;
  private paused = false;
  private controls: Control[] = [];
  private status: HTMLElement | null = null;

  constructor(
    app: App, private readonly todo: Todo, private readonly original: string,
    private readonly project: string, private readonly engagement: string,
    private readonly changed?: () => void | Promise<void>,
  ) { super(app); }

  override onOpen(): void {
    styleModal(this);
    dialogHead(this.contentEl, '安排与完成待办', `${this.project} · 负责人 ${this.todo.author}`);
    const body = this.contentEl.createDiv({ cls: 'df-body' });
    body.createDiv({ text: this.todo.text });
    body.createDiv({ cls: 'df-hint', text: `记录日 ${this.todo.day} · 来源 ${this.todo.source}` });
    if (this.todo.completedDay) {
      body.createDiv({ text: `已于 ${this.todo.completedDay} 完成；关联进展 ${this.todo.completionEventId}` });
      dialogCloseOnly(this.contentEl, () => this.close());
      return;
    }
    const planned = dialogField(body, '计划日期（可留空；改期不改变实际活动时间）')
      .createEl('input', { type: 'date', cls: 'planned-day' });
    planned.value = this.todo.plannedDay ?? '';
    const savePlan = body.createEl('button', { text: '保存计划日期', cls: 'df-btn save-plan' });
    const day = dialogField(body, '完成日').createEl('input', { type: 'date', cls: 'completed-day' });
    day.value = localToday();
    const attribution = dialogField(body, '完成进展的归属').createEl('select', { cls: 'completion-attribution' });
    attribution.createEl('option', {
      value: '', text: this.engagement ? `保留原跟进：${this.engagement}` : '仅项目（原待办没有跟进）',
    });
    if (this.todo.engagementId) {
      attribution.createEl('option', { value: 'project-only', text: '本次完成进展仅项目（不改变原待办归属）' });
    }
    const target = body.createDiv({ cls: 'df-hint completion-target' });
    const update = (): void => target.setText(this.completionTarget(day.value, attribution.value));
    update();
    day.addEventListener('change', update);
    attribution.addEventListener('change', update);
    this.status = body.createDiv({ cls: 'df-msg df-error todo-message', attr: ALERT_ATTR });
    const actions = dialogActions(this.contentEl, '确认完成', () => {
      if (!this.busy) this.close();
    }, '完成只写入一次；原待办 ID 不变');
    this.controls = [planned, savePlan, day, attribution, actions.primary, actions.cancel];
    savePlan.addEventListener('click', () => {
      void this.run(() => rescheduleTodo(this.app, this.todo.id, planned.value || null, this.original));
    });
    actions.primary.addEventListener('click', () => {
      void this.run(() => completeTodo(this.app, this.todo.id, day.value, {
        projectOnly: attribution.value === 'project-only', expectedText: this.original,
      }));
    });
  }

  private completionTarget(day: string, attribution: string): string {
    if (!isValidDate(day)) return '请选择有效的完成日。';
    const target = attribution === 'project-only' ? '仅项目' : this.engagement || '仅项目';
    return `确认完成后，将为「${this.todo.author}」在 ${isoWeekKey(day)} 周报写一条「${this.project}」的关联进展；${target}。`;
  }

  private async run(save: () => Promise<unknown>): Promise<void> {
    if (this.busy || this.closed || this.paused) return;
    this.busy = true;
    for (const control of this.controls) control.disabled = true;
    try {
      await save();
      try { await this.changed?.(); }
      catch (error) { new Notice(`待办已保存，刷新失败，请重新打开查看：${String(error)}`); }
      if (!this.closed) this.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.paused = error instanceof CommitPendingError || error instanceof WritesPausedError;
      const state = error instanceof CommitPendingError ? '保存结果待确认' : this.paused ? '写入已暂停' : '本次操作未保存';
      const next = this.paused ? '请保留计划日和完成日，重启恢复后重新打开待办核对。' : '请核对后重试。';
      const notice = `${state}，输入已保留：${message}。${next}`;
      if (this.closed) new Notice(notice, 10000);
      else this.status?.setText(notice);
    } finally {
      this.busy = false;
      for (const control of this.controls) control.disabled = this.paused;
    }
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}

export async function openTodo(app: App, id: string, onChanged?: () => void | Promise<void>): Promise<void> {
  const files = await readVaultFiles(app, true);
  const read = readTodos(files);
  const todo = read.todos.find(item => item.id === id);
  if (!todo) throw new Error(read.problems.map(p => `「${p.path}」${p.message}`).join('；') || '待办找不到，请刷新。');
  const engagements = listEngagements(files);
  const projects = dealSuggestionLabels(listDeals(files), engagements);
  const labels = engagementLabels(engagements);
  new TodoModal(app, todo, files.get(todo.path)!, projects[todo.dealId] ?? todo.dealId,
    todo.engagementId ? labels[todo.engagementId] ?? todo.engagementId : '', onChanged).open();
}
