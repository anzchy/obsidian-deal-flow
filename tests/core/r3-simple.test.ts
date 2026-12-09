import { describe, it, expect } from 'vitest';
import { buildSave, loadReport, ReportError, type BuiltSave, type Row } from '../../src/core/reports';
import { frontmatterKeyState, frontmatterProblems, isSimplePropertyArea, parseFrontmatter, setFrontmatterKey, setNoteBody, UnsafePropertyError } from '../../src/core/frontmatter';
import { addAlias, applyRenameToContent, createDeal, listDeals, renameDeal } from '../../src/core/deals';
import { findDealNoteProblems } from '../../src/core/deal-notes';

/**
 * 审计 r3:白名单 + 失败即安全。属性区不是「简单属性区」⇒ 写入拒绝且字节不变,事件不可删除、不可修改;
 * 简单 ⇒ 写入只改目标行。全部为虚构数据。
 */
const deal = (id: string, name: string) => [`项目/${name}.md`, `---\ndeal_id: ${id}\nname: ${name}\naliases: []\ntags: [deal]\n---\n`] as const;
const eng = (id: string, dealId: string) => [`跟进/${id}.md`, `---\nengagement_id: ${id}\ndeal_id: ${dealId}\nfund_id: 主基金\nstage: 初聊\noutcome:\nstarted: 2026-01-01\n---\n`] as const;
const W = '2026-11-30';
const rng = (...v: string[]) => { let i = 0; return () => v[i++] ?? `f${String(i++).padStart(7, '0')}`; };
const row = (o: Partial<Row> = {}): Row => ({ dealId: 'd-1', type: '进展', text: '与管理层电话沟通', day: '2026-12-03', ...o });
function apply(v: Map<string, string>, r: BuiltSave): void {
  for (const w of r.writes) v.set(w.path, w.content);
  for (const x of r.replaces) v.set(x.path, x.after);
  for (const x of r.removes) v.delete(x.path);
}
/** 甲·进展 ev-00000001(第 4 行 engagement_id: eng-1)、乙·待办 ev-00000002 */
function saved() {
  const v = new Map<string, string>([deal('d-1', '示例项目甲'), deal('d-2', '示例项目乙'), eng('eng-1', 'd-1'), eng('eng-2', 'd-1')]);
  apply(v, buildSave(v, { author: '作者甲', week: W, rows: [row({ text: '第一条', engagementId: 'eng-1' }), row({ dealId: 'd-2', type: '待办', text: '第二条', day: '2026-12-04' })] }, rng('00000001', '00000002')));
  return v;
}
const EV1 = '事件/ev-00000001.md';
const withExtra = (t: string, extra: string) => t.replace(/\n---\n/, `\n${extra}\n---\n`);

// [说明, 追加到属性区末尾的行, 是否简单, 不简单时的原因(每条规则单独钉住)]
const FORMS: Array<[string, string, boolean, string?]> = [
  ['plain user property', '备注: 用户自己的', true],
  ['number', 'rating: 5', true],
  ['one-line list', '我的列表: [a, b]', true],
  ['one-line map', '我的映射: {a: 1}', true],
  ['double-quoted text with colon and #', '引号: "a: b # c"', true],
  ["single-quoted with '' escape and #", "单引号: 'O''Reilly #1'", true],
  ["a ' inside plain text", "名字: 示例 '甲", true],
  ["a ' inside a list item, quoted item with comma", '别名们: [曾用 \'甲, "乙, 丙"]', true],
  ['standalone comment', '# 独立注释', true],
  ['indented standalone comment', '  # 缩进的独立注释', true],
  ['block list', '清单:\n  - 一\n  - 二', true],
  ['zero-indent block list', '清单:\n- 一\n- 二', true],
  ['block list then a comment', '清单:\n  - 一\n# 列表后的注释', true],
  ['name starting with -', '-备注: 合法属性', true],
  ['name with a colon inside', '回访:二期: 值', true],
  ['name with a space and a colon', 'week notes:v2: 示例', true],
  ['blank line between properties', '\n其他: 1', true],
  ['empty value', '空值:', true],
  ['one-line list then an indented comment', '标签: [a]\n  # 说明', true],
  ['quoted wiki link', '链接: "[[项目/示例项目甲]]"', true],
  ['bare CR hides outcome', 'my_note: 保留\routcome: 放弃', false, '回车符'],
  ['quoted key', '"outcome": 放弃', false, '属性名带引号'],
  ['escaped key', '"\\x6futcome": 放弃', false, '属性名带引号'],
  ['explicit key', '? outcome\n: 放弃', false, '读不懂'],
  ['merge key', '基础: &x {outcome: 放弃}\n<<: *x', false, '锚点'],
  ['merge key with an inline map', '<<: {outcome: 放弃}', false, '合并键'],
  ['comment after an empty key', '备注: # 只是注释', false, '后面带了注释'],
  ['anchor on a list', '别名们: &x [旧名]', false, '锚点'],
  ['alias value', 'my_note: *x', false, '锚点'],
  ['anchor on outcome', 'outcome: &a 放弃', false, '锚点'],
  ['tag', 'outcome: !!str 放弃', false, '锚点'],
  ['block scalar', '说明: |\n  第一行', false, '块文字'],
  ['folded block scalar', '说明: >\n  第一行', false, '块文字'],
  ['indented comment inside a block scalar', '说明: |2\n  正文\n # 像注释', false, '块文字'],
  ['multi-line flow list, closer at column 0', '清单: [a,\n]', false, '没有在这一行闭合'],
  ['comment between list items', '清单:\n  - a\n  # c\n  - b', false, '夹着空行或注释'],
  ['comment after the key of a block list', '清单: # 旧称\n  - a', false, '后面带了注释'],
  ['trailing comment on a value', 'rating: 5 # 注释', false, '值后面带了注释'],
  ['Tab indentation', '清单:\n\t- a', false, 'Tab'],
  ['U+2028 hides outcome', '备注: 甲 outcome: 放弃', false, '特殊的换行'],
  ['U+0085', '备注: 甲\u0085乙', false, '特殊的换行'],
  ['nested mapping', '联系人:\n  ceo: 某人', false, '缩进的内容'],
  ['continuation line', '备注: 上周\n  和创始人', false, '缩进的内容'],
  ['duplicate key', '备注: 1\n备注: 2', false, '重复了'],
  ['unclosed quote', '备注: "旧名', false, '双引号没有配对'],
  ['unclosed list', '清单: [a', false, '没有在这一行闭合'],
  ['space before the colon', '备注 : 值', false, '冒号前有空格'],
  ['orphan list item', '备注: 甲\n- 乙', false, '列表项前面没有属性名'],
  ['blank line between list items', '清单:\n  - a\n\n  - b', false, '夹着空行或注释'],
  ['text after a closed quote', '备注: "a" b', false, '双引号没有配对'],
  ['explicit key written on one line', '? outcome: 放弃', false, '读不懂'],
  ['key starting with a flow indicator', ']奇怪: 1', false, '属性名以特殊符号开头'],
  ['Tab inside a value', '备注: 甲\t乙', false, 'Tab'],
];

describe('the simple property area: one judgment for writes and for deletion protection (r3)', () => {
  it('has at least 30 forms, both kinds', () => {
    expect(FORMS.length).toBeGreaterThanOrEqual(30);
    expect(FORMS.filter(f => f[2]).length).toBeGreaterThanOrEqual(10);
    expect(FORMS.filter(f => !f[2]).length).toBeGreaterThanOrEqual(20);
  });
  for (const [label, extra, simple, reason] of FORMS) {
    it(`${simple ? 'simple' : 'not simple'}: ${label}`, () => {
      const v = saved();
      const before = withExtra(v.get(EV1)!, extra);
      v.set(EV1, before);
      const verdict = isSimplePropertyArea(before);
      expect(verdict.ok).toBe(simple);
      if (!verdict.ok) { expect(verdict.why).toContain(reason!); expect(verdict.line).toBeGreaterThanOrEqual(10); } // 追加的行从第 10 行起
      if (simple) {
        // 写入只改目标行(第 4 行 engagement_id)
        const after = setFrontmatterKey(before, 'engagement_id', 'eng-2');
        const b = before.split('\n');
        expect(after).toBe([...b.slice(0, 3), 'engagement_id: eng-2', ...b.slice(4)].join('\n'));
        expect(frontmatterKeyState(before, 'engagement_id')).toBe('ok');
        // 周报里重选跟进:只改这一行;删除:确认后可以删
        const l = loadReport(v, '作者甲', W)!;
        expect(l.rows[0]!.locked).toBeUndefined();
        const r = buildSave(v, { author: '作者甲', week: W, rows: l.rows.map((x, i) => (i === 0 ? { ...x, engagementId: 'eng-2' } : x)), base: l.snapshot }, rng('0000000a'));
        expect(r.replaces.find(x => x.path === EV1)!.after).toBe(after);
        const del = buildSave(v, { author: '作者甲', week: W, rows: l.rows.slice(1), base: l.snapshot, confirmedRemovals: ['ev-00000001'] }, rng('0000000a'));
        expect(del.removes.map(x => x.path)).toEqual([EV1]);
      } else {
        // 写入拒绝(抛错,不产生新内容);笔记逐字节不变
        expect(() => setFrontmatterKey(before, 'engagement_id', 'eng-2')).toThrowError(UnsafePropertyError);
        expect(frontmatterKeyState(before, 'engagement_id')).toBe('unsafe');
        // 事件不可删除、不可修改(按受保护处理);载入就被拒绝也算(插件里同样删不掉)
        let l: ReturnType<typeof loadReport>;
        try { l = loadReport(v, '作者甲', W); } catch (e) { expect(e).toBeInstanceOf(ReportError); expect(v.get(EV1)).toBe(before); return; }
        expect(l!.rows[0]!.locked).toMatch(/插件读不全.*按受保护处理/);
        expect(() => buildSave(v, { author: '作者甲', week: W, rows: l!.rows.slice(1), base: l!.snapshot, confirmedRemovals: ['ev-00000001'] }, rng('0000000a'))).toThrowError(/不可删除/);
        expect(() => buildSave(v, { author: '作者甲', week: W, rows: l!.rows.map((x, i) => (i === 0 ? { ...x, engagementId: 'eng-2' } : x)), base: l!.snapshot }, rng('0000000a'))).toThrowError(/不可修改/);
        expect(v.get(EV1)).toBe(before);
      }
    });
  }
  it('the same forms on a deal note: add-alias and rename write only when simple', () => {
    for (const [label, extra, simple] of FORMS) {
      const note = withExtra(deal('d-1', '示例项目甲')[1], extra);
      const v = new Map([['项目/示例项目甲.md', note]]);
      const plan = renameDeal(v, 'd-1', '示例项目丙');
      if (simple) {
        const out = applyRenameToContent(note, plan);
        expect(parseFrontmatter(out).data, label).toMatchObject({ name: '示例项目丙', aliases: ['示例项目甲'] });
        expect(setFrontmatterKey(note, 'aliases', ['乙']).split('\n')[3], label).toBe('aliases: ["乙"]');
      } else {
        expect(() => applyRenameToContent(note, plan), label).toThrowError(UnsafePropertyError);
        expect(() => setFrontmatterKey(note, 'aliases', ['乙']), label).toThrowError(UnsafePropertyError);
      }
    }
  });
});

describe('notes with only CR line endings, or a broken opening (r3 H1)', () => {
  it('a CR-only note: the writer refuses instead of prepending a second property area; body replacement refuses too', () => {
    const t = '---\rengagement_id: eng-1\routcome: 放弃\r---\r正文\r';
    expect(isSimplePropertyArea(t)).toEqual({ ok: false, line: 1, why: expect.stringContaining('回车符') });
    expect(() => setFrontmatterKey(t, 'engagement_id', 'eng-2')).toThrowError(UnsafePropertyError);
    expect(() => setNoteBody(t, '新正文\n')).toThrowError(/回车符/);
  });
  it('a note whose opening --- is missing: no second block is prepended', () => {
    expect(() => setFrontmatterKey('deal_id: d-1\nname: 甲\n---\n正文\n', 'aliases', ['乙'])).toThrowError(UnsafePropertyError);
    expect(setFrontmatterKey('# 只有正文\n', 'k', 'v')).toBe('---\nk: v\n---\n# 只有正文\n');
  });
});

describe('notes the plugin writes itself are always simple (r3 M1)', () => {
  const NAMES = ["示例 '甲", '"引号"公司', '甲: 乙', '#井号', '全角:冒号', 'a #b', '[方括号]', '{花括号}', '- 横线', '? 问号', '& 与', '*星', '!叹号', '|竖线', '>大于', '%百分', '@at', '`反引号`',
    'true', 'null', '123', '1.2e3', '2026-12-08', "O'Reilly", "曾用 '甲", 'a,b', '反\\斜杠', '含 分隔', '含\u0085下一行', '制\t表', '尾巴:', '<<'];
  it(`createDeal, add alias and rename with ${NAMES.length} awkward names: every note stays simple and reads back`, () => {
    let checked = 0;
    for (const [i, name] of NAMES.entries()) {
      let made;
      try { made = createDeal(new Map(), { name: `项目${i} ${name}`, aliases: [name, `别名 ${name}`], sector: name }, rng(`${String(i).padStart(8, '0')}`)); } catch { continue; }
      const v = new Map(made.writes.map(w => [w.path, w.content] as [string, string]));
      const p = made.writes[0]!.path;
      expect(isSimplePropertyArea(v.get(p)!), name).toEqual({ ok: true });
      expect(listDeals(v)[0], name).toMatchObject({ name: `项目${i} ${name}`, aliases: [name, `别名 ${name}`], sector: name });
      const a = addAlias(v, made.deal.id, `又一个 ${name}`);
      v.set(p, setFrontmatterKey(v.get(p)!, 'aliases', a.aliases));
      expect(isSimplePropertyArea(v.get(p)!), name).toEqual({ ok: true });
      const plan = renameDeal(v, made.deal.id, `新名 ${name}`);
      v.set(p, applyRenameToContent(v.get(p)!, plan));
      expect(isSimplePropertyArea(v.get(p)!), name).toEqual({ ok: true });
      expect(listDeals(v)[0]!.name, name).toBe(plan.newName); // 改名会把空白规范成一个空格
      expect(listDeals(v)[0]!.aliases, name).toEqual(plan.aliases); // 读回的就是写进去的(加别名、改名会规范空白)
      expect(plan.aliases.length, name).toBe(4);
      expect(findDealNoteProblems(v), name).toEqual([]);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(25);
  });
});

describe('r3 M2: value kinds come from the lexer', () => {
  it('a quoted "{原称}" alias is text (no hint); an unquoted {old: eng-1} engagement_id is refused on load', () => {
    for (const form of ['aliases: "{原称}"', 'aliases: ["{原称}"]']) {
      const v = new Map([['项目/示例项目甲.md', `---\ndeal_id: d-1\nname: 示例项目甲\n${form}\ntags: [deal]\n---\n`]]);
      expect(findDealNoteProblems(v), form).toEqual([]);
      expect(listDeals(v)[0]!.aliases, form).toEqual(['{原称}']);
    }
    const w = new Map([['项目/示例项目甲.md', '---\ndeal_id: d-1\nname: 示例项目甲\naliases: {原称: 1}\ntags: [deal]\n---\n']]);
    expect(findDealNoteProblems(w)).toContainEqual(expect.objectContaining({ line: 4, message: expect.stringContaining('属性 aliases 应是别名列表') }));
    const r = saved();
    r.set(EV1, r.get(EV1)!.replace('engagement_id: eng-1', 'engagement_id: {old: eng-1}'));
    expect(() => loadReport(r, '作者甲', W)).toThrowError(/第 4 行:跟进\(engagement_id\)「\{old: eng-1\}」不是一段文字/);
  });
});

describe('r3 M3: #deal inside a code fence is not a tag', () => {
  it('``` and ~~~ fences are ignored; a real #deal in the text still counts', () => {
    for (const fence of ['```', '~~~']) {
      const v = new Map([['项目/说明.md', `# 说明\n\n${fence}\n标签写法: #deal\n#deal\n${fence}\n`]]);
      expect(findDealNoteProblems(v), fence).toEqual([]);
    }
    const real = new Map([['项目/示例项目甲.md', '---\nname: 示例项目甲\n---\n这是 #deal 项目\n']]);
    expect(findDealNoteProblems(real)).toContainEqual(expect.objectContaining({ message: expect.stringContaining('缺少属性 deal_id') }));
  });
});

describe('r3 M4: a file in a subfolder that clearly belongs to another report is not named', () => {
  it('only candidates whose source points here (or cannot be read) are located', () => {
    const v = saved();
    const mine = v.get(EV1)!;
    v.delete(EV1);
    v.set('事件/归档/ev-00000001.md', mine.replace('event_id: ev-00000001', 'event_id:').replace('day: 2026-12-03', 'day:2026-12-03').replace(/source: .*/, 'source: "[[周报/2026-W48-作者甲]]"'));
    let m = '';
    try { loadReport(v, '作者甲', W); } catch (e) { m = (e as Error).message; }
    expect(m).toMatch(/读不出来:它的事件笔记没找到或有多处/);
    expect(m).not.toContain('归档');
  });
});

describe('r3 L1: format check and write safety agree', () => {
  it('a one-line unclosed quote is reported and the write is refused', () => {
    const t = '---\ndeal_id: d-1\nname: 甲\naliases: "旧名\ntags: [deal]\n---\n';
    expect(frontmatterProblems(t, ['aliases'])).toEqual([{ line: 4, message: expect.stringContaining('引号没有配对') }]);
    expect(frontmatterKeyState(t, 'aliases')).toBe('unsafe');
    expect(() => setFrontmatterKey(t, 'aliases', ['乙'])).toThrowError(/第 4 行:双引号没有配对/);
  });
});

describe('a stage change whose engagement note is not simple: the save is refused before anything is written (r3)', () => {
  it('buildSave throws with the line; the vault is unchanged', () => {
    const v = saved();
    const engBefore = v.get('跟进/eng-1.md')!.replace('started: 2026-01-01', 'started: 2026-01-01\nowner:\n  n: 1');
    v.set('跟进/eng-1.md', engBefore);
    const snapshot = new Map(v);
    const l = loadReport(v, '作者甲', W)!;
    expect(() => buildSave(v, { author: '作者甲', week: W, rows: [...l.rows, row({ type: '决策', text: '推进', engagementId: 'eng-1', stage: { toStage: '深入' } })], base: l.snapshot }, rng('0000000a')))
      .toThrowError(/^「跟进\/eng-1\.md」这篇笔记的属性区写法插件不能安全修改\(第 9 行:有缩进的内容.*请在 Obsidian 里直接改/);
    expect(v).toEqual(snapshot);
  });
});
