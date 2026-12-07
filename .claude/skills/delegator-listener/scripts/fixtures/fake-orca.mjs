#!/usr/bin/env node
// 假的 `orca` 可执行文件,只供测试。状态放在 $FAKE_ORCA_STATE 指向的 JSON 里,测试随时改它:
// {
//   "terminals": [{ "handle", "tabId", "leafId", "incarnationId", "worktreePath", "connected", "writable", ... }],
//   "screens":  { "<handle>": "屏幕文本(多行)" },        // read --screen
//   "drafts":   { "<handle>": "Orca 自己的草稿" },
//   "streams":  { "<handle>": ["累计输出的行", ...] },    // read --cursor
//   "idle":     { "<handle>": true },                      // wait --for tui-idle
//   "screenQueue": { "<handle>": ["先返回这一屏", "再返回这一屏"] },  // 有就先用(每次读弹出一个)
//   "failList": false, "failListTimes": 0,  // failListTimes>0:前 n 次 list 失败
//   "failSend": false, "failSendIf": "子串",  // 文本含该子串的 send 失败
//   "noCursor": false,                        // read 不给游标
//   "cursorOverride": "-1",                   // read 返回这个(不合法的)游标
//   "rejectSendIf": "子串",                   // 文本含该子串的 send 返回 { ok:false, error:{ code: rejectCode, data: rejectData } }
//   "rejectCode": "terminal_handle_stale", "rejectExit": 1, "rejectData": {}   // 默认照真实 orca 对失效句柄的回应
//   "waitDelayMs": 0,                         // terminal wait 先睡这么久
//   "hangSendIf": "子串", "hangMs": 5000,     // 文本含该子串的 send 先记下(=已送到)再卡住,模拟 --wait-submit 超时
//   "rejectTop": {},                          // 合进拒绝回应顶层的字段(如 deliveryOutcome:'unknown')
//   "afterSend": { ...合并进状态的补丁,模拟发送后窗格变了 },
//   "listDelayMs": 0,                         // terminal list 先睡这么久(模拟登记时同步查询很慢)
//   成功的 send 照真实 Orca(terminals/terminal-send.js)回 result.send = { handle, accepted, bytesWritten, prompt:{ requestId, stages, provider, observation } }:
//   "sendStages": ["input_accepted","turn_started"], "sendObservation": "observed", "sendAccepted": true,
//   "sendRequestId": "req-fake-<序号>", "sendTop": {}, "sendExtra": {}   // sendTop 合进 result 顶层,sendExtra 合进 result.send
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
  if (state.listDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.listDelayMs);
  if (state.failList) { console.error('list failed'); process.exit(1); }
  if (state.failListTimes > 0) { save({ ...state, failListTimes: state.failListTimes - 1 }); console.error('list failed (transient)'); process.exit(1); }
  out({ terminals: state.terminals || [], totalCount: (state.terminals || []).length, truncated: false });
}
if (cmd === 'read') {
  if (!(state.terminals || []).some((t) => t.handle === handle)) { console.error('no such terminal'); process.exit(1); }
  if (argv.includes('--screen')) {
    const queue = (state.screenQueue || {})[handle];
    let text = (state.screens || {})[handle] ?? '';
    if (Array.isArray(queue) && queue.length) { text = queue[0]; save({ ...state, screenQueue: { ...state.screenQueue, [handle]: queue.slice(1) } }); }
    const terminal = { handle, status: 'running', tail: text.split('\n'), truncated: false, source: 'screen' };
    const draft = (state.drafts || {})[handle];
    if (draft !== undefined) terminal.draft = draft;
    out({ terminal });
  }
  const lines = (state.streams || {})[handle] || [];
  const cursor = Number(opt('cursor') ?? Math.max(0, lines.length - 120));
  const cur = state.noCursor ? null : 'cursorOverride' in state ? state.cursorOverride : String(lines.length);
  out({ terminal: { handle, status: 'running', tail: lines.slice(cursor), truncated: false, source: 'stream', nextCursor: cur, latestCursor: cur } });
}
if (cmd === 'wait') {
  if (state.waitDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.waitDelayMs);
  process.exit((state.idle || {})[handle] ? 0 : 1);
}
if (cmd === 'send') {
  appendFileSync(`${statePath}.sends.jsonl`, JSON.stringify(argv) + '\n');
  const text = argv.join(' ');
  if (state.rejectSendIf && text.includes(state.rejectSendIf)) {
    process.stdout.write(JSON.stringify({ ok: false, ...(state.rejectTop ?? {}), error: { code: state.rejectCode ?? 'terminal_handle_stale', message: 'rejected (fake)', data: state.rejectData ?? {} } }) + '\n');
    process.exit(state.rejectExit ?? 1);
  }
  if (state.hangSendIf && text.includes(state.hangSendIf)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.hangMs ?? 5000);
  if (state.failSend) { console.error('send failed'); process.exit(1); }
  if (state.failSendIf && argv.join(' ').includes(state.failSendIf)) { console.error('send failed (matched)'); process.exit(1); }
  if (state.afterSend) { const { afterSend, ...rest } = state; save({ ...rest, ...afterSend }); }
  const seq = readFileSync(`${statePath}.sends.jsonl`, 'utf8').trim().split('\n').length;
  const prompt = { requestId: state.sendRequestId ?? `req-fake-${seq}`, stages: state.sendStages ?? ['input_accepted', 'turn_started'],
    provider: 'codex', observation: state.sendObservation ?? 'observed' };
  out({ ...(state.sendTop ?? {}), send: { handle, accepted: state.sendAccepted ?? true, bytesWritten: text.length, prompt, ...(state.sendExtra ?? {}) } });
}
console.error(`unsupported: ${argv.join(' ')}`);
process.exit(9);
