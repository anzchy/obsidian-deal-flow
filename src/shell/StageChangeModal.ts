import { Modal, Notice, type App } from 'obsidian';
import type { Deal } from '../core/deals';
import type { Engagement } from '../core/engagements';
import { parseStageChoice, stageOptions, stageTargetLabels, type StageChangeInput } from '../core/stages';
import { CommitPendingError } from './journal';
import { ALERT_ATTR, dialogActions, dialogCloseOnly, dialogField, dialogHead, fieldHint, makeBusy, styleModal } from './dialog';

/**
 * 更改跟进阶段:选一条进行中的跟进 → 选推进一步 / 回退 / 结局 → 回退与放弃必须写原因 → 确认。
 * 选项只列出合法的(推进只有下一步,所以界面上本来就选不出跳级);服务端校验仍会再查一遍。
 * 确认后记录一条不可删除的决策事件;失败时弹窗保持打开、输入保留。
 */
export class StageChangeModal extends Modal {
  private closed = false;
  private busy = false;

  constructor(
    app: App,
    private readonly deals: readonly Deal[],
    private readonly engagements: readonly Engagement[],
    private readonly defaultEngagementId: string | null,
    private readonly author: string,
    private readonly onSubmit: (engagementId: string, change: StageChangeInput, author: string) => Promise<void>,
  ) { super(app); styleModal(this); }

  override onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    dialogHead(contentEl, '更改跟进阶段');
    const body = contentEl.createDiv({ cls: 'df-body' });
    const targets = stageTargetLabels(this.deals, this.engagements);
    if (targets.length === 0) {
      body.createDiv({ cls: 'df-hint', text: '没有进行中的跟进。请先用「新建跟进」建一条。已有结局的跟进不能再改阶段。' });
      dialogCloseOnly(contentEl, () => this.close());
      return;
    }
    const engSelect = dialogField(body, '跟进').createEl('select', { cls: 'stage-engagement' });
    for (const t of targets) engSelect.createEl('option', { text: t.label, value: t.engagement.id });
    engSelect.value = targets.some(t => t.engagement.id === this.defaultEngagementId) ? this.defaultEngagementId! : targets[0]!.engagement.id;
    const choiceField = dialogField(body, '阶段变化');
    const choice = choiceField.createEl('select', { cls: 'stage-choice', attr: { 'aria-label': '阶段变化' } });
    fieldHint(choiceField, '推进只能走下一步;回退要写原因;结局之后这条跟进不再有阶段。');
    const reasonField = dialogField(body, '原因');
    const reason = reasonField.createEl('input', { type: 'text', cls: 'stage-reason', placeholder: '回退原因 / 放弃原因', attr: { 'aria-label': '原因' } });
    const authorField = dialogField(body, '作者');
    const author = authorField.createEl('input', { type: 'text', cls: 'author', placeholder: '你的名字' });
    author.value = this.author;
    fieldHint(authorField, '记录在这条决策事件上。事件一经写入不可删除,只能用新事件更正。');
    const error = body.createDiv({ cls: 'df-msg df-error deal-flow-error', attr: ALERT_ATTR });
    const { primary: button, cancel } = dialogActions(contentEl, '确认变更', () => this.close());
    const setBusy = makeBusy(button, '确认变更', [engSelect, choice, reason, author, cancel, button]);

    const current = (): Engagement => targets.find(t => t.engagement.id === engSelect.value)!.engagement;
    /** 选项随所选跟进的当前阶段变化;原因框只在需要时显示(回退、结局),放弃的原因必填 */
    const refresh = (): void => {
      reason.value = ''; // 换了跟进:上一条跟进的原因不能留下来
      choice.empty();
      choice.createEl('option', { text: '选择阶段变化…', value: '' });
      for (const o of stageOptions(current())) choice.createEl('option', { text: o.label, value: o.value });
      choice.value = '';
      syncReason();
    };
    const syncReason = (): void => {
      const o = stageOptions(current()).find(x => x.value === choice.value);
      if (!o?.needsReason) reason.value = ''; // 原因框被藏起来时,里面看不见的旧文字也要清掉
      if (o?.needsReason) reasonField.parentElement!.removeClass('df-hidden'); else reasonField.parentElement!.addClass('df-hidden');
      reason.setAttribute('placeholder', o?.reasonRequired ? '必填:回退原因 / 放弃原因' : '选填');
    };
    engSelect.addEventListener('change', () => { if (!this.busy) { error.setText(''); refresh(); } });
    choice.addEventListener('change', () => { if (!this.busy) { error.setText(''); syncReason(); } });
    refresh();

    const submit = async (): Promise<void> => {
      if (this.busy) return;
      const opt = stageOptions(current()).find(x => x.value === choice.value);
      const input = parseStageChoice(choice.value, opt?.needsReason ? reason.value : ''); // 只带界面上看得见的原因
      if (input === null) { error.setText('请选阶段变化'); return; }
      if (author.value.trim() === '') { error.setText('请填写作者'); return; }
      this.busy = true; setBusy(true); error.setText('');
      try { await this.onSubmit(engSelect.value, input, author.value); this.busy = false; if (!this.closed) this.close(); }
      catch (e) {
        this.busy = false;
        const msg = e instanceof Error ? e.message : String(e);
        if (this.closed) { new Notice(`${e instanceof CommitPendingError ? '阶段变更的结果待确认' : '阶段没有更改成功'}:${msg}`, 10000); return; }
        setBusy(false); error.setText(msg);
      }
    };
    button.addEventListener('click', () => { void submit(); });
    for (const el of [reason, author]) el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) void submit(); });
  }

  override onClose(): void { this.closed = true; this.contentEl.empty(); }
}
