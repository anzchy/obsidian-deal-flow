import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => {
  const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p];
});

describe('manifest (DIST-01 / UI-05)', () => {
  it('is desktop-only with the verified minimum version', () => {
    expect(manifest.id).toBe('deal-flow');
    expect(manifest.isDesktopOnly).toBe(true);
    expect(manifest.minAppVersion).toBe('1.15.1');
  });
  it('lists the same minimum in versions.json', () => {
    const versions = JSON.parse(readFileSync('versions.json', 'utf8'));
    expect(versions[manifest.version]).toBe(manifest.minAppVersion);
  });
});

describe('local only (DATA-02)', () => {
  const sources = walk('src').filter(f => f.endsWith('.ts'));
  const banned = [/\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bajax(Promise)?\b/, /sendBeacon/, /\bEventSource\b/, /navigator\.connection/, /https?:\/\//, /from ['"](node:)?(http|https|net|dgram|tls)['"]/, /requestUrl/];
  it('has no network access in plugin source', () => {
    for (const f of sources) {
      const text = readFileSync(f, 'utf8');
      for (const re of banned) expect(text, `${f} matches ${re}`).not.toMatch(re);
    }
  });
});
