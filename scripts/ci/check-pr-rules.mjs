#!/usr/bin/env node
// 检查 PR 是否守「代码 PR 与验证记录 PR 分开」的规则(设计见 docs/design/pr-rules-ci.md)。
// 用法:node scripts/ci/check-pr-rules.mjs [--base <ref>] [--head <ref>] [--labels <a,b> | --labels-json <JSON 数组>] [--pr-body-file <路径>]
//   --pr-body-file:PR 描述(squash 后就是 main 上的提交正文);不传则跳过描述检查。--help 打印用法并以 0 退出
//   (workflow 靠 --help 里有没有 --pr-body-file 判断 base 上的脚本是否支持它)。
//   默认 --base origin/main --head HEAD。退出码:0 通过、1 有违规、2 用法错误或检查出错。
//   GITHUB_ACTIONS=true 时输出 ::error 注解;有 GITHUB_STEP_SUMMARY 时把结果写进 job 摘要。
//   零依赖、不联网,只调用本地 git;git 的行为相关配置在命令行里钉死,不受用户配置影响。
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LEDGER = 'docs/feature-ledger.md';
const VALIDATION_DIR = 'docs/validation/';
const CODE_DIRS = ['src/', 'tests/', 'scripts/', '.claude/', '.github/'];
const RULE_PATHS = ['scripts/ci/', '.github/workflows/'];
export const TRAILER = 'Validated-by';
const EXEMPT_LABEL = 'rules-exempt';
export const STATUSES = ['Shipped', 'Partial', 'Stub', 'Absent', 'Unknown'];
// 只用来「发现」写错的 Validated-by(大小写、空格、下划线、等号);真正的 trailer 由 git 解析
export const LOOKALIKE = /^\s*validated[\s_-]*by\s*[:=]/i;
// 钉死会改变输出的配置:用户的 diff.relative、diff.renames=copies、trailer.separators 等都不生效
const GIT_PINNED = [
  '-c', 'diff.renames=true', '-c', 'diff.relative=false', '-c', 'diff.noprefix=false', '-c', 'diff.external=',
  '-c', 'core.quotepath=false', '-c', 'core.commentChar=#', '-c', 'color.ui=false', '-c', 'log.showSignature=false',
  '-c', 'trailer.separators=:', '-c', 'i18n.logOutputEncoding=UTF-8',
];

class UsageError extends Error {}

export function git(cwd, args, input) {
  return execFileSync('git', [...GIT_PINNED, ...args], {
    cwd, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export const isValidation = (p) => p.startsWith(VALIDATION_DIR);
const isLedger = (p) => p === LEDGER;

// ---------- 改动文件 ----------

/** [{ status: 'A'|'M'|'D'|'R'|'T'..., path, oldPath?, srcBlob, dstBlob }] */
function changedFiles(cwd, base, head) {
  // --raw --no-abbrev:带新旧 blob,判断内容是否真的变了;-z:路径原样(中文不转义);重命名保留为 R
  const out = git(cwd, ['diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '-M', `${base}...${head}`]);
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length && parts[i] !== '';) {
    const meta = parts[i++].replace(/^:/, '').split(' '); // srcMode dstMode srcBlob dstBlob status
    const status = meta[4][0];
    const dstMode = meta[1]; const srcBlob = meta[2]; const dstBlob = meta[3];
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i++]; const path = parts[i++];
      files.push({ status, path, oldPath, dstMode, srcBlob, dstBlob });
    } else {
      files.push({ status, path: parts[i++], dstMode, srcBlob, dstBlob });
    }
  }
  return files;
}

const touchedPaths = (files) => [...new Set(files.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path])))];

export function classify(paths) {
  if (paths.length === 0) return 'ledger-only';
  const hasValidation = paths.some(isValidation);
  const hasOther = paths.some((p) => !isValidation(p) && !isLedger(p));
  if (hasValidation && hasOther) return 'mixed';
  if (hasValidation) return 'validation-record';
  if (hasOther) return 'code';
  return 'ledger-only';
}

const REGULAR_FILE = new Set(['100644', '100755']); // 软链接 120000、子模块 160000 不算记录

/** 能作为「升 Shipped 的证据」的记录:head 里的普通文件,其内容在 merge-base 的 docs/validation/ 里从没出现过。 */
function newRecordFiles(cwd, mergeBase, files) {
  const zero = /^0+$/;
  const candidates = files.filter((f) => isValidation(f.path) && f.status !== 'D' && !zero.test(f.dstBlob) && REGULAR_FILE.has(f.dstMode));
  if (candidates.length === 0) return [];
  const baseBlobs = new Set(
    git(cwd, ['ls-tree', '-r', '-z', mergeBase, '--', VALIDATION_DIR]).split('\0').filter(Boolean)
      .map((l) => l.split(/\s+/)[2]),
  );
  return candidates.filter((f) => !baseBlobs.has(f.dstBlob)).map((f) => f.path);
}

// ---------- 提交与 trailer ----------

function commitsOf(cwd, base, head) {
  // -z:提交之间用 NUL 分隔(提交信息里不可能有 NUL);每条第一行是「提交号 父提交...」,其余是完整信息
  // 第一行用制表符分隔:提交号、作者邮箱、父提交(空格分隔)
  const out = git(cwd, ['log', '-z', '--format=%H%x09%ae%x09%P%n%B', `${base}..${head}`]);
  return out.split('\0').filter((s) => s.trim() !== '').map((s) => {
    const nl = s.indexOf('\n');
    const [sha, author, parentList = ''] = s.slice(0, nl).split('\t');
    const parents = parentList.trim().split(' ').filter(Boolean);
    return { sha: sha.trim(), author: author.toLowerCase(), merge: parents.length > 1, message: s.slice(nl + 1) };
  });
}

export function parseTrailers(cwd, message) {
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
  const exact = parseTrailers(cwd, c.message).filter((t) => t.key === TRAILER);
  const lookalikes = c.message.split('\n').filter((l) => LOOKALIKE.test(l));
  return {
    ...c,
    subject: c.message.split('\n')[0],
    validatedBy: exact.filter((t) => t.value !== '').map((t) => t.value),
    hasTrailer: exact.length > 0,
    emptyValidatedBy: exact.some((t) => t.value === ''),
    malformed: lookalikes.length > exact.length ? lookalikes.map((l) => l.trim()) : [],
  };
}

// ---------- 账簿 ----------

// 表格行:分隔行每格是 :?-+:?(至少一个短横线),行首行尾的 | 可有可无;表体在第一行不含 | 的行结束(见 readTables)。
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !/(^|[^\\])(\\\\)*\\\|$/.test(s)) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}
const isDelimiter = (l) => l.includes('|') && splitRow(l).every((c) => /^:?-+:?$/.test(c));
// 去掉 Markdown 修饰(代码、粗体、斜体、删除线)与空白
const clean = (cell) => cell.replace(/[`*_~]/g, '').trim();
const ENUM_TABLE = ['状态', '含义']; // 账簿开头定义状态枚举的表,值就是状态词,但不是功能行
// 状态格只允许成对的修饰包住整个词:`x`、**x**、__x__、*x*、_x_、~~x~~(可嵌套);`Ship*ped` 这类不完整修饰不认
const WRAP = /^(`|\*\*|__|~~|\*|_)(.+)\1$/;
function unwrap(cell) {
  let c = cell.trim();
  for (let m = c.match(WRAP); m; m = c.match(WRAP)) c = m[2].trim();
  return c;
}
const looksLikeStatus = (cell) => STATUSES.some((s) => unwrap(cell).toLowerCase() === s.toLowerCase()) || STATUSES.some((s) => clean(cell).toLowerCase() === s.toLowerCase());

export function normalizeStatus(cell, where) {
  const c = unwrap(cell);
  const hit = STATUSES.find((s) => s.toLowerCase() === c.toLowerCase());
  if (!hit) throw new Error(`${where}的状态「${cell}」不是 ${STATUSES.join('/')} 之一(只允许成对的修饰包住整个词,去掉后必须正好是枚举值)`);
  return hit;
}

/**
 * 读出账簿里的所有表格(不做内容校验)。
 * - 表头:含 `|` 的行,下一行是分隔行(格数必须相同)。
 * - 表体:从分隔行之后开始,**遇到第一行不含 `|` 的行就结束**(空行、标题、正文都算),这一行交回外层重新判断;
 *   表体里再出现分隔行 → 两张表之间缺少分隔,失败。
 * - 代码围栏里的行不算;围栏只在「同一字符、长度不小于开启长度、后面没有其它文字」的行关闭。
 */
function readTables(lines) {
  const tables = [];
  let fence = null; // { ch, len }
  for (let i = 0; i < lines.length; i++) {
    const fm = lines[i].match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fence === null && fm) { fence = { ch: fm[1][0], len: fm[1].length }; continue; }
    if (fence !== null) {
      if (fm && fm[1][0] === fence.ch && fm[1].length >= fence.len && fm[2].trim() === '') fence = null;
      continue;
    }
    if (!lines[i].includes('|')) continue;
    if (!isDelimiter(lines[i + 1] ?? '')) {
      // 以 | 开头却不属于任何表格(比如被一行正文或标题从上一张表切开):不猜,失败
      if (lines[i].trim().startsWith('|')) throw new Error(`第 ${i + 1} 行像表格行,但不在任何表格里(上面缺表头,或被正文/标题与表格隔开)`);
      continue;
    }
    const header = splitRow(lines[i]).map(clean);
    if (splitRow(lines[i + 1]).length !== header.length) throw new Error(`第 ${i + 1} 行的表头与分隔行格数不同`);
    const rows = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].includes('|'); j++) {
      if (isDelimiter(lines[j])) throw new Error(`第 ${j + 1} 行在表格中间又出现分隔行:两张表之间要用空行或标题隔开`);
      rows.push({ n: j + 1, cells: splitRow(lines[j]) });
    }
    tables.push({ n: i + 1, header, rows });
    i = j - 1;
  }
  if (fence !== null) throw new Error('有未闭合的代码块');
  return tables;
}

function checkRowWidths(t) {
  const bad = t.rows.find((r) => r.cells.length !== t.header.length);
  if (bad) throw new Error(`第 ${bad.n} 行有 ${bad.cells.length} 格,表头有 ${t.header.length} 格`);
}

/** 没有「ID」列的表:状态定义表的每行第一格必须是不重复的状态值;其它表不得有「状态」列或状态值。 */
function checkNonIdTable(t) {
  const isEnumTable = t.header.length === ENUM_TABLE.length && t.header.every((h, k) => h === ENUM_TABLE[k]);
  if (isEnumTable) {
    const seen = new Set();
    for (const r of t.rows) {
      const v = normalizeStatus(r.cells[0], `第 ${r.n} 行(状态定义表)`);
      if (seen.has(v)) throw new Error(`第 ${r.n} 行:状态定义表里 ${v} 重复`);
      seen.add(v);
    }
    return;
  }
  if (t.header.includes('状态')) throw new Error(`第 ${t.n} 行的表有「状态」列但没有「ID」列`);
  const bad = t.rows.find((r) => r.cells.some(looksLikeStatus));
  if (bad) throw new Error(`第 ${bad.n} 行有状态值,但所在的表没有「ID」列`);
}

/**
 * 返回 { status: Map<ID, 状态>, ids: Set<ID> }。无法可靠解析就抛错(fail-closed)。
 * - 每张表每行格数必须等于表头;表头里「ID」「状态」各最多一次。
 * - 表头有「ID」与「状态」:功能表;状态必须是枚举值,ID 不得重复。
 * - 有「ID」无「状态」(如「不做」):只记 ID(「—」除外);有任何一格像状态值就失败。
 * - 无「ID」:见 checkNonIdTable。
 */
export function parseLedger(text) {
  // 按 LF 或 CRLF 拆行(账簿可能换行混用);行尾不留 \r,否则围栏正则匹配不到
  const lines = text.split(/\r?\n/);
  // 威胁模型:防的是实施者无意或偷懒绕过,不是恶意构造。不解析奇怪结构,看到就失败。
  if (text.includes('<!--')) throw new Error('账簿里有 HTML 注释(<!--),不解析注释,请去掉');
  const quoted = lines.findIndex((l) => /^\s*>/.test(l) && l.includes('|'));
  if (quoted !== -1) throw new Error(`第 ${quoted + 1} 行是引用块里的表格行,不解析引用块,请去掉`);
  const status = new Map();
  const ids = new Set();
  let featureTables = 0;
  for (const t of readTables(lines)) {
    checkRowWidths(t);
    for (const name of ['ID', '状态']) {
      if (t.header.filter((h) => h === name).length > 1) throw new Error(`第 ${t.n} 行的表头里「${name}」出现了不止一次`);
    }
    const idCol = t.header.indexOf('ID');
    const statusCol = t.header.indexOf('状态');
    if (idCol === -1) { checkNonIdTable(t); continue; }
    if (statusCol !== -1) featureTables++;
    for (const r of t.rows) {
      const id = clean(r.cells[idCol]);
      if (statusCol === -1) {
        if (r.cells.some(looksLikeStatus)) throw new Error(`第 ${r.n} 行有状态值,但所在的表没有「状态」列`);
        if (id && id !== '—' && id !== '-') ids.add(id);
        continue;
      }
      if (!id) throw new Error(`第 ${r.n} 行的 ID 为空`);
      if (status.has(id)) throw new Error(`ID ${id} 重复(第 ${r.n} 行)`);
      status.set(id, normalizeStatus(r.cells[statusCol], `第 ${r.n} 行`));
      ids.add(id);
    }
  }
  if (featureTables === 0) throw new Error('没有找到任何带「ID」与「状态」列的功能表');
  return { status, ids };
}

/** 原文里不区分大小写的整词 Shipped 出现次数(兜底用,不看结构)。 */
export const shippedCount = (text) => (text === null ? 0 : (text.match(/\bshipped\b/gi) || []).length);

export function ledgerAt(cwd, ref) {
  // 只有「该提交里确实没有这个文件」才算没有账簿;其它 git 错误直接抛出(fail-closed)
  const listed = git(cwd, ['ls-tree', '-z', '--name-only', ref, '--', LEDGER]);
  if (listed === '') return null;
  return git(cwd, ['show', `${ref}:${LEDGER}`]);
}

/** 返回升为 Shipped 的 ID;base 有、head 没有的 ID 视为解析失败。 */
export function promotionsBetween(beforeText, afterText) {
  const empty = { status: new Map(), ids: new Set() };
  const a = beforeText === null ? empty : parseLedger(beforeText);
  if (afterText === null) {
    if (a.ids.size) throw new Error('账簿文件被删除');
    return [];
  }
  const b = parseLedger(afterText);
  const missing = [...a.ids].filter((id) => !b.ids.has(id));
  if (missing.length) throw new Error(`这些 ID 在改动后的账簿里找不到了:${missing.join('、')}(ID 不删除;不做的移到「不做」表并保留 ID)`);
  return [...b.status].filter(([id, s]) => s === 'Shipped' && a.status.get(id) !== 'Shipped').map(([id]) => id);
}

// ---------- 规则 ----------

const short = (sha) => sha.slice(0, 7);

function mixedViolation(paths) {
  const validation = paths.filter(isValidation);
  const other = paths.filter((p) => !isValidation(p) && !isLedger(p));
  const code = other.filter((p) => CODE_DIRS.some((d) => p.startsWith(d)));
  return {
    rule: 'mixed', file: validation[0],
    message: `同一个 PR 里既有验证记录(${validation.join('、')})又有其它改动(${other.join('、')})。` +
      (code.length ? `其中 ${code.join('、')} 属于代码,不能出现在验证记录 PR 里。` : '') +
      '拆成两个 PR:代码 PR 先 squash 合并;验证记录 PR 随后开(分支 docs/validation-<主题>),记录里引用代码 PR 的 squash 提交号。',
  };
}

function validationRecordViolations(files, commits) {
  const v = [];
  const own = commits.filter((c) => !c.merge);
  if (own.length === 0) {
    v.push({ rule: 'validated-by-missing', message: `验证记录 PR 里没有任何非合并提交,无从检查 ${TRAILER}。在 origin/main 上重新提交记录(带 trailer)。` });
  }
  for (const c of commits.filter((x) => x.merge)) {
    v.push({ rule: 'merge-in-validation', commit: c.sha,
      message: `验证记录 PR 不允许包含合并提交(${short(c.sha)}「${c.subject}」):合并提交带进来的内容查不到 ${TRAILER}。用 git rebase origin/main 代替合并。` });
  }
  for (const c of own.filter((x) => x.validatedBy.length === 0)) {
    v.push({ rule: 'validated-by-missing', commit: c.sha,
      message: `提交 ${short(c.sha)}「${c.subject}」没有非空的 ${TRAILER} trailer。验证记录 PR 的每个提交都要带,` +
        `例如 git commit --amend --trailer "${TRAILER}: <角色> run=<运行 ID>"。` });
  }
  for (const f of files.filter((x) => isValidation(x.path) && !x.path.endsWith('.md'))) {
    v.push({ rule: 'validation-not-md', file: f.path, message: `${f.path} 不是 .md;docs/validation/ 下只放 Markdown 记录。` });
  }
  return v;
}

function trailerViolations(category, commits) {
  const v = [];
  if (category !== 'validation-record') {
    for (const c of commits.filter((x) => x.hasTrailer)) {
      v.push({ rule: 'validated-by-outside-validation', commit: c.sha,
        message: `提交 ${short(c.sha)}「${c.subject}」带 ${TRAILER} trailer,但这不是验证记录 PR(分类:${category})。` +
          `${TRAILER} 是验证者的标志,只能出现在带记录的验证记录 PR 里:去掉它。` });
    }
  }
  for (const c of commits.filter((x) => x.malformed.length > 0)) {
    v.push({ rule: 'validated-by-malformed', commit: c.sha,
      message: `提交 ${short(c.sha)}「${c.subject}」里有看起来像 ${TRAILER} 但不是 trailer 的行:${c.malformed.join(' / ')}。` +
        `写法必须是提交信息末尾 trailer 块里的「${TRAILER}: <值>」(大小写一致、连字符、冒号,后面不再有正文)。` });
  }
  if (category === 'validation-record') {
    for (const c of commits.filter((x) => x.emptyValidatedBy)) {
      v.push({ rule: 'validated-by-malformed', commit: c.sha, message: `提交 ${short(c.sha)}「${c.subject}」的 ${TRAILER} 值为空。` });
    }
  }
  return v;
}

function ledgerViolations(cwd, mergeBase, head, category, files) {
  let promoted;
  try {
    promoted = promotionsBetween(ledgerAt(cwd, mergeBase), ledgerAt(cwd, head));
  } catch (e) {
    return [{ rule: 'ledger-unparseable', file: LEDGER,
      message: `无法解析账簿 ${LEDGER}:${e.message}。为了不放过状态升级,检查按失败处理。` }];
  }
  if (promoted.length === 0) {
    // 兜底:解析器没看到升级,但原文里 Shipped 字样变多了 → 有解析器没认出的 Shipped
    const before = shippedCount(ledgerAt(cwd, mergeBase));
    const after = shippedCount(ledgerAt(cwd, head));
    if (category !== 'validation-record' && after > before) {
      return [{ rule: 'ledger-shipped-count', file: LEDGER,
        message: `账簿里新增了 Shipped 字样(${before} → ${after} 处),但解析器没认出是状态升级。` +
          '若是状态升级,走验证记录 PR;若只是说明文字,改写措辞(不用 Shipped 这个词),或请用户加 rules-exempt 并在 PR 描述写明原因。' }];
    }
    return [];
  }
  const evidence = newRecordFiles(cwd, mergeBase, files);
  if (category === 'validation-record' && evidence.length > 0) return [];
  return [{ rule: 'shipped-outside-validation', file: LEDGER,
    message: `账簿把 ${promoted.join('、')} 升为 Shipped,但这不是带新记录的验证记录 PR(分类:${category};` +
      `内容是新的记录文件:${evidence.length ? evidence.join('、') : '无,纯改名或复制旧记录不算'})。` +
      '实施者不能自己出 Shipped:代码 PR 里最多 Partial;升级 Shipped 走验证记录 PR,同一 PR 附新的真机记录。' }];
}

// ---------- PR 描述(squash 合并后 main 上的提交信息 = PR 标题 + 空行 + PR 描述) ----------

/** 模拟 squash 后的提交信息。GitHub 的描述常带 CRLF:git 的 trailer 解析把只有 \r 的行当空行,值末尾的 \r 在 trim 时去掉(有测试)。 */
export const squashMessage = (body) => `PR 标题(占位)\n\n${body}`;
// git 只把「字母数字与连字符 + 冒号」认作 trailer 键:Validated by / Validated_by 不会被解析出来,只需不区分大小写
const isValidatedByKey = (k) => k.toLowerCase() === TRAILER.toLowerCase();
// 只剩模板里的 HTML 注释(或什么都没有)就算空描述
const isBlankBody = (body) => body.replace(/<!--[\s\S]*?-->/g, '').trim() === '';
const FULLWIDTH = /^\s*validated[\s_-]*by\s*：/i;
const lastLine = (body) => body.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';

// GitHub 把「PR 标题 + PR 描述」的 squash 正文硬换行到每行不超过 72 个字符(2026-12 合并 #58 时实测,断点在空格处)。
// 长于 72 的 trailer 行被拆成两行、第二行没有缩进,git 就不再把它认作 trailer。这是 GitHub 的行为,可能变化,
// 所以只作为 CI 规则,不假设永久成立(见设计稿「GitHub 对 squash 正文的硬换行」)。
export const MAX_TRAILER_LINE = 72;
// 按字符(Unicode 码点)计,不按字节。trailerLineLength 量 git 解析后的「键: 值」(折行的 trailer 按展开后的一行算);
// 验证记录 PR 另按描述里的原始物理行量(冒号后的多余空格、行首缩进都算),见 lastBlockLines。
const codePoints = (s) => [...s].length;
export const trailerLineLength = (t) => codePoints(`${t.key}: ${t.value}`);
const tooLong = (trailers) => trailers.filter((t) => trailerLineLength(t) > MAX_TRAILER_LINE);

/** 描述最后一段(git 的 trailer 块所在)的原始行:统一 CRLF,去掉末尾空白行,取最后一个空白行之后的各行(去掉行尾空白)。 */
function lastBlockLines(body) {
  const lines = body.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  let start = lines.length;
  while (start > 0 && lines[start - 1] !== '') start--;
  return lines.slice(start);
}
const isValidatedByLine = (l) => /^validated-by\s*:/i.test(l);

function longTrailerNotice(trailers) {
  const long = tooLong(trailers.filter((t) => !isValidatedByKey(t.key)));
  if (long.length === 0) return [];
  return [{ title: '过长的 trailer',
    message: `PR 描述最后一段的 trailer ${long.map((t) => `「${t.key}: ${t.value}」(${trailerLineLength(t)} 个字符)`).join('、')} 超过 ${MAX_TRAILER_LINE} 个字符。` +
      `#58 通过 gh pr merge --squash 且未显式传正文时观察到 squash 正文被硬换行到 ≤ ${MAX_TRAILER_LINE} 个字符;这样合并时这一行会被拆开,在 main 上不再是 trailer。不影响合并;需要它是 trailer 就缩短,细节写进上面的正文。` }];
}

function validationBodyViolations(cwd, body) {
  if (isBlankBody(body)) {
    return { notices: [], violations: [{ rule: 'pr-body-empty',
      message: `验证记录 PR 的描述为空。squash 后 main 上的提交正文就是 PR 描述,它的最后一段必须是 trailer 块,例如:\n` +
        `「记录见 docs/validation/<名>-<日期>.md。」+ 空行 +「${TRAILER}: <角色> run=<运行 ID>」。用 gh pr edit <n> --body-file <文件> 补上。` }] };
  }
  const trailers = parseTrailers(cwd, squashMessage(body));
  const exact = trailers.filter((t) => t.key === TRAILER);
  const filled = exact.filter((t) => t.value !== '');
  const lookalikes = body.split(/\r?\n/).filter((l) => LOOKALIKE.test(l) || FULLWIDTH.test(l));
  if (filled.length === 0) {
    const hint = lookalikes.length
      ? `描述里有 ${lookalikes.map((l) => `「${l.trim()}」`).join('、')},但它不是最后一段里合格的 trailer:` +
        `它后面还有内容(描述最后一行是「${lastLine(body)}」),或写法不对。把 trailer 之后的内容(空行后的说明、---、勾选框、落款、Co-authored-by 等)删掉或移到 trailer 块之前,` +
        `写法必须是「${TRAILER}: <值>」(大小写一致、半角冒号)。`
      : `描述里没有 ${TRAILER}。在描述末尾加一个空行,再写「${TRAILER}: <角色> run=<运行 ID>」,之后不要再有任何内容。`;
    return { notices: [], violations: [{ rule: 'pr-body-trailer-missing',
      message: `验证记录 PR 的描述最后一段没有非空的 ${TRAILER} trailer(用 git interpret-trailers --parse 解析)。squash 后它不会成为 main 上的真 trailer。${hint}` }] };
  }
  const v = [];
  const last = trailers[trailers.length - 1];
  if (last.key !== TRAILER) {
    v.push({ rule: 'pr-body-trailer-not-last',
      message: `验证记录 PR 描述的 trailer 块里,${TRAILER} 之后还有「${last.key}: ${last.value}」。把 ${TRAILER} 放在描述的最后一行;` +
        'Co-authored-by 之类的 trailer 删掉(验证记录 PR 应只有一位作者)或移到它前面。' });
  }
  const wide = lookalikes.filter((l) => FULLWIDTH.test(l));
  const narrow = lookalikes.filter((l) => !FULLWIDTH.test(l));
  if (exact.length > filled.length || narrow.length > exact.length) {
    v.push({ rule: 'pr-body-trailer-malformed',
      message: `验证记录 PR 描述里有值为空、或看起来像 ${TRAILER} 但不是最后一段合格 trailer 的行:${lookalikes.map((l) => l.trim()).join(' / ')}。` +
        `删掉它们,只在最后一段写「${TRAILER}: <值>」。` });
  }
  // 验证记录 PR 的整个 trailer 块:任何一行被 GitHub 折行,整块就可能不再被 git 认作 trailer,所以每一行都按原始物理行量
  const block = lastBlockLines(body);
  const folded = block.filter((l, i) => /^\s/.test(l) && i > 0 && isValidatedByLine(block.slice(0, i).reverse().find((p) => !/^\s/.test(p)) ?? ''));
  if (folded.length) {
    v.push({ rule: 'pr-body-trailer-folded',
      message: `验证记录 PR 描述里的 ${TRAILER} 折成了多行(续行:${folded.map((l) => `「${l.trim()}」`).join('、')})。` +
        `把它写成一行且不超过 ${MAX_TRAILER_LINE} 个字符;细节写到上面的正文段落。` });
  }
  const longRaw = block.filter((l) => codePoints(l) > MAX_TRAILER_LINE);
  const longParsed = tooLong(filled).map((t) => `${t.key}: ${t.value}`).filter((s) => !longRaw.includes(s));
  const long = [...longRaw, ...longParsed];
  if (long.length) {
    v.push({ rule: 'pr-body-trailer-too-long',
      message: `验证记录 PR 描述最后一段(trailer 块)里的 ${long.map((l) => `「${l.trim()}」(${codePoints(l)} 个字符)`).join('、')} 超过 ${MAX_TRAILER_LINE} 个字符。` +
        `#58 通过 gh pr merge --squash 且未显式传正文时观察到 squash 正文被硬换行到 ≤ ${MAX_TRAILER_LINE} 个字符;这样合并时这一行会被拆成两行,整个 trailer 块在 main 上可能就不再是 trailer,因此 R14 保留长度限制。` +
        `缩短到 ${MAX_TRAILER_LINE} 个字符以内、保持一行,细节(运行 ID 全称、核对了什么)写到上面的正文段落,例如「${TRAILER}: Codex runs t09-e1,lock-2; Claude 读盘」。` });
  }
  const notices = [];
  if (wide.length) {
    notices.push({ title: '全角冒号的 Validated-by',
      message: `PR 描述里有用全角冒号写的 ${wide.map((l) => `「${l.trim()}」`).join('、')}:它不是 trailer,只会作为正文留在 main 上。最后一段的 trailer 合格;这一行建议删掉或改成半角冒号移到最后一段。` });
  }
  return { violations: v, notices };
}

/** 非验证记录 PR:描述里不得有 Validated-by trailer;其它过长的 trailer 只警告。 */
function otherBodyChecks(cwd, category, body) {
  if (isBlankBody(body)) return { violations: [], notices: [] };
  const trailers = parseTrailers(cwd, squashMessage(body));
  return { violations: otherBodyViolations(category, trailers), notices: longTrailerNotice(trailers) };
}

function otherBodyViolations(category, trailers) {
  const bad = trailers.filter((t) => isValidatedByKey(t.key));
  if (bad.length === 0) return [];
  return [{ rule: 'pr-body-validated-by-outside-validation',
    message: `PR 描述的最后一段带 ${bad.map((t) => `「${t.key}: ${t.value}」`).join('、')} trailer,但这不是验证记录 PR(分类:${category})。` +
      `squash 后它会成为 main 上代码提交的 ${TRAILER}。${TRAILER} 是验证者的标志,只能出现在验证记录 PR 里:从描述里去掉它(只是举例说明的话,别放在最后一段)。` }];
}

const EMPTY_BODY_NOTICE = { title: 'PR 描述为空',
  message: 'PR 描述为空。squash 后 main 上的提交正文就是 PR 描述:请写清为什么这样改与审计中发现的关键取舍。' };

function authorViolations(commits) {
  const authors = [...new Set(commits.filter((c) => !c.merge).map((c) => c.author))];
  if (authors.length <= 1) return [];
  return [{ rule: 'multiple-authors',
    message: `验证记录 PR 的提交来自多位作者(${authors.join('、')})。squash 时 GitHub 会在提交信息末尾追加 Co-authored-by,` +
      `可能把 ${TRAILER} 挤出最后一段(未实测,见设计稿「没验证的」),它就不再是 trailer。由同一位作者重新提交(例如 git rebase origin/main 后 git commit --amend --reset-author)。` }];
}

const CO_AUTHORED = /^\s*co-authored-by\s*:/im;
function coAuthorViolations(commits) {
  return commits.filter((c) => CO_AUTHORED.test(c.message)).map((c) => ({ rule: 'co-authored-by-in-validation', commit: c.sha,
    message: `验证记录 PR 的提交 ${short(c.sha)}「${c.subject}」带 Co-authored-by(AI 工具常默认加上)。squash 时 GitHub 会把它追加到正文末尾,` +
      `可能把 ${TRAILER} 挤出最后一段(未实测,见设计稿「没验证的」)。去掉它:git commit --amend 改提交信息(多个提交用 git rebase origin/main 逐个改)。` }));
}

function resolveCommit(cwd, ref) {
  try { return git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim(); }
  catch { throw new UsageError(`找不到提交:${ref}(CI 里需要 fetch-depth: 0;本地先 git fetch origin)`); }
}

/** prBody:PR 描述原文;null 表示没提供(跳过描述检查,作者检查照做)。 */
export function checkPrRules({ cwd = process.cwd(), base = 'origin/main', head = 'HEAD', labels = [], prBody = null } = {}) {
  let top;
  try { top = git(cwd, ['rev-parse', '--show-toplevel']).trim(); }
  catch { throw new UsageError(`不在 git 仓库里:${cwd}`); }
  const baseSha = resolveCommit(top, base);
  const headSha = resolveCommit(top, head);
  const mergeBase = git(top, ['merge-base', baseSha, headSha]).trim();
  const files = changedFiles(top, baseSha, headSha);
  const paths = touchedPaths(files);
  const category = classify(paths);
  const commits = commitsOf(top, baseSha, headSha).map((c) => inspectCommit(top, c));

  const violations = [
    ...(category === 'mixed' ? [mixedViolation(paths)] : []),
    ...(category === 'validation-record' ? validationRecordViolations(files, commits) : []),
    ...trailerViolations(category, commits),
    ...(paths.includes(LEDGER) ? ledgerViolations(top, mergeBase, headSha, category, files) : []),
    ...(category === 'validation-record' ? [...authorViolations(commits), ...coAuthorViolations(commits)] : []),
  ];
  const notices = [];
  const ruleFiles = paths.filter((p) => RULE_PATHS.some((d) => p.startsWith(d)));
  if (ruleFiles.length) {
    notices.push({ title: '修改了规则本身',
      message: `本 PR 修改了规则本身(${ruleFiles.join('、')}),需要人工审阅:CI 用的是 base 上的规则脚本,但 workflow 文件改动会直接生效。` });
  }
  const bodyChecked = prBody !== null;
  if (bodyChecked) {
    if (category === 'validation-record') {
      const b = validationBodyViolations(top, prBody);
      violations.push(...b.violations);
      notices.push(...b.notices);
    } else {
      const b = otherBodyChecks(top, category, prBody);
      violations.push(...b.violations);
      notices.push(...b.notices);
      if (isBlankBody(prBody)) notices.push(EMPTY_BODY_NOTICE);
    }
  }
  const exempt = labels.includes(EXEMPT_LABEL);
  return {
    category, files: paths, commits: commits.length, merges: commits.filter((c) => c.merge).length,
    violations, notices, exempt, bodyChecked, ok: exempt || violations.length === 0,
  };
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
    else if (a === '--labels-json') {
      let parsed;
      try { parsed = JSON.parse(val()); } catch { throw new UsageError('--labels-json 不是合法 JSON'); }
      if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) throw new UsageError('--labels-json 必须是字符串数组');
      opts.labels = parsed;
    } else if (a === '--pr-body-file') opts.prBodyFile = val();
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new UsageError(`未知参数:${a}`);
  }
  return opts;
}

const USAGE = '用法:node scripts/ci/check-pr-rules.mjs [--base <ref>] [--head <ref>] [--labels <a,b> | --labels-json <JSON 数组>] [--pr-body-file <路径>]';
const escData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function summaryMarkdown(r) {
  const lines = [`## pr-rules:${r.exempt ? '已豁免' : r.violations.length ? '有违规' : '通过'}`, '', `分类:\`${r.category}\`,${r.files.length} 个文件,${r.commits} 个提交(其中合并提交 ${r.merges} 个)`, ''];
  for (const n of r.notices) lines.push(`> [!WARNING]\n> ${n.message}`, '');
  if (!r.bodyChecked) lines.push('> 未提供 PR 描述(--pr-body-file),跳过 PR 描述检查。', '');
  for (const v of r.violations) lines.push(`- **${v.rule}** ${v.message}`);
  if (r.exempt) lines.push('', `> [!CAUTION]\n> PR 带有 \`${EXEMPT_LABEL}\` 标签,规则不阻止合并。豁免原因必须写进 PR 描述;只有用户可以加这个标签。`);
  return `${lines.join('\n')}\n`;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error([e.message, USAGE].filter(Boolean).join('\n')); return 2; }
  if (opts.help) { console.log(USAGE); return 0; }
  let prBody = null;
  if (opts.prBodyFile !== undefined) {
    try { prBody = readFileSync(opts.prBodyFile, 'utf8'); }
    catch (e) { console.error(`读不到 --pr-body-file:${e.message}\n${USAGE}`); return 2; }
  }
  let r;
  try { r = checkPrRules({ base: opts.base, head: opts.head, labels: opts.labels, prBody, cwd: process.cwd() }); }
  catch (e) {
    console.error(e instanceof UsageError ? `${e.message}\n${USAGE}` : `检查出错:${e.message}`);
    return 2;
  }
  const gha = env.GITHUB_ACTIONS === 'true';
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summaryMarkdown(r));
  console.log(`PR 规则检查:${opts.base}...${opts.head}`);
  console.log(`分类:${r.category}(${r.files.length} 个文件,${r.commits} 个提交,其中合并提交 ${r.merges} 个)`);
  if (!r.bodyChecked) console.log('未提供 --pr-body-file:跳过 PR 描述检查(CI 会检查;本地可把描述存成文件后传入)。');
  for (const n of r.notices) {
    console.log(`\n**** 注意 **** ${n.message}`);
    if (gha) console.log(`::warning title=${escProp(`pr-rules: ${n.title}`)}::${escData(n.message)}`);
  }
  if (r.violations.length) {
    console.log(`\n违规 ${r.violations.length} 条:`);
    r.violations.forEach((v, i) => {
      const where = v.file ? ` [${v.file}]` : v.commit ? ` [${short(v.commit)}]` : '';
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
