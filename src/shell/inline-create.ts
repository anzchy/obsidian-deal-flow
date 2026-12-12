import type { App } from 'obsidian';
import { checkNewDeal, createDeal, dealLabels, type Deal } from '../core/deals';
import { randomHex } from './actions';
import { dialogField, ALERT_ATTR } from './dialog';
import { serialized } from './lock';
import { ensureFolder, readVaultFiles } from './vault-port';

const matchKey = (d: Deal): string => JSON.stringify([d.id, d.path, d.name, d.aliases]);
/** A single project note, with no engagement and no navigation. Matching never selects an existing project. */
export function createInlineDeal(app: App, name: string, confirmedMatchKeys: readonly string[] = []): Promise<{ deal: Deal } | { matches: Deal[]; matchKeys: string[] }> {
  return serialized(async () => {
    const files = await readVaultFiles(app);
    const matches = checkNewDeal(files, name);
    const matchKeys = matches.map(matchKey);
    if (matchKeys.some(key => !confirmedMatchKeys.includes(key))) return { matches, matchKeys };
    const { deal, writes } = createDeal(files, { name }, randomHex);
    // createDeal emits exactly one project file. create refuses an existing path; no multi-note update is needed.
    const note = writes[0]!;
    await ensureFolder(app, note.path);
    await app.vault.create(note.path, note.content);
    return { deal };
  });
}

export interface InlineDealCreateOptions {
  initialName?: string;
  getInitialName?: () => string;
  onCreated: (deal: Deal) => void | Promise<void>;
  disabled?: () => boolean;
  onBusy?: (busy: boolean) => void;
}
/** Shared inline control: success returns the ID to the owning row; cancel never changes that row. */
export function mountInlineDealCreate(parent: HTMLElement, app: App, options: InlineDealCreateOptions): void {
  const wrap = parent.createDiv({ cls: 'df-inline-create' });
  const trigger = wrap.createEl('button', { text: '新建项目…', cls: 'df-btn inline-create-trigger' });
  let busy = false;
  trigger.addEventListener('click', () => {
    if (busy || options.disabled?.()) return;
    trigger.disabled = true;
    const form = wrap.createDiv({ cls: 'inline-create-form' });
    const name = dialogField(form, '新项目名称').createEl('input', { type: 'text', cls: 'inline-deal-name' }); name.value = options.getInitialName?.() ?? options.initialName ?? '';
    const message = form.createDiv({ cls: 'df-msg inline-create-message', attr: ALERT_ATTR });
    const cancel = form.createEl('button', { text: '取消新建', cls: 'df-btn inline-create-cancel' });
    const save = form.createEl('button', { text: '确认新建', cls: 'df-btn inline-create-save' });
    let confirmed: string[] = [];
    name.addEventListener('input', () => { confirmed = []; save.setText('确认新建'); message.setText(''); });
    cancel.addEventListener('click', () => { if (!busy) { form.remove(); trigger.disabled = false; } });
    const submit = async (): Promise<void> => {
      if (busy || options.disabled?.()) return;
      busy = true; options.onBusy?.(true);
      for (const c of [name, cancel, save]) c.disabled = true;
      try {
        const result = await createInlineDeal(app, name.value.trim(), confirmed);
        if ('matches' in result) {
          confirmed = result.matchKeys;
          const labels = dealLabels(result.matches);
          message.setText(`已有同名或别名项目:${result.matches.map(d => labels[d.id] ?? d.name).join('、')}。请核对；仍需独立项目时再次点击「仍然新建」。`);
          save.setText('仍然新建');
        } else {
          form.remove(); trigger.disabled = false;
          await options.onCreated(result.deal);
        }
      } catch (e) { message.setText(`新建失败,草稿保留:${e instanceof Error ? e.message : String(e)}`); }
      finally { busy = false; options.onBusy?.(false); for (const c of [name, cancel, save]) c.disabled = false; }
    };
    save.addEventListener('click', () => { void submit(); });
    name.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submit(); } });
    name.focus();
  });
}
