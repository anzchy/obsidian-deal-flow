// 测试替身:只实现本插件用到的 Obsidian API 的一小部分。
export let apiVersion = '1.15.1';
export function __setApiVersion(v: string): void { apiVersion = v; }
export const Platform = { isDesktop: true, isMacOS: true, isMobile: false };

export class Notice {
  static messages: string[] = [];
  static reset(): void { Notice.messages = []; }
  constructor(public message: string, _timeout?: number) { Notice.messages.push(message); }
}

export class TFile {
  name: string; extension: string;
  constructor(public path: string) {
    this.name = path.split('/').pop() ?? path;
    this.extension = this.name.includes('.') ? this.name.split('.').pop()! : '';
  }
}

export interface Command { id: string; name: string; callback?: () => unknown }

export class Plugin {
  commands: Command[] = [];
  views = new Map<string, (leaf: WorkspaceLeaf) => ItemView>();
  ribbons: Array<{ icon: string; title: string; callback: (event: MouseEvent) => unknown; el: FakeEl }> = [];
  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown): FakeEl {
    const el = new FakeEl('button');
    el.addEventListener('click', event => { callback(event as MouseEvent); });
    this.ribbons.push({ icon, title, callback, el });
    return el;
  }
  registerView(type: string, create: (leaf: WorkspaceLeaf) => ItemView): void { this.views.set(type, create); }
  constructor(public app: unknown, public manifest: unknown) {}
  addCommand(c: Command): Command { this.commands.push(c); return c; }
  private data: unknown = null;
  async loadData(): Promise<unknown> { return this.data; }
  async saveData(d: unknown): Promise<void> { this.data = d; }
  async onload(): Promise<void> {}
}

export class FakeEl {
  tag: string; text = ''; value = ''; cls = ''; disabled = false; attrs: Record<string, string> = {};
  children: FakeEl[] = []; parent: FakeEl | null = null; private handlers: Record<string, Array<(e: unknown) => void>> = {};
  constructor(tag = 'div') { this.tag = tag; }
  empty(): void { for (const c of this.children) c.parent = null; this.children = []; }
  setText(t: string): void { this.text = t; }
  hidden = false;
  focused = false;
  focus(): void { this.focused = true; }
  createEl(tag: string, o: { text?: string; cls?: string; type?: string; placeholder?: string; value?: string; attr?: Record<string, string | number | boolean | null> } = {}): FakeEl {
    const e = new FakeEl(tag);
    e.text = o.text ?? ''; e.cls = o.cls ?? ''; e.value = o.value ?? '';
    if (o.type) e.attrs.type = o.type;
    if (o.placeholder) e.attrs.placeholder = o.placeholder;
    for (const [k, v] of Object.entries(o.attr ?? {})) if (v !== null) e.attrs[k] = String(v);
    e.parent = this; this.children.push(e); return e;
  }
  get parentElement(): FakeEl | null { return this.parent; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  createDiv(o: { text?: string; cls?: string; attr?: Record<string, string | number | boolean | null> } = {}): FakeEl { return this.createEl('div', o); }
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.handlers[type] ??= []).push(fn); }
  fire(type: string, ev: unknown = {}): void { if (this.disabled) return; /* 浏览器里禁用的控件不会触发事件 */ for (const h of this.handlers[type] ?? []) h(ev); }
  /** 所有后代(文档顺序),用于不关心嵌套层级的断言。 */
  all(): FakeEl[] { return this.children.flatMap(c => [c, ...c.all()]); }
  addClass(...cs: string[]): void { this.cls = [this.cls, ...cs].filter(Boolean).join(' '); }
  removeClass(...cs: string[]): void { this.cls = this.cls.split(/\s+/).filter(c => c && !cs.includes(c)).join(' '); }
  /** 与真实 DOM 的 querySelector 一样,按文档顺序深度优先查找后代(含嵌套的头/体/尾结构)。 */
  find(tag: string, cls?: string): FakeEl | undefined {
    for (const c of this.children) {
      if (c.tag === tag && (!cls || c.cls.split(/\s+/).includes(cls))) return c;
      const hit = c.find(tag, cls);
      if (hit) return hit;
    }
    return undefined;
  }
}

export class Modal {
  static instances: Modal[] = [];
  contentEl = new FakeEl('div'); modalEl = new FakeEl('div'); opened = false;
  constructor(public app: unknown) { Modal.instances.push(this); }
  open(): void { this.opened = true; this.onOpen(); }
  close(): void { this.opened = false; this.onClose(); }
  onOpen(): void {}
  onClose(): void {}
}

export function normalizePath(p: string): string { return p; }

/** Minimal docked-view surfaces, shared by roster/today tests; no native application calls. */
export class WorkspaceLeaf {
  constructor(public app: unknown) {}
}
export class ItemView {
  contentEl = new FakeEl('div');
  app: unknown;
  constructor(public leaf: WorkspaceLeaf) { this.app = leaf.app; }
  getViewType(): string { return ''; }
  getDisplayText(): string { return ''; }
  getIcon(): string { return ''; }
  async onOpen(): Promise<void> {}
  async onClose(): Promise<void> {}
}
