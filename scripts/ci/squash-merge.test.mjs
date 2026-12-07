// scripts/ci/squash-merge.mjs 的测试:假的 gh(fixtures/fake-gh.mjs,经 PATH 注入)+ 临时目录里的裸仓库当 origin。
// 运行:npm run test:scripts。不联网、不碰真实仓库;数据全部虚构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareBody, splitMessage, preflight } from './squash-merge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, 'squash-merge.mjs');
const FAKE_GH = resolve(HERE, 'fixtures/fake-gh.mjs');
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.GITHUB_ACTIONS;

const LEDGER = (s1 = 'Partial') => `# 功能账簿(示例)

### 示例区

| ID | 能力 | 状态 | 验证 | 在哪 | 怎么确认 |
|---|---|---|---|---|---|
| DEMO-01 | 新建示例项目 | ${s1} | 集成 | \`src/a.ts\` | 新建「星河示例」后台账出现一行 |
`;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function write(cwd, rel, text) {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true });
  writeFileSync(join(cwd, rel), text);
}
function commit(cwd, message) {
  git(cwd, 'add', '-A');
  const f = join(cwd, '.git', 'TEST_MSG');
  writeFileSync(f, message);
  git(cwd, 'commit', '-q', '--cleanup=verbatim', '-F', f);
}
const ident = (cwd) => {
  git(cwd, 'config', 'user.name', 'Fixture Bot');
  git(cwd, 'config', 'user.email', 'fixture@example.invalid');
  git(cwd, 'config', 'commit.gpgsign', 'false');
};

const SUCCESS = [
  { __typename: 'CheckRun', name: 'pr-rules', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-02-02T10:00:00Z' },
  { __typename: 'CheckRun', name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-02-02T10:00:00Z' },
];
const CODE_BODY = '说明:为什么这样改。\n\n这一段很长很长,用来测试 GitHub 会不会把它硬换行到七十二个字符:示例项目星河的台账视图在周报里也能看到,换行只在空格处发生 so we add some ascii words here to give it spaces to break at.\n';
const VAL_BODY = '说明:示例看板真机验证,记录见 docs/validation/DEMO-2026-02-02.md。\n\nValidated-by: device-tester run=fixture-001\n';

const tmps = [];
process.on('exit', () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

/** kind: 'code' | 'validation'。返回 { work, origin, statePath, logPath, env } */
function setup({ kind = 'code', body, pr = {}, mergeMode = 'identical' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'squash-merge-test-'));
  tmps.push(root);
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' });
  ident(work);
  git(work, 'checkout', '-q', '-b', 'main');
  write(work, 'docs/feature-ledger.md', LEDGER());
  write(work, 'docs/validation/README.md', '# 验证记录\n');
  write(work, 'src/a.ts', 'export const a = 1;\n');
  commit(work, 'chore: base\n');
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', 'pr');
  if (kind === 'validation') {
    write(work, 'docs/validation/DEMO-2026-02-02.md', '# 记录\n');
    write(work, 'docs/feature-ledger.md', LEDGER('Shipped'));
    commit(work, 'docs: DEMO-01 真机记录\n\nValidated-by: device-tester run=fixture-001\n');
  } else {
    write(work, 'src/a.ts', 'export const a = 2;\n');
    commit(work, 'feat: 改示例\n');
  }
  const head = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', 'origin', `HEAD:refs/pull/7/head`);
  git(work, 'checkout', '-q', 'main');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  write(bin, 'gh', `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const statePath = join(root, 'gh-state.json');
  const logPath = join(root, 'gh-log.jsonl');
  writeFileSync(statePath, JSON.stringify({
    origin, mergeMode,
    pr: {
      number: 7, title: kind === 'validation' ? 'docs: 示例看板真机验证' : 'chore: 示例改动',
      body: body ?? (kind === 'validation' ? VAL_BODY : CODE_BODY),
      state: 'OPEN', mergeable: 'MERGEABLE', isDraft: false, statusCheckRollup: SUCCESS,
      headRefOid: head, baseRefName: 'main', labels: [], mergeCommit: null, ...pr,
    },
  }));
  writeFileSync(logPath, '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_GH_STATE: statePath, FAKE_GH_LOG: logPath };
  return { work, origin, statePath, logPath, env };
}

const runScript = (s, args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: s.work, env: s.env, encoding: 'utf8' });
const ghCalls = (s) => readFileSync(s.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const mergeCalls = (s) => ghCalls(s).filter((a) => a[0] === 'pr' && a[1] === 'merge');
const originMain = (s) => git(s.origin, 'rev-parse', 'refs/heads/main');

// ---------- 前置检查:拒绝时不调用 gh pr merge,origin 不动 ----------

const refusals = [
  ['a draft PR', { isDraft: true }, /草稿/],
  ['a closed PR', { state: 'CLOSED' }, /OPEN/],
  ['a conflicting PR', { mergeable: 'CONFLICTING' }, /不可合并|冲突/],
  ['mergeability still unknown', { mergeable: 'UNKNOWN' }, /还在计算.*稍后重试/],
  ['a failing pr-rules check', { statusCheckRollup: [{ ...SUCCESS[0], conclusion: 'FAILURE' }, SUCCESS[1]] }, /pr-rules/],
  ['a pending check', { statusCheckRollup: [SUCCESS[0], { ...SUCCESS[1], status: 'IN_PROGRESS', conclusion: '' }] }, /check/],
  ['a missing check', { statusCheckRollup: [SUCCESS[0]] }, /check/],
  ['a PR into a branch other than main', { baseRefName: 'release' }, /main/],
];
for (const [name, pr, msg] of refusals) {
  test(`refuses ${name}: no merge call, origin main unchanged`, () => {
    const s = setup({ pr });
    const before = originMain(s);
    const r = runScript(s, ['7']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, msg);
    assert.deepEqual(mergeCalls(s), []);
    assert.equal(originMain(s), before);
  });
}

const OK_PR = { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', baseRefName: 'main' };
const pf = (statusCheckRollup, extra = {}) => preflight({ ...OK_PR, statusCheckRollup, ...extra });

test('preflight: the latest run of a check wins (an older failed run is superseded by a newer success)', () => {
  const rollup = [
    { ...SUCCESS[0], conclusion: 'FAILURE', startedAt: '2026-02-02T09:00:00Z' },
    { ...SUCCESS[0], startedAt: '2026-02-02T11:00:00Z' },
    SUCCESS[1],
  ];
  assert.deepEqual(pf(rollup), []);
  const reversed = [{ ...SUCCESS[0], conclusion: 'FAILURE', startedAt: '2026-02-02T12:00:00Z' }, ...rollup];
  assert.equal(pf(reversed).length, 1);
});

test('H1: an old SUCCESS plus a newer QUEUED run (startedAt null) is refused, not taken as the old success', () => {
  const rollup = [
    SUCCESS[0],
    { __typename: 'CheckRun', name: 'pr-rules', status: 'QUEUED', conclusion: null, startedAt: null, completedAt: null },
    SUCCESS[1],
  ];
  const p = pf(rollup);
  assert.equal(p.length, 1);
  assert.match(p[0], /pr-rules.*未完成/);
  assert.equal(pf([rollup[1], rollup[0], rollup[2]]).length, 1, 'order in the rollup does not matter');
});

test('H1: completed runs whose order cannot be told (missing timestamps) are refused', () => {
  const noTime = (c) => ({ ...c, startedAt: null, completedAt: null });
  const p = pf([noTime(SUCCESS[0]), noTime({ ...SUCCESS[0], conclusion: 'FAILURE' }), SUCCESS[1]]);
  assert.equal(p.length, 1);
  assert.match(p[0], /pr-rules/);
  // 一次有时间的成功 + 一次没时间的失败:判定不了谁新,拒绝(不能把有时间的那次当最新)
  assert.equal(pf([SUCCESS[0], noTime({ ...SUCCESS[0], conclusion: 'FAILURE' }), SUCCESS[1]]).length, 1);
  // 只有一次运行时不需要排序
  assert.deepEqual(pf([noTime(SUCCESS[0]), SUCCESS[1]]), []);
});

test('H1: time comes from completedAt / startedAt / createdAt, whichever is present', () => {
  const rollup = [
    { ...SUCCESS[0], startedAt: null, completedAt: '2026-02-02T09:00:00Z' },
    { ...SUCCESS[0], conclusion: 'FAILURE', startedAt: null, completedAt: '2026-02-02T12:00:00Z' },
    SUCCESS[1],
  ];
  assert.equal(pf(rollup).length, 1);
});

test('H1: commit statuses (StatusContext): SUCCESS passes; PENDING/EXPECTED refuse; createdAt orders them', () => {
  const sc = (state, createdAt = '2026-02-02T10:00:00Z') => ({ __typename: 'StatusContext', context: 'pr-rules', state, createdAt });
  assert.deepEqual(pf([sc('SUCCESS'), SUCCESS[1]]), []);
  for (const st of ['PENDING', 'EXPECTED']) {
    const p = pf([sc('SUCCESS', '2026-02-02T09:00:00Z'), sc(st), SUCCESS[1]]);
    assert.equal(p.length, 1, st);
    assert.match(p[0], /未完成/);
  }
  assert.equal(pf([sc('SUCCESS', '2026-02-02T09:00:00Z'), sc('FAILURE', '2026-02-02T11:00:00Z'), SUCCESS[1]]).length, 1);
  assert.deepEqual(pf([sc('FAILURE', '2026-02-02T09:00:00Z'), sc('SUCCESS', '2026-02-02T11:00:00Z'), SUCCESS[1]]), []);
});

test('M2: only PRs whose base is main may be merged', () => {
  const p = pf(SUCCESS, { baseRefName: 'release' });
  assert.equal(p.length, 1);
  assert.match(p[0], /main/);
});

test('H1: checks are re-read right before merging; a re-run started in between refuses the merge', () => {
  const s = setup();
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  // 第一次 view 之后、合并之前,pr-rules 被重新触发(编辑描述会这样)
  state.patchOnView = { at: 2, patch: { statusCheckRollup: [SUCCESS[0], { ...SUCCESS[0], status: 'QUEUED', conclusion: null, startedAt: null }, SUCCESS[1]] } };
  writeFileSync(s.statePath, JSON.stringify(state));
  const before = originMain(s);
  const r = runScript(s, ['7']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /合并前复查/);
  assert.deepEqual(mergeCalls(s), []);
  assert.equal(originMain(s), before);
});

test('H1: a new push between the first look and the merge (headRefOid changed) refuses the merge', () => {
  const s = setup();
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  state.patchOnView = { at: 2, patch: { headRefOid: 'f'.repeat(40) } };
  writeFileSync(s.statePath, JSON.stringify(state));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(mergeCalls(s), []);
});

test('L: the fetched PR head differs from headRefOid reported by GitHub → refused', () => {
  const s = setup({ pr: { headRefOid: 'e'.repeat(40) } });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /不一致/);
  assert.deepEqual(mergeCalls(s), []);
});

test('refuses when the description fails pr-rules (validation PR whose Validated-by line is over 72 characters)', () => {
  const body = '说明。\n\nValidated-by: Codex Computer Use runs fx-run-aaaa (A) and fx-run-bbbb (B) + Claude disk check\n';
  const s = setup({ kind: 'validation', body });
  const before = originMain(s);
  const r = runScript(s, ['7']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /pr-body-trailer-too-long/);
  assert.deepEqual(mergeCalls(s), []);
  assert.equal(originMain(s), before);
});

test('refuses when the description fails pr-rules (code PR carrying Validated-by)', () => {
  const s = setup({ body: '为什么这样改。\n\nValidated-by: device-tester run=fixture-001\n' });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /pr-body-validated-by-outside-validation/);
  assert.deepEqual(mergeCalls(s), []);
});

test('--dry-run runs the checks but never calls gh pr merge', () => {
  const s = setup({ kind: 'validation' });
  const before = originMain(s);
  const r = runScript(s, ['7', '--dry-run']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /dry-run/);
  assert.match(r.stdout, /--subject/);
  assert.deepEqual(mergeCalls(s), []);
  assert.ok(ghCalls(s).length > 0, 'gh pr view was used');
  assert.equal(originMain(s), before);
});

test('M4: --dry-run does not git fetch (the refs a real run fetches stay absent)', () => {
  const s = setup({ kind: 'validation' });
  // origin 的 main 往前走一步:dry-run 若 fetch,本地 origin/main 会跟着变
  const tip = git(s.origin, 'rev-parse', 'refs/heads/main');
  const tree = git(s.origin, 'rev-parse', `${tip}^{tree}`);
  const ahead = execFileSync('git', ['commit-tree', tree, '-p', tip, '-m', 'chore: 远端新提交'], { cwd: s.origin, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'F', GIT_AUTHOR_EMAIL: 'f@example.invalid', GIT_COMMITTER_NAME: 'F', GIT_COMMITTER_EMAIL: 'f@example.invalid' } }).trim();
  git(s.origin, 'update-ref', 'refs/heads/main', ahead);
  const localBefore = git(s.work, 'rev-parse', 'refs/remotes/origin/main');
  const r = runScript(s, ['7', '--dry-run']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(git(s.work, 'rev-parse', 'refs/remotes/origin/main'), localBefore);
  assert.notEqual(localBefore, ahead);
  assert.throws(() => git(s.work, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/pr/7'));
  assert.match(r.stdout, /没有 fetch|不 fetch/);
});

test('M4: --dry-run without the PR head locally says how to fetch it and does not pass', () => {
  const s = setup({ pr: { headRefOid: 'e'.repeat(40) } });
  const r = runScript(s, ['7', '--dry-run']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /git fetch origin/);
  assert.deepEqual(mergeCalls(s), []);
});

test('usage errors exit 2 without calling gh', () => {
  const s = setup();
  for (const args of [[], ['abc'], ['7', '--auto'], ['7', '8']]) {
    const r = runScript(s, args);
    assert.equal(r.status, 2, JSON.stringify(args));
  }
  assert.deepEqual(ghCalls(s), []);
});

// ---------- 合并:参数、合并后核对 ----------

test('merges with --squash, --subject "<title> (#n)", --body-file holding the description verbatim, and --match-head-commit', () => {
  const s = setup();
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [call] = mergeCalls(s);
  assert.ok(call.includes('--squash'));
  assert.ok(!call.includes('--auto') && !call.includes('--admin'));
  assert.equal(call[call.indexOf('--subject') + 1], 'chore: 示例改动 (#7)');
  assert.equal(call[call.indexOf('--match-head-commit') + 1], state.pr.headRefOid);
  // --body-file 的字节与 PR 描述完全相同(假 gh 合并时记下了文件内容)
  const after = JSON.parse(readFileSync(s.statePath, 'utf8'));
  assert.equal(Buffer.from(after.bodyFileBase64, 'base64').toString('utf8'), CODE_BODY);
  // 合并真的落到了 origin 的 main(读盘,不是只看返回值)
  const msg = execFileSync('git', ['log', '-1', '--format=%B', 'refs/heads/main'], { cwd: s.origin, encoding: 'utf8' });
  assert.equal(msg, `chore: 示例改动 (#7)\n\n${CODE_BODY}\n`);
  assert.match(r.stdout, /一致/);
  // 临时的正文文件用完即删
  assert.ok(!existsSync(call[call.indexOf('--body-file') + 1]));
});

test('after merge: body identical → reported identical, exit 0', () => {
  const s = setup();
  const r = runScript(s, ['7']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /正文:一致/);
  assert.match(r.stdout, /--body-file 避免了硬换行/);
});

test('after merge: body hard-wrapped at 72 characters → whitespace-only difference, first difference shown, exit 0', () => {
  const s = setup({ mergeMode: 'wrap' });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /仅换行/);
  assert.match(r.stdout, /72/);
  assert.match(r.stdout, /第一处差异/);
  assert.match(r.stdout, /--body-file 没有避免硬换行/);
  // 读盘:main 上的正文确实被换行了,去掉换行后与描述一致
  const msg = git(s.origin, 'log', '-1', '--format=%B', 'refs/heads/main');
  assert.notEqual(msg, `chore: 示例改动 (#7)\n\n${CODE_BODY}`.trim());
  assert.equal(msg.replace(/\s+/g, ' '), `chore: 示例改动 (#7)\n\n${CODE_BODY}`.trim().replace(/\s+/g, ' '));
});

test('after merge: content changed → reported as a content difference, exit 3', () => {
  const s = setup({ mergeMode: 'alter' });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /内容不同/);
  assert.match(r.stdout, /第一处差异/);
});

test('after merge: validation PR whose Validated-by survives → trailer parsed, exit 0', () => {
  const s = setup({ kind: 'validation', mergeMode: 'wrap' });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Validated-by: device-tester run=fixture-001/);
  const msg = git(s.origin, 'log', '-1', '--format=%B', 'refs/heads/main');
  assert.match(msg, /Validated-by: device-tester run=fixture-001$/);
});

test('after merge: validation PR whose Validated-by got lost on main → loud warning with the no-history-rewrite remedy, exit 3', () => {
  // 描述合格(pr-rules 通过),但模拟合并后 trailer 之后多出一段(append 模式),main 上的 Validated-by 不再是 trailer
  const s = setup({ kind: 'validation', mergeMode: 'identical' });
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  state.mergeMode = 'append';
  writeFileSync(s.statePath, JSON.stringify(state));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /没有解析出.*Validated-by/);
  assert.match(r.stdout, /不改历史/);
  assert.match(r.stdout, /#56/);
});

// ---------- 纯函数 ----------

test('compareBody: identical / wrap-only (spaces turned into line breaks) / different', () => {
  const exp = `${'word '.repeat(30).trim()}\n`;
  assert.equal(compareBody(exp, exp).verdict, 'identical');
  assert.equal(compareBody(exp, exp.replace(/\n/g, '\r\n') + '\n\n').verdict, 'identical');
  const wrapped = compareBody(exp, `${'word '.repeat(14).trim()}\n${'word '.repeat(14).trim()}\nword word\n`);
  assert.equal(wrapped.verdict, 'wrap-only');
  assert.equal(wrapped.looksLike72Wrap, true);
  assert.equal(wrapped.firstDiff.line, 1);
  const diff = compareBody(exp, exp.replace('word', 'ward'));
  assert.equal(diff.verdict, 'different');
  assert.equal(diff.firstDiff.line, 1);
});

test('M3: changes in the number of spaces or indentation are content differences, not "wrap only"', () => {
  assert.equal(compareBody('A B\n', 'A  B\n').verdict, 'different');
  assert.equal(compareBody('A  B\n', 'A B\n').verdict, 'different');
  assert.equal(compareBody('A B\n', 'A\n B\n').verdict, 'different');
  assert.equal(compareBody('A\nB\n', 'A B\n').verdict, 'different', 'a line break turned into a space is not GitHub wrapping');
  assert.equal(compareBody('A B\n', 'A\nB\n').verdict, 'wrap-only');
  assert.equal(compareBody('A B\n', 'A B C\n').verdict, 'different', 'extra text at the end');
  assert.equal(compareBody('A B C\n', 'A\nB\n').verdict, 'different', 'missing text at the end');
});

test('M3: splitMessage separates the subject (CRLF normalised) from the body', () => {
  assert.deepEqual(splitMessage('标题 (#7)\r\n\r\n正文一\r\n正文二\r\n'), { subject: '标题 (#7)', body: '正文一\n正文二' });
  assert.deepEqual(splitMessage('标题 (#7)\n'), { subject: '标题 (#7)', body: '' });
});

test('M3: a long title is compared on its own; the 72-wrap heuristic only looks at the body', () => {
  const title = `chore: ${'很长的标题'.repeat(20)}`;
  const s = setup({ pr: { title }, mergeMode: 'wrap' });
  const r = runScript(s, ['7']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /标题:一致/);
  assert.match(r.stdout, /符合 GitHub 按 72/);
  assert.match(r.stdout, /--body-file 没有避免硬换行/);
});

test('M3: Validated-by trailers must match the description in count, order and value after the merge', () => {
  const body = '说明:示例。\n\nValidated-by: device-tester run=fixture-001\nValidated-by: 用户手动核对\n';
  const s = setup({ kind: 'validation', body });
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  state.mergeMode = 'swap-trailers';
  writeFileSync(s.statePath, JSON.stringify(state));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /Validated-by 与描述不一致/);
});

test('M2: after the merge the commit must be reachable from origin/main', () => {
  const s = setup();
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  state.mergeMode = 'off-main';
  writeFileSync(s.statePath, JSON.stringify(state));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /不在 origin\/main 上/);
});

test('M2: a merge commit that exists locally but is not on origin/main is still reported', () => {
  const s = setup();
  const state = JSON.parse(readFileSync(s.statePath, 'utf8'));
  state.mergeMode = 'off-main';
  state.mirrorTo = s.work; // 假 gh 合并后把那个提交也取进本地仓库,只有「是否在 main 上」能判出来
  writeFileSync(s.statePath, JSON.stringify(state));
  const r = runScript(s, ['7']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /不在 origin\/main 上/);
});

test('compareBody: emoji (surrogate pairs) before a wrapped space still count as wrap-only', () => {
  assert.equal(compareBody('🎉🎉 A B\n', '🎉🎉 A\nB\n').verdict, 'wrap-only');
  assert.equal(compareBody('🎉🎉 A B\n', '🎉🎊 A\nB\n').verdict, 'different');
});
