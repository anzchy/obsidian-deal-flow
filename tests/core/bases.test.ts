import { describe, it, expect } from 'vitest';
import {
  BASE_SPECS,
  ENGAGEMENT_BASE_PATH,
  EVENT_BASE_PATH,
  PROJECT_BASE_PATH,
  ensureBaseFiles,
  findOutdatedBases,
  formatBaseDiff,
  isBaseModified,
  nextBackupPath,
  parseBaseVersion,
  readDismissedBaseVersions,
  type BaseSpec,
} from '../../src/core/bases';

const OLD_V0_PROJECT_BASE = `filters:
  and:
    - file.hasTag("deal")
views:
  - type: table
    name: 项目
    order:
      - file.name
      - note.deal_id
      - note.aliases
`;

describe('base version markers and default semantics', () => {
  it('generates every .base with a version marker while keeping existing YAML semantics', () => {
    const writes = ensureBaseFiles(new Map());
    expect(writes.map(w => w.path).sort()).toEqual([EVENT_BASE_PATH, ENGAGEMENT_BASE_PATH, PROJECT_BASE_PATH].sort());
    for (const w of writes) {
      expect(parseBaseVersion(w.content)).toBeGreaterThanOrEqual(1);
      expect(w.content.startsWith('# deal-flow-base-version: ')).toBe(true);
    }
    const proj = writes.find(w => w.path === PROJECT_BASE_PATH)!.content;
    expect(proj).toContain('file.hasTag("deal")');
    expect(proj).toContain('note.engagement_summary');
  });

  it('never returns a write for an existing .base', () => {
    const vault = new Map([[PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE]]);
    const writes = ensureBaseFiles(vault);
    expect(writes.some(w => w.path === PROJECT_BASE_PATH)).toBe(false);
  });

  it('treats missing or invalid version markers as version 0', () => {
    expect(parseBaseVersion(OLD_V0_PROJECT_BASE)).toBe(0);
    expect(parseBaseVersion('# deal-flow-base-version: 0\nfilters: {}\n')).toBe(0);
    expect(parseBaseVersion('# deal-flow-base-version: abc\nfilters: {}\n')).toBe(0);
    expect(parseBaseVersion('# deal-flow-base-version: 2\nfilters: {}\n')).toBe(2);
  });
});

describe('findOutdatedBases and user-modification detection', () => {
  it('returns nothing when all .base files are already at the latest version', () => {
    const vault = new Map(ensureBaseFiles(new Map()).map(w => [w.path, w.content]));
    expect(findOutdatedBases(vault)).toEqual([]);
  });

  it('detects a version 0 unedited old 项目.base and flags modified=false', () => {
    const vault = new Map([[PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE]]);
    const updates = findOutdatedBases(vault);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      path: PROJECT_BASE_PATH,
      currentVersion: 0,
      latestVersion: 1,
      modified: false,
    });
    expect(updates[0]!.whatsNew).toContain('engagement_summary');
    expect(updates[0]!.latestContent).toContain('note.engagement_summary');
  });

  it('detects user edits on both version 0 and versioned .base files', () => {
    const editedV0 = OLD_V0_PROJECT_BASE + '      - note.my_custom_col\n';
    const vault = new Map([[PROJECT_BASE_PATH, editedV0]]);
    const [u0] = findOutdatedBases(vault);
    expect(u0!.currentVersion).toBe(0);
    expect(u0!.modified).toBe(true);

    const specV2: BaseSpec = {
      ...BASE_SPECS[0]!,
      version: 2,
      content: '# deal-flow-base-version: 2\n' + OLD_V0_PROJECT_BASE,
      historical: {
        ...BASE_SPECS[0]!.historical,
        1: [BASE_SPECS[0]!.content],
      },
    };
    expect(isBaseModified(specV2, BASE_SPECS[0]!.content, 1)).toBe(false);
    expect(isBaseModified(specV2, BASE_SPECS[0]!.content + '      - note.extra\n', 1)).toBe(true);
  });

  it('suppresses prompts for a dismissed version, but prompts again on the next version', () => {
    const vault = new Map([[PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE]]);
    expect(findOutdatedBases(vault, { [PROJECT_BASE_PATH]: 1 })).toEqual([]);

    const specV2: BaseSpec = {
      ...BASE_SPECS[0]!,
      version: 2,
      content: '# deal-flow-base-version: 2\n' + OLD_V0_PROJECT_BASE,
      whatsNew: '新增第 2 版列',
    };
    const next = findOutdatedBases(vault, { [PROJECT_BASE_PATH]: 1 }, [specV2]);
    expect(next).toHaveLength(1);
    expect(next[0]!.latestVersion).toBe(2);
  });

  it('safely parses dismissedBaseVersions from arbitrary plugin data', () => {
    expect(readDismissedBaseVersions(null)).toEqual({});
    expect(readDismissedBaseVersions({ author: '作者甲' })).toEqual({});
    expect(readDismissedBaseVersions({ dismissedBaseVersions: { [PROJECT_BASE_PATH]: 1, bad: -1, nope: '2' } }))
      .toEqual({ [PROJECT_BASE_PATH]: 1 });
  });
});

describe('nextBackupPath and formatBaseDiff', () => {
  it('picks .bak first, then .bak.2 / .bak.3 without overwriting existing backups (case-insensitive)', () => {
    expect(nextBackupPath(PROJECT_BASE_PATH, [PROJECT_BASE_PATH])).toBe('视图/项目.base.bak');
    expect(nextBackupPath(PROJECT_BASE_PATH, [PROJECT_BASE_PATH, '视图/项目.base.bak'])).toBe('视图/项目.base.bak.2');
    expect(nextBackupPath(PROJECT_BASE_PATH, [PROJECT_BASE_PATH, '视图/项目.base.BAK', '视图/项目.base.bak.2'])).toBe('视图/项目.base.bak.3');
  });

  it('formats a readable line diff showing added columns', () => {
    const latest = BASE_SPECS.find(s => s.path === PROJECT_BASE_PATH)!.content;
    const diff = formatBaseDiff(OLD_V0_PROJECT_BASE, latest);
    expect(diff).toContain('+ # deal-flow-base-version: 1');
    expect(diff).toContain('+       - note.engagement_summary');
  });
});
