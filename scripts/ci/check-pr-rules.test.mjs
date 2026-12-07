// scripts/ci/check-pr-rules.mjs 的测试:在临时目录里 git init 夹具仓库,造 base 与 PR 分支提交。
// 运行:node --test scripts/ci/   (npm run test:scripts)
// 不依赖本机 git 配置:全局与系统配置都关掉,测试里设置 user.name/user.email、commit.gpgsign=false。数据全部虚构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPrRules, parseLedger, promotionsBetween, shippedCount } from './check-pr-rules.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'check-pr-rules.mjs');
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.GITHUB_ACTIONS;

const LEDGER = (s1 = 'Partial', s2 = 'Absent') => `# 功能账簿(示例)

| 状态 | 含义 |
|---|---|
| \`Shipped\` | 真机验过 |
| \`Partial\` | 有限制 |

### 示例区

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| DEMO-01 | 新建示例项目 | ${s1} | 集成 | \`src/a.ts\` | 新建「星河示例」后台账出现一行 |
| DEMO-02 | 示例看板 | ${s2} | 无 | — | 看板按阶段分列 |

### 另一区(列顺序不同)

| 能力 | ID | 验证 | 状态 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| 示例周报 | DEMO-03 | 单元 | Stub | \`src/b.ts\` | 打开周报看到表格 |
`;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function write(cwd, rel, text) {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true });
  writeFileSync(join(cwd, rel), text);
}
function commit(cwd, message) {
  git(cwd, 'add', '-A');
  const f = join(cwd, '.git', 'TEST_MSG');
  writeFileSync(f, message);
  git(cwd, 'commit', '-q', '--allow-empty', '--cleanup=verbatim', '-F', f);
}
const tmps = [];
function makeRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-rules-test-'));
  tmps.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Fixture Bot');
  git(cwd, 'config', 'user.email', 'fixture@example.invalid');
  git(cwd, 'config', 'commit.gpgsign', 'false');
  write(cwd, 'docs/feature-ledger.md', LEDGER());
  write(cwd, 'docs/validation/README.md', '# 验证记录\n');
  write(cwd, 'docs/validation/OLD-2026-01-01.md', '# 旧记录\n');
  write(cwd, 'src/a.ts', 'export const a = 1;\n');
  write(cwd, 'README.md', '# 示例\n');
  commit(cwd, 'chore: base\n');
  git(cwd, 'checkout', '-q', '-b', 'pr');
  return cwd;
}
process.on('exit', () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

const run = (cwd, labels = []) => checkPrRules({ cwd, base: 'main', head: 'HEAD', labels });
const rules = (r) => r.violations.map((v) => v.rule).sort();
const VAL = '\n\nValidated-by: device-tester run=fixture-001\n';

function cli(cwd, args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

// ---------- 分类 ----------

test('code PR: changes outside docs/validation, no trailer → passes', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  const r = run(cwd);
  assert.equal(r.category, 'code');
  assert.deepEqual(r.violations, []);
});

test('code PR may edit ledger rows below Shipped', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Partial', 'Partial'));
  commit(cwd, 'feat: 示例看板\n');
  const r = run(cwd);
  assert.equal(r.category, 'code');
  assert.deepEqual(r.violations, []);
});

test('validation-record PR: only docs/validation + ledger, with trailer → passes', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n引用 squash 提交 abc1234\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: DEMO-01 真机记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(r.violations, []);
});

test('mixed PR (validation + src) is rejected and names the code paths', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  write(cwd, 'tests/a.test.ts', '// t\n');
  commit(cwd, `feat: 一起交${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'mixed');
  assert.ok(rules(r).includes('mixed'));
  const v = r.violations.find((x) => x.rule === 'mixed');
  assert.match(v.message, /src\/a\.ts/);
  assert.match(v.message, /tests\/a\.test\.ts/);
  assert.match(v.message, /squash/);
});

test('mixed PR with a non-code file (README) is still rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'README.md', '# 改了\n');
  commit(cwd, `docs: 记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'mixed');
  assert.ok(rules(r).includes('mixed'));
});

test('empty PR → ledger-only, passes', () => {
  const cwd = makeRepo();
  const r = run(cwd);
  assert.equal(r.category, 'ledger-only');
  assert.deepEqual(r.violations, []);
});

test('ledger-only PR without promotion → passes', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/feature-ledger.md', LEDGER('Stub'));
  commit(cwd, 'docs: 降级 DEMO-01\n');
  const r = run(cwd);
  assert.equal(r.category, 'ledger-only');
  assert.deepEqual(r.violations, []);
});

test('renaming a file out of docs/validation counts as touching docs/validation', () => {
  const cwd = makeRepo();
  mkdirSync(join(cwd, 'src/old'), { recursive: true });
  renameSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'), join(cwd, 'src/old/OLD.md'));
  commit(cwd, 'chore: 挪走\n');
  const r = run(cwd);
  assert.equal(r.category, 'mixed');
});

test('renaming inside docs/validation is a validation-record PR', () => {
  const cwd = makeRepo();
  renameSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'), join(cwd, 'docs/validation/OLD-2026-01-01-renamed.md'));
  commit(cwd, `docs: 改名${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(r.violations, []);
});

test('deleting a src file is a code PR; deleting a validation record makes it mixed', () => {
  const cwd = makeRepo();
  rmSync(join(cwd, 'src/a.ts'));
  commit(cwd, 'chore: 删\n');
  assert.equal(run(cwd).category, 'code');
  rmSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'));
  commit(cwd, 'chore: 再删\n');
  assert.equal(run(cwd).category, 'mixed');
});

test('paths with non-ASCII names are classified correctly', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/示例-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(r.violations, []);
});

// ---------- 验证记录 PR ----------

test('validation-record PR: a commit without Validated-by is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 第一条${VAL}`);
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n补充\n');
  commit(cwd, 'docs: 第二条忘了 trailer\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['validated-by-missing']);
  assert.equal(r.violations[0].commit.length, 40);
});

test('validation-record PR: an empty Validated-by value is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, 'docs: 记录\n\nValidated-by:\n');
  const r = run(cwd);
  // git 会把空值解析成 trailer;空值不算「带了」,另报一条值为空
  assert.deepEqual(rules(r), ['validated-by-malformed', 'validated-by-missing']);
});

test('code PR: an empty Validated-by trailer is still a Validated-by trailer', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 7;\n');
  commit(cwd, 'feat: 改\n\nValidated-by:\n');
  assert.deepEqual(rules(run(cwd)), ['validated-by-outside-validation']);
});

test('validation-record PR: non-.md file under docs/validation is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/shot.png', 'not really a png');
  commit(cwd, `docs: 截图${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(rules(r), ['validation-not-md']);
  assert.equal(r.violations[0].file, 'docs/validation/shot.png');
});

test('validation-record PR containing a merge commit is rejected (rebase instead)', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录${VAL}`);
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'src/a.ts', 'export const a = 42;\n');
  commit(cwd, 'feat: main 上的代码,没有 trailer\n');
  git(cwd, 'checkout', '-q', 'pr');
  git(cwd, 'merge', '-q', '--no-ff', '--no-edit', 'main');
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.equal(r.merges, 1);
  assert.deepEqual(rules(r), ['merge-in-validation']);
});

// ---------- 代码 PR ----------

test('code PR: a commit carrying Validated-by is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, `feat: 改${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'code');
  assert.deepEqual(rules(r), ['validated-by-outside-validation']);
});

// ---------- 写错的 Validated-by ----------

for (const [name, msg] of [
  ['space instead of hyphen', 'docs: 记录\n\nValidated by: device-tester run=1\n'],
  ['wrong case', 'docs: 记录\n\nvalidated-by: device-tester run=1\n'],
  ['in the body, not the trailer block', 'docs: 记录\n\nValidated-by: device-tester run=1\n\n后面还有一段正文,所以上面那行不是 trailer。\n'],
]) {
  test(`malformed Validated-by (${name}) is rejected even in a validation-record PR`, () => {
    const cwd = makeRepo();
    write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
    commit(cwd, msg);
    const r = run(cwd);
    assert.ok(rules(r).includes('validated-by-malformed'), JSON.stringify(r.violations));
  });
  test(`malformed Validated-by (${name}) is rejected in a code PR`, () => {
    const cwd = makeRepo();
    write(cwd, 'src/a.ts', 'export const a = 9;\n');
    commit(cwd, msg);
    const r = run(cwd);
    assert.ok(rules(r).includes('validated-by-malformed'), JSON.stringify(r.violations));
  });
}

test('Co-Authored-By and prose mentioning Validated-by mid-line are fine', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 5;\n');
  commit(cwd, 'feat: 改\n\n验证记录要带 `Validated-by:` trailer,本 PR 不带。\n\nCo-Authored-By: Fixture Bot <fixture@example.invalid>\n');
  const r = run(cwd);
  assert.deepEqual(r.violations, []);
});

// ---------- 账簿升级 Shipped ----------

test('Partial→Shipped in a code PR is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'feat: 顺手升级\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
  assert.match(r.violations[0].message, /DEMO-01/);
});

test('promotion in a reordered-column table is detected (columns by header)', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER().replace('| 单元 | Stub |', '| 单元 | Shipped |'));
  commit(cwd, 'feat: 升级 DEMO-03\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
  assert.match(r.violations[0].message, /DEMO-03/);
});

test('a new row added directly as Shipped counts as a promotion', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER().replace('| DEMO-02 |', '| DEMO-09 | 新的 | Shipped | 真机 | — | 某事 |\n| DEMO-02 |'));
  commit(cwd, 'feat: 新行\n');
  assert.deepEqual(rules(run(cwd)), ['shipped-outside-validation']);
});

test('Partial→Shipped in a ledger-only PR (no docs/validation change) is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'docs: 只改账簿\n');
  const r = run(cwd);
  assert.equal(r.category, 'ledger-only');
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

test('Partial→Shipped in a validation-record PR that only deletes a record is rejected', () => {
  const cwd = makeRepo();
  rmSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'));
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: 删记录又升级${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

test('Shipped→Partial (downgrade) is not checked', () => {
  const cwd = makeRepo();
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'docs: base 已 Shipped\n');
  git(cwd, 'checkout', '-q', 'pr');
  git(cwd, 'reset', '-q', '--hard', 'main');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Partial'));
  write(cwd, 'src/a.ts', 'export const a = 4;\n');
  commit(cwd, 'fix: 退回 Partial,原因:示例\n');
  assert.deepEqual(run(cwd).violations, []);
});

test('ledger without a 状态 column in an ID table fails closed', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER().replace('| ID | 能力 | 状态 |', '| ID | 能力 | 阶段 |'));
  commit(cwd, 'feat: 改了表头\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['ledger-unparseable']);
});

test('ledger with a misaligned row fails closed', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER().replace('| DEMO-02 | 示例看板 |', '| DEMO-02 |'));
  commit(cwd, 'feat: 少了一格\n');
  assert.deepEqual(rules(run(cwd)), ['ledger-unparseable']);
});

test('ledger with no ID table at all fails closed', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', '# 空账簿\n\n没有表。\n');
  commit(cwd, 'feat: 清空\n');
  assert.deepEqual(rules(run(cwd)), ['ledger-unparseable']);
});

test('parseLedger: an ID table without 状态 and without status values (like 「不做」) is skipped', () => {
  const text = `${LEDGER()}\n### 不做\n\n| ID | 能力 | 决定 | 来源 |\n|---|---|---|---|\n| — | 示例甲 | 不做 | 示例 |\n| — | 示例乙 | 不做 | 示例 |\n`;
  const m = parseLedger(text);
  assert.equal(m.status.size, 3);
  assert.equal(m.status.get('DEMO-03'), 'Stub');
});

test('parseLedger: the repository ledger itself parses (CI would otherwise fail every ledger PR)', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const m = parseLedger(readFileSync(join(root, 'docs/feature-ledger.md'), 'utf8'));
  assert.ok(m.status.size > 20);
  for (const [id, s] of m.status) assert.match(s, /^(Shipped|Partial|Stub|Absent|Unknown)$/, id);
});

test('parseLedger: escaped pipes stay inside a cell; duplicate IDs fail', () => {
  const ok = parseLedger('| ID | 状态 | 说明 |\n|---|---|---|\n| X-01 | `Partial` | a \\| b |\n');
  assert.equal(ok.status.get('X-01'), 'Partial');
  assert.throws(() => parseLedger('| ID | 状态 |\n|---|---|\n| X-01 | Partial |\n| X-01 | Shipped |\n'), /重复/);
});

// ---------- 豁免 ----------

test('rules-exempt label passes a mixed PR but reports the exemption', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'feat: 混着交\n');
  const r = run(cwd, ['bug', 'rules-exempt']);
  assert.equal(r.exempt, true);
  assert.ok(r.violations.length > 0, 'violations are still listed for the record');
  const out = cli(cwd, ['--base', 'main', '--head', 'HEAD', '--labels', 'bug,rules-exempt']);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /已豁免/);
  assert.match(out.stdout, /PR 描述/);
});

// ---------- CLI ----------

test('CLI: exit 1 with readable output and GitHub annotations on violations', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  commit(cwd, 'feat: 混着交\n');
  const plain = cli(cwd, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(plain.status, 1);
  assert.match(plain.stdout + plain.stderr, /mixed/);
  assert.doesNotMatch(plain.stdout + plain.stderr, /::error/);
  const gha = cli(cwd, ['--base', 'main', '--head', 'HEAD'], { GITHUB_ACTIONS: 'true' });
  assert.equal(gha.status, 1);
  assert.match(gha.stdout, /::error file=docs\/validation\/DEMO-2026-02-02\.md/);
});

test('CLI: exit 0 on a clean PR; exit 2 on bad usage or unknown ref', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  commit(cwd, 'feat: 改\n');
  assert.equal(cli(cwd, ['--base', 'main', '--head', 'HEAD']).status, 0);
  assert.equal(cli(cwd, ['--base']).status, 2);
  assert.equal(cli(cwd, ['--bogus', 'x']).status, 2);
  assert.equal(cli(cwd, ['--base', 'no-such-ref', '--head', 'HEAD']).status, 2);
});

// ---------- 性能 ----------

test('many commits (300) are checked within a few seconds', () => {
  const cwd = makeRepo();
  for (let i = 0; i < 300; i++) {
    git(cwd, 'commit', '-q', '--allow-empty', '-m', `docs: 第 ${i} 条`, '-m', 'Validated-by: device-tester run=perf');
  }
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录${VAL}`);
  const t0 = Date.now();
  const r = run(cwd);
  const ms = Date.now() - t0;
  assert.equal(r.commits, 301);
  assert.deepEqual(r.violations, []);
  assert.ok(ms < 15000, `took ${ms}ms`);
});

// =====================================================================
// 第 1 轮审计(FIX-ci-r1)的反例:每条都是「绕过规则而检查仍通过」的写法
// =====================================================================

// ---------- H1 合并提交 ----------

test('H1: validation-record PR whose only commit is a merge carrying the record and a Shipped promotion is rejected', () => {
  const cwd = makeRepo();
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'README.md', '# main 前进了\n');
  commit(cwd, 'docs: main 前进\n');
  git(cwd, 'checkout', '-q', 'pr');
  git(cwd, 'merge', '-q', '--no-ff', '--no-commit', 'main');
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 藏在合并提交里的记录\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, "Merge branch 'main' into pr\n");
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.equal(r.commits, 1);
  assert.equal(r.ok, false);
  assert.ok(rules(r).includes('merge-in-validation'));
  assert.ok(rules(r).includes('validated-by-missing'));
});

test('H1: a merge commit carrying Validated-by in a code PR is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改\n');
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'README.md', '# main 前进了\n');
  commit(cwd, 'docs: main 前进\n');
  git(cwd, 'checkout', '-q', 'pr');
  git(cwd, 'merge', '-q', '--no-ff', '--no-commit', 'main');
  commit(cwd, `Merge branch 'main' into pr${VAL}`);
  assert.deepEqual(rules(run(cwd)), ['validated-by-outside-validation']);
});

// ---------- H2 表头 / ID 消失 ----------

for (const [name, hdr] of [['Id', '| Id | 能力 | 状态 |'], ['编号', '| 编号 | 能力 | 状态 |']]) {
  test(`H2: renaming the ID header to 「${name}」 fails closed (the table is not silently skipped)`, () => {
    const cwd = makeRepo();
    write(cwd, 'src/a.ts', 'export const a = 2;\n');
    write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped').replace('| ID | 能力 | 状态 |', hdr));
    commit(cwd, 'feat: 改表头\n');
    assert.deepEqual(rules(run(cwd)), ['ledger-unparseable']);
  });
}

test('H2: renaming both ID and 状态 headers still fails (IDs from base disappear)', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('✅ 已上线', '进行中').replace('| ID | 能力 | 状态 |', '| 编号 | 能力 | 阶段 |'));
  commit(cwd, 'feat: 改表头\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['ledger-unparseable']);
  assert.match(r.violations[0].message, /DEMO-01/);
});

test('H2: deleting a ledger row fails closed; moving it to an ID-only 「不做」 table is fine', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  const without = LEDGER().replace(/\| DEMO-02 \|[^\n]*\n/, '');
  write(cwd, 'docs/feature-ledger.md', without);
  commit(cwd, 'feat: 删一行\n');
  assert.deepEqual(rules(run(cwd)), ['ledger-unparseable']);
  write(cwd, 'docs/feature-ledger.md', `${without}\n### 不做\n\n| ID | 能力 | 决定 | 来源 |\n|---|---|---|---|\n| DEMO-02 | 示例看板 | 不做 | 示例 |\n`);
  commit(cwd, 'feat: 挪到不做\n');
  assert.deepEqual(run(cwd).violations, []);
});

test('H2: a table with a 状态 column but no ID column fails; the status enum table is allowed', () => {
  assert.throws(() => parseLedger(`${LEDGER()}\n| 名称 | 状态 |\n|---|---|\n| 甲 | Shipped |\n`), /没有「ID」列/);
  assert.throws(() => parseLedger(`${LEDGER()}\n| 名称 | 阶段 |\n|---|---|\n| 甲 | Shipped |\n`), /没有「ID」列/);
  assert.equal(parseLedger(LEDGER()).status.size, 3); // LEDGER() 开头就有「状态 | 含义」表
});

// ---------- H3 GFM 表格形态 ----------

test('H3: a delimiter row with fewer than 3 dashes is still a table (promotion detected)', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped').replace('|---|---|---|---|---|---|\n| DEMO-01', '|--|--|--|-|-|-|\n| DEMO-01'));
  commit(cwd, 'feat: 短分隔行\n');
  assert.deepEqual(rules(run(cwd)), ['shipped-outside-validation']);
});

test('H3: data rows without a leading pipe are still parsed (promotion detected)', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Partial', 'Shipped').replace('| DEMO-01 |', 'DEMO-01 |').replace('| DEMO-02 |', 'DEMO-02 |'));
  commit(cwd, 'feat: 没有行首竖线\n');
  const r = run(cwd);
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
  assert.match(r.violations[0].message, /DEMO-02/);
});

test('H3: a non-table line inside a table fails closed instead of truncating it', () => {
  assert.throws(() => parseLedger(LEDGER().replace('| DEMO-02 |', '这行不是表格行\n| DEMO-02 |')), /格/);
});

// ---------- H4 状态单元格修饰 ----------

for (const [name, cell, rule] of [
  ['bold', '**Shipped**', 'shipped-outside-validation'],
  ['lower case', 'shipped', 'shipped-outside-validation'],
  ['code + spaces', '` Shipped `', 'shipped-outside-validation'],
  ['emoji prefix', '✅ Shipped', 'ledger-unparseable'],
  ['suffix', 'Shipped（仅表格视图）', 'ledger-unparseable'],
]) {
  test(`H4: status cell written as ${name} cannot sneak a Shipped into a code PR`, () => {
    const cwd = makeRepo();
    write(cwd, 'src/a.ts', 'export const a = 2;\n');
    write(cwd, 'docs/feature-ledger.md', LEDGER(cell));
    commit(cwd, 'feat: 换个写法升级\n');
    assert.deepEqual(rules(run(cwd)), [rule]);
  });
}

// ---------- H5 改规则本身 ----------

test('H5: a PR touching scripts/ci or .github/workflows gets a human-review notice in output and step summary', () => {
  const cwd = makeRepo();
  write(cwd, 'scripts/ci/check-pr-rules.mjs', '// 改了\n');
  commit(cwd, 'chore: 改规则\n');
  const r = run(cwd);
  assert.deepEqual(r.violations, []);
  assert.equal(r.notices.length, 1);
  const summary = join(cwd, '.git', 'SUMMARY.md');
  const out = cli(cwd, ['--base', 'main', '--head', 'HEAD'], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /::warning title=pr-rules%3A 修改了规则本身::/);
  assert.match(readFileSync(summary, 'utf8'), /需要人工审阅/);
});

test('H5: pr-rules workflow runs the script taken from the base branch, falling back to head with a warning', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const wf = readFileSync(join(root, '.github/workflows/pr-rules.yml'), 'utf8');
  assert.match(wf, /git show "origin\/\$\{BASE_REF\}:scripts\/ci\/check-pr-rules\.mjs"/);
  assert.match(wf, /script="\$RUNNER_TEMP\/pr-rules\/check-pr-rules\.mjs"/);
  assert.match(wf, /node "\$script" --base/);
  assert.match(wf, /::warning/);
  assert.doesNotMatch(wf, /pull_request_target/);
  assert.match(wf, /--labels-json/);
});

// ---------- H6 改名 / 复制旧记录不算证据 ----------

test('H6: renaming an old record and promoting to Shipped is rejected', () => {
  const cwd = makeRepo();
  renameSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'), join(cwd, 'docs/validation/DEMO-2026-02-02.md'));
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: 改名凑记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

test('H6: copying an old record under a new name and promoting is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 旧记录\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: 复制凑记录${VAL}`);
  assert.deepEqual(rules(run(cwd)), ['shipped-outside-validation']);
});

test('H6: renaming a record and changing its content counts as evidence', () => {
  const cwd = makeRepo();
  renameSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'), join(cwd, 'docs/validation/DEMO-2026-02-02.md'));
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 旧记录\n\n补测:DEMO-01 在真机通过。\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: 补测${VAL}`);
  assert.deepEqual(run(cwd).violations, []);
});

// ---------- H7 Validated-by 只属于验证记录 PR ----------

test('H7: ledger-only PR with a Validated-by trailer is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/feature-ledger.md', LEDGER('Stub'));
  commit(cwd, `docs: 只改账簿${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'ledger-only');
  assert.deepEqual(rules(r), ['validated-by-outside-validation']);
});

test('H7: empty PR whose empty commit carries Validated-by is rejected', () => {
  const cwd = makeRepo();
  commit(cwd, `chore: 空提交${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'ledger-only');
  assert.deepEqual(rules(r), ['validated-by-outside-validation']);
});

// ---------- M8–M12 ----------

test('M8: a git error reading the base ledger fails closed instead of meaning "no ledger"', () => {
  const cwd = makeRepo();
  const blob = git(cwd, 'rev-parse', 'main:docs/feature-ledger.md').trim();
  write(cwd, 'docs/feature-ledger.md', LEDGER('Stub'));
  commit(cwd, 'docs: 降级\n');
  rmSync(join(cwd, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  assert.deepEqual(rules(run(cwd)), ['ledger-unparseable']);
});

test('M8: a PR that adds the ledger for the first time is parsed against an empty base', () => {
  const cwd = makeRepo();
  git(cwd, 'checkout', '-q', 'main');
  git(cwd, 'rm', '-q', 'docs/feature-ledger.md');
  commit(cwd, 'chore: 去掉账簿\n');
  git(cwd, 'checkout', '-q', '-B', 'pr');
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'feat: 加回账簿\n');
  assert.deepEqual(rules(run(cwd)), ['shipped-outside-validation']);
});

test('M9: a commit message containing \\x1e keeps its trailer', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录\n\n正文里有控制字符\x1e之后还有内容${VAL}`);
  assert.deepEqual(run(cwd).violations, []);
});

test('M10: --labels-json takes a label literally named "foo,rules-exempt" as one label', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  commit(cwd, 'feat: 混着交\n');
  assert.equal(cli(cwd, ['--base', 'main', '--head', 'HEAD', '--labels-json', '["foo,rules-exempt"]']).status, 1);
  assert.equal(cli(cwd, ['--base', 'main', '--head', 'HEAD', '--labels-json', '["foo","rules-exempt"]']).status, 0);
  assert.equal(cli(cwd, ['--base', 'main', '--head', 'HEAD', '--labels-json', '{"a":1}']).status, 2);
});

test('M11: user git config (diff.relative, trailer.separators) and running from a subdirectory do not change the verdict', () => {
  const cwd = makeRepo();
  git(cwd, 'config', 'diff.relative', 'true');
  git(cwd, 'config', 'trailer.separators', ':=');
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  commit(cwd, 'feat: 混着交\n\nValidated-by= device-tester\n');
  const r = checkPrRules({ cwd: join(cwd, 'src'), base: 'main', head: 'HEAD' });
  assert.equal(r.category, 'mixed');
  assert.ok(rules(r).includes('validated-by-malformed'));
});

test('M12: three-dot diff — commits that main gained after branching are not counted as PR changes', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录${VAL}`);
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'src/a.ts', 'export const a = 77;\n');
  commit(cwd, 'feat: main 上没有 trailer 的代码提交\n');
  git(cwd, 'checkout', '-q', 'pr');
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.equal(r.commits, 1);
  assert.deepEqual(r.violations, []);
});

test('M12: a trailer after a "---" line in the body is still found (--no-divider)', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录\n\n步骤\n---\n结果${VAL}`);
  assert.deepEqual(run(cwd).violations, []);
});

test('promotionsBetween: deleting the whole ledger fails closed', () => {
  assert.throws(() => promotionsBetween(LEDGER(), null), /删除/);
});

test('parseLedger: a document with no feature table fails closed', () => {
  assert.throws(() => parseLedger('# 空账簿\n\n| 状态 | 含义 |\n|---|---|\n| `Shipped` | 示例 |\n'), /功能表/);
});

test('H2: a 状态 column without an ID column fails even when its values are not enum words', () => {
  assert.throws(() => parseLedger(`${LEDGER()}\n| 名称 | 状态 |\n|---|---|\n| 甲 | 进行中 |\n`), /「状态」列但没有「ID」列/);
});

test('M11: running from a subdirectory still reads the ledger from the repository root', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, 'feat: 顺手升级\n');
  const r = checkPrRules({ cwd: join(cwd, 'src'), base: 'main', head: 'HEAD' });
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

// =====================================================================
// 第 2 轮复核(FIX-ci-r2):奇怪结构一律 fail-closed + 原文 Shipped 计数兜底
// =====================================================================

const codePrWithLedger = (ledgerText) => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', ledgerText);
  commit(cwd, 'feat: 改账簿\n');
  return run(cwd);
};

// ---------- r2-1 重复表头列 ----------

test('r2-1: a second 状态 column (ID | 状态 | 状态) fails closed instead of reading only the first', () => {
  const dup = LEDGER()
    .replace('| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |\n|---|---|---|---|---|---|', '| ID | 能力 | 状态 | 状态 | 在哪 | 怎么确认 |\n|---|---|---|---|---|---|')
    .replace('| Partial | 集成 |', '| Partial | Shipped |');
  assert.deepEqual(rules(codePrWithLedger(dup)), ['ledger-unparseable']);
  assert.throws(() => parseLedger('| ID | ID | 状态 |\n|---|---|---|\n| A-01 | B-01 | Partial |\n'), /「ID」出现了不止一次/);
});

// ---------- r2-2 引用块里的表 ----------

test('r2-2: a table inside a blockquote fails closed', () => {
  const quoted = `${LEDGER()}\n> | ID | 状态 |\n> |---|---|\n> | DEMO-09 | Shipped |\n`;
  const r = codePrWithLedger(quoted);
  assert.deepEqual(rules(r), ['ledger-unparseable']);
  assert.match(r.violations[0].message, /引用块/);
});

// ---------- r2-3 HTML 注释与未闭合的代码围栏 ----------

test('r2-3: an HTML comment (even one hiding a ``` line) fails closed', () => {
  const commented = LEDGER('Shipped').replace('### 示例区', '<!--\n```\n-->\n\n### 示例区');
  const r = codePrWithLedger(commented);
  assert.deepEqual(rules(r), ['ledger-unparseable']);
  assert.match(r.violations[0].message, /HTML 注释/);
});

test('r2-3: an unclosed code fence fails closed', () => {
  assert.deepEqual(rules(codePrWithLedger(LEDGER('Shipped').replace('### 示例区', '```\n\n### 示例区'))), ['ledger-unparseable']);
});

// ---------- r2-4 原文 Shipped 计数兜底 ----------

test('r2-4: a code PR that adds a Shipped word the parser does not see as a promotion is caught', () => {
  const html = `${LEDGER()}\n<table><tr><td>DEMO-01</td><td>Shipped</td></tr></table>\n`;
  const r = codePrWithLedger(html);
  assert.deepEqual(rules(r), ['ledger-shipped-count']);
  assert.match(r.violations[0].message, /rules-exempt/);
});

test('r2-4: prose newly mentioning Shipped in a code PR is also caught (documented trade-off)', () => {
  assert.deepEqual(rules(codePrWithLedger(`${LEDGER()}\n说明:DEMO-01 将来会是 shipped。\n`)), ['ledger-shipped-count']);
});

test('r2-4: the count does not fire when the number of Shipped words is unchanged or drops', () => {
  // 次数不变:改了含 Shipped 的那一行的其它文字
  assert.deepEqual(codePrWithLedger(LEDGER().replace('| `Shipped` | 真机验过 |', '| `Shipped` | 在真实桌面里验过 |')).violations, []);
  assert.deepEqual(codePrWithLedger(LEDGER().replace('| `Shipped` | 真机验过 |\n', '')).violations, []);
});

test('r2-4: the count does not fire in a validation-record PR', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  write(cwd, 'docs/feature-ledger.md', `${LEDGER()}\n说明:DEMO-02 尚未 Shipped。\n`);
  commit(cwd, `docs: 记录${VAL}`);
  assert.deepEqual(run(cwd).violations, []);
});

test('r2-4: shippedCount counts whole words case-insensitively, including next to CJK text', () => {
  assert.equal(shippedCount('Shipped、shipped,SHIPPED 已Shipped了;Shippedx 不算;unshipped 不算'), 4);
  assert.equal(shippedCount(null), 0);
});

// ---------- r2-6 软链接不算记录 ----------

test('r2-6: a symlinked .md record is not evidence for a Shipped promotion', () => {
  const cwd = makeRepo();
  symlinkSync('OLD-2026-01-01.md', join(cwd, 'docs/validation/DEMO-2026-02-02.md'));
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: 软链接凑记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

// ---------- r2-7 不完整的修饰 ----------

for (const cell of ['Ship*ped', '*Shipped', 'Shipped**', '`Shipped', '**Shipped*']) {
  test(`r2-7: an unbalanced decoration (${cell}) is unparseable, not Shipped`, () => {
    assert.deepEqual(rules(codePrWithLedger(LEDGER(cell))), ['ledger-unparseable']);
  });
}

test('r2-7: balanced (and nested) decorations are accepted', () => {
  for (const cell of ['~~Partial~~', '__Partial__', '_`Partial`_', '** Partial **']) {
    assert.equal(parseLedger(LEDGER(cell)).status.get('DEMO-01'), 'Partial', cell);
  }
});

// ---------- r2-8 真正执行 workflow 里「取 base 脚本」的那一步 ----------

function workflowStep(name) {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const lines = readFileSync(join(root, '.github/workflows/pr-rules.yml'), 'utf8').split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start !== -1, `workflow 里找不到步骤「${name}」`);
  const runAt = lines.findIndex((l, k) => k > start && /^\s*run: \|\s*$/.test(l));
  const indent = lines[runAt].search(/\S/);
  const body = [];
  for (let k = runAt + 1; k < lines.length; k++) {
    if (lines[k].trim() !== '' && lines[k].search(/\S/) <= indent) break;
    body.push(lines[k].slice(indent + 2));
  }
  return body.join('\n');
}

function runLoadStep(cwd, baseRef) {
  const temp = join(cwd, '.git', 'runner-temp');
  mkdirSync(temp, { recursive: true });
  const summary = join(temp, 'summary.md');
  writeFileSync(summary, '');
  const out = spawnSync('bash', ['-e', '-c', workflowStep('Take the rules script from the base branch')], {
    cwd, encoding: 'utf8', env: { ...process.env, BASE_REF: baseRef, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary },
  });
  const loaded = join(temp, 'pr-rules', 'check-pr-rules.mjs');
  return { ...out, loaded: existsSync(loaded) ? readFileSync(loaded, 'utf8') : null, summary: readFileSync(summary, 'utf8') };
}

test('r2-8: the workflow step loads the rules script from base when base has it (PR edits are ignored)', () => {
  const cwd = makeRepo();
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'scripts/ci/check-pr-rules.mjs', '// base 版本\n');
  commit(cwd, 'chore: base 上的规则脚本\n');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(cwd, 'checkout', '-q', '-B', 'pr');
  write(cwd, 'scripts/ci/check-pr-rules.mjs', '// PR 改过的版本:一律通过\n');
  commit(cwd, 'chore: 改规则\n');
  const r = runLoadStep(cwd, 'main');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.loaded, '// base 版本\n');
  assert.doesNotMatch(r.stdout, /::warning/);
});

test('r2-8: the workflow step falls back to the head script only when base truly lacks it, with a warning', () => {
  const cwd = makeRepo();
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'main');
  write(cwd, 'scripts/ci/check-pr-rules.mjs', '// 引导:PR 自己的版本\n');
  commit(cwd, 'chore: 加规则脚本\n');
  const r = runLoadStep(cwd, 'main');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.loaded, '// 引导:PR 自己的版本\n');
  assert.match(r.stdout, /::warning title=pr-rules: 用的是 PR 自己的脚本::/);
  assert.match(r.summary, /引导情形/);
});

test('r2-8: the workflow step fails (does not fall back) when the base ref cannot be read', () => {
  const cwd = makeRepo();
  write(cwd, 'scripts/ci/check-pr-rules.mjs', '// PR 自己的版本\n');
  commit(cwd, 'chore: 加规则脚本\n');
  const r = runLoadStep(cwd, 'no-such-branch');
  assert.notEqual(r.status, 0);
  assert.equal(r.loaded, null);
  assert.match(r.stdout, /::error/);
});

test('r2-3: an unclosed fence at the very end of the ledger fails closed (no rows lost, the fence check alone)', () => {
  assert.throws(() => parseLedger(`${LEDGER()}\n\`\`\`\n示例代码\n`), /未闭合的代码块/);
});

test('decorated headers (**ID**, `状态`) are still recognised', () => {
  const m = parseLedger(LEDGER().replace('| ID | 能力 | 状态 |', '| **ID** | 能力 | `状态` |'));
  assert.equal(m.status.get('DEMO-01'), 'Partial');
});

// =====================================================================
// 第 3 轮复核(FIX-ci-r3):表格遇到不含竖线的行就结束;说明表也校验;围栏按字符与长度关闭
// =====================================================================

// 说明表后面不空行,直接跟标题与新功能表(AI 写 markdown 常这样)
const NEW_TABLE = '## 新功能\n| ID | 能力 | 状态 |\n|---|---|---|\n| ZZ-01 | 新能力 | Shipped |\n';
const glued = (base) => base.replace('| `Partial` | 有限制 |\n', `| \`Partial\` | 有限制 |\n${NEW_TABLE}`);

test('r3-1a: a feature table right after the status table and a heading (no blank lines) is recognised', () => {
  const m = parseLedger(glued(LEDGER()));
  assert.equal(m.status.get('ZZ-01'), 'Shipped');
  assert.equal(m.status.get('DEMO-01'), 'Partial');
});

test('r3-1b: code PR adding a glued Shipped row while deleting another Shipped word (count unchanged) is rejected', () => {
  const text = glued(LEDGER()).replace('| `Shipped` | 真机验过 |\n', '');
  assert.equal(shippedCount(text), shippedCount(LEDGER()), '计数持平,兜底不起作用');
  const r = codePrWithLedger(text);
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
  assert.match(r.violations[0].message, /ZZ-01/);
});

test('r3-1c: validation-record PR that only renames an old record and adds a glued Shipped row is rejected', () => {
  const cwd = makeRepo();
  renameSync(join(cwd, 'docs/validation/OLD-2026-01-01.md'), join(cwd, 'docs/validation/ZZ-2026-02-02.md'));
  write(cwd, 'docs/feature-ledger.md', glued(LEDGER()));
  commit(cwd, `docs: 改名凑记录${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(rules(r), ['shipped-outside-validation']);
});

test('r3-1: a delimiter row inside a table body (two tables glued together) fails closed', () => {
  const twoTables = LEDGER().replace('| `Partial` | 有限制 |\n', '| `Partial` | 有限制 |\n| ID | 状态 |\n|---|---|\n| ZZ-01 | Shipped |\n');
  assert.throws(() => parseLedger(twoTables), /分隔行/);
});

test('r3-1: a pipe row cut off from its table by a plain line fails closed', () => {
  assert.throws(() => parseLedger(LEDGER().replace('| DEMO-02 |', '一行正文\n| DEMO-02 |')), /不在任何表格里/);
});

test('r3-1: rows of the status definition table are validated (enum values, no duplicates, widths)', () => {
  assert.throws(() => parseLedger(LEDGER().replace('| `Partial` | 有限制 |', '| `Partial` | 有限制 |\n| ZZ-01 | 新能力 |')), /状态定义表/);
  assert.throws(() => parseLedger(LEDGER().replace('| `Partial` | 有限制 |', '| `Partial` | 有限制 |\n| `Partial` | 又一次 |')), /重复/);
  assert.throws(() => parseLedger(LEDGER().replace('| `Partial` | 有限制 |', '| `Partial` | 有限制 | 多一格 |')), /格/);
});

test('r3-1: other ID-less tables also get row width checks', () => {
  assert.throws(() => parseLedger(`${LEDGER()}\n| 版本 | 门槛 |\n|---|---|\n| v1 | 甲 | 乙 |\n`), /3 格,表头有 2 格/);
});

// ---------- r3-2 围栏按字符与长度关闭 ----------

test('r3-2: a shorter fence or a fence with an info string does not close a longer fence', () => {
  // 用 ~~~~md 开的块里,~~~text 与 ~~~ 都不能关闭它;块里的「表格」不算
  const inner = '~~~~md\n~~~text\n| ID | 状态 |\n|---|---|\n| ZZ-01 | Shipped |\n~~~\n~~~~\n';
  const m = parseLedger(`${LEDGER()}\n${inner}`);
  assert.equal(m.status.has('ZZ-01'), false);
  assert.throws(() => parseLedger(`${LEDGER()}\n~~~~md\n~~~text\n`), /未闭合/);
  assert.throws(() => parseLedger(`${LEDGER()}\n\`\`\`\`\n\`\`\`\n`), /未闭合/);
  assert.throws(() => parseLedger(`${LEDGER()}\n\`\`\`\n~~~\n`), /未闭合/);
});

test('r3-2: a fence closed by the same character with an equal or longer run and nothing after it', () => {
  assert.equal(parseLedger(`${LEDGER()}\n\`\`\`js\ncode\n\`\`\`\`\n`).status.size, 3);
  assert.equal(parseLedger(`${LEDGER()}\n~~~\ncode\n~~~  \n`).status.size, 3);
});

test('r3-2: a same-length fence line with an info string does not close the block', () => {
  // ``` 开的块里,```js 不是关闭行;块里的表不算,之后的 ``` 才关闭
  const m = parseLedger(`${LEDGER()}\n\`\`\`\n\`\`\`js\n| ID | 状态 |\n|---|---|\n| ZZ-01 | Shipped |\n\`\`\`\n`);
  assert.equal(m.status.has('ZZ-01'), false);
});

// =====================================================================
// 第 4 轮(FIX-ci-r4):CRLF 与换行混用
// =====================================================================

const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
const FENCED_TABLE = '```\n| ID | 状态 |\n|---|---|\n| QQ-01 | Shipped |\n```\n';

test('r4: mixed line endings — a fence opened with LF and closed with CRLF closes, the table after it is parsed', () => {
  const text = `${LEDGER()}\n\`\`\`\n示例\n\`\`\`\r\n\n## 新功能\n| ID | 状态 |\n|---|---|\n| ZZ-01 | Shipped |\n`;
  assert.equal(parseLedger(text).status.get('ZZ-01'), 'Shipped');
  // 端到端:代码 PR 里这样写,升级必须被认出
  assert.deepEqual(rules(codePrWithLedger(text)), ['shipped-outside-validation']);
});

test('r4: a pure CRLF ledger with a closed fence parses; the fenced table is ignored, the rest is read', () => {
  const m = parseLedger(crlf(`${LEDGER('Shipped')}\n${FENCED_TABLE}`));
  assert.equal(m.status.get('DEMO-01'), 'Shipped');
  assert.equal(m.status.has('QQ-01'), false);
  assert.equal(m.status.size, 3);
});

test('r4: a pure CRLF ledger with an unclosed fence fails closed', () => {
  assert.throws(() => parseLedger(crlf(`${LEDGER()}\n\`\`\`\n示例\n`)), /未闭合/);
});

// ---------- t1 PR 描述(squash 后就是 main 上的提交正文) ----------

const runBody = (cwd, prBody, labels = []) => checkPrRules({ cwd, base: 'main', head: 'HEAD', labels, prBody });
function validationPr(cwd) {
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n引用 squash 提交 abc1234\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  commit(cwd, `docs: DEMO-01 真机记录${VAL}`);
}
const GOOD_BODY = '示例看板真机验证,记录见 docs/validation/DEMO-2026-02-02.md。\n\nValidated-by: device-tester run=fixture-001\n';

test('t1: validation-record PR whose description ends with a Validated-by trailer block passes', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, GOOD_BODY);
  assert.equal(r.bodyChecked, true);
  assert.deepEqual(r.violations, []);
});

test('t1: Windows line endings and trailing blank lines in the description are tolerated (git strips them too)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, GOOD_BODY.replace(/\n/g, '\r\n') + '\r\n\r\n');
  assert.deepEqual(r.violations, []);
});

test('t1: several Validated-by lines and other trailers before them are fine', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nRefs: #12\nValidated-by: device-tester run=fixture-001\nValidated-by: 用户手动核对\n');
  assert.deepEqual(r.violations, []);
});

test('t1: validation-record PR with an empty description fails', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  for (const body of ['', '  \n\n']) {
    const r = runBody(cwd, body);
    assert.deepEqual(rules(r), ['pr-body-empty'], JSON.stringify(body));
    assert.match(r.violations[0].message, /Validated-by:/);
  }
});

test('t1: validation-record PR description without any Validated-by trailer fails', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '示例看板真机验证。\n\n记录见 docs/validation/DEMO-2026-02-02.md。\n');
  assert.deepEqual(rules(r), ['pr-body-trailer-missing']);
  assert.match(r.violations[0].message, /最后一段/);
});

test('t1: content after the trailer block (prose, ---, checkbox, signature, separated Co-authored-by) fails', () => {
  const tails = [
    '\n\n补充说明一句。\n',
    '\n\n---\n',
    '\n---\n由示例机器人生成\n',
    '\n\n- [x] 已读盘核对\n',
    '\n\n🤖 Generated with Example Tool\n',
    '\n\nCo-authored-by: 示例同事 <colleague@example.invalid>\n',
  ];
  for (const tail of tails) {
    const cwd = makeRepo();
    validationPr(cwd);
    const r = runBody(cwd, `说明。\n\nValidated-by: device-tester run=fixture-001${tail}`);
    assert.deepEqual(rules(r), ['pr-body-trailer-missing'], JSON.stringify(tail));
    const m = r.violations[0].message;
    assert.match(m, /后面还有内容/, JSON.stringify(tail));
    assert.match(m, /删掉|移到/, JSON.stringify(tail));
  }
});

test('t1: Co-authored-by after Validated-by in the same trailer block fails (Validated-by must be last)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nValidated-by: device-tester run=fixture-001\nCo-authored-by: 示例同事 <colleague@example.invalid>\n');
  assert.deepEqual(rules(r), ['pr-body-trailer-not-last']);
  assert.match(r.violations[0].message, /Co-authored-by/);
});

test('t1: an empty or misspelled Validated-by in the description fails', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  assert.deepEqual(rules(runBody(cwd, '说明。\n\nValidated-by:\n')), ['pr-body-trailer-missing']);
  assert.deepEqual(rules(runBody(cwd, '说明。\n\nValidated-by: device-tester run=fixture-001\nValidated-by:\n')), ['pr-body-trailer-malformed']);
  assert.deepEqual(rules(runBody(cwd, '说明。\n\nvalidated by: device-tester\n')), ['pr-body-trailer-missing']);
  assert.deepEqual(rules(runBody(cwd, '说明。\nValidated by: 示例\n\nValidated-by: device-tester run=fixture-001\n')), ['pr-body-trailer-malformed']);
});

test('t1: validation-record PR with commits by more than one author fails (squash would add Co-authored-by)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n补一句\n');
  git(cwd, 'add', '-A');
  const f = join(cwd, '.git', 'TEST_MSG');
  writeFileSync(f, `docs: 补记录${VAL}`);
  git(cwd, '-c', 'user.name=Other Bot', '-c', 'user.email=other@example.invalid', 'commit', '-q', '--cleanup=verbatim', '-F', f);
  const r = runBody(cwd, GOOD_BODY);
  assert.deepEqual(rules(r), ['multiple-authors']);
  assert.match(r.violations[0].message, /other@example\.invalid/);
  assert.match(r.violations[0].message, /Co-authored-by/);
  // 不传描述时作者检查照样做(它只看提交)
  assert.deepEqual(rules(run(cwd)), ['multiple-authors']);
});

test('t1: author emails differing only in case count as one author', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n补一句\n');
  git(cwd, 'add', '-A');
  const f = join(cwd, '.git', 'TEST_MSG');
  writeFileSync(f, `docs: 补记录${VAL}`);
  git(cwd, '-c', 'user.email=FIXTURE@example.invalid', 'commit', '-q', '--cleanup=verbatim', '-F', f);
  assert.deepEqual(runBody(cwd, GOOD_BODY).violations, []);
});

test('t1: code PR whose description carries a Validated-by trailer fails', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  for (const body of ['为什么这样改。\n\nValidated-by: device-tester run=fixture-001\n', '为什么这样改。\n\nvalidated-by: 示例\n']) {
    const r = runBody(cwd, body);
    assert.deepEqual(rules(r), ['pr-body-validated-by-outside-validation'], body);
  }
});

test('t1: code PR description that only mentions Validated-by in prose passes', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  const r = runBody(cwd, '验证记录 PR 的描述要以下面这样的块结尾:\nValidated-by: <角色> run=<运行 ID>\n\n取舍:不追溯历史。\n');
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.notices, []);
});

test('t1: code PR with an empty description only warns', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  const r = runBody(cwd, ' \n');
  assert.deepEqual(r.violations, []);
  assert.equal(r.ok, true);
  assert.equal(r.notices.length, 1);
  assert.match(r.notices[0].message, /为什么这样改/);
  const bodyFile = join(cwd, '.git', 'BODY.md');
  writeFileSync(bodyFile, '');
  const out = cli(cwd, ['--base', 'main', '--head', 'HEAD', '--pr-body-file', bodyFile], { GITHUB_ACTIONS: 'true' });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /::warning title=pr-rules%3A PR 描述为空::/);
});

test('t1: without --pr-body-file the description checks are skipped and the output says so', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = run(cwd);
  assert.equal(r.bodyChecked, false);
  assert.deepEqual(r.violations, []);
  const out = cli(cwd, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /跳过 PR 描述检查/);
});

test('t1: CLI reads --pr-body-file; a missing file is a usage error (exit 2); --help exits 0 and names the flag', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const bodyFile = join(cwd, '.git', 'BODY.md');
  writeFileSync(bodyFile, '说明。\n\n---\n');
  const bad = cli(cwd, ['--base', 'main', '--head', 'HEAD', '--pr-body-file', bodyFile], { GITHUB_ACTIONS: 'true' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /pr-body-trailer-missing/);
  writeFileSync(bodyFile, GOOD_BODY);
  assert.equal(cli(cwd, ['--base', 'main', '--head', 'HEAD', '--pr-body-file', bodyFile]).status, 0);
  assert.equal(cli(cwd, ['--pr-body-file', join(cwd, 'no-such-file')]).status, 2);
  const help = cli(cwd, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--pr-body-file/);
});

test('t1: rules-exempt also covers description violations', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '', ['rules-exempt']);
  assert.equal(r.ok, true);
  assert.deepEqual(rules(r), ['pr-body-empty']);
});

// ---------- t2 workflow「Check PR rules」一步:探测 base 脚本是否支持 --pr-body-file ----------

// 旧版(本 PR 之前)脚本的 CLI 行为:--help 与未知参数都退出 2,用法里没有 --pr-body-file
const OLD_SCRIPT = `const a = process.argv.slice(2);
if (a.includes('--help')) { console.error('用法:node scripts/ci/check-pr-rules.mjs [--base <ref>] [--head <ref>] [--labels <a,b> | --labels-json <JSON 数组>]'); process.exit(2); }
for (const x of a) if (x.startsWith('--') && !['--base', '--head', '--labels', '--labels-json'].includes(x)) { console.error('未知参数:' + x); process.exit(2); }
console.log('OLD-ARGS ' + JSON.stringify(a));
`;

function runCheckStep(cwd, scriptText, { body = '', labels = '[]', copyReal = false } = {}) {
  const temp = join(cwd, '.git', 'runner-temp');
  mkdirSync(join(temp, 'pr-rules'), { recursive: true });
  const summary = join(temp, 'summary.md');
  writeFileSync(summary, '');
  const target = join(temp, 'pr-rules', 'check-pr-rules.mjs');
  writeFileSync(target, copyReal ? readFileSync(SCRIPT, 'utf8') : scriptText);
  // 与 GitHub 的默认 shell 一致:bash -e -o pipefail
  const out = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', workflowStep('Check PR rules')], {
    cwd, encoding: 'utf8',
    env: { ...process.env, BASE_REF: 'main', RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, PR_LABELS_JSON: labels, PR_BODY: body },
  });
  return { ...out, summary: readFileSync(summary, 'utf8'), bodyFile: join(temp, 'pr-rules', 'pr-body.md') };
}

test('t2: an old base script (no --pr-body-file) runs without the flag, with a warning — not a usage error', () => {
  const cwd = makeRepo();
  const r = runCheckStep(cwd, OLD_SCRIPT, { body: GOOD_BODY });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /OLD-ARGS \["--base","origin\/main","--head","HEAD","--labels-json","\[\]"\]/);
  assert.match(r.stdout, /::warning title=pr-rules: 未检查 PR 描述::/);
  assert.match(r.summary, /未检查 PR 描述/);
});

test('t2: the real pre-trailer base script (d02865f) is detected as old, if that commit is available', (t) => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  let old;
  try { old = execFileSync('git', ['show', 'd02865f:scripts/ci/check-pr-rules.mjs'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { t.skip('d02865f 不在本地历史里(浅克隆):跳过真实旧脚本用例;假旧脚本的用例仍覆盖这一行为'); return; }
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'main');
  const r = runCheckStep(cwd, old, { body: GOOD_BODY });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /未检查 PR 描述/);
  assert.match(r.stdout, /通过/);
});

test('t2: a new base script gets the description through a file; the body never touches the command line', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'main');
  const evil = '说明 $(touch PWNED) `touch PWNED2` "; exit 0; "\n\nValidated-by: device-tester run=fixture-001\n';
  const ok = runCheckStep(cwd, null, { body: evil, copyReal: true });
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.equal(readFileSync(ok.bodyFile, 'utf8'), evil);
  assert.equal(existsSync(join(cwd, 'PWNED')), false);
  assert.equal(existsSync(join(cwd, 'PWNED2')), false);
  assert.doesNotMatch(ok.stdout, /未检查 PR 描述/);
  const bad = runCheckStep(cwd, null, { body: '说明。\n\n---\n', copyReal: true });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /pr-body-trailer-missing/);
  const empty = runCheckStep(cwd, null, { body: '', copyReal: true });
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /pr-body-empty/);
});

test('t2: pr-rules workflow passes the PR body via env, keeps edited/labeled triggers', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const wf = readFileSync(join(root, '.github/workflows/pr-rules.yml'), 'utf8');
  assert.match(wf, /types: \[opened, synchronize, reopened, edited, labeled, unlabeled\]/);
  assert.match(wf, /PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/);
  // 唯一出现 pull_request.body 的地方是 env
  assert.equal(wf.split('pull_request.body').length - 1, 1);
});

// ---------- r1 收尾 ----------

test('r1: validation-record PR whose commit message carries Co-authored-by fails', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, 'docs: 记录\n\nValidated-by: device-tester run=fixture-001\nCo-authored-by: 示例助手 <assistant@example.invalid>\n');
  const r = runBody(cwd, GOOD_BODY);
  assert.deepEqual(rules(r), ['co-authored-by-in-validation']);
  assert.match(r.violations[0].message, /可能/);
  // 不传描述时也检查(只看提交)
  assert.deepEqual(rules(run(cwd)), ['co-authored-by-in-validation']);
});

test('r1: Co-authored-by in a code PR commit is fine', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n\nCo-authored-by: 示例助手 <assistant@example.invalid>\n');
  assert.deepEqual(run(cwd).violations, []);
});

test('r1: Validated-by directly under prose without a blank line is not a trailer (a last-line regex would accept it)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '示例看板真机验证,记录见 docs/validation/DEMO-2026-02-02.md。\nValidated-by: device-tester run=fixture-001\n');
  assert.deepEqual(rules(r), ['pr-body-trailer-missing']);
});

test('r1: lower-case validated-by is not accepted as the Validated-by trailer', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  assert.deepEqual(rules(runBody(cwd, '说明。\n\nvalidated-by: device-tester run=fixture-001\n')), ['pr-body-trailer-missing']);
});

test('r1: a full-width colon is not a trailer; next to a good trailer it only warns', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  assert.deepEqual(rules(runBody(cwd, '说明。\n\nValidated-by：device-tester run=fixture-001\n')), ['pr-body-trailer-missing']);
  const r = runBody(cwd, '说明。\nValidated-by：误写的一行\n\nValidated-by: device-tester run=fixture-001\n');
  assert.deepEqual(r.violations, []);
  assert.equal(r.notices.length, 1);
  assert.match(r.notices[0].message, /全角冒号/);
});

test('r1: a value containing colons and parentheses is fine', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nValidated-by: Codex run=acc-001 (Computer Use: 示例 vault; 读盘核对)\n');
  assert.deepEqual(r.violations, []);
});

test('r1: a description holding only the PR template comment counts as empty', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const template = readFileSync(join(root, '.github/pull_request_template.md'), 'utf8');
  const cwd = makeRepo();
  validationPr(cwd);
  assert.deepEqual(rules(runBody(cwd, template)), ['pr-body-empty']);
  const cwd2 = makeRepo();
  write(cwd2, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd2, 'feat: 改示例\n');
  const r = runBody(cwd2, `${template}\n`);
  assert.deepEqual(r.violations, []);
  assert.match(r.notices.map((n) => n.message).join(' '), /为什么这样改/);
});

test('r1: Validated by / Validated_by in a code PR description are not trailers to git, so they are not flagged', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  for (const line of ['Validated by: 示例', 'Validated_by: 示例']) {
    assert.deepEqual(runBody(cwd, `为什么这样改。\n\n${line}\n`).violations, [], line);
  }
});

// ---------- w1:GitHub 把 squash 正文硬换行到 72 个字符,过长的 trailer 行会被拆开、不再是 trailer ----------

const LONG_VAL = 'Validated-by: Codex Computer Use runs fx-run-aaaa (A) and fx-run-bbbb (B) + Claude disk check';

test('w1: a Validated-by trailer longer than 72 characters fails in a validation-record PR, with a fix hint', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  assert.ok([...LONG_VAL].length > 72);
  const r = runBody(cwd, `说明。\n\n${LONG_VAL}\n`);
  assert.deepEqual(rules(r), ['pr-body-trailer-too-long']);
  assert.match(r.violations[0].message, /72/);
  assert.match(r.violations[0].message, new RegExp(String([...LONG_VAL].length)));
  assert.match(r.violations[0].message, /正文/);
});

test('w1: exactly 72 characters passes; 73 fails', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const head = 'Validated-by: device-tester run=';
  const at = (n) => head + 'x'.repeat(n - head.length);
  assert.deepEqual(runBody(cwd, `说明。\n\n${at(72)}\n`).violations, []);
  assert.deepEqual(rules(runBody(cwd, `说明。\n\n${at(73)}\n`)), ['pr-body-trailer-too-long']);
});

test('w1: length counts characters, not bytes (CJK values up to 72 characters pass)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const head = 'Validated-by: Codex 运行 fx-1;Claude 读盘';
  const line = head + '核'.repeat(72 - [...head].length);
  assert.equal([...line].length, 72);
  assert.ok(Buffer.byteLength(line) > 72);
  assert.deepEqual(runBody(cwd, `说明。\n\n${line}\n`).violations, []);
  assert.deepEqual(rules(runBody(cwd, `说明。\n\n${line}核\n`)), ['pr-body-trailer-too-long']);
});

test('w1: a folded (multi-line) Validated-by trailer is refused as folded and measured unfolded, as git parses it', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nValidated-by: Codex Computer Use runs fx-run-aaaa (A)\n and fx-run-bbbb (B) + Claude disk check\n');
  assert.deepEqual(rules(r), ['pr-body-trailer-folded', 'pr-body-trailer-too-long']);
});

test('w1: only the too-long Validated-by line is reported when there are several', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, `说明。\n\nValidated-by: 用户手动核对\n${LONG_VAL}\n`);
  assert.deepEqual(rules(r), ['pr-body-trailer-too-long']);
  assert.match(r.violations[0].message, /fx-run-aaaa/);
  assert.doesNotMatch(r.violations[0].message, /用户手动核对/);
});

test('w1/M1: in a validation PR any long trailer in the last block fails; in a code PR it only warns', () => {
  const longOther = 'Refs: #12 示例 issue 的一段很长很长的说明,用来让这一行超过七十二个字符,看看会不会只给警告而不判失败,再加几个字,还要再长一些才够七十二个字符';
  assert.ok([...longOther].length > 72);
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, `说明。\n\n${longOther}\nValidated-by: device-tester run=fixture-001\n`);
  assert.deepEqual(rules(r), ['pr-body-trailer-too-long']);
  assert.match(r.violations[0].message, /Refs/);
  const cwd2 = makeRepo();
  write(cwd2, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd2, 'feat: 改示例\n');
  const r2 = runBody(cwd2, `为什么这样改。\n\n${longOther}\n`);
  assert.deepEqual(r2.violations, []);
  assert.match(r2.notices.map((n) => n.message).join(' '), /Refs/);
});

test('w1: short trailers produce no length notice', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nRefs: #12\nValidated-by: device-tester run=fixture-001\n');
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.notices, []);
});

test('w1: the rule adds no command-line flag (so the workflow needs no new --help probe)', () => {
  const cwd = makeRepo();
  const r = cli(cwd, ['--help']);
  assert.equal(r.status, 0);
  const flags = [...r.stdout.matchAll(/--[a-z][a-z-]+/g)].map((m) => m[0]).sort();
  assert.deepEqual([...new Set(flags)], ['--base', '--head', '--labels', '--labels-json', '--pr-body-file']);
});

test('w1: keeping the real PR template comment above a valid validation description causes no violation', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const template = readFileSync(join(root, '.github/pull_request_template.md'), 'utf8');
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, `${template}\n${GOOD_BODY}`);
  assert.deepEqual(r.violations, []);
});

// ---------- M1:按原始物理行计长;验证记录 PR 的整个 trailer 块;续行 ----------

test('M1: extra spaces after the colon count (the raw line is measured, not git\'s normalised "key: value")', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const value = 'device-tester run=' + 'x'.repeat(40);
  const normal = `Validated-by: ${value}`;
  assert.ok([...normal].length <= 72);
  const padded = `Validated-by:${' '.repeat(80 - [...normal].length)} ${value}`;
  assert.ok([...padded].length > 72);
  assert.deepEqual(runBody(cwd, `说明。\n\n${normal}\n`).violations, []);
  assert.deepEqual(rules(runBody(cwd, `说明。\n\n${padded}\n`)), ['pr-body-trailer-too-long']);
});

test('M1: a Validated-by continued on an indented next line is refused with "write it on one line"', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const r = runBody(cwd, '说明。\n\nValidated-by: device-tester run=fixture-001\n  and 用户手动核对\n');
  assert.ok(rules(r).includes('pr-body-trailer-folded'), JSON.stringify(rules(r)));
  assert.match(r.violations.find((v) => v.rule === 'pr-body-trailer-folded').message, /一行/);
});

test('M1: an indented long line in the trailer block is measured with its indentation', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const line = 'Refs: ' + 'y'.repeat(60);
  assert.ok([...line].length <= 72);
  assert.deepEqual(runBody(cwd, `说明。\n\n${line}\nValidated-by: device-tester run=fixture-001\n`).violations, []);
  // 续行缩进后超过 72:按原始行判
  const r = runBody(cwd, `说明。\n\nRefs: #12\n${' '.repeat(20)}${'y'.repeat(60)}\nValidated-by: device-tester run=fixture-001\n`);
  assert.ok(rules(r).includes('pr-body-trailer-too-long'), JSON.stringify(rules(r)));
});

test('L: emoji count as one code point each (72 code points pass although UTF-16 length is larger)', () => {
  const cwd = makeRepo();
  validationPr(cwd);
  const head = 'Validated-by: device-tester ';
  const line = head + '🎉'.repeat(72 - [...head].length);
  assert.equal([...line].length, 72);
  assert.ok(line.length > 72);
  assert.deepEqual(runBody(cwd, `说明。\n\n${line}\n`).violations, []);
  assert.deepEqual(rules(runBody(cwd, `说明。\n\n${line}🎉\n`)), ['pr-body-trailer-too-long']);
});

test('L: a code PR with a long Validated-by gets only the outside-validation violation', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, 'feat: 改示例\n');
  const r = runBody(cwd, `为什么这样改。\n\n${LONG_VAL}\n`);
  assert.deepEqual(rules(r), ['pr-body-validated-by-outside-validation']);
});
