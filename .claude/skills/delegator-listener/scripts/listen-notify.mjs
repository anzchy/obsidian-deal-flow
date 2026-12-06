#!/usr/bin/env node
// delegator 监听器:派工后登记一个事件,由已脱离的 worker 等完成信号,把完整通知写进事件目录,
// 再按事先登记的路线送达。设计见 docs/design/delegator-listener.md;用法见 ../SKILL.md。
// 零依赖;只用本地文件和本地 `orca` CLI,不联网。只读完成信号,只写自己的事件目录,只往目的地发一行令牌。
import { spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, appendFileSync,
  openSync, closeSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { makePoller } from './poll.mjs';
import { listTerminals, snapshotOf, checkIdentity, readScreen, classifyInput, sendLine, readStream } from './orca.mjs';

export const LISTEN_SCRIPT = fileURLToPath(import.meta.url);
export const EVENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const TOKEN_PREFIX = ': DEAL_FLOW_LISTENER_EVENT_';
export const ROUTES = ['exit-notify', 'orca-terminal', 'none'];
export const POLLS = ['codex-rollout', 'report', 'orca-idle'];
export const defaultStateRoot = () => join(homedir(), '.deal-flow', 'listeners');
const IDENTITY_FIELDS = ['event', 'task', 'route', 'destination', 'poll'];
const ATTENTION_STATES = new Set(['deferred-user-typing', 'delivery-uncertain', 'delivery-failed', 'launch-failed', 'worker-error']);
const FINAL_STATES = new Set(['delivered', 'ready', 'delivery-uncertain']);
const ACTIVE_STATES = new Set(['registered', 'polling', 'notification-ready', 'waiting-user-typing', 'deferred-user-typing']);

export class UsageError extends Error {}
class RefusedError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = () => new Date().toISOString();
const log = (m) => console.error(`[listener ${iso()}] ${m}`);

// ---------- 文件 ----------
function atomicWrite(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}
const writeJson = (p, v) => atomicWrite(p, JSON.stringify(v, null, 2) + '\n');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const F = (dir, name) => join(dir, name);

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}
const identityOf = (c) => JSON.stringify(canon(Object.fromEntries(IDENTITY_FIELDS.map((k) => [k, c[k] ?? null]))));

export function readStatus(dir) {
  try { const s = readJson(F(dir, 'status.json')); return s && typeof s === 'object' && !Array.isArray(s) ? s : null; } catch { return null; }
}
function setStatus(dir, state, extra = {}) {
  const event = basename(dir);
  const outcome = extra.outcome ?? readStatus(dir)?.outcome;
  const s = { event, state, updated_at: iso(), ...(outcome ? { outcome } : {}), ...extra };
  writeJson(F(dir, 'status.json'), s);
  return s;
}
function attention(dir, reason) {
  const line = `${iso()} ${basename(dir)} ${reason} dir=${dir}\n`;
  try { appendFileSync(join(dirname(dir), 'attention.log'), line); } catch {}
  log(`attention: ${reason}`);
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM' ? 'foreign' : false; }
}
const readPid = (p) => { try { return Number(readFileSync(p, 'utf8').trim()); } catch { return 0; } };

// ---------- 登记 ----------
export function buildConfig(o) {
  const bad = (m) => { throw new UsageError(m); };
  if (!o.event || !EVENT_PATTERN.test(o.event)) bad('--event 只能用字母、数字、点、下划线、连字符(≤128),且以字母或数字开头');
  if (!o.task || !String(o.task).trim() || /[\r\n]/.test(o.task)) bad('--task 必须是非空的单行');
  if (!o.route) bad(`--route 必须显式给出:${ROUTES.join(' | ')}(没有默认值)`);
  if (!ROUTES.includes(o.route)) bad(`未知路线 ${o.route}`);
  let destination = null;
  if (o.route === 'orca-terminal') {
    if (!o.terminal || !/^term_[A-Za-z0-9_-]+$/.test(o.terminal)) bad('orca-terminal 路线需要 --terminal <orca 终端句柄 term_…>');
    if (!o.cwd || !isAbsolute(o.cwd) || /[\r\n]/.test(o.cwd)) bad('orca-terminal 路线需要 --cwd <绝对路径>(与 orca terminal list 里的 worktreePath 逐字相同)');
    destination = { terminal: o.terminal, cwd: o.cwd };
  } else if (o.terminal || o.cwd) bad('--terminal/--cwd 只用于 orca-terminal 路线');

  const num = (name, def, min, max) => {
    const raw = o[name];
    if (raw === undefined) return def;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < min || v > max) bad(`--${name.replace(/_/g, '-')} 必须在 ${min} 与 ${max} 之间`);
    return v;
  };
  let poll;
  if (!o.poll) bad(`--poll 必须给出:${POLLS.join(' | ')}`);
  if (o.poll === 'codex-rollout') {
    const runId = o.run_id ?? o.event;
    if (!EVENT_PATTERN.test(runId)) bad('--run-id 格式不对');
    poll = { kind: 'codex-rollout', run_id: runId, sessions_dir: resolve(o.sessions_dir ?? join(homedir(), '.codex', 'sessions')),
      locate_seconds: num('locate_seconds', 180, 0.01, 86400), stall_seconds: num('stall_seconds', 900, 0.1, 86400) };
    if (o.since_ms !== undefined) poll.since_ms = num('since_ms', 0, 0, 1e15);
  } else if (o.poll === 'report') {
    if (!o.report || !isAbsolute(o.report)) bad('report 轮询需要 --report <绝对路径>');
    poll = { kind: 'report', report: o.report, task: o.task };
  } else if (o.poll === 'orca-idle') {
    if (!o.watch || !/^term_[A-Za-z0-9_-]+$/.test(o.watch)) bad('orca-idle 轮询需要 --watch <orca 终端句柄>');
    if (o.marker !== undefined && (!String(o.marker).trim() || /[\r\n]/.test(o.marker))) bad('--marker 必须是非空的单行');
    poll = { kind: 'orca-idle', watch: o.watch, marker: o.marker ? String(o.marker).trim() : null };
  } else bad(`未知轮询方式 ${o.poll}`);

  const defer = num('typing_defer_seconds', 900, 0, 86400);
  const giveUp = num('typing_give_up_seconds', Math.max(14400, defer), 0, 86400);
  if (giveUp < defer) bad('--typing-give-up-seconds 不能小于 --typing-defer-seconds');
  const now = Date.now();
  return {
    schema: 1, event: o.event, task: o.task, route: o.route, destination, poll,
    created_at: new Date(now).toISOString(), created_ms: now,
    interval_seconds: num('interval', 15, 0.01, 600),
    max_minutes: num('max_minutes', 240, 0.001, 10080),
    typing_retry_seconds: num('typing_retry_seconds', 5, 0.01, 300),
    typing_slow_retry_seconds: num('typing_slow_retry_seconds', 60, 0.01, 3600),
    typing_defer_seconds: defer,
    typing_give_up_seconds: giveUp,
    attention_after_seconds: num('attention_after_seconds', 600, 0.01, 86400),
    max_delivery_attempts: num('max_delivery_attempts', 5, 1, 10),
    initial_backoff_seconds: num('initial_backoff_seconds', 5, 0, 300),
  };
}

// 返回 { dir, config, created }。同一事件 ID、同样身份 → 复用;身份不同 → UsageError。
export function registerEvent(opts, stateRoot = defaultStateRoot()) {
  const config = buildConfig(opts);
  mkdirSync(stateRoot, { recursive: true });
  const dir = join(stateRoot, config.event);
  if (existsSync(dir)) return { dir, config: reuse(dir, config), created: false };

  // 新事件:先在登记时核对目的地与基线,失败就不留下事件目录
  if (config.route === 'orca-terminal') {
    let terminals;
    try { terminals = listTerminals(); } catch (e) { throw new UsageError(`orca terminal list 失败:${e.message}`); }
    const hits = terminals.filter((t) => t.handle === config.destination.terminal);
    if (hits.length !== 1) throw new UsageError(`找不到唯一的终端 ${config.destination.terminal}`);
    if (hits[0].worktreePath !== config.destination.cwd) throw new UsageError(`终端的 worktreePath(${hits[0].worktreePath})与 --cwd 不同`);
    config.destination_snapshot = snapshotOf(hits[0]);
  }
  if (config.poll.kind === 'orca-idle') {
    try { config.poll_baseline = { cursor: readStream(config.poll.watch).latestCursor }; } catch (e) { throw new UsageError(`读不到被观察的终端:${e.message}`); }
  }
  try { mkdirSync(dir); } catch (e) {
    if (e.code === 'EEXIST') return { dir, config: reuse(dir, config), created: false };
    throw e;
  }
  writeJson(F(dir, 'config.json'), config);
  setStatus(dir, 'registered');
  return { dir, config, created: true };
}

function reuse(dir, wanted) {
  let have = null;
  for (let i = 0; i < 50 && !have; i++) { try { have = readJson(F(dir, 'config.json')); } catch { const t = Date.now(); while (Date.now() - t < 40); } }
  if (!have) throw new UsageError(`事件目录 ${dir} 已存在但 config.json 读不出`);
  if (identityOf(have) !== identityOf(wanted)) {
    throw new UsageError(`事件 ${wanted.event} 已用于不同的任务/目的地/轮询(event reused with different identity);换一个新的事件 ID`);
  }
  return have;
}

// ---------- worker 进程 ----------
export function ensureWorker(dir) {
  const p = F(dir, 'worker.pid');
  const pid = readPid(p);
  if (pid && pidAlive(pid)) return 'already-running';
  try {
    const fd = openSync(F(dir, 'listener.log'), 'a');
    const child = spawn(process.execPath, [LISTEN_SCRIPT, 'run', '--event-dir', dir], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
    closeSync(fd);
    if (!child.pid) throw new Error('spawn returned no pid');
    child.unref();
    writeFileSync(p, String(child.pid));
    return 'started';
  } catch (e) {
    setStatus(dir, 'launch-failed', { attention: true, reason: e.message });
    attention(dir, `launch-failed ${e.message}`);
    return 'launch-failed';
  }
}

function acquireWorker(dir) {
  const p = F(dir, 'worker.pid');
  for (let i = 0; i < 3; i++) {
    try { writeFileSync(p, String(process.pid), { flag: 'wx' }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const pid = readPid(p);
    if (pid === process.pid) return true;
    if (pid && pidAlive(pid)) return false;
    try { unlinkSync(p); } catch {}
  }
  return false;
}
function releaseWorker(dir) {
  const p = F(dir, 'worker.pid');
  if (readPid(p) === process.pid) { try { unlinkSync(p); } catch {} }
}

export async function runWorker(dir) {
  const config = readJson(F(dir, 'config.json'));
  if (!acquireWorker(dir)) { log('another worker is running; exiting'); return 0; }
  try {
    const st = readStatus(dir);
    if (st && FINAL_STATES.has(st.state) && existsSync(F(dir, 'notification.txt'))) { log(`nothing to do (state ${st.state})`); return 0; }
    let result = existsSync(F(dir, 'poll-result.json')) ? readJson(F(dir, 'poll-result.json')) : null;
    if (!result) result = await pollLoop(dir, config);
    if (!existsSync(F(dir, 'notification.txt'))) {
      // 状态先于通知文件写出:等待者以 notification.txt 出现为准,之后状态只由送达方改
      setStatus(dir, config.route === 'none' ? 'ready' : 'notification-ready', { outcome: result.outcome });
      atomicWrite(F(dir, 'notification.txt'), renderNotification(dir, config, result));
      log(`notification written (${result.outcome})`);
    }
    if (config.route === 'orca-terminal') await deliverOrca(dir, config);
    return 0;
  } catch (e) {
    setStatus(dir, 'worker-error', { attention: true, reason: String(e && e.stack || e) });
    attention(dir, `worker-error ${e && e.message}`);
    return 1;
  } finally {
    releaseWorker(dir);
  }
}

async function pollLoop(dir, config) {
  setStatus(dir, 'polling');
  const poller = makePoller(config.poll, { createdMs: config.created_ms, baseline: config.poll_baseline });
  const deadline = config.created_ms + config.max_minutes * 60000;
  let lastInterim, logged = new Set();
  for (;;) {
    let r;
    try { r = poller.step(); } catch (e) { log(`poll error: ${e.message}`); r = { done: false, interim: 'poll-error' }; }
    if (r.done) {
      const result = { ...r.result, event: config.event, task: config.task, finished_at: iso() };
      writeJson(F(dir, 'poll-result.json'), result);
      return result;
    }
    if (Date.now() > deadline) {
      const result = { outcome: 'timeout', verdict: null, message: `到总时限(${config.max_minutes} 分钟)仍未看到完成信号`, source: r.source ?? null,
        last_interim: r.interim ?? null, event: config.event, task: config.task, finished_at: iso() };
      writeJson(F(dir, 'poll-result.json'), result);
      return result;
    }
    const interim = r.interim || null;
    if (interim !== lastInterim) {
      lastInterim = interim;
      setStatus(dir, 'polling', interim ? { interim, attention: true } : {});
      if (interim && !logged.has(interim)) { logged.add(interim); attention(dir, `interim ${interim}`); }
    }
    await sleep(config.interval_seconds * 1000);
  }
}

export function renderNotification(dir, config, result) {
  const ok = result.outcome === 'complete';
  const label = ok ? (result.verdict ? `已完成,报告自称 ${result.verdict}(仍需独立核对)` : '已完成(仍需独立核对)') : '需要检查';
  const dest = config.route === 'orca-terminal' ? ` ${config.destination.terminal} ${config.destination.cwd}` : '';
  return [
    `Deal-flow listener · 事件 ${config.event}`,
    `任务: ${config.task}`,
    `结果: ${result.outcome} — ${label}`,
    `Verdict: ${result.verdict ?? '无'}`,
    `来源: ${result.source ?? '无'}`,
    `路线: ${config.route}${dest}`,
    `事件目录: ${dir}`,
    `完成时间: ${result.finished_at}`,
    `下一步: 读 poll-result.json 与来源并独立核对;核对后运行 listen-notify.mjs ack --event ${config.event}。这不是验收或审计结论,不要据此合并。`,
    '----- 报告 -----',
    result.message || '(无)',
    '',
  ].join('\n');
}

// ---------- orca-terminal 送达 ----------
async function deliverOrca(dir, config) {
  const st0 = readStatus(dir);
  if (st0 && (st0.state === 'delivered' || st0.state === 'delivery-uncertain')) return;
  const dest = config.destination, snap = config.destination_snapshot || {};
  const token = `${TOKEN_PREFIX}${config.event}`;
  const t0 = performance.now();
  let heldSince = null, attentionOn = false, attempts = 0, heldNoted = false;
  const preflightFail = async (reason) => {
    attempts++;
    if (attempts >= config.max_delivery_attempts) {
      setStatus(dir, 'delivery-failed', { attention: true, reason, attempts });
      attention(dir, `delivery-failed ${reason}`);
      return false;
    }
    log(`preflight failed (${reason}); retry ${attempts}`);
    await sleep(Math.min(60, config.initial_backoff_seconds * 2 ** (attempts - 1)) * 1000);
    return true;
  };
  const identity = () => checkIdentity(listTerminals(), dest, snap);
  const input = () => { const s = readScreen(dest.terminal); return classifyInput(s.lines, s.draft); };

  for (;;) {
    let id, box;
    try { id = identity(); } catch (e) { if (await preflightFail(`orca list: ${e.message}`)) continue; return; }
    if (!id.ok) {
      setStatus(dir, 'delivery-failed', { attention: true, reason: id.reason });
      attention(dir, `delivery-failed ${id.reason}`);
      return;
    }
    try { box = input(); } catch (e) { if (await preflightFail(`orca read: ${e.message}`)) continue; return; }

    if (box !== 'empty') {
      const now = performance.now();
      if (heldSince === null) heldSince = now;
      const held = (now - heldSince) / 1000;
      if (held >= config.typing_give_up_seconds) {
        setStatus(dir, 'deferred-user-typing', { input: box, deferred_seconds: Math.round(held), retrying: false, attention: true });
        attention(dir, `deferred-user-typing gave up after ${Math.round(held)}s (input ${box}); nothing sent`);
        return;
      }
      if ((box === 'dialog' || box === 'unknown') && held >= config.attention_after_seconds && !attentionOn) {
        attentionOn = true;
        attention(dir, `held input=${box} for ${Math.round(held)}s pane=${dest.terminal}`);
      }
      const deferred = held >= config.typing_defer_seconds;
      setStatus(dir, deferred ? 'deferred-user-typing' : 'waiting-user-typing',
        { input: box, deferred_seconds: Math.round(held), retrying: true, ...(attentionOn ? { attention: true } : {}) });
      const wait = deferred ? Math.max(config.typing_slow_retry_seconds, config.typing_retry_seconds) : config.typing_retry_seconds;
      await sleep(Math.min(wait, Math.max(0.01, config.typing_give_up_seconds - held)) * 1000);
      continue;
    }

    // 输入框为空:先记下「可能已发送」,再读一次(闸门读),仍为空才发送
    if (heldSince !== null && !heldNoted) {
      heldNoted = true;
      appendFileSync(F(dir, 'notification.txt'), `Send held ${Math.round((performance.now() - heldSince) / 1000)}s while the destination input box was not empty.\n`);
    }
    setStatus(dir, 'delivery-uncertain', { phase: 'gate', attention: true, reason: 'send in progress or interrupted; never replay automatically' });
    let gate;
    try { gate = input(); } catch (e) { gate = 'unknown'; }
    if (gate !== 'empty') { setStatus(dir, 'waiting-user-typing', { input: gate, deferred_seconds: 0, retrying: true }); if (heldSince === null) heldSince = performance.now(); continue; }
    let sent;
    try { sent = sendLine(dest.terminal, token); } catch (e) {
      setStatus(dir, 'delivery-uncertain', { attention: true, reason: `send error: ${e.message}` });
      attention(dir, `delivery-uncertain send error`);
      return;
    }
    let after;
    try { after = identity(); } catch (e) { after = { ok: false, reason: `orca list after send: ${e.message}` }; }
    if (!after.ok) {
      setStatus(dir, 'delivery-uncertain', { attention: true, reason: `post-send identity: ${after.reason}` });
      attention(dir, `delivery-uncertain post-send ${after.reason}`);
      return;
    }
    writeJson(F(dir, 'receipt.json'), { route: 'orca-terminal', terminal: dest.terminal, cwd: dest.cwd, token, sent_at: iso(),
      before: snap, after: snapshotOf(after.terminal), orca_result: sent, waited_seconds: Math.round((performance.now() - t0) / 1000) });
    setStatus(dir, 'delivered', { via: 'orca-terminal' });
    log('delivered token');
    return;
  }
}

// ---------- exit-notify 等待者 ----------
// 等到 notification.txt 出现就打印到 stdout;exit-notify 事件随后写回执、标 delivered。worker 死了就续跑(最多 3 次)。
export async function runWaiter(dir, { pollMs = 250, print = (t) => process.stdout.write(t) } = {}) {
  const config = readJson(F(dir, 'config.json'));
  writeFileSync(F(dir, 'waiter.pid'), String(process.pid));
  let respawns = 0;
  try {
    for (;;) {
      if (existsSync(F(dir, 'notification.txt'))) {
        print(readFileSync(F(dir, 'notification.txt'), 'utf8'));
        if (config.route === 'exit-notify') markExitDelivered(dir);
        return 0;
      }
      const wpid = readPid(F(dir, 'worker.pid'));
      if (!(wpid && pidAlive(wpid)) && !existsSync(F(dir, 'notification.txt'))) {
        if (respawns >= 3) { console.error(`worker for ${config.event} keeps dying; see ${F(dir, 'listener.log')}`); return 5; }
        respawns++;
        log(`worker not running; starting it (${respawns})`);
        if (ensureWorker(dir) === 'launch-failed') return 5;
      }
      await sleep(pollMs);
    }
  } finally {
    if (readPid(F(dir, 'waiter.pid')) === process.pid) { try { unlinkSync(F(dir, 'waiter.pid')); } catch {} }
  }
}

export function markExitDelivered(dir) {
  const st = readStatus(dir);
  if (st && st.state === 'delivered') return;
  writeJson(F(dir, 'receipt.json'), { route: 'exit-notify', waiter_pid: process.pid, delivered_at: iso() });
  setStatus(dir, 'delivered', { via: 'exit-notify' });
}

// ---------- status / ack ----------
export function eventLines(stateRoot, { all = false } = {}) {
  if (!existsSync(stateRoot)) return [];
  const out = [];
  for (const name of readdirSync(stateRoot).sort()) {
    const dir = join(stateRoot, name);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    if (!all && existsSync(F(dir, 'ack.json'))) continue;
    let config = null; try { config = readJson(F(dir, 'config.json')); } catch {}
    const st = readStatus(dir);
    if (!config || !st) { out.push({ level: 'attention', state: 'invalid', event: name, dir, reasons: [!config ? 'config.json unreadable' : 'status.json unreadable'] }); continue; }
    const reasons = [];
    const state = st.state;
    if (ATTENTION_STATES.has(state)) reasons.push(state === 'deferred-user-typing' && st.retrying ? 'deferred' : state);
    if (st.attention === true && !reasons.length) reasons.push(st.interim ? `interim-${st.interim}` : `held-${st.input ?? 'unknown'}`);
    const worker = readPid(F(dir, 'worker.pid'));
    const wAlive = worker ? pidAlive(worker) : false;
    const workerNeeded = ACTIVE_STATES.has(state) && !(state === 'notification-ready' && config.route === 'exit-notify')
      && !(state === 'deferred-user-typing' && st.retrying === false);
    if (workerNeeded && wAlive !== true) reasons.push(wAlive === 'foreign' ? 'worker-foreign' : 'worker-stopped');
    if (config.route === 'exit-notify' && state !== 'delivered') {
      const waiter = readPid(F(dir, 'waiter.pid'));
      if (!(waiter && pidAlive(waiter) === true)) reasons.push('no-waiter');
    }
    const level = reasons.length ? 'attention' : (state === 'delivered' || state === 'ready') ? 'unacked' : 'pending';
    out.push({ level, state, event: name, task: config.task, route: config.route, outcome: st.outcome, input: st.input, dir, reasons });
  }
  return out;
}

export function formatLine(l) {
  const parts = [l.level, l.state, l.event];
  if (l.task) parts.push(`task=${JSON.stringify(l.task)}`);
  if (l.route) parts.push(`route=${l.route}`);
  if (l.outcome) parts.push(`outcome=${l.outcome}`);
  if (l.input) parts.push(`input=${l.input}`);
  if (l.reasons.length) parts.push(`why=${l.reasons.join(',')}`);
  parts.push(`dir=${l.dir}`);
  return parts.join(' ');
}

function ack(dir, note) {
  if (!existsSync(F(dir, 'config.json'))) throw new UsageError(`没有这个事件:${dir}`);
  if (!existsSync(F(dir, 'notification.txt'))) throw new UsageError('通知还没写出,不能 ack(先等结果,或检查 status)');
  writeJson(F(dir, 'ack.json'), { acked_at: iso(), note: note ?? null, state_at_ack: readStatus(dir)?.state ?? null });
}

// ---------- CLI ----------
const START_OPTS = ['event', 'task', 'route', 'terminal', 'cwd', 'poll', 'run-id', 'sessions-dir', 'report', 'watch', 'marker',
  'since-ms', 'locate-seconds', 'stall-seconds', 'interval', 'max-minutes', 'typing-retry-seconds', 'typing-slow-retry-seconds',
  'typing-defer-seconds', 'typing-give-up-seconds', 'attention-after-seconds', 'max-delivery-attempts', 'initial-backoff-seconds', 'state-root'];
const ALLOWED = {
  start: START_OPTS, wait: ['event', 'appear-seconds', 'state-root'], status: ['state-root', 'all', 'json'], ack: ['event', 'note', 'state-root'],
  run: ['event-dir'],
};
const FLAGS = new Set(['all', 'json']);

function parseArgs(cmd, argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new UsageError(`多余的参数:${a}`);
    const name = a.slice(2);
    if (!ALLOWED[cmd].includes(name)) throw new UsageError(`${cmd} 不认识 --${name}`);
    const key = name.replace(/-/g, '_');
    if (FLAGS.has(name)) { o[key] = true; continue; }
    if (i + 1 >= argv.length) throw new UsageError(`--${name} 缺值`);
    o[key] = argv[++i];
  }
  return o;
}

const USAGE = `usage:
  listen-notify.mjs start --event <ID> --task <task> --route exit-notify|orca-terminal|none
        [--terminal <term_…> --cwd <abs>]                      (orca-terminal)
        --poll codex-rollout [--run-id <ID>] [--sessions-dir <dir>] [--locate-seconds 180] [--stall-seconds 900]
             | report --report <abs path>                       (needs one line "Report-Task: <task>")
             | orca-idle --watch <term_…> [--marker <line>]
        [--interval 15] [--max-minutes 240] [--typing-retry-seconds 5] [--typing-defer-seconds 900]
        [--typing-give-up-seconds 14400] [--attention-after-seconds 600] [--state-root <dir>]
  listen-notify.mjs wait --event <ID> [--appear-seconds 0]   (re-attach as the exit-notify waiter; run it in the background;
                                             --appear-seconds: wait that long for the event to be registered)
  listen-notify.mjs status [--all] [--json]  (exit 3 when any line needs attention)
  listen-notify.mjs ack --event <ID> [--note <text>]
exit: 0 ok | 2 usage / identity error | 3 status needs attention | 4 refused (delivery uncertain) | 5 waiter gave up`;

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === 'help' || !ALLOWED[cmd]) { console.log(USAGE); return cmd && !['--help', 'help'].includes(cmd) ? 2 : 0; }
  try {
    const o = parseArgs(cmd, rest);
    const root = resolve(o.state_root ?? defaultStateRoot());
    if (cmd === 'run') return await runWorker(resolve(o.event_dir));
    if (cmd === 'status') {
      const lines = eventLines(root, { all: !!o.all });
      if (o.json) console.log(JSON.stringify(lines, null, 2)); else for (const l of lines) console.log(formatLine(l));
      return lines.some((l) => l.level === 'attention') ? 3 : 0;
    }
    if (!o.event || !EVENT_PATTERN.test(o.event)) throw new UsageError('--event 缺失或格式不对');
    if (cmd === 'ack') { ack(join(root, o.event), o.note); console.log(`acked ${o.event}`); return 0; }
    if (cmd === 'wait') {
      const dir = join(root, o.event);
      const appear = Number(o.appear_seconds ?? 0);
      if (!Number.isFinite(appear) || appear < 0 || appear > 86400) throw new UsageError('--appear-seconds 必须在 0 与 86400 之间');
      const until = Date.now() + appear * 1000;
      while (!existsSync(F(dir, 'config.json')) && Date.now() < until) await sleep(250);
      if (!existsSync(F(dir, 'config.json'))) throw new UsageError(`没有这个事件:${dir}`);
      return await runWaiter(dir);
    }
    // start
    const { dir, config, created } = registerEvent(o, root);
    const st = readStatus(dir);
    if (!created && st?.state === 'delivery-uncertain') {
      throw new RefusedError(`事件 ${config.event} 处于 delivery-uncertain:可能已经送达过,不会自动重放。先人工核对窗格,再用新的事件 ID。`);
    }
    const already = st && st.state === 'delivered';
    const w = already ? 'not-needed' : ensureWorker(dir);
    console.error(`${created ? 'registered' : 'reused'} ${config.event} route=${config.route} worker=${w} dir=${dir}`);
    if (w === 'launch-failed') return 1;
    if (config.route === 'exit-notify') return await runWaiter(dir);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) { console.error(`error: ${e.message}`); return 2; }
    if (e instanceof RefusedError) { console.error(`refused: ${e.message}`); return 4; }
    throw e;
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]) === LISTEN_SCRIPT;
if (invoked) main().then((code) => process.exit(code ?? 0), (e) => { console.error(e?.stack || e); process.exit(1); });
