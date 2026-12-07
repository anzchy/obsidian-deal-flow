#!/usr/bin/env node
// squash 合并辅助:前置检查 → pr-rules 校验描述 → gh pr merge --squash(显式 --subject 与 --body-file)→ 合并后核对 main 上的提交。
// 设计见 docs/design/pr-rules-ci.md「GitHub 对 squash 正文的硬换行」。
// 用法:node scripts/ci/squash-merge.mjs <PR 号> [--dry-run]     (npm run merge:pr -- <PR 号> [--dry-run])
//   --dry-run:只做前置检查与描述校验,不合并。
//   **运行它(不带 --dry-run)就会合并**:合并的决定由用户做,调度者经用户同意后才运行;本脚本没有「自动合并」模式(不用 --auto/--admin)。
//   退出码:0 已合并且核对无误(或 dry-run 通过);1 前置检查或描述校验不过,没有合并;
//          2 用法错误或 gh/git 出错;3 已合并,但合并后核对发现问题(看输出里的补救办法,不改历史)。
//   零依赖;不联网,只调用本地 git 与 gh(gh 自己访问 GitHub);不改仓库设置。
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPrRules, parseTrailers, git, TRAILER, MAX_TRAILER_LINE } from './check-pr-rules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_SCRIPT = join(HERE, 'check-pr-rules.mjs');
export const REQUIRED_CHECKS = ['pr-rules', 'check'];
const VIEW_FIELDS = 'number,title,body,state,mergeable,isDraft,statusCheckRollup,headRefOid,baseRefName,labels';
const USAGE = '用法:node scripts/ci/squash-merge.mjs <PR 号> [--dry-run]   (npm run merge:pr -- <PR 号> [--dry-run])';

class UsageError extends Error {}

function gh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`运行 gh 失败:${r.error.message}`);
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} 失败(退出码 ${r.status}):${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}
const ghJson = (n, fields) => JSON.parse(gh(['pr', 'view', String(n), '--json', fields]));

// ---------- 前置检查 ----------

const checkName = (c) => c.name ?? c.context ?? '';
const checkTime = (c) => c.startedAt ?? c.completedAt ?? '';
const checkOk = (c) => (c.__typename === 'StatusContext' || c.state !== undefined && c.conclusion === undefined)
  ? c.state === 'SUCCESS'
  : c.status === 'COMPLETED' && c.conclusion === 'SUCCESS';
const checkState = (c) => c.conclusion || c.state || c.status || '未知';

/** 返回拒绝理由列表(空 = 可以合并)。每个必需检查取最近一次运行(startedAt 最大)。 */
export function preflight(pr) {
  const problems = [];
  if (pr.state !== 'OPEN') problems.push(`PR 状态是 ${pr.state},不是 OPEN。`);
  if (pr.isDraft) problems.push('PR 还是草稿:先由作者转为可审阅(gh pr ready),合并的决定由用户做。');
  if (pr.mergeable === 'UNKNOWN') problems.push('GitHub 还在计算能否合并(mergeable = UNKNOWN),稍后重试。');
  else if (pr.mergeable !== 'MERGEABLE') problems.push(`PR 不可合并(mergeable = ${pr.mergeable}):先解决冲突。`);
  const rollup = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  for (const name of REQUIRED_CHECKS) {
    const runs = rollup.filter((c) => checkName(c) === name).sort((a, b) => checkTime(a).localeCompare(checkTime(b)));
    const latest = runs[runs.length - 1];
    if (!latest) problems.push(`没有找到检查 ${name}:合并前必须看到 ${REQUIRED_CHECKS.join(' 与 ')} 通过(gh pr checks)。`);
    else if (!checkOk(latest)) problems.push(`检查 ${name} 没有通过(${checkState(latest)}):合并前必须看到它成功。`);
  }
  return problems;
}

// ---------- 合并后核对 ----------

const normalize = (s) => s.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const chars = (s) => [...s].length;

/**
 * 比较期望的提交信息与 main 上实际的提交信息(先统一 CRLF、去掉末尾空白,与 git 一致)。
 * verdict:identical | whitespace-only(去掉换行与空白差异后一致)| different。
 * looksLike72Wrap:仅空白差异,且实际每行都不超过 72 个字符、期望里有超过 72 的行。
 */
export function compareMessage(expected, actual) {
  const e = normalize(expected);
  const a = normalize(actual);
  if (e === a) return { verdict: 'identical', firstDiff: null, looksLike72Wrap: false };
  const el = e.split('\n');
  const al = a.split('\n');
  let i = 0;
  while (i < el.length && i < al.length && el[i] === al[i]) i++;
  const firstDiff = { line: i + 1, expected: el[i] ?? '(没有这一行)', actual: al[i] ?? '(没有这一行)' };
  if (collapse(e) !== collapse(a)) return { verdict: 'different', firstDiff, looksLike72Wrap: false };
  const looksLike72Wrap = al.every((l) => chars(l) <= MAX_TRAILER_LINE) && el.some((l) => chars(l) > MAX_TRAILER_LINE);
  return { verdict: 'whitespace-only', firstDiff, looksLike72Wrap };
}

export const expectedMessage = (subject, body) => (body.trim() === '' ? subject : `${subject}\n\n${body}`);

// ---------- 主流程 ----------

function parseArgs(argv) {
  const opts = { dryRun: false };
  for (const a of argv) {
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (/^[1-9]\d*$/.test(a) && opts.number === undefined) opts.number = Number(a);
    else throw new UsageError(`不认识的参数:${a}`);
  }
  if (!opts.help && opts.number === undefined) throw new UsageError('需要 PR 号');
  return opts;
}

function fetchRefs(cwd, n, base) {
  git(cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, `+refs/pull/${n}/head:refs/remotes/origin/pr/${n}`]);
}

export function run({ number, dryRun = false, cwd = process.cwd(), log = console.log } = {}) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  const pr = ghJson(number, VIEW_FIELDS);
  log(`PR #${number}:${pr.title}`);

  const problems = preflight(pr);
  if (problems.length) {
    log(`\n拒绝合并(前置检查没过):`);
    problems.forEach((p, i) => log(`  ${i + 1}. ${p}`));
    return 1;
  }
  log('前置检查:OPEN、不是草稿、可合并、pr-rules 与 check 最近一次都成功。');

  fetchRefs(top, number, pr.baseRefName);
  const localHead = git(top, ['rev-parse', `refs/remotes/origin/pr/${number}`]).trim();
  if (localHead !== pr.headRefOid) {
    log(`\n拒绝合并:取到的 PR 头 ${localHead.slice(0, 7)} 与 GitHub 报告的 ${pr.headRefOid.slice(0, 7)} 不一致(刚有新推送?),稍后重试。`);
    return 1;
  }

  const tmp = mkdtempSync(join(tmpdir(), 'squash-merge-'));
  try {
    const bodyFile = join(tmp, 'pr-body.md');
    const body = pr.body ?? '';
    writeFileSync(bodyFile, body); // 原样写入,不改换行、不加结尾换行
    const labels = JSON.stringify((pr.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)));
    const base = `refs/remotes/origin/${pr.baseRefName}`;
    log('\n用 check-pr-rules.mjs 校验(与 CI 相同的规则,含 PR 描述):');
    const rules = spawnSync(process.execPath, [RULES_SCRIPT, '--base', base, '--head', pr.headRefOid, '--labels-json', labels, '--pr-body-file', bodyFile],
      { cwd: top, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '' } });
    log((rules.stdout + rules.stderr).trimEnd().split('\n').map((l) => `  │ ${l}`).join('\n'));
    if (rules.status !== 0) {
      log(`\n拒绝合并:pr-rules 没通过(退出码 ${rules.status})。改好 PR 描述或提交后重跑。`);
      return rules.status === 2 ? 2 : 1;
    }
    const { category } = checkPrRules({ cwd: top, base, head: pr.headRefOid, labels: JSON.parse(labels), prBody: body });

    const subject = `${pr.title} (#${number})`;
    const mergeArgs = ['pr', 'merge', String(number), '--squash', '--subject', subject, '--body-file', bodyFile, '--match-head-commit', pr.headRefOid];
    if (dryRun) {
      log(`\ndry-run:检查都通过,没有合并。真正合并时会执行:\n  gh ${mergeArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
      return 0;
    }

    log(`\n合并:gh pr merge ${number} --squash --subject … --body-file …(PR 描述原样)--match-head-commit ${pr.headRefOid.slice(0, 7)}`);
    log(gh(mergeArgs).trimEnd());

    const after = ghJson(number, 'state,mergeCommit');
    const oid = after.mergeCommit?.oid;
    if (after.state !== 'MERGED' || !oid) throw new Error(`gh 报告合并完成,但 PR 状态是 ${after.state}、合并提交为空`);
    git(top, ['fetch', '--quiet', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`]);
    const actual = git(top, ['log', '-1', '--format=%B', oid]);
    return verify({ top, oid, subject, body, actual, category, number, log });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function verify({ top, oid, subject, body, actual, category, number, log }) {
  let bad = false;
  log(`\n合并报告:main 上的提交 ${oid.slice(0, 7)}(分类 ${category})`);
  const actualSubject = actual.split('\n')[0];
  if (actualSubject === subject) log(`- 标题:一致(${subject})`);
  else { bad = true; log(`- 标题:不一致\n    期望:${subject}\n    实际:${actualSubject}`); }

  const cmp = compareMessage(expectedMessage(subject, body), actual);
  const diff = cmp.firstDiff ? `\n    第一处差异在第 ${cmp.firstDiff.line} 行:\n      期望:${cmp.firstDiff.expected}\n      实际:${cmp.firstDiff.actual}` : '';
  if (cmp.verdict === 'identical') log('- 正文:一致(与 PR 描述逐字相同)');
  else if (cmp.verdict === 'whitespace-only') {
    log(`- 正文:仅换行(空白)不同,去掉换行后内容一致${cmp.looksLike72Wrap ? `;符合 GitHub 按 ${MAX_TRAILER_LINE} 个字符硬换行` : ''}。${diff}`);
  } else { bad = true; log(`- 正文:内容不同(去掉换行后仍不一致)。${diff}`); }
  // 回填设计稿「没验证的」:显式 --body-file 能否避免 GitHub 的 72 字符硬换行(只有描述里有长行时才看得出来)
  const longLines = normalize(body).split('\n').filter((l) => chars(l) > MAX_TRAILER_LINE).length;
  if (longLines > 0 && cmp.verdict === 'identical') log(`- 硬换行:描述里有 ${longLines} 行超过 ${MAX_TRAILER_LINE} 个字符,main 上原样保留——这次 --body-file 避免了硬换行。`);
  else if (longLines > 0 && cmp.looksLike72Wrap) log(`- 硬换行:描述里有 ${longLines} 行超过 ${MAX_TRAILER_LINE} 个字符,main 上被换行——这次 --body-file 没有避免硬换行。`);

  const trailers = parseTrailers(top, actual);
  const validatedBy = trailers.filter((t) => t.key === TRAILER && t.value !== '');
  log(`- trailer(git interpret-trailers --parse):${trailers.length ? trailers.map((t) => `${t.key}: ${t.value}`).join(' | ') : '无'}`);
  if (category === 'validation-record' && validatedBy.length === 0) {
    bad = true;
    log(`\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n验证记录 PR #${number} 合并后,main 上的提交 ${oid.slice(0, 7)} 没有解析出 ${TRAILER} trailer。\n` +
      `补救:不改历史(不 force-push、不 revert 重提)。在 issue #56 与 PR #${number} 的评论里记录「提交 ${oid.slice(0, 7)} 的 ${TRAILER} 不是真 trailer,` +
      `真实验证来源是 …」;main-trailer 检查会在这次 push 上报红,属预期。\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!`);
  }
  if (category !== 'validation-record' && validatedBy.length > 0) {
    bad = true;
    log(`- 警告:这不是验证记录 PR,main 上的提交却带 ${TRAILER} trailer。不改历史;在 PR #${number} 评论里说明。`);
  }
  log(bad ? '\n结论:已合并,但核对发现问题(见上)。' : '\n结论:已合并,核对无误。');
  return bad ? 3 : 0;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  if (opts.help) { console.log(USAGE); return 0; }
  try { return run({ number: opts.number, dryRun: opts.dryRun }); }
  catch (e) { console.error(`出错:${e.message}`); return 2; }
}

const invokedDirectly = (() => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) process.exitCode = main();
