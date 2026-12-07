// 三种完成信号。每个轮询器只读,step() 返回 { done:false, interim?, source? } 或 { done:true, result }。
// result.message 是**完整**报告,result.verdict 在完整报告上算好;截断只在通知展示时做。
// interim 是需要人看、但不结束等待的中途状况(找不到会话、会话停滞、报告里 Report-Task 行不对……)。
import { statSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SessionLocator, verdictOf } from './rollout.mjs';
import * as orca from './orca.mjs';

export const IDLE_READS_REQUIRED = 2;
export const SEEN_LINES_KEPT = 400;
export const IDLE_MESSAGE_LINES = 80;

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// 登记时记下报告文件的现状;之后必须是**内容不同**的新文件(被 touch 不算新)
export function reportBaseline(path) {
  if (!existsSync(path)) return { exists: false };
  try { return { exists: true, sha256: sha256(readFileSync(path)) }; } catch { return { exists: true, sha256: null }; }
}

// 报告文件:相对登记时的基线内容有变化、mtime 不早于登记所在的那一秒,且整份报告里**恰有一行** `Report-Task:`,其 ID 整行等于 task
export function reportState(path, task, sinceMs, baseline = { exists: false }) {
  let st; try { st = statSync(path); } catch { return { state: 'missing' }; }
  if (st.mtimeMs < Math.floor(sinceMs / 1000) * 1000) return { state: 'stale', mtimeMs: st.mtimeMs };
  const buf = readFileSync(path);
  if (baseline.exists && baseline.sha256 && sha256(buf) === baseline.sha256) return { state: 'stale', reason: 'unchanged since registration' };
  const text = buf.toString('utf8');
  const ids = text.split('\n').map((l) => l.match(/^Report-Task:[ \t]*(.*?)[ \t\r]*$/)).filter(Boolean).map((m) => m[1]);
  if (ids.length === 0) return { state: 'no-marker' };
  if (ids.length > 1) return { state: 'duplicate', ids };
  if (ids[0] !== task) return { state: 'no-marker', ids };
  return { state: 'ok', text, key: `${st.size}:${st.mtimeMs}` };
}

export function makePoller(poll, ctx) {
  if (poll.kind === 'report') return reportPoller(poll, ctx);
  if (poll.kind === 'codex-rollout') return rolloutPoller(poll, ctx);
  if (poll.kind === 'orca-idle') return idlePoller(poll, ctx);
  throw new Error(`unknown poll kind ${poll.kind}`);
}

function reportPoller(poll, { createdMs, baseline }) {
  let lastKey = null;
  return {
    step() {
      const r = reportState(poll.report, poll.task, createdMs, baseline || { exists: false });
      if (r.state !== 'ok') { lastKey = null; return { done: false, interim: r.state === 'duplicate' ? 'duplicate-report-task' : null, source: poll.report }; }
      // 内容稳定(两次读到同样大小与 mtime)才算写完
      if (r.key !== lastKey) { lastKey = r.key; return { done: false, source: poll.report }; }
      return { done: true, result: { outcome: 'complete', verdict: null, message: r.text, source: poll.report } };
    },
  };
}

function rolloutPoller(poll, { createdMs, now = Date.now }) {
  const since = poll.since_ms ?? createdMs;
  const locator = new SessionLocator(poll.sessions_dir, poll.run_id, since);
  let file = null, lastSize = -1, lastGrow = 0;
  return {
    step() {
      const t = now();
      const s = locator.scan();
      if (!s) { file = null; return { done: false, interim: t - since > poll.locate_seconds * 1000 ? 'no-session' : null }; }
      if (s.path !== file) { file = s.path; lastSize = -1; }
      if (s.size !== lastSize) { lastSize = s.size; lastGrow = t; }
      const r = s.state;
      const extra = { source: file, candidates: s.candidates };
      if (r.state === 'complete') return { done: true, result: { outcome: 'complete', verdict: verdictOf(r.message), message: r.message, tools: r.tools, ...extra } };
      if (r.state === 'aborted') return { done: true, result: { outcome: 'aborted', verdict: null, message: '', tools: r.tools, ...extra } };
      // 回合归属无法确认:不给结论(verdict 为空),报告原样带上;自称的结论单独记下供核对
      if (r.state === 'unattributed') return { done: true, result: { outcome: 'unattributed', verdict: null, claimed_verdict: verdictOf(r.message), message: r.message, tools: r.tools, ...extra } };
      return { done: false, interim: t - lastGrow > poll.stall_seconds * 1000 ? 'stalled' : null, ...extra };
    },
  };
}

// orca-idle(实验性,辅助信号):
//  - 必须有 marker 和登记时取得的有效游标(登记时检查);
//  - marker 必须作为**独立的一行**出现在登记之后的新输出里;工具输出/引用的回显(以 ⎿ 或 > 开头的行)不算;
//  - 之后连续 IDLE_READS_REQUIRED 次 tui-idle,且这期间没有新的输出;
//  - 游标倒退(终端重启/输出被重置)时不完成,报 interim;没有游标报 cursor-missing、游标不合法报 cursor-invalid(都不消费这次的行);
//    输出被截断报 output-truncated。
// 它分不清「最终回报」与「正好打印了同一行」:完成结果标为 auxiliary,通知里写「需要检查」。
// 游标必须是非负整数(字符串或数字);空白、负数、小数都不算
export const validCursor = (c) => /^\d+$/.test(String(c ?? '').trim()) && String(c).trim() === String(c);

export function idlePoller(poll, { baseline, deps = orca }) {
  let cursor = baseline?.cursor;
  let seen = [], ready = false, idle = 0;
  // Claude 的回复行是「⏺ 文字」或缩进不超过两格的续行;工具输出(⎿ 及其更深的缩进)、引用(>)都不算
  const isMarker = (l) => { const m = String(l).match(/^(?:⏺ +| {0,2})(?![⎿>])(.*?)\s*$/); return !!m && m[1] === poll.marker; };
  return {
    step() {
      let r;
      try { r = deps.readStream(poll.watch, cursor); } catch { idle = 0; return { done: false, interim: 'terminal-unreadable' }; }
      // 没有游标或游标不合法:这次读到的行不算(不知道它们在哪),保持原游标,报出来
      if (r.nextCursor === null || r.nextCursor === undefined) { idle = 0; return { done: false, interim: 'cursor-missing' }; }
      if (!validCursor(r.nextCursor)) { idle = 0; return { done: false, interim: 'cursor-invalid' }; }
      if (Number(r.nextCursor) < Number(cursor)) { idle = 0; ready = false; cursor = String(r.nextCursor); return { done: false, interim: 'cursor-reset' }; }
      cursor = String(r.nextCursor);
      // 输出被截断:中间有行丢了,「这期间没有新输出」无从确认——空闲重新计数,并报出来
      const truncated = !!r.truncated;
      if (truncated) idle = 0;
      if (r.lines.length) { idle = 0; seen = seen.concat(r.lines).slice(-SEEN_LINES_KEPT); }
      if (!ready && r.lines.some(isMarker)) ready = true;
      if (truncated) return { done: false, interim: 'output-truncated' };
      if (!ready) return { done: false };
      if (r.lines.length) return { done: false };
      idle = deps.waitIdle(poll.watch) ? idle + 1 : 0;
      if (idle < IDLE_READS_REQUIRED) return { done: false };
      return { done: true, result: { outcome: 'complete', auxiliary: true, verdict: null, message: seen.slice(-IDLE_MESSAGE_LINES).join('\n'), source: `orca terminal ${poll.watch}` } };
    },
  };
}
