#!/usr/bin/env node
// squash-merge.test.mjs 用的假 gh:只实现 `gh pr view <n> --json <字段>` 与 `gh pr merge <n> --squash ...`。
// 状态在 FAKE_GH_STATE(JSON 文件)里;每次调用把参数追加到 FAKE_GH_LOG(一行一个 JSON 数组)。
// 合并:在 state.origin(裸仓库)里用 PR 头的树、base 分支为父提交造一个 squash 提交,正文按 state.mergeMode 处理:
//   identical 原样;wrap 按 72 个字符在空格处硬换行(模拟 GitHub 实测行为);alter 改掉一个字(模拟内容被改);
//   append 在末尾追加一段(trailer 不再在最后一段)。
// 不联网,数据全部虚构。
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const statePath = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify(argv)}\n`);

const flag = (name) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };
const fail = (msg) => { process.stderr.write(`fake gh: ${msg}\n`); process.exit(1); };

/** 按字符数在空格处换行,每行不超过 width(找不到空格的长词原样留着)。 */
export function wrap(text, width = 72) {
  return text.split('\n').map((line) => {
    const out = [];
    let rest = line;
    while ([...rest].length > width) {
      const chars = [...rest];
      const head = chars.slice(0, width + 1).join('');
      const cut = head.lastIndexOf(' ');
      if (cut <= 0) break;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut + 1);
    }
    out.push(rest);
    return out.join('\n');
  }).join('\n');
}

const git = (args, input) => execFileSync('git', args, {
  cwd: state.origin, encoding: 'utf8', input,
  env: { ...process.env, GIT_AUTHOR_NAME: 'Fake GitHub', GIT_AUTHOR_EMAIL: 'noreply@example.invalid', GIT_COMMITTER_NAME: 'Fake GitHub', GIT_COMMITTER_EMAIL: 'noreply@example.invalid' },
}).trim();

if (argv[0] === 'pr' && argv[1] === 'view') {
  if (String(argv[2]) !== String(state.pr.number)) fail(`no PR ${argv[2]}`);
  const fields = (flag('--json') ?? '').split(',').filter(Boolean);
  if (fields.length === 0) fail('fake only supports --json');
  const out = {};
  for (const f of fields) out[f] = state.pr[f] ?? null;
  process.stdout.write(`${JSON.stringify(out)}\n`);
} else if (argv[0] === 'pr' && argv[1] === 'merge') {
  if (String(argv[2]) !== String(state.pr.number)) fail(`no PR ${argv[2]}`);
  if (!argv.includes('--squash')) fail('only --squash is faked');
  if (argv.includes('--auto')) fail('--auto is not allowed');
  const subject = flag('--subject');
  const bodyFile = flag('--body-file');
  if (subject === undefined || bodyFile === undefined) fail('need --subject and --body-file');
  if (flag('--match-head-commit') !== state.pr.headRefOid) fail('head commit does not match');
  let body = readFileSync(bodyFile, 'utf8');
  if (state.mergeMode === 'wrap') body = wrap(body);
  if (state.mergeMode === 'alter') body = body.replace(/说明/, '说朋');
  if (state.mergeMode === 'append') body = `${body.trimEnd()}\n\n由合并方追加的一段。\n`;
  const tree = git(['rev-parse', `${state.pr.headRefOid}^{tree}`]);
  const parent = git(['rev-parse', `refs/heads/${state.pr.baseRefName}`]);
  const message = body.trim() === '' ? `${subject}\n` : `${subject}\n\n${body}`;
  const oid = git(['commit-tree', tree, '-p', parent, '-F', '-'], message);
  git(['update-ref', `refs/heads/${state.pr.baseRefName}`, oid]);
  state.pr.state = 'MERGED';
  state.pr.mergeCommit = { oid };
  writeFileSync(statePath, JSON.stringify(state));
  process.stdout.write(`✓ Squashed and merged pull request #${state.pr.number}\n`);
} else {
  fail(`unsupported: ${argv.join(' ')}`);
}
