import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * styles.css 的静态不变量(DESIGN.md §10)。样式的实际渲染只能真机看,但下面这些能在没有浏览器时守住:
 * - 作用域:每条规则都在 `.df-modal` 之下,不会泄漏到 Obsidian 其他界面或别的插件(审计 H1);
 * - 按钮优先级:按钮规则写成 `button.df-xxx`,才压得过 Obsidian 自带的 `button:not(.clickable-icon)`;
 * - 深色主题:下拉箭头的颜色按主题分开(真机验收发现,深色下写死的灰色箭头看不清)。
 */
const css = readFileSync(fileURLToPath(new URL('../styles.css', import.meta.url)), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');

/** 类名边界:CSS 标识符里连字符也算名字的一部分,所以不能用 \b(它会在 `-` 处断开,放过 `.df-modal-overlay`)。 */
const END = '(?![\\w-])';

/** 取出所有规则的选择器(含 @media 内层)。样式里没有 @import/@charset 这类语句型 at-rule,出现了就让测试失败,免得被静默吞掉。 */
const selectors = (): string[] => {
  expect(css, 'statement at-rules would confuse this parser').not.toMatch(/@(import|charset|namespace)\b/);
  const out: string[] = [];
  for (const m of css.matchAll(/([^{};]+)\{[^{}]*\}/g)) {
    const head = m[1]!.trim();
    if (head.startsWith('@')) continue;            // `@media (...) {` 本身;它内层的规则会被同一个正则单独匹配到
    out.push(...head.split(',').map(s => s.trim()).filter(Boolean));
  }
  return [...new Set(out)];
};

describe('styles.css', () => {
  it('has rules at all (guards the parser below against silently matching nothing)', () => {
    expect(selectors().length).toBeGreaterThan(40);
  });

  it('scopes every rule under a known plugin root so nothing leaks into the rest of Obsidian', () => {
    const scoped = new RegExp(`^(\\.theme-(light|dark) )?\\.df-(modal|roster|today|rollup|ai)${END}`);
    expect(selectors().filter(s => !scoped.test(s))).toEqual([]);
  });

  it('also sees rules that exist only inside @media (the parser must not skip them)', () => {
    expect(selectors()).toContain('.df-modal *');
  });

  it('writes button rules as button.df-xxx so they beat Obsidian\'s default button styles', () => {
    const buttonish = selectors().filter(s => new RegExp(`\\.df-(btn|iconbtn|add)${END}`).test(s));
    expect(buttonish.length).toBeGreaterThan(0);
    for (const s of buttonish) expect(s).toMatch(new RegExp(`button\\.df-(btn|iconbtn|add)${END}`));
  });

  it('draws the select chevron in a lighter colour in the dark theme (real-device finding)', () => {
    const light = css.match(/(?:^|\})\s*\.df-modal select\s*\{[^}]*?background-image:\s*url\("([^"]+)"\)/)?.[1] ?? '';
    const dark = css.match(/\.theme-dark \.df-modal select\s*\{[^}]*?background-image:\s*url\("([^"]+)"\)/)?.[1] ?? '';
    const stroke = (u: string): string => u.match(/stroke='(%23[0-9a-fA-F]{6})'/)?.[1] ?? '';
    expect(light).not.toBe('');
    expect(dark).not.toBe('');
    expect(stroke(light), 'light chevron colour must be a 6-digit hex so it can be compared').not.toBe('');
    expect(stroke(dark), 'dark chevron colour must be a 6-digit hex so it can be compared').not.toBe('');
    expect(stroke(dark)).not.toBe(stroke(light));
    const lum = (hex: string): number => {
      const n = parseInt(hex.replace('%23', ''), 16);
      if (Number.isNaN(n)) throw new Error(`not a hex colour: ${hex}`);
      return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114;
    };
    expect(lum(stroke(dark))).toBeGreaterThan(lum(stroke(light))); // 深色背景上的箭头要更亮
    expect(lum(stroke(dark))).toBeGreaterThan(150);
  });
});

describe('report-specific table width', () => {
  it('fits a 1060px table inside the report modal on desktop and bounds it to the viewport', () => {
    const report = css.match(/\.df-modal\.df-wide\.df-report\s*\{([^}]+)\}/)?.[1] ?? '';
    const width = Number(report.match(/--dialog-width:\s*(\d+)px/)?.[1]);
    expect(width).toBeGreaterThanOrEqual(1060 + 44);
    expect(width).toBeLessThanOrEqual(1200);
    expect(report).toMatch(/max-width:\s*94vw/);
    expect(css).toMatch(/width:\s*min\(var\(--dialog-width\),\s*94vw\)/);
    expect(css).toMatch(/\.df-modal\.df-wide\s*\{\s*--dialog-width:\s*720px/);
    expect(css).toMatch(/--dialog-width:\s*460px/);
    const scroll = css.match(/\.df-modal\.df-wide\.df-report\s+\.report-table\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(scroll).toMatch(/max-width:\s*100%/); expect(scroll).toMatch(/overflow-x:\s*auto/);
  });
});

describe('audit M3 visible errors and shared input styling', () => {
  it('shows errors in red and lets long draft statuses wrap without truncation', () => {
    expect(css).toMatch(/\.df-modal \.df-error\s*\{[^}]*color:\s*var\(--df-bad\)/);
    const status = css.match(/\.df-modal \.draft-status\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(status).toMatch(/height:\s*auto/); expect(status).toMatch(/white-space:\s*normal/); expect(status).toMatch(/overflow:\s*visible/);
  });
  it('styles all date fields and all modal textareas rather than only affairs', () => {
    expect(css).toMatch(/\.df-modal input\[type="date"\][^{]*\{/);
    expect(css).toMatch(/\.df-modal textarea\s*\{[^}]*border/);
    expect(css).toMatch(/\.df-modal textarea:focus-visible/);
  });
});
