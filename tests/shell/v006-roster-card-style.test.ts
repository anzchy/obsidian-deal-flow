import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The isolated override lets the same contract run against a disk-backed mutant without disturbing another renderer.
const input = process.env.DEAL_FLOW_CARD_CSS ?? fileURLToPath(new URL('../../styles.css', import.meta.url));
const css = readFileSync(input, 'utf8');
const block = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? '';
};
it('cards override native fixed button height and flex compression without clipping labels', () => {
  const card = block('.df-roster .roster-list button.roster-company');
  expect(card).toMatch(/height:\s*auto\s*;/);
  expect(card).toMatch(/max-height:\s*none\s*;/);
  expect(card).toMatch(/flex-shrink:\s*0\s*;/);
  expect(card).toMatch(/justify-content:\s*flex-start\s*;/);
  expect(card).toMatch(/align-items:\s*stretch\s*;/);
  expect(card).toMatch(/line-height:\s*1\.4\s*;/);
  expect(card).toMatch(/white-space:\s*normal\s*;/);
  expect(card).toMatch(/overflow:\s*visible\s*;/);
});
it('long company names and every fund line wrap independently and stay uncompressed', () => {
  const labels = block('.df-roster .roster-company-name, .df-roster .roster-dot');
  expect(labels).toMatch(/max-width:\s*100%/);
  expect(labels).toMatch(/flex-shrink:\s*0/);
  expect(labels).toMatch(/overflow-wrap:\s*anywhere/);
  expect(labels).toMatch(/white-space:\s*normal/);
  expect(labels).toMatch(/overflow:\s*visible/);
  expect(labels).not.toMatch(/ellipsis/);
  expect(block('.df-roster .roster-list button.roster-company:focus-visible')).toMatch(/outline:.*var\(--interactive-accent\)/);
  expect(block('.df-roster .roster-list button.roster-company[aria-pressed="true"]')).toMatch(/border-color:\s*var\(--text-normal\)/);
});
