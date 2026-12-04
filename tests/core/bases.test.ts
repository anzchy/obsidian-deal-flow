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
  effectiveBaseVersion,
  parseBaseVersion,
  readDismissedBaseVersions,
  readRecordedBaseVersions,
  applyRecordChanges,
  reconcileRecordedVersions,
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

describe('every file the plugin generated in the past is recognised as unmodified (no false 「你改过它」)', () => {
  // 逐字取自历史版本:#26(首个版本)、#28(加跟进汇总列与跟进视图)、#36(时间线改为作者/来源)。
  const EVENT_26 = `filters:\n  and:\n    - file.inFolder("事件")\n    - 'deal_id == this.deal_id'\nviews:\n  - type: table\n    name: 时间线\n    order:\n      - file.name\n      - note.day\n      - note.type\n      - note.engagement_id\n`;
  const EVENT_36 = EVENT_26.replace('      - note.engagement_id\n', '      - note.author\n      - note.source\n');
  const PROJECT_28 = OLD_V0_PROJECT_BASE + '      - note.engagement_summary\n';
  const ENGAGEMENT_28 = `filters:\n  and:\n    - file.inFolder("跟进")\n    - 'deal_id == this.deal_id'\nviews:\n  - type: table\n    name: 跟进\n    order:\n      - file.name\n      - note.fund_id\n      - note.stage\n      - note.outcome\n      - note.started\n`;

  it.each([
    ['项目.base (#26)', PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE],
    ['项目.base (#28)', PROJECT_BASE_PATH, PROJECT_28],
    ['事件.base (#26/#28,最后一列是跟进)', EVENT_BASE_PATH, EVENT_26],
    ['事件.base (#36 起,作者与来源)', EVENT_BASE_PATH, EVENT_36],
    ['跟进.base (#28)', ENGAGEMENT_BASE_PATH, ENGAGEMENT_28],
  ])('%s is version 0 and unmodified', (_label, path, content) => {
    const [u] = findOutdatedBases(new Map([[path, content]]));
    expect(u).toMatchObject({ path, currentVersion: 0, modified: false });
  });

  it('still flags a hand-edited 事件.base as modified', () => {
    const edited = EVENT_26.replace('note.day', 'note.day\n      - note.week');
    const [u] = findOutdatedBases(new Map([[EVENT_BASE_PATH, edited]]));
    expect(u!.modified).toBe(true);
  });

  it('describes what actually changes for 事件.base: author and source columns, with the source clickable', () => {
    const [u] = findOutdatedBases(new Map([[EVENT_BASE_PATH, EVENT_26]]));
    expect(u!.whatsNew).toContain('作者');
    expect(u!.whatsNew).toContain('来源');
  });
});

describe('the version marker is only the first line (#33 M1)', () => {
  const body = 'filters: {}\n';
  it('accepts a marker on the first line, including CRLF and a BOM', () => {
    expect(parseBaseVersion('# deal-flow-base-version: 3\n' + body)).toBe(3);
    expect(parseBaseVersion('# deal-flow-base-version: 3\r\n' + body)).toBe(3);
    expect(parseBaseVersion('\uFEFF# deal-flow-base-version: 3\n' + body)).toBe(3);
  });
  it('ignores the same text anywhere else in the file, so user content cannot fake a version', () => {
    expect(parseBaseVersion(body + '# deal-flow-base-version: 99\n')).toBe(0);
    expect(parseBaseVersion('# 我的注释\n# deal-flow-base-version: 99\n' + body)).toBe(0);
    expect(parseBaseVersion('# deal-flow-base-version: abc\n# deal-flow-base-version: 99\n' + body)).toBe(0);
  });
  it('a file with a fake marker further down is still offered the update', () => {
    const sneaky = OLD_V0_PROJECT_BASE + '# deal-flow-base-version: 99\n';
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, sneaky]]));
    expect(u).toMatchObject({ currentVersion: 0, modified: true });
  });
});

describe('formatBaseDiff stays bounded for very long files (#33 L2)', () => {
  it('compares only the first lines and says how many were omitted', () => {
    const big = Array.from({ length: 1000 }, (_v, i) => `line ${i}`).join('\n');
    const out = formatBaseDiff(big, big + '\nextra');
    expect(out.split('\n').length).toBeLessThan(500);
    expect(out).toContain('已省略');
  });
  it('does not change the output for a normal short file', () => {
    expect(formatBaseDiff('a\nb', 'a\nb\nc')).toBe('  a\n  b\n+ c');
  });
});

describe('the version survives Obsidian rewriting the file (real-device B9)', () => {
  // 真机验收 B9:用 Bases 编辑器隐藏一列后,Obsidian 重写的文件——首行注释没了,note.xxx 被规范化成 xxx
  const REWRITTEN_BY_OBSIDIAN = `filters:\n  and:\n    - file.hasTag("deal")\nviews:\n  - type: table\n    name: 项目\n    order:\n      - file.name\n      - deal_id\n      - engagement_summary\n`;

  it('a file whose marker was stripped is still version 1 when the plugin recorded it', () => {
    const vault = new Map([[PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN]]);
    expect(findOutdatedBases(vault, {}, BASE_SPECS, { [PROJECT_BASE_PATH]: 1 })).toEqual([]);
  });

  it('without a record the same file is treated as version 0 and hand-modified, as before', () => {
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN]]));
    expect(u).toMatchObject({ currentVersion: 0, modified: true });
  });

  it('an untouched old template stays version 0 even if a newer version was recorded (e.g. restored from a backup)', () => {
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE]]), {}, BASE_SPECS, { [PROJECT_BASE_PATH]: 1 });
    expect(u).toMatchObject({ currentVersion: 0, modified: false });
  });

  it('a marker in the file wins over the record', () => {
    const spec = BASE_SPECS.find(s => s.path === PROJECT_BASE_PATH)!;
    expect(effectiveBaseVersion(spec, '# deal-flow-base-version: 1\n' + REWRITTEN_BY_OBSIDIAN, { [PROJECT_BASE_PATH]: 5 })).toBe(1);
  });

  it('a record only applies to its own file', () => {
    const [u] = findOutdatedBases(new Map([[ENGAGEMENT_BASE_PATH, REWRITTEN_BY_OBSIDIAN]]), {}, BASE_SPECS, { [PROJECT_BASE_PATH]: 1 });
    expect(u).toMatchObject({ path: ENGAGEMENT_BASE_PATH, currentVersion: 0 });
  });

  it('reconcile adopts marked files and leaves unmarked, non-pristine files (Bases-rewritten) alone', () => {
    const vault = new Map([
      [PROJECT_BASE_PATH, '# deal-flow-base-version: 1\n' + REWRITTEN_BY_OBSIDIAN],
      [ENGAGEMENT_BASE_PATH, REWRITTEN_BY_OBSIDIAN],                       // 没有标记、也不是原样旧模板:不动记录
      [EVENT_BASE_PATH, '# deal-flow-base-version: 1\n' + REWRITTEN_BY_OBSIDIAN],
    ]);
    expect(reconcileRecordedVersions(vault, { [EVENT_BASE_PATH]: 1, [ENGAGEMENT_BASE_PATH]: 1 })).toEqual({ set: { [PROJECT_BASE_PATH]: 1 }, clear: [] });
    expect(reconcileRecordedVersions(vault, { [PROJECT_BASE_PATH]: 1, [EVENT_BASE_PATH]: 1 })).toEqual({ set: {}, clear: [] });
  });

  it('reconcile lets the record go DOWN when the marker in the file says so (a restored older backup)', () => {
    const vault = new Map([[PROJECT_BASE_PATH, '# deal-flow-base-version: 1\n' + REWRITTEN_BY_OBSIDIAN]]);
    expect(reconcileRecordedVersions(vault, { [PROJECT_BASE_PATH]: 2 })).toEqual({ set: { [PROJECT_BASE_PATH]: 1 }, clear: [] });
  });

  it('reconcile clears a stale record when the file is a pristine old template (audit M2: restore from .bak, then edit in Bases)', () => {
    const vault = new Map([[PROJECT_BASE_PATH, OLD_V0_PROJECT_BASE]]);
    const changes = reconcileRecordedVersions(vault, { [PROJECT_BASE_PATH]: 1 });
    expect(changes).toEqual({ set: {}, clear: [PROJECT_BASE_PATH] });
    expect(applyRecordChanges({ [PROJECT_BASE_PATH]: 1, [EVENT_BASE_PATH]: 1 }, changes)).toEqual({ [EVENT_BASE_PATH]: 1 });
    // 记录清掉之后,用户在 Bases 界面改了这份旧文件,下次启动它仍是版本 0,会继续收到更新提示
    const afterEdit = new Map([[PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN]]);
    const [u] = findOutdatedBases(afterEdit, {}, BASE_SPECS, applyRecordChanges({ [PROJECT_BASE_PATH]: 1 }, changes));
    expect(u).toMatchObject({ currentVersion: 0, modified: true });
  });

  it('a Bases-rewritten v1 file is offered 1 → 2 as hand-modified when the template moves to v2', () => {
    const specV2: BaseSpec = { ...BASE_SPECS[0]!, version: 2, content: '# deal-flow-base-version: 2\n' + OLD_V0_PROJECT_BASE, whatsNew: '第 2 版' };
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, REWRITTEN_BY_OBSIDIAN]]), {}, [specV2], { [PROJECT_BASE_PATH]: 1 });
    expect(u).toMatchObject({ currentVersion: 1, latestVersion: 2, modified: true });
  });

  it('an unmodified old template with a UTF-8 BOM is still recognised as unmodified', () => {
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, '\uFEFF' + OLD_V0_PROJECT_BASE]]));
    expect(u).toMatchObject({ currentVersion: 0, modified: false });
  });

  it('reads the recorded versions defensively', () => {
    expect(readRecordedBaseVersions(null)).toEqual({});
    expect(readRecordedBaseVersions({ baseVersions: [1] })).toEqual({});
    expect(readRecordedBaseVersions({ baseVersions: { a: 1, b: 'x', c: -2, d: 1.5 } })).toEqual({ a: 1 });
  });
});
