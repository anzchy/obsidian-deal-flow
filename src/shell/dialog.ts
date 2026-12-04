import type { Modal } from 'obsidian';

/**
 * 弹窗的共同结构:头 / 体 / 尾。样式在 styles.css(原型 prototype/ 里能看到每个状态),规范见 DESIGN.md §10。
 * 外壳保持很薄:这里只搭 DOM 结构与忙碌态,不含业务。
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

/**
 * 带标签的一栏。外层是 `<label>`,控件放在它里面:点标签就聚焦控件,读屏器也能把标签和控件关联起来,
 * 不需要为每个控件生成 id。调用方在返回的元素里继续 createEl 控件与提示。
 */
export function dialogField(body: HTMLElement, label: string): HTMLElement {
  const f = body.createEl('label', { cls: 'df-field' });
  f.createEl('span', { cls: 'df-label', text: label });
  return f;
}

/** 提示条的两种语义:错误是 alert(读屏器立即播报),预览/说明是 status(礼貌播报)。 */
export const ALERT_ATTR = { role: 'alert' } as const;
export const STATUS_ATTR = { role: 'status', 'aria-live': 'polite' } as const;

export interface DialogActions { primary: HTMLButtonElement; cancel: HTMLButtonElement }

/**
 * 底部操作条:DOM 顺序就是视觉顺序(状态文字 / 取消 / 主按钮),所以键盘 Tab 先到取消、再到主按钮,
 * 与眼睛看到的从左到右一致。每个弹窗只有一个主按钮。调用方自己给主按钮绑定提交。
 */
export function dialogActions(root: HTMLElement, primaryText: string, onCancel: () => void, status?: string): DialogActions {
  const foot = root.createDiv({ cls: 'df-foot df-foot-actions' });
  foot.createEl('span', { cls: 'df-status df-hint', text: status ?? '' });
  const cancel = foot.createEl('button', { cls: 'df-btn cancel', text: '取消' });
  cancel.addEventListener('click', onCancel);
  const primary = foot.createEl('button', { cls: 'df-btn df-primary submit', text: primaryText });
  return { primary, cancel };
}

/** 没有可做的事时(例如还没有项目)的操作条:只有一个关闭按钮。 */
export function dialogCloseOnly(root: HTMLElement, onClose: () => void): void {
  const foot = root.createDiv({ cls: 'df-foot df-foot-actions' });
  foot.createEl('span', { cls: 'df-status df-hint' });
  foot.createEl('button', { cls: 'df-btn cancel', text: '关闭' }).addEventListener('click', onClose);
}

type Disableable = { disabled: boolean };

/** 忙碌态:禁用全部给定控件(含取消),主按钮写「保存中…」;结束后恢复原文案。 */
export function makeBusy(primary: HTMLButtonElement, idleText: string, controls: readonly Disableable[]): (busy: boolean) => void {
  return busy => {
    for (const c of controls) c.disabled = busy;
    primary.setText(busy ? '保存中…' : idleText);
  };
}
