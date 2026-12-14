/**
 * 默认脱敏(ADR-0004、#98 AC-2):外发前把已知公司的正式名与别名换成代号(「项目A」),返回后在本机换回。
 * - 长名优先、互相重叠的名字只换一次(「示例星河科技」不会被「星河」切开);
 * - 同一家的正式名与别名用同一个代号;一个名字同时属于多家时单独给一个代号,换回时标为「需要选公司」;
 * - 忽略大小写与全角/半角:外发文本先做 NFKC 规范化(预览里逐字可见);
 * - 代号与原文里已有的文字撞车时换一套前缀;映射只在本机内存与本机暂存里,不外发。
 */
import type { Deal } from '../core/deals';

export interface RedactionCode { code: string; dealIds: string[]; /** 换回时显示的名字 */ name: string }
export interface Redaction { text: string; codes: RedactionCode[] }

const PREFIXES = ['项目', '代号', '公司代号', '待定方'];
const letters = (n: number): string => { let s = ''; n++; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redact(text: string, deals: readonly Deal[]): Redaction {
  const source = text.normalize('NFKC');
  // 名字 → 属于哪些公司
  const owners = new Map<string, { raw: string; ids: string[] }>();
  for (const d of deals) for (const raw of [d.name, ...d.aliases]) {
    const n = raw.normalize('NFKC').trim();
    if (!n) continue;
    const k = n.toLowerCase();
    const o = owners.get(k) ?? { raw: n, ids: [] };
    if (!o.ids.includes(d.id)) o.ids.push(d.id);
    owners.set(k, o);
  }
  const names = [...owners.keys()].filter(k => source.toLowerCase().includes(k)).sort((a, b) => b.length - a.length);
  if (!names.length) return { text: source, codes: [] };
  const prefix = PREFIXES.find(p => !source.includes(p)) ?? `〔${PREFIXES[0]}`;
  const codes: RedactionCode[] = [];
  const groupCode = new Map<string, RedactionCode>();
  const codeFor = (k: string): string => {
    const o = owners.get(k)!;
    const group = o.ids.length === 1 ? `deal:${o.ids[0]}` : `name:${k}`;
    let c = groupCode.get(group);
    if (!c) {
      const name = o.ids.length === 1 ? deals.find(d => d.id === o.ids[0])!.name : o.raw;
      c = { code: `${prefix}${letters(codes.length)}`, dealIds: [...o.ids], name };
      codes.push(c); groupCode.set(group, c);
    }
    return c.code;
  };
  const re = new RegExp(names.map(escape).join('|'), 'giu');
  // 名字后紧跟英文字母或数字时补一个空格,免得代号与后文粘成另一个代号(「项目A」+「I」)
  const out = source.replace(re, (m: string, at: number) => codeFor(m.toLowerCase()) + (/[A-Za-z0-9]/.test(source[at + m.length] ?? '') ? ' ' : ''));
  return { text: out, codes };
}

/** 把模型返回里的代号换回本机名字。长代号先换(「项目AB」不会被当成「项目A」+「B」)。 */
export function restore(text: string, r: Redaction | null): string {
  if (!r || !r.codes.length) return text;
  const sorted = [...r.codes].sort((a, b) => b.code.length - a.code.length);
  const re = new RegExp(sorted.map(c => `${escape(c.code)}(?![A-Z])`).join('|'), 'g');
  return text.replace(re, m => sorted.find(c => c.code === m)!.name);
}

/** 模型在「公司」一栏给的是代号时,直接得到公司;不是代号返回 null。 */
export function codeOwner(value: string, r: Redaction | null): RedactionCode | null {
  return r?.codes.find(c => c.code === value.trim()) ?? null;
}
