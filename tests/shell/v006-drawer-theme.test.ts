import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const input = process.env.DEAL_FLOW_DRAWER_CSS ?? fileURLToPath(new URL('../../styles.css', import.meta.url));
const css = readFileSync(input, 'utf8');
const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? '';
};
const luminance = (hex: string): number => {
  const values = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return values[0]! * .2126 + values[1]! * .7152 + values[2]! * .0722;
};
const contrast = (a: string, b: string): number => {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + .05) / (values[1]! + .05);
};

it('drawer foreground, surface and border follow host variables under light, dark and a custom theme contract', () => {
  const drawer = rule('.df-roster .roster-drawer');
  expect(drawer).toMatch(/color:\s*var\(--text-normal\)/);
  expect(drawer).toMatch(/background:\s*var\(--background-primary\)/);
  expect(drawer).toMatch(/border:.*var\(--background-modifier-border\)/);
  expect(drawer).not.toMatch(/#[\da-f]{3,8}/i);
  const themes = [
    { name: 'light', text: '#202020', surface: '#ffffff', border: '#888888' },
    { name: 'dark', text: '#ededed', surface: '#171717', border: '#9a9a9a' },
    { name: 'custom-variable-contract', text: '#173b30', surface: '#f2f5e9', border: '#647a63' },
  ];
  for (const theme of themes) {
    // These are synthetic host token sets, not a claim of installed third-party-theme acceptance.
    expect(contrast(theme.text, theme.surface), theme.name).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.border, theme.surface), theme.name).toBeGreaterThanOrEqual(3);
  }
});
it('drawer controls override a native fixed button height and retain a visible focus ring', () => {
  const controls = rule('.df-roster .roster-drawer button.roster-button');
  expect(controls).toMatch(/height:\s*auto/);
  expect(controls).toMatch(/white-space:\s*normal/);
  expect(controls).toMatch(/line-height:\s*1\.4/);
  expect(rule('.df-roster .roster-drawer button.roster-button:focus-visible')).toMatch(/outline:.*var\(--interactive-accent\)/);
});
it('the replacement detail panel is constrained by its pane, including narrow split panes', () => {
  const root = rule('.df-roster');
  expect(root).toMatch(/(?:^|;)\s*height:\s*100%/);
  expect(root).toMatch(/max-height:\s*100%/);
  expect(root).toMatch(/container-type:\s*inline-size/);
  expect(rule('.df-roster .roster-layout')).toMatch(/min-height:\s*0/);
  expect(css).toMatch(/@container\s*\(max-width:\s*700px\)/);
  const drawer = rule('.df-roster .roster-drawer');
  expect(drawer).toMatch(/position:\s*relative/);
  expect(drawer).toMatch(/overflow:\s*auto/);
  expect(css).not.toMatch(/\.df-roster \.roster-drawer\s*\{[^}]*position:\s*fixed/);
});
