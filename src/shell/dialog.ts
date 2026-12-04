import type { Modal } from 'obsidian';

/**
 * 弹窗的共同结构:头 / 体 / 尾。样式在 styles.css(原型 prototype/ 里能看到每个状态),规范见 DESIGN.md §10。
 * 外壳保持很薄:这里只搭 DOM 结构,不含业务。
 */

/** 给弹窗外层打上样式作用域类;wide 用于写周报这种表格弹窗。 */
export function styleModal(m: Modal, wide = false): void {
  if (wide) m.modalEl.addClass('df-modal', 'df-wide'); else m.modalEl.addClass('df-modal');
}

export function dialogHead(root: HTMLElement, title: string, sub?: string): void {
  const head = root.createDiv({ cls: 'df-head' });
  head.createEl('h3', { cls: 'df-title', text: title });
  if (sub) head.createDiv({ cls: 'df-sub', text: sub });
}

/** 带标签的一栏。 */
export function dialogField(body: HTMLElement, label: string): HTMLElement {
  const f = body.createDiv({ cls: 'df-field' });
  f.createEl('label', { cls: 'df-label', text: label });
  return f;
}

/**
 * 底部操作条:主按钮在 DOM 里排第一(键盘 Tab 先到它),用 CSS 反向排列显示在最右,取消在它左边。
 * 每个弹窗只有一个主按钮。返回主按钮,调用方自己绑定提交。
 */
export function dialogActions(root: HTMLElement, primaryText: string, onCancel: () => void, status?: string): HTMLButtonElement {
  const foot = root.createDiv({ cls: 'df-foot df-foot-actions' });
  const primary = foot.createEl('button', { cls: 'df-btn df-primary submit', text: primaryText });
  const cancel = foot.createEl('button', { cls: 'df-btn cancel', text: '取消' });
  cancel.addEventListener('click', onCancel);
  foot.createEl('span', { cls: 'df-status df-hint', text: status ?? '' });
  return primary;
}
