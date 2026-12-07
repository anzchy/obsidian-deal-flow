// scripts/ci/check-pr-rules.mjs 的测试:在临时目录里 git init 夹具仓库,造 base 与 PR 分支提交。
// 运行:node --test scripts/ci/   (npm run test:scripts)
// 不依赖本机 git 配置:全局与系统配置都关掉,测试里设置 user.name/user.email、commit.gpgsign=false。数据全部虚构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPrRules, parseLedger } from './check-pr-rules.mjs';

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
  assert.deepEqual(rules(run(cwd)), ['validated-by-in-code']);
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

test('merge commits inside the PR are not required to carry Validated-by', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  commit(cwd, `docs: 记录${VAL}`);
  git(cwd, 'checkout', '-q', 'main');
  write(cwd, 'docs/validation/OTHER.md', '# main 上的\n');
  commit(cwd, `docs: main${VAL}`);
  git(cwd, 'checkout', '-q', 'pr');
  git(cwd, 'merge', '-q', '--no-ff', '--no-edit', 'main');
  const r = run(cwd);
  assert.equal(r.category, 'validation-record');
  assert.deepEqual(r.violations, []);
});

// ---------- 代码 PR ----------

test('code PR: a commit carrying Validated-by is rejected', () => {
  const cwd = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  commit(cwd, `feat: 改${VAL}`);
  const r = run(cwd);
  assert.equal(r.category, 'code');
  assert.deepEqual(rules(r), ['validated-by-in-code']);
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
  commit(cwd, `docs: 只改账簿${VAL}`);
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
  assert.equal(m.size, 3);
  assert.equal(m.get('DEMO-03'), 'Stub');
});

test('parseLedger: the repository ledger itself parses (CI would otherwise fail every ledger PR)', () => {
  const root = resolve(dirname(SCRIPT), '..', '..');
  const m = parseLedger(readFileSync(join(root, 'docs/feature-ledger.md'), 'utf8'));
  assert.ok(m.size > 20);
  for (const [id, s] of m) assert.match(s, /^(Shipped|Partial|Stub|Absent|Unknown)$/, id);
});

test('parseLedger: escaped pipes stay inside a cell; duplicate IDs fail', () => {
  const ok = parseLedger('| ID | 状态 | 说明 |\n|---|---|---|\n| X-01 | `Partial` | a \\| b |\n');
  assert.equal(ok.get('X-01'), 'Partial');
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
