import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { FOLDERS } from './paths';
import { EngagementError } from './engagement-error';
import type { VaultFiles, Write } from './bases';

export const FUNDS_PATH = `${FOLDERS.settings}/基金.md`;
export const DEFAULT_FUNDS: readonly string[] = ['主基金'];

/** 读取 vault 里的基金受控列表;笔记缺失或没有 funds 这一行时用默认值;写了 funds 却解析不出任何基金时报错,不静默回退。 */
export function parseFunds(vault: VaultFiles): string[] {
  const content = vault.get(FUNDS_PATH);
  const out: string[] = [];
  let unreadable = false;
  if (content !== undefined) {
    const { data } = parseFrontmatter(content);
    const v = data.funds;
    if (Array.isArray(v)) {
      for (const f of v) {
        if (typeof f !== 'string') continue;
        const t = f.trim();
        if (t !== '' && !out.includes(t)) out.push(t);
      }
    } else if (typeof v === 'string' && v.trim() !== '') {
      unreadable = true; // 写了值但不是列表,例如 funds: 主基金 专项基金A
    }
  }
  if (out.length === 0 && unreadable) {
    throw new EngagementError('fund-not-in-list', `「${FUNDS_PATH}」里的 funds 没能解析出任何基金。请写成 funds: [主基金, 专项基金A] 的形式。`);
  }
  return out.length > 0 ? out : [...DEFAULT_FUNDS];
}

/** 把输入对齐到列表里的规范写法;不在列表里就拒绝,避免同一只基金被拆成两个。 */
export function normalizeFund(input: string, funds: readonly string[]): string {
  const key = input.trim().toLowerCase();
  const hit = funds.find(f => f.trim().toLowerCase() === key);
  if (hit === undefined) {
    throw new EngagementError('fund-not-in-list', `「${input.trim()}」不在基金列表里。请从列表中选择,或先在「${FUNDS_PATH}」里添加。`);
  }
  return hit;
}

export function ensureFundsFile(vault: VaultFiles): Write[] {
  if (vault.has(FUNDS_PATH)) return [];
  const content = serializeFrontmatter({ funds: [...DEFAULT_FUNDS] })
    + '# 基金列表\n\n'
    + '「新建跟进」时,基金只能从这个列表里选,这样同一只基金不会因为写法不同被拆成两个。\n\n'
    + '在上面的 `funds` 里增删名称即可,例如:`funds: [主基金, 专项基金A]`。已有跟进里记录的基金名不会被自动改动。\n';
  return [{ path: FUNDS_PATH, content }];
}
