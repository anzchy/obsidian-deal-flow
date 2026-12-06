// 读 Codex 的会话文件(~/.codex/sessions/**/rollout-*.jsonl)。只读。
// parseRollout / verdictOf 原本在 codex-acceptance/scripts/run-acceptance.mjs,搬到这里供监听器复用;
// run-acceptance.mjs 原样再导出它们。唯一的改动:Run ID 按整词匹配(acc-1 不再匹配 acc-10)。
import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 整词:前面不是 ID 字符;后面不是 ID 字符,也不是「点 + ID 字符」(句末的点可以)
export function containsRunId(text, runId) {
  return new RegExp(`(^|[^A-Za-z0-9._-])${esc(runId)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`).test(text);
}

// Pure: find the final report in a rollout's text. `runId` (optional) anchors to our prompt.
export function parseRollout(text, runId) {
  let promptSeen = !runId, tools = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload || {};
    if (!promptSeen) { if (o.type === 'response_item' && p.role === 'user' && containsRunId(line, runId)) promptSeen = true; continue; }
    if (p.type === 'function_call' || p.type === 'custom_tool_call') tools++;
    if (o.type === 'event_msg' && p.type === 'task_complete') return { state: 'complete', message: p.last_agent_message || '', tools };
    if (o.type === 'event_msg' && (p.type === 'turn_aborted' || p.type === 'task_aborted')) return { state: 'aborted', message: '', tools };
  }
  return { state: promptSeen ? 'running' : 'waiting-prompt', message: '', tools };
}

export function verdictOf(message) {
  const last = message.split('\n').map((s) => s.trim()).filter(Boolean).pop() || '';
  if (/^\W*ALL PASS\W*$/i.test(last)) return 'ALL PASS';
  if (/^\W*HAS FAILURES\W*$/i.test(last)) return 'HAS FAILURES';
  return null;
}

export function* walkJsonl(dir) {
  let ents; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walkJsonl(p); else if (e.name.endsWith('.jsonl')) yield p;
  }
}

export function head(p, n = 400000) {
  const fd = openSync(p, 'r');
  try { const b = Buffer.alloc(n); const r = readSync(fd, b, 0, n, 0); return b.toString('utf8', 0, r); } finally { closeSync(fd); }
}

// 登记之后(留 5 秒余量)改过、开头含本 Run ID 的会话文件;没有就 null
export function findSession(dir, runId, sinceMs) {
  for (const f of walkJsonl(dir)) {
    try { if (statSync(f).mtimeMs >= sinceMs - 5000 && containsRunId(head(f), runId)) return f; } catch {}
  }
  return null;
}
