import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BASE_SPECS,
  BOARD_BASE_PATH,
  STALE_BASE_PATH,
  REPORTS_BASE_PATH,
  ENDED_BASE_PATH,
  managedBaseWarning,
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
    expect(writes.map(w => w.path).sort()).toEqual([EVENT_BASE_PATH, ENGAGEMENT_BASE_PATH, PROJECT_BASE_PATH, BOARD_BASE_PATH, STALE_BASE_PATH, REPORTS_BASE_PATH, ENDED_BASE_PATH].sort());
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
      latestVersion: 2,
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
    expect(findOutdatedBases(vault, { [PROJECT_BASE_PATH]: 2 })).toEqual([]);
    // 只保留过第 1 版的,第 2 版出来后仍会提示
    const next = findOutdatedBases(vault, { [PROJECT_BASE_PATH]: 1 });
    expect(next).toHaveLength(1);
    expect(next[0]!.latestVersion).toBe(2);

    const specV3: BaseSpec = {
      ...BASE_SPECS[0]!,
      version: 3,
      content: '# deal-flow-base-version: 3\n' + OLD_V0_PROJECT_BASE,
      whatsNew: '新增第 3 版列',
    };
    const later = findOutdatedBases(vault, { [PROJECT_BASE_PATH]: 2 }, [specV3]);
    expect(later).toHaveLength(1);
    expect(later[0]!.latestVersion).toBe(3);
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
    expect(diff).toContain('+ # deal-flow-base-version: 2');
    expect(diff).toContain('+       - formula.parallel_status');
    expect(diff).toContain('+       - note.last_activity');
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
    // 末尾那行只是注释,不是版本标记:仍按版本 0 提示更新。按语义比较(真机 r3)注释不算改动,所以不再报「你改过它」
    expect(u).toMatchObject({ currentVersion: 0, modified: false });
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
    const spec = BASE_SPECS.find(s => s.path === PROJECT_BASE_PATH)!;
    expect(effectiveBaseVersion(spec, REWRITTEN_BY_OBSIDIAN, { [PROJECT_BASE_PATH]: 1 })).toBe(1);
    // 记录的就是最新版:不提示
    expect(findOutdatedBases(vault, {}, BASE_SPECS, { [PROJECT_BASE_PATH]: spec.version })).toEqual([]);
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

describe('跟进看板与超期未动的视图模板(VIEW-03、VIEW-04,#12)', () => {
  const content = (path: string) => BASE_SPECS.find(s => s.path === path)!.content;

  it('the board is a kanban grouped by a formula, never directly by a property (S0 C3a/C3b: property grouping lets a drag rewrite stage)', () => {
    const board = content(BOARD_BASE_PATH);
    expect(board).toContain('type: kanban');
    expect(board).toMatch(/groupBy:\n\s+property: formula\.stage_column/);
    // 任何视图的 groupBy 都只按公式分组:所有 groupBy 下的 property 都以 formula. 开头
    for (const spec of BASE_SPECS) {
      const lines = spec.content.split('\n');
      lines.forEach((l, i) => { if (/^\s*groupBy:\s*$/.test(l)) expect(lines[i + 1]).toMatch(/^\s+property: formula\./); });
    }
  });

  it('the board shows only engagements without an outcome, with columns in stage order', () => {
    const board = content(BOARD_BASE_PATH);
    expect(board).toContain('file.inFolder("跟进")');
    expect(board).toContain("'note.outcome.isEmpty()'");
    const cols = [...board.matchAll(/"(\d) (线索|初聊|深入|立项|尽调|投决)"/g)].map(m => `${m[1]} ${m[2]}`);
    expect(cols).toEqual(['1 线索', '2 初聊', '3 深入', '4 立项', '5 尽调', '6 投决']);
  });

  it('the stale view compares the plugin-derived stale_from with today, and has no 30-day arithmetic of its own', () => {
    const stale = content(STALE_BASE_PATH);
    expect(stale).toContain("'note.outcome.isEmpty()'");
    expect(stale).toContain("'date(note.stale_from) <= today()'");
    expect(stale).not.toMatch(/30|31/); // 30 天的口径只在核心(src/core/activity.ts)里
  });

  it('new views are created for existing vaults without touching the files the user already has', () => {
    const vault = new Map(BASE_SPECS.filter(s => ![BOARD_BASE_PATH, STALE_BASE_PATH, REPORTS_BASE_PATH, ENDED_BASE_PATH].includes(s.path)).map(s => [s.path, '用户的内容']));
    expect(ensureBaseFiles(vault).map(w => w.path).sort()).toEqual([BOARD_BASE_PATH, STALE_BASE_PATH, REPORTS_BASE_PATH, ENDED_BASE_PATH].sort());
  });

  it('a v1 项目.base and 跟进.base are offered the v2 update unmodified (VIEW-12), not silently replaced', () => {
    for (const path of [PROJECT_BASE_PATH, ENGAGEMENT_BASE_PATH]) {
      const spec = BASE_SPECS.find(s => s.path === path)!;
      const v1 = spec.historical[1]![0]!;
      const [u] = findOutdatedBases(new Map([[path, v1]]));
      expect(u).toMatchObject({ path, currentVersion: 1, latestVersion: 2, modified: false });
      expect(ensureBaseFiles(new Map([[path, v1]])).some(w => w.path === path)).toBe(false);
    }
  });

  it('the project table shows parallel status (未接触 when none), 最近一次 and which engagement is stale', () => {
    const proj = content(PROJECT_BASE_PATH);
    expect(proj).toContain('"未接触"');
    expect(proj).toContain('- note.last_activity');
    expect(proj).toContain('note.stale_next');
  });
});

describe('template hardening (audit M6) and the managed-view check (audit M2)', () => {
  const spec = (path: string) => BASE_SPECS.find(s => s.path === path)!;

  it('board and stale views only take notes that are engagements (engagement_id present)', () => {
    for (const path of [BOARD_BASE_PATH, STALE_BASE_PATH]) expect(spec(path).content).toContain("'!note.engagement_id.isEmpty()'");
  });

  it('跟进.base v2 also only takes engagements, and no formula relies on && short-circuiting (audit r2 M4)', () => {
    expect(spec(ENGAGEMENT_BASE_PATH).content).toContain("'!note.engagement_id.isEmpty()'");
    expect(spec(ENGAGEMENT_BASE_PATH).content).toContain('stale: \'if(!note.outcome.isEmpty(), "", if(note.stale_from.isEmpty(), "", if(date(note.stale_from) <= today(), "超期", "")))\'');
    // date(空值) 不能被求值:所有模板的公式里都不用 && / ||,一律嵌套 if
    for (const s of BASE_SPECS) {
      const formulas = s.content.split('\n').filter(l => /^\s+\w+: '/.test(l) && /formulas:/.test(s.content));
      for (const f of formulas) expect(f, `${s.path}: ${f}`).not.toMatch(/&&|\|\|/);
    }
  });

  it('the project 超期 column falls back to plain 「超期」 when stale_next is empty', () => {
    expect(spec(PROJECT_BASE_PATH).content).toContain('if(note.stale_next.isEmpty(), "超期", "超期:" + note.stale_next)');
  });

  it('the managed templates themselves raise no warning', () => {
    for (const path of [BOARD_BASE_PATH, STALE_BASE_PATH]) expect(managedBaseWarning(spec(path), spec(path).content)).toBeNull();
  });

  it('a board the user grouped by the stage property is flagged: dragging would rewrite stage', () => {
    const userBoard = 'filters:\n  and:\n    - file.inFolder("跟进")\nviews:\n  - type: kanban\n    name: 我的看板\n    groupBy:\n      property: note.stage\n      direction: ASC\n';
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), userBoard)).toMatch(/note\.stage.*拖动卡片会直接改写/);
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), userBoard.replace('note.stage', 'stage'))).toMatch(/拖动卡片会直接改写/);
  });

  it('a hand-edited stale view is flagged as not managed', () => {
    expect(managedBaseWarning(spec(STALE_BASE_PATH), spec(STALE_BASE_PATH).content + '      - note.extra\n')).toMatch(/不是插件的受管版本/);
  });
});

describe('Obsidian Bases rewrites .base files after they are opened: compare by meaning, not bytes (real-device r3)', () => {
  // 真机样本(Obsidian 1.15.1,验收 vault-run-B1e-3,2026-12-08):打开视图后被 Bases 重写——首行版本注释没了、引号改了或去掉、order 里的 note.xxx 变成 xxx
  const fixture = (name: string): string => readFileSync(new URL(`../fixtures/bases-rewritten-by-obsidian/${name}`, import.meta.url), 'utf8');
  const spec = (path: string) => BASE_SPECS.find(s => s.path === path)!;
  const BOARD = fixture('board.base');
  const STALE = fixture('stale.base');
  const PROJECT = fixture('project.base');
  // 同一份重写结果,顶层键与 properties 里的键换个顺序、缩进与空行不同
  const reordered = (text: string): string => {
    const top = text.split(/\n(?=\S)/);
    return ['', ...top.reverse()].join('\n\n').trimStart().replace(/\n {4}displayName/g, '\n    displayName');
  };

  it('the fixtures really are rewritten (no marker line, different bytes)', () => {
    for (const [text, path] of [[BOARD, BOARD_BASE_PATH], [STALE, STALE_BASE_PATH], [PROJECT, PROJECT_BASE_PATH]] as const) {
      expect(parseBaseVersion(text)).toBe(0);
      expect(text.trim()).not.toBe(spec(path).content.trim());
    }
  });

  it('a managed board / stale view rewritten by Obsidian is still the managed version: no warning, with or without a record', () => {
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), BOARD)).toBeNull();
    expect(managedBaseWarning(spec(STALE_BASE_PATH), STALE)).toBeNull();
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), BOARD, { [BOARD_BASE_PATH]: 1 })).toBeNull();
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), reordered(BOARD))).toBeNull();
    expect(managedBaseWarning(spec(STALE_BASE_PATH), reordered(STALE))).toBeNull();
  });

  it('a real change in meaning still warns: filter, formula, sort, column', () => {
    const cases: Array<[string, string]> = [
      [BOARD_BASE_PATH, BOARD.replace('    - "!note.engagement_id.isEmpty()"\n', '')],
      [BOARD_BASE_PATH, BOARD.replace('"? 阶段无法识别"', '"? 其他"')],
      [STALE_BASE_PATH, STALE.replace('direction: ASC', 'direction: DESC')],
      [STALE_BASE_PATH, STALE.replace('      - stage\n', '')],
      [STALE_BASE_PATH, STALE.replace('date(note.stale_from) <= today()', 'date(note.stale_from) < today()')],
    ];
    for (const [path, text] of cases) expect(managedBaseWarning(spec(path), text), text).toMatch(/不是插件的受管版本/);
  });

  it('grouping by a property is still flagged, quoted or not; grouping by a quoted formula is not', () => {
    const byStage = BOARD.replace('property: formula.stage_column', 'property: note.stage');
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), byStage)).toMatch(/按属性「note\.stage」直接分组/);
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), BOARD.replace('property: formula.stage_column', 'property: "stage"'))).toMatch(/按属性「stage」直接分组/);
    expect(managedBaseWarning(spec(BOARD_BASE_PATH), BOARD.replace('property: formula.stage_column', 'property: "formula.stage_column"'))).toBeNull();
  });

  it('version detection: a rewritten current template is the current version — no update prompt and no 「你改过它」, even without a record', () => {
    const vault = new Map([[PROJECT_BASE_PATH, PROJECT], [BOARD_BASE_PATH, BOARD], [STALE_BASE_PATH, STALE]]);
    expect(effectiveBaseVersion(spec(PROJECT_BASE_PATH), PROJECT)).toBe(2);
    expect(findOutdatedBases(vault)).toEqual([]);
    expect(isBaseModified(spec(PROJECT_BASE_PATH), PROJECT, 2)).toBe(false);
  });

  it('version detection: a rewritten older version is that version, and the update offer does not say 「你改过它」', () => {
    const v1Rewritten = spec(ENGAGEMENT_BASE_PATH).historical[1]![0]!.replace(/^#.*\n/, '').replace(/'deal_id == this\.deal_id'/, '"deal_id == this.deal_id"').replace(/- note\./g, '- ');
    const [u] = findOutdatedBases(new Map([[ENGAGEMENT_BASE_PATH, v1Rewritten]]));
    expect(u).toMatchObject({ path: ENGAGEMENT_BASE_PATH, currentVersion: 1, latestVersion: 2, modified: false });
  });

  it('a user edit on top of the rewrite is still reported as modified', () => {
    const edited = PROJECT.replace('"未接触"', '"没人跟"');
    const [u] = findOutdatedBases(new Map([[PROJECT_BASE_PATH, edited]]), {}, BASE_SPECS, { [PROJECT_BASE_PATH]: 1 });
    expect(u).toMatchObject({ currentVersion: 1, modified: true });
  });
});

describe('r4 G3: hostile .base content does not crash the open check or the version scan', () => {
  const deep = Array.from({ length: 6500 }, (_v, i) => `${' '.repeat(i)}k${i}:`).join('\n') + '\n';
  it('managedBaseWarning falls back to the byte comparison and warns', () => {
    const board = BASE_SPECS.find(s => s.path === BOARD_BASE_PATH)!;
    expect(() => managedBaseWarning(board, deep)).not.toThrow();
    expect(managedBaseWarning(board, deep)).toMatch(/不是插件的受管版本/);
  });
  it('version detection treats it as a modified version 0 file', () => {
    expect(() => findOutdatedBases(new Map([[PROJECT_BASE_PATH, deep]]))).not.toThrow();
    expect(findOutdatedBases(new Map([[PROJECT_BASE_PATH, deep]]))[0]).toMatchObject({ currentVersion: 0, modified: true });
  });
});
