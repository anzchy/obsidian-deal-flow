// 三种完成信号。每个轮询器只读,step() 返回 { done:false, interim? } 或 { done:true, result }。
// interim 是需要人看、但不结束等待的中途状况(找不到会话、会话停滞、报告里有重复的 Report-Task 行……)。
import { statSync, readFileSync } from 'node:fs';
import { findSession, parseRollout, verdictOf } from './rollout.mjs';
import { readStream, waitIdle } from './orca.mjs';

const MAX_MESSAGE = 20000;
const cap = (s) => (s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE) + '\n…(截断,完整内容见来源)' : s);

// 报告文件:新鲜(mtime 不早于登记)且恰有一行 `Report-Task: <task>`,整行 ID 完全相等
export function reportState(path, task, sinceMs) {
  let st; try { st = statSync(path); } catch { return { state: 'missing' }; }
  if (st.mtimeMs < sinceMs) return { state: 'stale', mtimeMs: st.mtimeMs };
  const text = readFileSync(path, 'utf8');
  const ids = text.split('\n').map((l) => l.match(/^Report-Task:[ \t]*(.*?)[ \t\r]*$/)).filter(Boolean).map((m) => m[1]);
  const mine = ids.filter((id) => id === task).length;
  if (mine === 0) return { state: 'no-marker', ids };
  if (mine > 1) return { state: 'duplicate' };
  return { state: 'ok', text, key: `${st.size}:${st.mtimeMs}` };
}

export function makePoller(poll, ctx) {
  if (poll.kind === 'report') return reportPoller(poll, ctx);
  if (poll.kind === 'codex-rollout') return rolloutPoller(poll, ctx);
  if (poll.kind === 'orca-idle') return idlePoller(poll, ctx);
  throw new Error(`unknown poll kind ${poll.kind}`);
}

function reportPoller(poll, { createdMs }) {
  let lastKey = null;
  return {
    step() {
      const r = reportState(poll.report, poll.task, createdMs);
      if (r.state !== 'ok') { lastKey = null; return { done: false, interim: r.state === 'duplicate' ? 'duplicate-report-task' : null }; }
      // 内容稳定(两次读到同样大小与 mtime)才算写完
      if (r.key !== lastKey) { lastKey = r.key; return { done: false }; }
      return { done: true, result: { outcome: 'complete', verdict: null, message: cap(r.text), source: poll.report } };
    },
  };
}

function rolloutPoller(poll, { createdMs, now = Date.now }) {
  const since = poll.since_ms ?? createdMs;
  let file = null, lastSize = -1, lastGrow = 0;
  return {
    step() {
      const t = now();
      if (!file) {
        file = findSession(poll.sessions_dir, poll.run_id, since);
        if (!file) return { done: false, interim: t - since > poll.locate_seconds * 1000 ? 'no-session' : null };
        lastGrow = t;
      }
      const size = statSync(file).size;
      if (size !== lastSize) { lastSize = size; lastGrow = t; }
      const r = parseRollout(readFileSync(file, 'utf8'), poll.run_id);
      if (r.state === 'complete') return { done: true, result: { outcome: 'complete', verdict: verdictOf(r.message), message: cap(r.message), source: file, tools: r.tools } };
      if (r.state === 'aborted') return { done: true, result: { outcome: 'aborted', verdict: null, message: '', source: file, tools: r.tools } };
      return { done: false, interim: t - lastGrow > poll.stall_seconds * 1000 ? 'stalled' : null, source: file };
    },
  };
}

function idlePoller(poll, { baseline }) {
  // 有 marker:登记之后的新输出里出现与它完全相同的一行;没有 marker:登记之后至少有过新输出
  let cursor = baseline?.cursor ?? null, seen = [], ready = false, idle = 0;
  return {
    step() {
      let r;
      try { r = readStream(poll.watch, cursor); } catch { idle = 0; return { done: false, interim: 'terminal-unreadable' }; }
      if (r.nextCursor !== null && r.nextCursor !== undefined) cursor = r.nextCursor;
      seen = seen.concat(r.lines).slice(-400);
      if (!ready) ready = poll.marker ? r.lines.some((l) => String(l).trim() === poll.marker) : r.lines.length > 0;
      if (!ready) { idle = 0; return { done: false }; }
      idle = waitIdle(poll.watch, 3000) ? idle + 1 : 0;
      if (idle < 2) return { done: false };
      return { done: true, result: { outcome: 'complete', verdict: null, message: cap(seen.slice(-80).join('\n')), source: `orca terminal ${poll.watch}` } };
    },
  };
}
