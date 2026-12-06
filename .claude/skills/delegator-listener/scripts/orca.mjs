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
// 只有**能证明没送达**的才是 'rejected':进程正常退出、退出码非 0、输出是 { ok:false },并且
//   - 错误码在 NOT_SENT_CODES 里(终端句柄失效/不存在;Orca 的 runtime 身份核对失败,消息里写明 Nothing was sent),或
//   - error.data 明说 requestSent === false 或 effectsApplied === false(Orca 源码里「请求没发出/没有生效」的标记)。
// 其余一切(退出码 0 的 ok:false、超时、信号、读不懂、未知错误码、runtime_timeout 之类「可能已被接受」的)都是 'unknown'。
// terminal_gone 不算:终端可能是在收到提示词之后才退出的。
// 依据:本机 /Applications/Orca.app 的 orca CLI(terminal send --help 与 out/cli/index.js),2026-12-06 读取。
export const NOT_SENT_CODES = new Set(['terminal_handle_stale', 'terminal_not_found', 'runtime_source_unverifiable', 'runtime_source_mismatch']);
const retryIdOf = (err) => (typeof err?.data?.orchestrationRequestId === 'string' ? err.data.orchestrationRequestId : null);
function classifyError(err) {
  const d = err?.data && typeof err.data === 'object' ? err.data : {};
  const provenNotSent = NOT_SENT_CODES.has(err?.code) || d.requestSent === false || d.effectsApplied === false;
  return { kind: provenNotSent ? 'rejected' : 'unknown', code: err?.code ?? null, retryRequest: retryIdOf(err) };
}
// execFileSync 抛出的错误 → { kind:'rejected'|'unknown', code, retryRequest, why }
export function sendFailure(e) {
  if (e?.code === 'ENOENT' || e?.code === 'EACCES') return { kind: 'rejected', code: e.code, retryRequest: null, why: 'orca could not start' };
  if (e?.signal || e?.code === 'ETIMEDOUT') return { kind: 'unknown', code: e.code ?? e.signal, retryRequest: null, why: 'timed out or killed' };
  const o = parseOrcaOutput(e?.stdout);
  if (!Number.isInteger(e?.status) || e.status === 0 || !o || o.ok) return { kind: 'unknown', code: null, retryRequest: null, why: 'unreadable failure' };
  return { ...classifyError(o.error), why: o.error?.message ?? '' };
}
// 退出码 0 时的输出 → null(发出去了)或 { kind:'unknown', … }(ok:false 或读不懂;退出码 0 从不算「确定没发」)
export function sendOutcome(stdout) {
  const o = parseOrcaOutput(stdout);
  if (o?.ok) return null;
  return { kind: 'unknown', code: o?.error?.code ?? null, retryRequest: o ? retryIdOf(o.error) : null, why: o ? 'ok:false with exit code 0' : 'unreadable output' };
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
