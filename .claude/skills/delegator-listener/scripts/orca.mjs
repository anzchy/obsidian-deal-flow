// 对本地 `orca` CLI 的薄封装(argv,不经 shell)与 Claude 输入框判断。$ORCA_CLI_COMMAND 可换成测试用的假 orca。
// orca-terminal 路线与 orca-idle 轮询是**实验性**的:真机未验证,需要显式 --experimental。
import { execFileSync } from 'node:child_process';

export const ORCA_CALL_TIMEOUT_MS = 30000;
export const IDLE_WAIT_MS = 3000;
export const orcaBin = () => process.env.ORCA_CLI_COMMAND || 'orca';

// orca --json 的输出只在这里解析(监听器与验收脚本共用)。返回 { ok:true, result } | { ok:false, error } | null(读不懂)
export function parseOrcaOutput(stdout) {
  let o; try { o = JSON.parse(String(stdout ?? '').trim()); } catch { return null; }
  if (!o || typeof o !== 'object' || typeof o.ok !== 'boolean') return null;
  if (o.ok) return o.result && typeof o.result === 'object' ? { ok: true, result: o.result } : null;
  return { ok: false, error: o.error && typeof o.error === 'object' ? o.error : {} };
}

export function orcaJson(args, timeoutMs = ORCA_CALL_TIMEOUT_MS) {
  const out = execFileSync(orcaBin(), [...args, '--json'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  const o = parseOrcaOutput(out);
  if (!o?.ok) throw new Error(`unexpected orca output: ${out.slice(0, 200)}`);
  return o.result;
}

// ---- 发送结果的分类(验收脚本发任务时用)----
// 依据:本机 /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli 的真实源码(2026-12-06 只读):
//   runtime/connection/terminal-prompt-mutation-recovery.js —— 送达无法证明时**保留原错误码**,只加
//     data.deliveryOutcome:'unknown' 与 data.retrySafe:false(并删掉 orchestrationRequestId);
//   runtime/connection/transport.js、client-error-recovery.js、runtime-restarting-error.js —— 只有请求确实没写出去
//     才设 data.requestSent:false;
//   terminals/terminal-send.js + terminal-format.js —— 成功时 result.send = { accepted, prompt:{ requestId, stages, observation, provider } },
//     stages 依次是 input_accepted、turn_started;--wait-submit 超时只返回 input_accepted(不重发)。
// 判定(优先级从高到低):
//   1. 任何一层(顶层 / error / error.data)有 deliveryOutcome:'unknown' 或 retrySafe:false → 'unknown'(哪怕错误码是 terminal_handle_stale);
//   2. 进程正常退出、退出码非 0、输出 { ok:false },且 requestSent:false 或 effectsApplied:false,或错误码在 NOT_SENT_CODES → 'rejected';
//   3. 其余一切 → 'unknown'。terminal_gone 不算(终端可能是收到提示词之后才退出的)。
export const NOT_SENT_CODES = new Set(['terminal_handle_stale', 'terminal_not_found', 'runtime_source_unverifiable', 'runtime_source_mismatch']);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export function deliveryUnknownMarked(...layers) {
  return layers.map(obj).some((l) => l.deliveryOutcome === 'unknown' || l.retrySafe === false);
}
const retryIdOf = (err) => (typeof obj(obj(err).data).orchestrationRequestId === 'string' ? err.data.orchestrationRequestId : null);
function classifyError(top, err) {
  const d = obj(obj(err).data);
  const base = { code: obj(err).code ?? null, retryRequest: retryIdOf(err) };
  // 四层都看:JSON 顶层、顶层的 data、error、error.data
  if (deliveryUnknownMarked(top, obj(top).data, err, d)) return { ...base, kind: 'unknown', why: 'orca marked the delivery outcome unknown (retrySafe:false)' };
  const provenNotSent = d.requestSent === false || d.effectsApplied === false || NOT_SENT_CODES.has(base.code);
  return { ...base, kind: provenNotSent ? 'rejected' : 'unknown', why: obj(err).message ?? '' };
}
// execFileSync 抛出的错误 → { kind:'rejected'|'unknown', code, retryRequest, why }
export function sendFailure(e) {
  if (e?.code === 'ENOENT' || e?.code === 'EACCES') return { kind: 'rejected', code: e.code, retryRequest: null, why: 'orca could not start' };
  if (e?.signal || e?.code === 'ETIMEDOUT') return { kind: 'unknown', code: e.code ?? e.signal, retryRequest: null, why: 'timed out or killed' };
  let raw = null; try { raw = JSON.parse(String(e?.stdout ?? '').trim()); } catch {}
  const o = parseOrcaOutput(e?.stdout);
  if (!Number.isInteger(e?.status) || e.status === 0 || !o) return { kind: 'unknown', code: null, retryRequest: null, why: 'unreadable failure' };
  if (o.ok) return { ...promptReceipt(o.result), kind: 'unknown', why: `exit ${e.status} with ok:true${o.result?.send?.accepted === false ? ' (input refused)' : ''}` };
  return classifyError(raw, o.error);
}
// 成功回执里的提示词阶段:{ requestId, stages, observation }
function promptReceipt(result) {
  const pr = obj(obj(obj(result).send).prompt);
  const id = typeof pr.requestId === 'string' && pr.requestId !== 'unsupported-old-host' ? pr.requestId : null;
  return { retryRequest: id, stages: Array.isArray(pr.stages) ? pr.stages : [], observation: pr.observation ?? null, code: null };
}
// 退出码 0 时的输出:
//   null                        —— accepted:true 且阶段里有 turn_started(Codex 的回合确实开始了);
//   { kind:'accepted', … }      —— accepted:true、只到 input_accepted(--wait-submit 超时):Orca 说「未证实」不是「失败」,继续等;
//   { kind:'unknown', … }       —— 其余一切(ok:false、标了送达未知、accepted 不是 true、没有阶段、权限/进程被替换的观察结果、读不懂)。
export function sendOutcome(stdout) {
  let raw = null; try { raw = JSON.parse(String(stdout ?? '').trim()); } catch {}
  const o = parseOrcaOutput(stdout);
  if (!o) return { kind: 'unknown', code: null, retryRequest: null, why: 'unreadable output' };
  if (!o.ok) return { ...classifyError(raw, o.error), kind: 'unknown', why: 'ok:false with exit code 0' };
  const rec = promptReceipt(o.result);
  const send = obj(o.result.send);
  if (deliveryUnknownMarked(raw, o.result, send, send.prompt)) return { ...rec, kind: 'unknown', why: 'orca marked the delivery outcome unknown' };
  if (send.accepted !== true) return { ...rec, kind: 'unknown', why: 'send.accepted is not true' };
  if (rec.observation === 'permission' || rec.observation === 'incarnation_replaced') return { ...rec, kind: 'unknown', why: `delivery observation ${rec.observation}` };
  if (rec.stages.includes('turn_started')) return null;
  if (rec.stages.includes('input_accepted')) return { ...rec, kind: 'accepted', why: 'input accepted; turn start not observed yet' };
  return { ...rec, kind: 'unknown', why: 'no recognized delivery stage' };
}

export const listTerminals = () => {
  const t = orcaJson(['terminal', 'list']).terminals;
  if (!Array.isArray(t)) throw new Error('orca terminal list: no terminals array');
  return t;
};

// 窗格身份:这些字段**必须全部存在**(非空字符串),且 connected/writable 必须是 true;缺一个就不登记、不发送。
export const IDENTITY_KEYS = ['handle', 'tabId', 'leafId', 'incarnationId', 'worktreePath'];
export function identityProblem(t) {
  if (!t || typeof t !== 'object') return 'terminal record missing';
  for (const k of IDENTITY_KEYS) if (typeof t[k] !== 'string' || !t[k]) return `terminal field ${k} missing`;
  if (t.connected !== true) return 'terminal not connected (connected !== true)';
  if (t.writable !== true) return 'terminal not writable (writable !== true)';
  return null;
}
export function snapshotOf(t) {
  const p = identityProblem(t);
  if (p) throw new Error(p);
  return Object.fromEntries(IDENTITY_KEYS.map((k) => [k, t[k]]));
}

// 返回 { ok, reason, terminal }
export function checkIdentity(terminals, destination, snapshot) {
  const missing = IDENTITY_KEYS.filter((k) => typeof snapshot?.[k] !== 'string' || !snapshot[k]);
  if (missing.length) return { ok: false, reason: `registered snapshot incomplete: ${missing.join(',')}` };
  const hits = terminals.filter((t) => t.handle === destination.terminal);
  if (hits.length !== 1) return { ok: false, reason: `expected exactly one terminal ${destination.terminal}, found ${hits.length}` };
  const t = hits[0];
  const p = identityProblem(t);
  if (p) return { ok: false, reason: p };
  if (t.worktreePath !== destination.cwd) return { ok: false, reason: `worktreePath ${t.worktreePath} != cwd ${destination.cwd}` };
  for (const k of IDENTITY_KEYS) if (t[k] !== snapshot[k]) return { ok: false, reason: `${k} changed: ${snapshot[k]} -> ${t[k]}` };
  return { ok: true, terminal: t };
}

export function readScreen(handle) {
  const t = orcaJson(['terminal', 'read', '--terminal', handle, '--screen']).terminal;
  if (!t || !Array.isArray(t.tail)) throw new Error('orca terminal read: no tail');
  if (t.source && t.source !== 'screen') throw new Error(`orca terminal read: wanted a screen, got ${t.source}`);
  return { lines: t.tail, draft: typeof t.draft === 'string' ? t.draft : '', source: t.source };
}

export function readStream(handle, cursor) {
  const args = ['terminal', 'read', '--terminal', handle, '--limit', '2000'];
  if (cursor !== undefined && cursor !== null) args.push('--cursor', String(cursor));
  const t = orcaJson(args).terminal;
  return { lines: Array.isArray(t?.tail) ? t.tail : [], nextCursor: t?.nextCursor ?? null, latestCursor: t?.latestCursor ?? t?.nextCursor ?? null, truncated: !!t?.truncated };
}

export function waitIdle(handle, timeoutMs = IDLE_WAIT_MS) {
  try { execFileSync(orcaBin(), ['terminal', 'wait', '--terminal', handle, '--for', 'tui-idle', '--timeout-ms', String(timeoutMs)],
    { stdio: 'ignore', timeout: timeoutMs + 10000 }); return true; } catch { return false; }
}

export function sendLine(handle, text) {
  return orcaJson(['terminal', 'send', '--terminal', handle, '--text', text, '--enter'], ORCA_CALL_TIMEOUT_MS);
}

// ---- Claude Code 输入框 ----
// 只有**正向证据**才返回 'empty'(白名单,不是黑名单):
//   1. 屏幕最后两条整行横线之间恰好一行,以 ❯ 开头且其后为空白;
//   2. 下边框之后的每一行都是认得的 Claude Code 状态行(STATUS_LINES),最多 MAX_FOOTER_LINES 行;
//      任何认不出的行(授权提示、选项、换了措辞的对话框……)都让结果变成 'unknown';
//   3. Orca 的草稿为空。
// 认得出的选择对话框(已知页脚 + 光标)返回 'dialog';框里有字返回 'typing';其余一律 'unknown'(保持不发)。
// Orca 的 --screen 是纯文本,分不出 Claude 灰色的建议文字:它算 typing(只会多等)。
export const MAX_FOOTER_LINES = 6;
const RULE = /^─{20,}(?: .* ─)?$/;
const DIALOG_FOOTER = /^Enter to (?:select|confirm) · (?:.* · )?Esc to cancel$/;
const DIALOG_CURSOR = /^\s*❯\s+\S/;
// 状态行的已知形状——**只收本机实际见过的字样**(2026-12 取样),缩进恰好两格:
//   [Opus 5.5] │ listener git:(feat/delegator-listener)      [Opus] │ demo-wt
//   Context █░░░░░░░░░ 7%                                   (10 格进度条)
//   ⏵⏵ auto mode on · 1 shell · esc to interrupt · ← 11 agents · ↓ to manage
//   ⏵⏵ auto mode on (shift+tab to cycle) · ← 11 agents · PR #2
//   ? for shortcuts
// 代价:Claude Code 改了状态行字样,或用户自定义了状态行,就永远是 'unknown'(保持不发,10 分钟后 attention,
// 最终放弃并保留通知)——宁可不发,不误发。见 SKILL.md「输入框白名单」。
const STATUS_ITEM = /^(?:\d{1,3} shells?|esc to interrupt|← \d{1,3} agents?|↓ to manage|PR #\d{1,6})$/;
export const STATUS_LINES = [
  /^ {2}\[(?:Opus|Sonnet|Haiku|Fable)(?: \d{1,2}(?:\.\d{1,2})?)?\] │ [\w.-]{1,60}(?: git:\([\w./-]{1,100}\))?$/,
  /^ {2}Context [█░]{10} \d{1,3}%$/,
  (l) => { const m = l.match(/^ {2}⏵⏵ auto mode on(?: \(shift\+tab to cycle\))?((?: · [^·]+)*)$/); return !!m && m[1].split(' · ').slice(1).every((x) => STATUS_ITEM.test(x.trim())); },
  /^ {2}\? for shortcuts$/,
];
const blank = (s) => !String(s).replace(/[\s ]/g, '');
const isStatusLine = (l) => STATUS_LINES.some((re) => (typeof re === 'function' ? re(l) : re.test(l)));

// 'empty' | 'typing' | 'dialog' | 'unknown'
export function classifyInput(rawLines, draft = '') {
  const lines = (rawLines || []).map((l) => String(l).replace(/\s+$/, ''));
  if (!blank(draft || '')) return 'typing';
  let last = lines.length - 1;
  while (last >= 0 && blank(lines[last])) last--;
  if (last < 0) return 'unknown';
  if (DIALOG_FOOTER.test(lines[last].trim())) {
    let r = last - 1;
    while (r >= 0 && !RULE.test(lines[r].trim())) r--;
    if (r >= 0 && lines.slice(r + 1, last).some((l) => DIALOG_CURSOR.test(l))) return 'dialog';
    return 'unknown';
  }
  const rules = [];
  lines.forEach((l, i) => { if (RULE.test(l.trim())) rules.push(i); });
  if (rules.length < 2) return 'unknown';
  const [top, bottom] = rules.slice(-2);
  const box = lines.slice(top + 1, bottom);
  if (box.length === 0 || !/^❯(?:[\s ]|$)/.test(box[0])) return 'unknown';
  if (!blank(box[0].slice(1)) || box.slice(1).some((l) => !blank(l))) return 'typing';
  if (box.length !== 1) return 'unknown';
  const footer = lines.slice(bottom + 1, last + 1).filter((l) => !blank(l)); // 空行无害
  if (footer.length > MAX_FOOTER_LINES) return 'unknown';
  if (!footer.every(isStatusLine)) return 'unknown';
  return 'empty';
}
