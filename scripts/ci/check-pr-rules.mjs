#!/usr/bin/env node
// 检查 PR 是否守「代码 PR 与验证记录 PR 分开」的规则(设计见 docs/design/pr-rules-ci.md)。
// 用法:node scripts/ci/check-pr-rules.mjs [--base <ref>] [--head <ref>] [--labels <a,b>]
//   默认 --base origin/main --head HEAD。退出码:0 通过、1 有违规、2 用法错误。
//   环境变量 GITHUB_ACTIONS=true 时同时输出 ::error 注解。零依赖、不联网,只调用本地 git。
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LEDGER = 'docs/feature-ledger.md';
const VALIDATION_DIR = 'docs/validation/';
const CODE_DIRS = ['src/', 'tests/', 'scripts/', '.claude/', '.github/'];
const TRAILER = 'Validated-by';
const EXEMPT_LABEL = 'rules-exempt';
// 只用来「发现」写错的 Validated-by(大小写、空格、下划线、等号);真正的 trailer 由 git 解析
const LOOKALIKE = /^\s*validated[\s_-]*by\s*[:=]/i;

class UsageError extends Error {}

function git(cwd, args, input) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

const isValidation = (p) => p.startsWith(VALIDATION_DIR);
const isLedger = (p) => p === LEDGER;

// ---------- 改动文件 ----------

function changedFiles(cwd, base, head) {
  // -z:路径原样输出(中文文件名不会被转义加引号);R/C 行带新旧两个路径
  const out = git(cwd, ['diff', '--name-status', '-z', '-M', `${base}...${head}`]);
  const parts = out.split('\0');
  const files = []; // { status, path }
  for (let i = 0; i < parts.length && parts[i] !== '';) {
    const status = parts[i++];
    if (status[0] === 'R' || status[0] === 'C') {
      const from = parts[i++]; const to = parts[i++];
      files.push({ status: 'D', path: from, renamedTo: to }, { status: 'A', path: to, renamedFrom: from });
    } else {
      files.push({ status: status[0], path: parts[i++] });
    }
  }
  return files;
}

export function classify(paths) {
  if (paths.length === 0) return 'ledger-only';
  const hasValidation = paths.some(isValidation);
  const hasOther = paths.some((p) => !isValidation(p) && !isLedger(p));
  if (hasValidation && hasOther) return 'mixed';
  if (hasValidation) return 'validation-record';
  if (hasOther) return 'code';
  return 'ledger-only';
}

// ---------- 提交与 trailer ----------

function commitsOf(cwd, base, head) {
  const out = git(cwd, ['log', '--no-merges', '--format=%H%x00%B%x1e', `${base}..${head}`]);
  return out.split('\x1e').map((s) => s.replace(/^\n/, '')).filter((s) => s.includes('\0')).map((s) => {
    const [sha, ...rest] = s.split('\0');
    return { sha: sha.trim(), message: rest.join('\0') };
  });
}

function parseTrailers(cwd, message) {
  // git 自己的 trailer 解析器;--no-divider 与 git 解析提交信息的方式一致(正文里的 --- 不截断)
  const out = git(cwd, ['interpret-trailers', '--parse', '--no-divider'], message);
  const trailers = [];
  for (const line of out.split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    trailers.push({ key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return trailers;
}

function inspectCommit(cwd, c) {
  const trailers = parseTrailers(cwd, c.message);
  const exact = trailers.filter((t) => t.key === TRAILER);
  const lookalikes = c.message.split('\n').filter((l) => LOOKALIKE.test(l));
  return {
    ...c,
    subject: c.message.split('\n')[0],
    validatedBy: exact.filter((t) => t.value !== '').map((t) => t.value),
    emptyValidatedBy: exact.some((t) => t.value === ''),
    malformed: lookalikes.length > exact.length ? lookalikes.map((l) => l.trim()) : [],
  };
}

// ---------- 账簿 ----------

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}
const isTableLine = (l) => l.trim().startsWith('|');
const isDelimiter = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
const clean = (cell) => cell.replace(/`/g, '').trim();

const STATUS_VALUE = /^(Shipped|Partial|Stub|Absent|Unknown)/;

/**
 * 返回 Map<ID, 状态>。表头同时有「ID」与「状态」列的表是功能表,列位置以表头为准。
 * 有「ID」列却没有「状态」列的表(如「不做」):只要有任何一格像状态值,就当作状态列丢了,fail-closed;
 * 否则跳过。没有「ID」列的表(状态枚举表、写法表)跳过。无法可靠解析时抛错。
 */
export function parseLedger(text) {
  const lines = text.split('\n');
  const map = new Map();
  let tables = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!isTableLine(lines[i]) || !isDelimiter(lines[i + 1] ?? '')) continue;
    const header = splitRow(lines[i]).map(clean);
    const idCol = header.indexOf('ID');
    if (idCol === -1) { i++; continue; }
    const statusCol = header.indexOf('状态');
    if (statusCol === -1) {
      let j = i + 2;
      for (; j < lines.length && isTableLine(lines[j]); j++) {
        if (splitRow(lines[j]).some((c) => STATUS_VALUE.test(clean(c)))) {
          throw new Error(`第 ${i + 1} 行的表有「ID」列但没有「状态」列,而第 ${j + 1} 行有状态值`);
        }
      }
      i = j - 1;
      continue;
    }
    tables++;
    let j = i + 2;
    for (; j < lines.length && isTableLine(lines[j]); j++) {
      const cells = splitRow(lines[j]);
      if (cells.length !== header.length) {
        throw new Error(`第 ${j + 1} 行有 ${cells.length} 格,表头有 ${header.length} 格`);
      }
      const id = clean(cells[idCol]);
      if (!id) throw new Error(`第 ${j + 1} 行的 ID 为空`);
      if (map.has(id)) throw new Error(`ID ${id} 重复(第 ${j + 1} 行)`);
      map.set(id, clean(cells[statusCol]));
    }
    i = j - 1;
  }
  if (tables === 0) throw new Error('没有找到任何带「ID」列的功能表');
  return map;
}

const isShipped = (s) => /^Shipped/.test(s ?? '');

function ledgerAt(cwd, ref) {
  try {
    return git(cwd, ['show', `${ref}:${LEDGER}`]);
  } catch {
    return null; // 该版本没有账簿
  }
}

function promotions(cwd, base, head) {
  const mergeBase = git(cwd, ['merge-base', base, head]).trim();
  const before = ledgerAt(cwd, mergeBase);
  const after = ledgerAt(cwd, head);
  const a = before === null ? new Map() : parseLedger(before);
  const b = after === null ? new Map() : parseLedger(after);
  return [...b].filter(([id, s]) => isShipped(s) && !isShipped(a.get(id))).map(([id]) => id);
}

// ---------- 主检查 ----------

export function checkPrRules({ cwd = process.cwd(), base = 'origin/main', head = 'HEAD', labels = [] } = {}) {
  for (const ref of [base, head]) {
    try { git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); }
    catch { throw new UsageError(`找不到提交:${ref}(CI 里需要 fetch-depth: 0;本地先 git fetch origin)`); }
  }
  const files = changedFiles(cwd, base, head);
  const paths = [...new Set(files.map((f) => f.path))];
  const category = classify(paths);
  const commits = commitsOf(cwd, base, head).map((c) => inspectCommit(cwd, c));
  const violations = [];
  const add = (rule, message, extra = {}) => violations.push({ rule, message, ...extra });
  const short = (sha) => sha.slice(0, 7);

  if (category === 'mixed') {
    const validation = paths.filter(isValidation);
    const other = paths.filter((p) => !isValidation(p) && !isLedger(p));
    const code = other.filter((p) => CODE_DIRS.some((d) => p.startsWith(d)));
    add('mixed',
      `同一个 PR 里既有验证记录(${validation.join('、')})又有其它改动(${other.join('、')})。` +
      (code.length ? `其中 ${code.join('、')} 属于代码,不能出现在验证记录 PR 里。` : '') +
      '拆成两个 PR:代码 PR 先 squash 合并;验证记录 PR 随后开(分支 docs/validation-<主题>),记录里引用代码 PR 的 squash 提交号。',
      { file: validation[0] });
  }

  if (category === 'validation-record') {
    for (const c of commits) {
      if (c.validatedBy.length === 0) {
        add('validated-by-missing',
          `提交 ${short(c.sha)}「${c.subject}」没有非空的 ${TRAILER} trailer。验证记录 PR 的每个提交都要带,` +
          `例如 git commit --amend --trailer "${TRAILER}: <角色> run=<运行 ID>"。`, { commit: c.sha });
      }
    }
    for (const f of files.filter((x) => isValidation(x.path) && !x.path.endsWith('.md'))) {
      add('validation-not-md', `${f.path} 不是 .md;docs/validation/ 下只放 Markdown 记录。`, { file: f.path });
    }
  }

  if (category === 'code') {
    for (const c of commits.filter((x) => x.validatedBy.length > 0 || x.emptyValidatedBy)) {
      add('validated-by-in-code',
        `提交 ${short(c.sha)}「${c.subject}」带 ${TRAILER} trailer,但这是代码 PR。${TRAILER} 是验证者的标志:` +
        '去掉它;真机记录走单独的验证记录 PR。', { commit: c.sha });
    }
  }

  for (const c of commits.filter((x) => x.malformed.length > 0)) {
    add('validated-by-malformed',
      `提交 ${short(c.sha)}「${c.subject}」里有看起来像 ${TRAILER} 但不是 trailer 的行:${c.malformed.join(' / ')}。` +
      `写法必须是提交信息末尾 trailer 块里的「${TRAILER}: <值>」(大小写一致、连字符、冒号,后面不再有正文)。`,
      { commit: c.sha });
  }
  for (const c of commits.filter((x) => x.emptyValidatedBy && category !== 'code')) {
    add('validated-by-malformed', `提交 ${short(c.sha)}「${c.subject}」的 ${TRAILER} 值为空。`, { commit: c.sha });
  }

  if (paths.includes(LEDGER)) {
    let promoted = [];
    try {
      promoted = promotions(cwd, base, head);
    } catch (e) {
      add('ledger-unparseable', `无法解析账簿 ${LEDGER}:${e.message}。为了不放过状态升级,检查按失败处理。`, { file: LEDGER });
    }
    const recordTouched = files.some((f) => isValidation(f.path) && (f.status === 'A' || f.status === 'M'));
    if (promoted.length && !(category === 'validation-record' && recordTouched)) {
      add('shipped-outside-validation',
        `账簿把 ${promoted.join('、')} 升为 Shipped,但这不是带新增或修改 docs/validation/ 记录的验证记录 PR(当前分类:${category})。` +
        '实施者不能自己出 Shipped:代码 PR 里最多 Partial;升级 Shipped 走验证记录 PR,同一 PR 附真机记录。',
        { file: LEDGER });
    }
  }

  const exempt = labels.includes(EXEMPT_LABEL);
  return { category, files: paths, commits: commits.length, violations, exempt, ok: exempt || violations.length === 0 };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const opts = { base: 'origin/main', head: 'HEAD', labels: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} 需要一个值`);
      return v;
    };
    if (a === '--base') opts.base = val();
    else if (a === '--head') opts.head = val();
    else if (a === '--labels') opts.labels = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') throw new UsageError('');
    else throw new UsageError(`未知参数:${a}`);
  }
  return opts;
}

const USAGE = '用法:node scripts/ci/check-pr-rules.mjs [--base <ref>] [--head <ref>] [--labels <a,b>]';
const escData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error([e.message, USAGE].filter(Boolean).join('\n')); return 2; }
  let r;
  try { r = checkPrRules({ ...opts, cwd: process.cwd() }); }
  catch (e) {
    console.error(e instanceof UsageError ? `${e.message}\n${USAGE}` : `检查出错:${e.message}`);
    return 2;
  }
  const gha = env.GITHUB_ACTIONS === 'true';
  console.log(`PR 规则检查:${opts.base}...${opts.head}`);
  console.log(`分类:${r.category}(${r.files.length} 个文件,${r.commits} 个提交,不含合并提交)`);
  if (r.violations.length) {
    console.log(`\n违规 ${r.violations.length} 条:`);
    r.violations.forEach((v, i) => {
      const where = v.file ? ` [${v.file}]` : v.commit ? ` [${v.commit.slice(0, 7)}]` : '';
      console.log(`  ${i + 1}. (${v.rule})${where} ${v.message}`);
      if (gha && !r.exempt) {
        const props = [v.file && `file=${escProp(v.file)}`, `title=${escProp(`pr-rules: ${v.rule}`)}`].filter(Boolean).join(',');
        console.log(`::error ${props}::${escData(v.message)}`);
      }
    });
  }
  if (r.exempt) {
    const msg = `已豁免:PR 带有 ${EXEMPT_LABEL} 标签,以上规则不阻止合并。豁免原因必须写进 PR 描述;只有用户可以加这个标签。`;
    console.log(`\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n${msg}\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!`);
    if (gha) console.log(`::warning title=${escProp('pr-rules: 已豁免')}::${escData(msg)}`);
    return 0;
  }
  if (r.violations.length) {
    console.log('\n规则见 docs/design/pr-rules-ci.md。');
    return 1;
  }
  console.log('通过。');
  return 0;
}

const invokedDirectly = (() => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) process.exitCode = main();
