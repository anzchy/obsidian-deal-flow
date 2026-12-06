#!/usr/bin/env node
// 假的 `orca` 可执行文件,只供测试。状态放在 $FAKE_ORCA_STATE 指向的 JSON 里,测试随时改它:
// {
//   "terminals": [{ "handle", "tabId", "leafId", "incarnationId", "worktreePath", "connected", "writable", ... }],
//   "screens":  { "<handle>": "屏幕文本(多行)" },        // read --screen
//   "drafts":   { "<handle>": "Orca 自己的草稿" },
//   "streams":  { "<handle>": ["累计输出的行", ...] },    // read --cursor
//   "idle":     { "<handle>": true },                      // wait --for tui-idle
//   "failList": false, "failSend": false,
//   "afterSend": { ...合并进状态的补丁,模拟发送后窗格变了 }
// }
// 每次 send 往 $FAKE_ORCA_STATE.sends.jsonl 追加一行 argv。
import { readFileSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';

const statePath = process.env.FAKE_ORCA_STATE;
if (!statePath) { console.error('FAKE_ORCA_STATE not set'); process.exit(9); }
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const out = (result) => { process.stdout.write(JSON.stringify({ ok: true, result }) + '\n'); process.exit(0); };
const save = (s) => { const t = `${statePath}.tmp-${process.pid}`; writeFileSync(t, JSON.stringify(s)); renameSync(t, statePath); };

const [group, cmd] = argv;
if (group !== 'terminal') { console.error(`unsupported: ${argv.join(' ')}`); process.exit(9); }
const handle = opt('terminal');

if (cmd === 'list') {
  if (state.failList) { console.error('list failed'); process.exit(1); }
  out({ terminals: state.terminals || [], totalCount: (state.terminals || []).length, truncated: false });
}
if (cmd === 'read') {
  if (!(state.terminals || []).some((t) => t.handle === handle)) { console.error('no such terminal'); process.exit(1); }
  if (argv.includes('--screen')) {
    const text = (state.screens || {})[handle] ?? '';
    const terminal = { handle, status: 'running', tail: text.split('\n'), truncated: false, source: 'screen' };
    const draft = (state.drafts || {})[handle];
    if (draft !== undefined) terminal.draft = draft;
    out({ terminal });
  }
  const lines = (state.streams || {})[handle] || [];
  const cursor = Number(opt('cursor') ?? Math.max(0, lines.length - 120));
  out({ terminal: { handle, status: 'running', tail: lines.slice(cursor), truncated: false, source: 'stream',
    nextCursor: String(lines.length), latestCursor: String(lines.length) } });
}
if (cmd === 'wait') {
  process.exit((state.idle || {})[handle] ? 0 : 1);
}
if (cmd === 'send') {
  appendFileSync(`${statePath}.sends.jsonl`, JSON.stringify(argv) + '\n');
  if (state.failSend) { console.error('send failed'); process.exit(1); }
  if (state.afterSend) { const { afterSend, ...rest } = state; save({ ...rest, ...afterSend }); }
  out({ handle, accepted: true });
}
console.error(`unsupported: ${argv.join(' ')}`);
process.exit(9);
