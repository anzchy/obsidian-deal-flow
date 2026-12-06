// 读 Codex 的会话文件(~/.codex/sessions/**/rollout-*.jsonl)。只读。
// parseRollout / verdictOf 原本在 codex-acceptance/scripts/run-acceptance.mjs,搬到这里供监听器复用;
// run-acceptance.mjs 原样再导出它们。
// 起点的认定:只认 **用户消息** 里完整的 `Run ID: <id>` 字段(前面是开头或空白;后面是空白、`|`、行尾,
// 或「`.` 再接空白/行尾」——兼容旧提示词 `Run ID: acc-x. Read …`;`acc-1..z`、`acc-1.z` 都不算 acc-1)。
// 给了 sinceMs 时,这条用户消息的 timestamp 必须不早于它(登记时刻),没有 timestamp 的不算。
// 同一个 ID 在同一文件里出现多次,以最后一次为准(重发后取新一轮的结论)。
// 结论归属(按本机真实会话文件确认过的字段):回合开始是 event_msg/task_started{turn_id};
// 用户消息带 internal_chat_message_metadata_passthrough.turn_id;结束是 event_msg/task_complete{turn_id}
// (或 turn_aborted/task_aborted)。只认 turn_id 与我们那条用户消息所在回合相同的结束事件。
// 归属无法确认——完成事件不带 turn_id,或我们这一回合的 ID 无从得知——时**不给结论**:state 'unattributed'
// (报告原样带上,由调度者核对),不再像旧版那样把「下一个结束事件」当成本次结论。
// 只读模式(runId 为空,如 --session)不做归属,取第一个结束事件。
import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const runIdField = (runId) => new RegExp(`(?:^|\\s)Run ID: ${esc(runId)}(?=[\\s|]|\\.(?:\\s|$)|$)`);

// 用户消息的文字(content 可以是字符串或 [{type,text}] 数组)
export function userText(o) {
  const p = o?.payload || {};
  if (o?.type !== 'response_item' || p.role !== 'user') return null;
  if (typeof p.content === 'string') return p.content;
  if (Array.isArray(p.content)) return p.content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('\n');
  return null;
}

const turnOfItem = (p) => p?.internal_chat_message_metadata_passthrough?.turn_id ?? null;

// 增量解析器:feed() 接收任意切开的文本,只处理完整的行
export class RolloutTracker {
  constructor(runId, { sinceMs } = {}) {
    this.field = runId ? runIdField(runId) : null;
    this.sinceMs = Number.isFinite(sinceMs) ? sinceMs : null;
    this.partial = '';
    this.promptSeen = !runId;
    this.promptAt = null;      // 我们那条用户消息的 timestamp(ms)
    this.currentTurn = null;   // 最近一个开始、还没结束的回合
    this.ourTurn = null;       // 我们那条用户消息所在的回合
    this.adoptNext = false;    // 提示词所在回合不明:认下一个开始的回合
    this.tools = 0;
    this.result = null; // { state: 'complete'|'aborted', message }
  }
  feed(chunk) {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop();
    for (const line of lines) this.line(line);
    return this;
  }
  isOurPrompt(o) {
    if (!this.field) return false;
    const text = userText(o);
    if (text === null || !this.field.test(text)) return false;
    if (this.sinceMs === null) return true;
    const ts = Date.parse(o.timestamp);
    return Number.isFinite(ts) && ts >= this.sinceMs;
  }
  line(line) {
    if (!line.trim()) return;
    let o; try { o = JSON.parse(line); } catch { return; }
    const p = o.payload || {};
    const ev = o.type === 'event_msg' ? p.type : null;
    if (ev === 'task_started') {
      this.currentTurn = p.turn_id ?? null;
      if (this.adoptNext && this.promptSeen && !this.result) { this.ourTurn = this.currentTurn; this.adoptNext = false; }
      return;
    }
    if (this.isOurPrompt(o)) {
      this.promptSeen = true; this.tools = 0; this.result = null;
      this.promptAt = Number.isFinite(Date.parse(o.timestamp)) ? Date.parse(o.timestamp) : null;
      this.ourTurn = turnOfItem(p) ?? this.currentTurn ?? null;
      this.adoptNext = this.ourTurn === null;
      return;
    }
    const ended = ev === 'task_complete' || ev === 'turn_aborted' || ev === 'task_aborted';
    const tid = ended ? (p.turn_id ?? null) : turnOfItem(p);
    if (ended && (!tid || tid === this.currentTurn)) this.currentTurn = null;
    if (!this.promptSeen || this.result) return;
    if (!ended) {
      if ((p.type === 'function_call' || p.type === 'custom_tool_call') && (!this.ourTurn || !tid || tid === this.ourTurn)) this.tools++;
      return;
    }
    const message = ev === 'task_complete' ? p.last_agent_message || '' : '';
    if (!this.field) { this.result = { state: ev === 'task_complete' ? 'complete' : 'aborted', message }; return; }
    if (this.ourTurn && tid && tid !== this.ourTurn) return; // 别的回合
    if (!this.ourTurn || !tid) { this.result = { state: 'unattributed', message, ended: ev }; return; }
    this.result = { state: ev === 'task_complete' ? 'complete' : 'aborted', message };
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

// 跟踪 sessionsDir 下登记后改过的所有会话文件,增量读。候选 = 含本 Run ID 的用户消息、且其 timestamp 不早于登记;
// 多个候选时取那条用户消息最新的一个(不看文件 mtime)。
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
      if (!e || st.size < e.offset) { e = { offset: 0, tracker: new RolloutTracker(this.runId, { sinceMs: this.sinceMs }), decoder: new TextDecoder('utf-8') }; this.files.set(f, e); }
      if (st.size > e.offset) {
        const r = readFrom(f, e.offset);
        e.tracker.feed(e.decoder.decode(r.bytes, { stream: true }));
        e.offset = r.end;
      }
      e.mtimeMs = st.mtimeMs; e.size = st.size;
    }
    for (const f of [...this.files.keys()]) if (!seen.has(f)) this.files.delete(f);
    const cands = [...this.files].filter(([, e]) => e.tracker.promptSeen && e.tracker.promptAt !== null);
    let best = null;
    for (const [path, e] of cands) if (!best || e.tracker.promptAt > best.e.tracker.promptAt) best = { path, e };
    if (!best) return null;
    return { path: best.path, size: best.e.size, state: best.e.tracker.state(), candidates: cands.length,
      prompt_at: new Date(best.e.tracker.promptAt).toISOString(), chosen_by: 'latest Run ID prompt not earlier than registration' };
  }
}

// 登记后、含本 Run ID 提示词的最新会话文件;没有就 null
export function findSession(dir, runId, sinceMs) {
  return new SessionLocator(dir, runId, sinceMs).scan()?.path ?? null;
}
