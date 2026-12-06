// 读 Codex 的会话文件(~/.codex/sessions/**/rollout-*.jsonl)。只读。
// parseRollout / verdictOf 原本在 codex-acceptance/scripts/run-acceptance.mjs,搬到这里供监听器复用;
// run-acceptance.mjs 原样再导出它们。
// 起点的认定:只认 **用户消息** 里完整的 `Run ID: <id>` 字段(前面是开头或空白,后面必须是空白或结尾);
// 同一个 ID 在同一文件里出现多次,以最后一次为准(重发后取新一轮的结论)。
import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const runIdField = (runId) => new RegExp(`(?:^|\\s)Run ID: ${esc(runId)}(?=\\s|$)`);

// 用户消息的文字(content 可以是字符串或 [{type,text}] 数组)
export function userText(o) {
  const p = o?.payload || {};
  if (o?.type !== 'response_item' || p.role !== 'user') return null;
  if (typeof p.content === 'string') return p.content;
  if (Array.isArray(p.content)) return p.content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('\n');
  return null;
}

// 增量解析器:feed() 接收任意切开的文本,只处理完整的行
export class RolloutTracker {
  constructor(runId) {
    this.field = runId ? runIdField(runId) : null;
    this.partial = '';
    this.promptSeen = !runId;
    this.tools = 0;
    this.result = null; // { state: 'complete'|'aborted', message }
  }
  feed(chunk) {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop();
    for (const line of lines) this.line(line);
    return this;
  }
  line(line) {
    if (!line.trim()) return;
    let o; try { o = JSON.parse(line); } catch { return; }
    const text = this.field ? userText(o) : null;
    if (text !== null && this.field.test(text)) { this.promptSeen = true; this.tools = 0; this.result = null; return; }
    if (!this.promptSeen || this.result) return;
    const p = o.payload || {};
    if (p.type === 'function_call' || p.type === 'custom_tool_call') this.tools++;
    if (o.type === 'event_msg' && p.type === 'task_complete') this.result = { state: 'complete', message: p.last_agent_message || '' };
    if (o.type === 'event_msg' && (p.type === 'turn_aborted' || p.type === 'task_aborted')) this.result = { state: 'aborted', message: '' };
  }
  state() {
    if (this.result) return { ...this.result, tools: this.tools };
    return { state: this.promptSeen ? 'running' : 'waiting-prompt', message: '', tools: this.tools };
  }
}

// Pure: find the final report in a rollout's text. `runId` (optional) anchors to our prompt.
export function parseRollout(text, runId) {
  return new RolloutTracker(runId).feed(text.endsWith('\n') ? text : text + '\n').state();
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

export function readFrom(path, offset) {
  const fd = openSync(path, 'r');
  try {
    const chunks = []; let pos = offset;
    const buf = Buffer.alloc(1 << 20);
    for (;;) { const n = readSync(fd, buf, 0, buf.length, pos); if (n <= 0) break; chunks.push(Buffer.from(buf.subarray(0, n))); pos += n; }
    return { bytes: Buffer.concat(chunks), end: pos };
  } finally { closeSync(fd); }
}

// 跟踪 sessionsDir 下登记后改过的所有会话文件,增量读;返回含本 Run ID 的候选里最新的一个
export class SessionLocator {
  constructor(sessionsDir, runId, sinceMs) {
    Object.assign(this, { sessionsDir, runId, sinceMs });
    this.files = new Map(); // path -> { offset, tracker, mtimeMs, size, decoder }
  }
  scan() {
    const seen = new Set();
    for (const f of walkJsonl(this.sessionsDir)) {
      let st; try { st = statSync(f); } catch { continue; }
      if (st.mtimeMs < this.sinceMs - 5000) continue;
      seen.add(f);
      let e = this.files.get(f);
      if (!e || st.size < e.offset) { e = { offset: 0, tracker: new RolloutTracker(this.runId), decoder: new TextDecoder('utf-8') }; this.files.set(f, e); }
      if (st.size > e.offset) {
        const r = readFrom(f, e.offset);
        e.tracker.feed(e.decoder.decode(r.bytes, { stream: true }));
        e.offset = r.end;
      }
      e.mtimeMs = st.mtimeMs; e.size = st.size;
    }
    for (const f of [...this.files.keys()]) if (!seen.has(f)) this.files.delete(f);
    let best = null;
    for (const [path, e] of this.files) {
      if (!e.tracker.promptSeen) continue;
      if (!best || e.mtimeMs > best.mtimeMs) best = { path, ...e };
    }
    return best ? { path: best.path, size: best.size, state: best.tracker.state(), candidates: [...this.files.values()].filter((e) => e.tracker.promptSeen).length } : null;
  }
}

// 兼容旧调用:登记后改过、含本 Run ID 的最新会话文件;没有就 null
export function findSession(dir, runId, sinceMs) {
  return new SessionLocator(dir, runId, sinceMs).scan()?.path ?? null;
}
// 旧名字留给测试:整词判断
export const containsRunId = (text, runId) => runIdField(runId).test(text);
