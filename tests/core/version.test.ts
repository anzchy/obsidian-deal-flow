import { describe, it, expect } from 'vitest';
import { versionAtLeast, MIN_APP_VERSION } from '../../src/core/version';

describe('versionAtLeast', () => {
  it('accepts the minimum itself and anything newer', () => {
    expect(versionAtLeast('1.15.1', '1.15.1')).toBe(true);
    expect(versionAtLeast('1.16.0', '1.15.1')).toBe(true);
    expect(versionAtLeast('2.0.0', '1.15.1')).toBe(true);
  });
  it('rejects older versions', () => {
    expect(versionAtLeast('1.14.4', '1.15.1')).toBe(false);
    expect(versionAtLeast('1.15.0', '1.15.1')).toBe(false);
  });
  it('compares numerically, not as text', () => {
    expect(versionAtLeast('1.15.10', '1.15.9')).toBe(true);
    expect(versionAtLeast('1.9.0', '1.15.1')).toBe(false);
  });
  it('treats unparseable input as not satisfying the minimum', () => {
    expect(versionAtLeast('', '1.15.1')).toBe(false);
    expect(versionAtLeast('dev', '1.15.1')).toBe(false);
  });
  it('keeps the constant in sync with the manifest', async () => {
    const { readFileSync } = await import('node:fs');
    expect(JSON.parse(readFileSync('manifest.json', 'utf8')).minAppVersion).toBe(MIN_APP_VERSION);
  });
});
