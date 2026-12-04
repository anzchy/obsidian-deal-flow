import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * styles.css 的静态不变量(DESIGN.md §10)。样式的实际渲染只能真机看,但下面这些能在没有浏览器时守住:
 * - 作用域:每条规则都在 `.df-modal` 之下,不会泄漏到 Obsidian 其他界面或别的插件(审计 H1);
 * - 按钮优先级:按钮规则写成 `button.df-xxx`,才压得过 Obsidian 自带的 `button:not(.clickable-icon)`;
 * - 深色主题:下拉箭头的颜色按主题分开(真机验收发现,深色下写死的灰色箭头看不清)。
 */
const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');

const selectors = (): string[] => {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    const head = m[1]!.trim();
    if (head.startsWith('@')) continue;
    out.push(...head.split(',').map(s => s.trim()).filter(Boolean));
  }
  // 嵌套在 @media 里的规则:上面的正则会把 `@media (...) {` 连同第一条内层规则一起吞掉,再单独补一遍内层
  for (const m of css.matchAll(/@media[^{]*\{([\s\S]*?)\n\}/g)) {
    for (const inner of m[1]!.matchAll(/([^{}]+)\{[^{}]*\}/g)) out.push(...inner[1]!.split(',').map(s => s.trim()).filter(Boolean));
  }
  return [...new Set(out)];
};

describe('styles.css', () => {
  it('has rules at all (guards the parser below against silently matching nothing)', () => {
    expect(selectors().length).toBeGreaterThan(40);
  });

  it('scopes every rule under .df-modal so nothing leaks into the rest of Obsidian', () => {
    const bad = selectors().filter(s => !/^(\.theme-(light|dark) )?\.df-modal\b/.test(s));
    expect(bad).toEqual([]);
  });

  it('writes button rules as button.df-xxx so they beat Obsidian\'s default button styles', () => {
    const buttonish = selectors().filter(s => /\.df-(btn|iconbtn|add)\b/.test(s));
    expect(buttonish.length).toBeGreaterThan(0);
    for (const s of buttonish) expect(s).toMatch(/button\.df-(btn|iconbtn|add)/);
  });

  it('draws the select chevron in a lighter colour in the dark theme (real-device finding)', () => {
    const light = css.match(/\.df-modal select\s*\{[^}]*background-image:\s*url\("([^"]+)"\)/)?.[1] ?? '';
    const dark = css.match(/\.theme-dark \.df-modal select\s*\{[^}]*background-image:\s*url\("([^"]+)"\)/)?.[1] ?? '';
    expect(light).not.toBe('');
    expect(dark).not.toBe('');
    const stroke = (u: string): string => u.match(/stroke='(%23[0-9a-fA-F]{6})'/)?.[1] ?? '';
    expect(stroke(dark)).not.toBe('');
    expect(stroke(dark)).not.toBe(stroke(light));
    const lum = (hex: string): number => { const n = parseInt(hex.replace('%23', ''), 16); return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114; };
    expect(lum(stroke(dark))).toBeGreaterThan(lum(stroke(light))); // 深色背景上的箭头要更亮
    expect(lum(stroke(dark))).toBeGreaterThan(150);
  });
});
