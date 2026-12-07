#!/usr/bin/env node
// 合并后的事后检查:推到 main 的提交里,凡是改了 docs/validation/** 或把账簿某行升为 Shipped 的,
// 完整提交信息必须能被 git interpret-trailers --parse 解析出非空 Validated-by(即它在最后一段 trailer 块里)。
// 设计见 docs/design/pr-rules-ci.md「squash 之后的 trailer」。
// 用法:node scripts/ci/check-main-trailer.mjs --before <sha> --after <sha>
//        node scripts/ci/check-main-trailer.mjs --commit <sha> [--commit <sha> ...]
//   --before 为全零、为空或本地不存在时,只检查 --after 那一个提交(并说明)。
//   退出码:0 通过、1 有提交缺 trailer、2 用法错误或检查出错。零依赖、不联网,只调用本地 git。
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { git, parseTrailers, ledgerAt, promotionsBetween, isValidation, LEDGER, TRAILER } from './check-pr-rules.mjs';

class UsageError extends Error {}

function resolveCommit(cwd, ref) {
  try { return git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim(); }
  catch { return null; }
}

function parentOf(cwd, sha) {
  return resolveCommit(cwd, `${sha}^1`);
}

function changedPaths(cwd, parent, sha) {
  // --no-renames:改名拆成删除 + 新增,新旧两个路径都算
  const out = parent
    ? git(cwd, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', parent, sha])
    : git(cwd, ['ls-tree', '-r', '-z', '--name-only', sha]);
  return out.split('\0').filter(Boolean);
}

/** 判定一个提交:{ sha, subject, verdict: 'skip'|'pass'|'fail', reasons, validatedBy } */
export function inspectMainCommit(cwd, sha) {
  const message = git(cwd, ['log', '-1', '--format=%B', sha]);
  const parent = parentOf(cwd, sha);
  const paths = changedPaths(cwd, parent, sha);
  const reasons = [];
  const records = paths.filter(isValidation);
  if (records.length) reasons.push(`改了验证记录:${records.join('、')}`);
  if (paths.includes(LEDGER)) {
    try {
      const promoted = promotionsBetween(parent ? ledgerAt(cwd, parent) : null, ledgerAt(cwd, sha));
      if (promoted.length) reasons.push(`账簿把 ${promoted.join('、')} 升为 Shipped`);
    } catch (e) {
      reasons.push(`无法解析账簿(${e.message}),无法判断是否升 Shipped,按需要 trailer 处理`);
    }
  }
  const validatedBy = parseTrailers(cwd, message).filter((t) => t.key === TRAILER && t.value !== '').map((t) => t.value);
  const verdict = reasons.length === 0 ? 'skip' : validatedBy.length ? 'pass' : 'fail';
  return { sha, subject: message.split('\n')[0], verdict, reasons, validatedBy };
}

/** before/after:一次 push 的范围;或 commits:明确列出的提交。 */
export function checkMainTrailers({ cwd = process.cwd(), before = '', after = 'HEAD', commits = null } = {}) {
  let top;
  try { top = git(cwd, ['rev-parse', '--show-toplevel']).trim(); }
  catch { throw new UsageError(`不在 git 仓库里:${cwd}`); }
  let shas;
  let note = '';
  if (commits) {
    shas = commits.map((c) => resolveCommit(top, c) ?? (() => { throw new UsageError(`找不到提交:${c}`); })());
  } else {
    const afterSha = resolveCommit(top, after);
    if (!afterSha) throw new UsageError(`找不到提交:${after}(需要 fetch-depth: 0)`);
    const beforeSha = before && !/^0+$/.test(before) ? resolveCommit(top, before) : null;
    if (beforeSha) {
      shas = git(top, ['rev-list', '--reverse', `${beforeSha}..${afterSha}`]).split('\n').filter(Boolean);
    } else {
      shas = [afterSha];
      note = `push 的起点「${before || '(空)'}」不存在或是首次 push,只检查推上来的头提交 ${afterSha.slice(0, 7)}。`;
    }
  }
  const results = shas.map((s) => inspectMainCommit(top, s));
  return { commits: results, note, ok: results.every((c) => c.verdict !== 'fail') };
}

// ---------- CLI ----------

const USAGE = '用法:node scripts/ci/check-main-trailer.mjs --before <sha> --after <sha> | --commit <sha> [--commit <sha> ...]';
const escData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const REMEDY = `不要改写 main 的历史(不 force-push、不 revert 重提)。补救:在随后的验证记录 PR 描述里(或 issue #56、该 PR 的评论里)` +
  `写明「提交 <sha> 缺 ${TRAILER} trailer,真实验证来源是 <角色> run=<运行 ID>」。以后合并验证记录 PR 时,` +
  `PR 描述最后一段必须是 ${TRAILER} trailer 块;合并只走 npm run merge:pr(先 --dry-run,用户同意后由调度者执行)。`;

function parseArgs(argv) {
  const opts = { before: '', after: null, commits: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} 需要一个值`);
      return v;
    };
    // --before 可以是空串(首次 push 时 github.event.before 可能为空),但不能是下一个参数
    if (a === '--before') { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new UsageError('--before 需要一个值'); opts.before = v; }
    else if (a === '--after') opts.after = val();
    else if (a === '--commit') opts.commits.push(val());
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new UsageError(`未知参数:${a}`);
  }
  if (!opts.help && !opts.after && opts.commits.length === 0) throw new UsageError('需要 --after 或 --commit');
  return opts;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  if (opts.help) { console.log(USAGE); return 0; }
  let r;
  try {
    r = checkMainTrailers({ cwd: process.cwd(), before: opts.before, after: opts.after ?? 'HEAD', commits: opts.commits.length ? opts.commits : null });
  } catch (e) {
    console.error(e instanceof UsageError ? `${e.message}\n${USAGE}` : `检查出错:${e.message}`);
    return 2;
  }
  const gha = env.GITHUB_ACTIONS === 'true';
  if (r.note) console.log(r.note);
  const summary = [`## main-trailer:${r.ok ? '通过' : '有提交缺 Validated-by trailer'}`, ''];
  if (r.note) summary.push(`> ${r.note}`, '');
  for (const c of r.commits) {
    const tag = { skip: '跳过', pass: '通过', fail: '失败' }[c.verdict];
    const line = `${tag} ${c.sha.slice(0, 7)}「${c.subject}」${c.reasons.length ? `:${c.reasons.join(';')}` : ''}` +
      (c.verdict === 'pass' ? `;${TRAILER}: ${c.validatedBy.join(' / ')}` : '');
    console.log(line);
    summary.push(`- ${line}`);
    if (c.verdict === 'fail') {
      const msg = `提交 ${c.sha.slice(0, 7)}「${c.subject}」${c.reasons.join(';')},但完整提交信息的最后一段没有非空的 ${TRAILER} trailer` +
        `(git interpret-trailers --parse 解析不到)。${REMEDY}`;
      console.log(`  ${msg}`);
      summary.push(`  - ${msg}`);
      if (gha) console.log(`::error title=${escProp('main-trailer: 缺 Validated-by')}::${escData(msg)}`);
    }
  }
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  return r.ok ? 0 : 1;
}

const invokedDirectly = (() => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) process.exitCode = main();
