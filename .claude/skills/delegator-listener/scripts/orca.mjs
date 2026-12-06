// 对本地 `orca` CLI 的薄封装(argv,不经 shell)与 Claude 输入框判断。$ORCA_CLI_COMMAND 可换成测试用的假 orca。
import { execFileSync } from 'node:child_process';

export const orcaBin = () => process.env.ORCA_CLI_COMMAND || 'orca';

export function orcaJson(args, timeoutMs = 30000) {
  const out = execFileSync(orcaBin(), [...args, '--json'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  const o = JSON.parse(out);
  if (!o || typeof o !== 'object' || !o.result) throw new Error(`unexpected orca output: ${out.slice(0, 200)}`);
  return o.result;
}

export const listTerminals = () => {
  const t = orcaJson(['terminal', 'list']).terminals;
  if (!Array.isArray(t)) throw new Error('orca terminal list: no terminals array');
  return t;
};

// 窗格身份:登记时记下,送前送后都必须完全相同。incarnationId 变了说明终端进程重启过。
export const IDENTITY_KEYS = ['handle', 'tabId', 'leafId', 'incarnationId', 'worktreePath'];
export function snapshotOf(t) {
  const s = {};
  for (const k of IDENTITY_KEYS) if (t[k] !== undefined) s[k] = t[k];
  return s;
}

// 返回 { ok, reason }
export function checkIdentity(terminals, destination, snapshot) {
  const hits = terminals.filter((t) => t.handle === destination.terminal);
  if (hits.length !== 1) return { ok: false, reason: `expected exactly one terminal ${destination.terminal}, found ${hits.length}` };
  const t = hits[0];
  if (t.worktreePath !== destination.cwd) return { ok: false, reason: `worktreePath ${t.worktreePath} != cwd ${destination.cwd}` };
  for (const k of Object.keys(snapshot)) {
    if (t[k] !== snapshot[k]) return { ok: false, reason: `${k} changed: ${snapshot[k]} -> ${t[k]}` };
  }
  if (t.connected === false || t.writable === false) return { ok: false, reason: 'terminal not connected/writable' };
  return { ok: true, terminal: t };
}

export function readScreen(handle) {
  const t = orcaJson(['terminal', 'read', '--terminal', handle, '--screen']).terminal;
  if (!t || !Array.isArray(t.tail)) throw new Error('orca terminal read: no tail');
  return { lines: t.tail, draft: typeof t.draft === 'string' ? t.draft : '', source: t.source };
}

export function readStream(handle, cursor) {
  const args = ['terminal', 'read', '--terminal', handle, '--limit', '2000'];
  if (cursor !== undefined && cursor !== null) args.push('--cursor', String(cursor));
  const t = orcaJson(args).terminal;
  return { lines: Array.isArray(t?.tail) ? t.tail : [], nextCursor: t?.nextCursor ?? null, latestCursor: t?.latestCursor ?? t?.nextCursor ?? null };
}

export function waitIdle(handle, timeoutMs) {
  try { execFileSync(orcaBin(), ['terminal', 'wait', '--terminal', handle, '--for', 'tui-idle', '--timeout-ms', String(timeoutMs)],
    { stdio: 'ignore', timeout: timeoutMs + 10000 }); return true; } catch { return false; }
}

export function sendLine(handle, text) {
  return orcaJson(['terminal', 'send', '--terminal', handle, '--text', text, '--enter'], 30000);
}

// ---- Claude Code 输入框 ----
// 输入框在最后两条整行横线之间(上边框可以以 " <标签> ─" 结尾),第一行以 ❯ 开头。
// Orca 的 --screen 读出来的是纯文本,分不出 Claude 灰色的建议文字:它会被当成 typing(安全的方向:只会多等)。
const RULE = /^─{20,}(?: .* ─)?$/;
const DIALOG_FOOTER = /^Enter to (?:select|confirm) · (?:.* · )?Esc to cancel$/;
const DIALOG_CURSOR = /^\s*❯\s+\S/;
const blank = (s) => !s.replace(/[\s ]/g, '');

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
  if (box.length === 0 || !/^❯(?:[\s ]|$)/.test(box[0])) return 'unknown';
  if (!blank(box[0].slice(1))) return 'typing';
  if (box.slice(1).some((l) => !blank(l))) return 'typing';
  return 'empty';
}
