// scripts/ci/check-main-trailer.mjs 的测试:临时目录 git init 夹具,直接在 main 上造提交(模拟 squash 后的提交)。
// 运行:node --test scripts/ci/   (npm run test:scripts)。数据全部虚构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkMainTrailers } from './check-main-trailer.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'check-main-trailer.mjs');
const ROOT = resolve(dirname(SCRIPT), '..', '..');
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.GITHUB_ACTIONS;

const LEDGER = (s1 = 'Partial') => `# 功能账簿(示例)

| 状态 | 含义 |
|---|---|
| \`Shipped\` | 真机验过 |
| \`Partial\` | 有限制 |

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| DEMO-01 | 新建示例项目 | ${s1} | 集成 | \`src/a.ts\` | 新建「星河示例」后台账出现一行 |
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
  return git(cwd, 'rev-parse', 'HEAD').trim();
}
const tmps = [];
function makeRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'main-trailer-test-'));
  tmps.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Fixture Bot');
  git(cwd, 'config', 'user.email', 'fixture@example.invalid');
  git(cwd, 'config', 'commit.gpgsign', 'false');
  write(cwd, 'docs/feature-ledger.md', LEDGER());
  write(cwd, 'docs/validation/README.md', '# 验证记录\n');
  write(cwd, 'src/a.ts', 'export const a = 1;\n');
  const base = commit(cwd, 'chore: base\n');
  return { cwd, base };
}
process.on('exit', () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

const ZERO = '0'.repeat(40);
const verdicts = (r) => r.commits.map((c) => c.verdict);
// GitHub squash 多提交 PR 的旧默认正文:各提交信息拼接,Validated-by 落在中间段落
const SQUASHED_OLD = 'docs: 示例记录 (#90)\n\n* docs: 记录第一批\n\nValidated-by: device-tester run=fixture-001\n\n* docs: 账簿同步\n';
const SQUASHED_NEW = 'docs: 示例记录 (#90)\n\n记录见 docs/validation/DEMO-2026-02-02.md。\n\nValidated-by: device-tester run=fixture-001\n';

test('main: a commit touching docs/validation whose Validated-by is not in the last paragraph fails', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  const sha = commit(cwd, SQUASHED_OLD);
  const r = checkMainTrailers({ cwd, before: base, after: sha });
  assert.deepEqual(verdicts(r), ['fail']);
  assert.equal(r.ok, false);
  assert.match(r.commits[0].reasons.join(' '), /docs\/validation\/DEMO-2026-02-02\.md/);
});

test('main: a commit touching docs/validation with Validated-by in the last paragraph passes', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  const sha = commit(cwd, SQUASHED_NEW);
  const r = checkMainTrailers({ cwd, before: base, after: sha });
  assert.deepEqual(verdicts(r), ['pass']);
  assert.deepEqual(r.commits[0].validatedBy, ['device-tester run=fixture-001']);
  assert.equal(r.ok, true);
});

test('main: a commit that does not touch validation records or promote is skipped', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'src/a.ts', 'export const a = 2;\n');
  write(cwd, 'docs/feature-ledger.md', LEDGER('Partial').replace('集成', '单元'));
  const sha = commit(cwd, 'feat: 改示例\n\n为什么这样改。\n');
  const r = checkMainTrailers({ cwd, before: base, after: sha });
  assert.deepEqual(verdicts(r), ['skip']);
  assert.equal(r.ok, true);
});

test('main: a ledger row promoted to Shipped needs a trailer even without docs/validation changes', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/feature-ledger.md', LEDGER('Shipped'));
  const bad = commit(cwd, 'docs: 升级\n');
  let r = checkMainTrailers({ cwd, before: base, after: bad });
  assert.deepEqual(verdicts(r), ['fail']);
  assert.match(r.commits[0].reasons.join(' '), /DEMO-01/);
  const { cwd: cwd2, base: base2 } = makeRepo();
  write(cwd2, 'docs/feature-ledger.md', LEDGER('Shipped'));
  const good = commit(cwd2, 'docs: 升级\n\nValidated-by: device-tester run=fixture-001\n');
  r = checkMainTrailers({ cwd: cwd2, before: base2, after: good });
  assert.deepEqual(verdicts(r), ['pass']);
});

test('main: renaming a record out of docs/validation counts as touching it', () => {
  const { cwd, base } = makeRepo();
  mkdirSync(join(cwd, 'docs/archive'), { recursive: true });
  renameSync(join(cwd, 'docs/validation/README.md'), join(cwd, 'docs/archive/README.md'));
  const sha = commit(cwd, 'docs: 挪走\n');
  assert.deepEqual(verdicts(checkMainTrailers({ cwd, before: base, after: sha })), ['fail']);
});

test('main: an unparseable ledger change requires a trailer (fail closed)', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/feature-ledger.md', `${LEDGER()}\n<!-- 注释 -->\n`);
  const sha = commit(cwd, 'docs: 改账簿\n');
  const r = checkMainTrailers({ cwd, before: base, after: sha });
  assert.deepEqual(verdicts(r), ['fail']);
  assert.match(r.commits[0].reasons.join(' '), /无法解析账簿/);
});

test('main: every commit in the push range is checked, and only those', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/validation/OLD-2026-01-01.md', '# 旧\n');
  const old = commit(cwd, 'docs: 历史遗留,没有 trailer\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  const c1 = commit(cwd, 'feat: 代码\n');
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  const c2 = commit(cwd, SQUASHED_NEW);
  let r = checkMainTrailers({ cwd, before: old, after: c2 });
  assert.deepEqual(r.commits.map((c) => c.sha), [c1, c2]);
  assert.deepEqual(verdicts(r), ['skip', 'pass']);
  assert.equal(r.ok, true);
  r = checkMainTrailers({ cwd, before: base, after: c2 });
  assert.deepEqual(verdicts(r), ['fail', 'skip', 'pass']);
});

test('main: a zero or unknown "before" falls back to checking only the pushed head, with a note', () => {
  const { cwd } = makeRepo();
  write(cwd, 'docs/validation/OLD-2026-01-01.md', '# 旧\n');
  commit(cwd, 'docs: 历史遗留\n');
  write(cwd, 'src/a.ts', 'export const a = 3;\n');
  const head = commit(cwd, 'feat: 代码\n');
  for (const before of [ZERO, 'f'.repeat(40), '']) {
    const r = checkMainTrailers({ cwd, before, after: head });
    assert.deepEqual(r.commits.map((c) => c.sha), [head], before);
    assert.equal(r.ok, true);
    assert.match(r.note, /只检查/);
  }
});

test('main: the root commit is handled (no parent)', () => {
  const { cwd, base } = makeRepo();
  const r = checkMainTrailers({ cwd, before: ZERO, after: base });
  assert.deepEqual(verdicts(r), ['fail']); // 根提交加了 docs/validation/README.md,没有 trailer
});

test('main CLI: exit 1 with ::error and remediation; exit 0 when fine; exit 2 on bad usage', () => {
  const { cwd, base } = makeRepo();
  write(cwd, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
  const sha = commit(cwd, SQUASHED_OLD);
  const summary = join(cwd, '.git', 'SUMMARY.md');
  const bad = spawnSync(process.execPath, [SCRIPT, '--before', base, '--after', sha], {
    cwd, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary },
  });
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stdout, /::error title=main-trailer/);
  assert.match(bad.stdout, /不要改写 main 的历史/);
  assert.match(readFileSync(summary, 'utf8'), /不要改写 main 的历史/);
  const ok = spawnSync(process.execPath, [SCRIPT, '--commit', base, '--commit', sha], { cwd, encoding: 'utf8' });
  assert.equal(ok.status, 1);
  const fine = spawnSync(process.execPath, [SCRIPT, '--before', sha, '--after', sha], { cwd, encoding: 'utf8' });
  assert.equal(fine.status, 0, fine.stderr);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--nope'], { cwd, encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--after', 'no-such-ref'], { cwd, encoding: 'utf8' }).status, 2);
});

test('main-trailer workflow: push to main, read-only, pinned actions, commit data only via env', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/main-trailer.yml'), 'utf8');
  assert.match(wf, /push:\n\s+branches: \[main\]/);
  assert.match(wf, /permissions:\n\s+contents: read/);
  assert.match(wf, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.match(wf, /actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/);
  assert.match(wf, /fetch-depth: 0/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.doesNotMatch(wf, /head_commit|commits\[|\.message/);
  const runLines = wf.split('\n').filter((l) => /^\s*run:/.test(l));
  for (const l of runLines) assert.doesNotMatch(l, /\$\{\{/, l);
});

// ---------- 用本仓库真实历史试跑(浅克隆时跳过) ----------

test('main: real history — old multi-commit squashes fail, single-commit records and real trailers pass', (t) => {
  const expected = { '7e809dc': 'fail', '69540a6': 'fail', '20c1c72': 'pass', '911760e': 'pass', '4a8f4e5': 'pass', '552bc17': 'pass' };
  try { for (const c of Object.keys(expected)) git(ROOT, 'cat-file', '-e', `${c}^{commit}`); }
  catch { t.skip('真实历史提交不在本地(浅克隆):跳过真实历史试跑'); return; }
  const r = checkMainTrailers({ cwd: ROOT, commits: Object.keys(expected) });
  assert.deepEqual(Object.fromEntries(r.commits.map((c) => [c.sha.slice(0, 7), c.verdict])), expected);
});

test('main CLI: --before followed by another flag is a usage error', () => {
  const { cwd, base } = makeRepo();
  const r = spawnSync(process.execPath, [SCRIPT, '--before', '--after', base], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--before 需要一个值/);
});
