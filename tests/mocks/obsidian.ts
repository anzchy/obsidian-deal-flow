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
  createEl(tag: string, o: { text?: string; cls?: string; type?: string; placeholder?: string; value?: string } = {}): FakeEl {
    const e = new FakeEl(tag);
    e.text = o.text ?? ''; e.cls = o.cls ?? ''; e.value = o.value ?? '';
    if (o.type) e.attrs.type = o.type;
    if (o.placeholder) e.attrs.placeholder = o.placeholder;
    e.parent = this; this.children.push(e); return e;
  }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  createDiv(o: { text?: string; cls?: string } = {}): FakeEl { return this.createEl('div', o); }
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.handlers[type] ??= []).push(fn); }
  fire(type: string, ev: unknown = {}): void { if (this.disabled) return; /* 浏览器里禁用的控件不会触发事件 */ for (const h of this.handlers[type] ?? []) h(ev); }
  find(tag: string, cls?: string): FakeEl | undefined {
    return this.children.find(c => c.tag === tag && (!cls || c.cls.includes(cls)));
  }
}

export class Modal {
  static instances: Modal[] = [];
  contentEl = new FakeEl('div'); opened = false;
  constructor(public app: unknown) { Modal.instances.push(this); }
  open(): void { this.opened = true; this.onOpen(); }
  close(): void { this.opened = false; this.onClose(); }
  onOpen(): void {}
  onClose(): void {}
}

export function normalizePath(p: string): string { return p; }
