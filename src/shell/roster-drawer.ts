export interface DrawerCompany { key: string; name: string }
export interface DrawerContent {
  host: HTMLElement;
  companies: readonly DrawerCompany[];
  selected: string;
  close: () => void;
  select: (key: string, focus: string) => void;
  content: (parent: HTMLElement) => void;
}
let serial = 0;

/** Non-modal drawer shell and logical focus targets; it never reads or writes project data. */
export class RosterDrawer {
  readonly id = `deal-flow-project-drawer-${++serial}`;
  readonly headingId = `${this.id}-heading`;
  private element: HTMLElement | null = null;
  private controls = new Map<string, HTMLButtonElement>();
  private active: string | null = null;

  constructor(private readonly root: HTMLElement) {
    const targetOf = (target: EventTarget | null): string | null => {
      for (const [key, control] of this.controls) {
        if (control === target) return key;
      }
      return null;
    };
    root.addEventListener('focusin', event => { this.active = targetOf(event.target); });
    root.addEventListener('focusout', event => { this.active = targetOf(event.relatedTarget); });
  }

  captureFocus(): string | null { return this.active; }

  register(control: HTMLButtonElement, key: string): void {
    this.controls.set(key, control);
    control.addEventListener('focus', () => { this.active = key; });
  }

  focus(key: string): void {
    const preferred = this.controls.get(key);
    const reverse = key === 'nav:next' ? this.controls.get('nav:previous') : key === 'nav:previous' ? this.controls.get('nav:next') : undefined;
    const target = preferred && !preferred.disabled ? preferred : reverse && !reverse.disabled ? reverse : this.controls.get('close');
    if (!target) return;
    this.active = [...this.controls].find(([, control]) => control === target)?.[0] ?? null;
    target.focus();
  }

  clear(): void {
    this.element?.remove();
    this.element = null;
    this.controls.clear();
    this.active = null;
  }

  draw(options: DrawerContent): void {
    this.clear();
    const drawer = options.host.createEl('aside', {
      cls: 'roster-drawer', attr: { id: this.id, role: 'region', 'aria-labelledby': this.headingId },
    });
    this.element = drawer;
    const head = drawer.createDiv({ cls: 'drawer-head' });
    this.action(head, '关闭详情', 'drawer-close', 'close', options.close);
    const nav = head.createEl('nav', { cls: 'drawer-project-nav', attr: { 'aria-label': '切换项目' } });
    const index = options.companies.findIndex(company => company.key === options.selected);
    const previous = options.companies[index - 1], next = options.companies[index + 1];
    const previousButton = this.action(nav, '上一项目', 'drawer-previous-project', 'nav:previous',
      () => { if (previous) options.select(previous.key, 'nav:previous'); }, !previous);
    if (previous) previousButton.setAttribute('aria-label', `上一项目：${previous.name}`);
    nav.createEl('span', { cls: 'drawer-position', text: `${index + 1} / ${options.companies.length}`, attr: { 'aria-label': '筛选结果中的项目位置' } });
    const nextButton = this.action(nav, '下一项目', 'drawer-next-project', 'nav:next',
      () => { if (next) options.select(next.key, 'nav:next'); }, !next);
    if (next) nextButton.setAttribute('aria-label', `下一项目：${next.name}`);
    options.content(drawer);
  }

  private action(parent: HTMLElement, text: string, cls: string, key: string, run: () => void, disabled = false): HTMLButtonElement {
    const button = parent.createEl('button', { text, cls: `roster-button ${cls}` });
    button.disabled = disabled;
    this.register(button, key);
    button.addEventListener('click', () => { if (!button.disabled) run(); });
    return button;
  }
}

export function companyIndex(index: number, key: string, count: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  return null;
}
