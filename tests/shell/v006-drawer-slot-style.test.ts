import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const input = process.env.DEAL_FLOW_DRAWER_SLOT_CSS ?? fileURLToPath(new URL('../../styles.css', import.meta.url));
const css = readFileSync(input, 'utf8');
it('F1: details stay in grid flow at every breakpoint instead of covering actionable dossier controls', () => {
  const blocks = [...css.matchAll(/\.df-roster \.roster-drawer\s*\{([^}]+)\}/g)].map(match => match[1]!);
  expect(blocks.length).toBeGreaterThan(0);
  expect(blocks[0]).toMatch(/position:\s*relative/);
  expect(blocks[0]).toMatch(/width:\s*100%/);
  expect(blocks[0]).toMatch(/min-height:\s*0/);
  for (const block of blocks) {
    expect(block).not.toMatch(/position:\s*(absolute|fixed)/);
    expect(block).not.toMatch(/inset:/);
  }
  expect(css).toMatch(/\.df-roster \.roster-profile\[hidden\]\s*\{[^}]*display:\s*none/);
  expect(css).toMatch(/\.df-roster \.roster-list button\.roster-company\s*\{[^}]*height:\s*auto/);
});
