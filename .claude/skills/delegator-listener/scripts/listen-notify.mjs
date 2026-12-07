#!/usr/bin/env node
// delegator 监听器:派工前登记一个事件,由已脱离的 worker 等完成信号,把完整通知写进事件目录,
// 再按事先登记的路线送达。设计见 docs/design/delegator-listener.md;用法见 ../SKILL.md。
// 零依赖;只用本地文件和本地 `orca` CLI,不联网。只读完成信号,只写自己的事件目录,只往目的地发一行令牌。
// 真机验证过的只有 exit-notify + codex-rollout;orca-terminal 路线与 orca-idle 轮询是实验性的(需要 --experimental)。
import { spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, rmSync,
  openSync, closeSync, statSync, chmodSync, appendFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';
import { makePoller, reportBaseline, validCursor } from './poll.mjs';
import { listTerminals, snapshotOf, identityProblem, checkIdentity, readScreen, classifyInput, sendLine, readStream } from './orca.mjs';
import { tryLock, releaseLock, readOwner, ownerAlive, ownerStatus, selfOwner, pidAlive, pidStatus, createExclusive, breakerStuck } from './proc.mjs';

export const LISTEN_SCRIPT = fileURLToPath(import.meta.url);
export const EVENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const TOKEN_PREFIX = ': DEAL_FLOW_LISTENER_EVENT_';
export const ROUTES = ['exit-notify', 'orca-terminal', 'none'];
export const POLLS = ['codex-rollout', 'report', 'orca-idle'];
export const EXPERIMENTAL = { route: ['orca-terminal'], poll: ['orca-idle'] };
export const defaultStateRoot = () => join(homedir(), '.deal-flow', 'listeners');

export const NOTIFICATION_MAX_CHARS = 20000;   // 只用于通知展示;poll-result.json 存完整报告
export const WORKER_START_GRACE_MS = 10000;    // 刚拉起的 worker 还没拿到锁的宽限
export const MAX_RESPAWNS = 3;
export const WAIT_POLL_MS = 250;
export const MAX_BACKOFF_SECONDS = 60;
const STAGING_PREFIX = '.staging-';
const STAGING_STALE_MS = 24 * 3600 * 1000;

const IDENTITY_FIELDS = ['event', 'task', 'route', 'destination', 'poll'];
const ATTENTION_STATES = new Set(['deferred-user-typing', 'delivery-uncertain', 'delivery-failed', 'launch-failed', 'worker-error']);
const ACTIVE_STATES = new Set(['registered', 'polling', 'notification-ready', 'waiting-user-typing', 'deferred-user-typing', 'sending']);

export class UsageError extends Error {}
export class RefusedError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = () => new Date().toISOString();
const log = (m) => console.error(`[listener ${iso()}] ${m}`);

// ---------- 文件(全部原子写:临时文件 + rename;独占创建用 link)----------
// 测试用的确定性崩溃注入:DEAL_FLOW_LISTENER_TEST_CRASH_BEFORE_RENAME=<文件名> 时,写完这个文件的临时文件、rename 之前自杀(SIGKILL)。
// 只读环境变量,不影响正常运行。
const CRASH_BEFORE_RENAME = process.env.DEAL_FLOW_LISTENER_TEST_CRASH_BEFORE_RENAME || null;
export function atomicWrite(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  if (CRASH_BEFORE_RENAME && basename(path) === CRASH_BEFORE_RENAME) process.kill(process.pid, 'SIGKILL');
  renameSync(tmp, path);
}
const writeJson = (p, v) => atomicWrite(p, JSON.stringify(v, null, 2) + '\n');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const F = (dir, name) => join(dir, name);
// 被杀的写入者留下的临时文件(<name>.tmp-<pid>-<hex>):写它的进程已死才删
const TEMP_NAME = /\.tmp-(\d+)-[0-9a-f]+$/;
export function removeDeadTemps(dir) {
  let names = []; try { names = readdirSync(dir); } catch {}
  for (const n of names) {
    const m = n.match(TEMP_NAME);
    if (m && pidStatus(Number(m[1])) === 'dead') { try { unlinkSync(join(dir, n)); } catch {} }
  }
}

// 收紧已存在的目录与文件(早先的版本或别的 umask 可能留下更宽的权限):目录 0700、文件 0600
// 返回收紧失败的清单([{ path, error }]);调用方用 secure() 把失败记进 attention.log,不静默吞掉
export function tighten(dir, { recurse = true } = {}, failures = []) {
  const ch = (p, mode) => { try { chmodSync(p, mode); } catch (e) { failures.push({ path: p, error: e.code || e.message }); } };
  ch(dir, 0o700);
  if (!recurse) return failures;
  let ents = []; try { ents = readdirSync(dir, { withFileTypes: true }); } catch (e) { failures.push({ path: dir, error: e.code || e.message }); }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) tighten(p, {}, failures); else if (e.isFile()) ch(p, 0o600);
  }
  return failures;
}
// 收紧并报告:失败写一行 attention.log(事件目录内的失败写进该事件)
function secure(dir, opts, { isRoot = false } = {}) {
  const failed = tighten(dir, opts);
  if (failed.length) attention(dir, `tighten-failed ${failed.map((f) => `${f.path}:${f.error}`).join(' ')}`, isRoot ? { root: dir, name: '(root)' } : {});
  return failed;
}

// 给人复制的命令里的参数:只含安全字符就原样,否则用单引号括起来
export const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);
function appendAtomic(path, line) {
  let cur = ''; try { cur = readFileSync(path, 'utf8'); } catch {}
  atomicWrite(path, cur + line);
}

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}
const identityOf = (c) => JSON.stringify(canon(Object.fromEntries(IDENTITY_FIELDS.map((k) => [k, c[k] ?? null]))));

export function readStatus(dir) {
  try { const s = readJson(F(dir, 'status.json')); return s && typeof s === 'object' && !Array.isArray(s) ? s : null; } catch { return null; }
}

// 「可能已发送」是单向的:send-attempt.json 在发送前独占创建;有它而没有合法回执,事件永远是 delivery-uncertain。
// 合法回执:结构完整,且路线与事件登记的路线一致(exit-notify:waiter_pid + delivered_at;
// orca-terminal:终端、令牌与登记的目的地一致 + sent_at)。任何别的东西都不算。
export function validReceipt(dir) {
  let r, c;
  try { r = readJson(F(dir, 'receipt.json')); c = readJson(F(dir, 'config.json')); } catch { return false; }
  if (!r || typeof r !== 'object' || Array.isArray(r) || !c || r.route !== c.route) return false;
  const date = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
  if (r.route === 'exit-notify') return Number.isInteger(r.waiter_pid) && r.waiter_pid > 0 && date(r.delivered_at);
  if (r.route === 'orca-terminal') return r.terminal === c.destination?.terminal && r.cwd === c.destination?.cwd
    && r.token === `${TOKEN_PREFIX}${c.event}` && date(r.sent_at);
  return false;
}
export const sendAttempted = (dir) => existsSync(F(dir, 'send-attempt.json'));
export const isUncertain = (dir) => sendAttempted(dir) && !validReceipt(dir);

function setStatus(dir, state, extra = {}) {
  const prev = readStatus(dir);
  if (state !== 'delivered' && state !== 'delivery-uncertain' && isUncertain(dir)) {
    extra = { attention: true, reason: `token and Enter may already have been sent; attempted state ${state}${extra.reason ? `: ${extra.reason}` : ''}` };
    state = 'delivery-uncertain';
  }
  const outcome = extra.outcome ?? prev?.outcome;
  const s = { event: basename(dir), state, updated_at: iso(), ...(outcome ? { outcome } : {}), ...extra };
  writeJson(F(dir, 'status.json'), s);
  return s;
}
// attention.log 永远在事件根目录下(status 读的位置):事件 → <root>/attention.log;根目录本身 → <root>/attention.log
function attention(dir, reason, { root = dirname(dir), name = basename(dir) } = {}) {
  const line = `${iso()} ${name} ${reason} dir=${dir}\n`;
  try { appendAtomic(join(root, 'attention.log'), line); } catch {}
  log(`attention: ${reason}`);
}

// ---------- 登记 ----------
function bad(m) { throw new UsageError(m); }
function numOpt(o, name, def, min, max) {
  const raw = o[name];
  if (raw === undefined) return def;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) bad(`--${name.replace(/_/g, '-')} 必须在 ${min} 与 ${max} 之间`);
  return v;
}

function buildDestination(o) {
  if (!o.route) bad(`--route 必须显式给出:${ROUTES.join(' | ')}(没有默认值)`);
  if (!ROUTES.includes(o.route)) bad(`未知路线 ${o.route}`);
  if (o.route !== 'orca-terminal') {
    if (o.terminal || o.cwd) bad('--terminal/--cwd 只用于 orca-terminal 路线');
    return null;
  }
  if (!o.terminal || !/^term_[A-Za-z0-9_-]+$/.test(o.terminal)) bad('orca-terminal 路线需要 --terminal <orca 终端句柄 term_…>');
  if (!o.cwd || !isAbsolute(o.cwd) || /[\r\n]/.test(o.cwd)) bad('orca-terminal 路线需要 --cwd <绝对路径>(与 orca terminal list 里的 worktreePath 逐字相同)');
  return { terminal: o.terminal, cwd: o.cwd };
}

function buildPoll(o, task) {
  if (!o.poll) bad(`--poll 必须给出:${POLLS.join(' | ')}`);
  if (o.poll === 'codex-rollout') {
    const runId = o.run_id ?? o.event;
    if (!EVENT_PATTERN.test(runId)) bad('--run-id 格式不对');
    const p = { kind: 'codex-rollout', run_id: runId, sessions_dir: resolve(o.sessions_dir ?? join(homedir(), '.codex', 'sessions')),
      locate_seconds: numOpt(o, 'locate_seconds', 180, 0.01, 86400), stall_seconds: numOpt(o, 'stall_seconds', 900, 0.1, 86400) };
    if (o.since_ms !== undefined) p.since_ms = numOpt(o, 'since_ms', 0, 0, 1e15);
    return p;
  }
  if (o.poll === 'report') {
    if (!o.report || !isAbsolute(o.report)) bad('report 轮询需要 --report <绝对路径>');
    return { kind: 'report', report: o.report, task };
  }
  if (o.poll === 'orca-idle') {
    if (!o.watch || !/^term_[A-Za-z0-9_-]+$/.test(o.watch)) bad('orca-idle 轮询需要 --watch <orca 终端句柄>');
    if (o.marker === undefined || !String(o.marker).trim() || /[\r\n]/.test(o.marker)) bad('orca-idle 轮询必须给 --marker(非空的单行,如 "Report-Task: <task>")');
    return { kind: 'orca-idle', watch: o.watch, marker: String(o.marker).trim() };
  }
  bad(`未知轮询方式 ${o.poll}`);
}

function buildTiming(o) {
  const defer = numOpt(o, 'typing_defer_seconds', 900, 0, 86400);
  const giveUp = numOpt(o, 'typing_give_up_seconds', Math.max(14400, defer), 0, 86400);
  if (giveUp < defer) bad('--typing-give-up-seconds 不能小于 --typing-defer-seconds');
  return {
    interval_seconds: numOpt(o, 'interval', 15, 0.01, 600),
    max_minutes: numOpt(o, 'max_minutes', 240, 0.001, 10080),
    typing_retry_seconds: numOpt(o, 'typing_retry_seconds', 5, 0.01, 300),
    typing_slow_retry_seconds: numOpt(o, 'typing_slow_retry_seconds', 60, 0.01, 3600),
    typing_defer_seconds: defer,
    typing_give_up_seconds: giveUp,
    attention_after_seconds: numOpt(o, 'attention_after_seconds', 600, 0.01, 86400),
    max_delivery_attempts: numOpt(o, 'max_delivery_attempts', 5, 1, 10),
    initial_backoff_seconds: numOpt(o, 'initial_backoff_seconds', 5, 0, 300),
  };
}

export function buildConfig(o) {
  if (!o.event || !EVENT_PATTERN.test(o.event)) bad('--event 只能用字母、数字、点、下划线、连字符(≤128),且以字母或数字开头');
  const task = typeof o.task === 'string' ? o.task.trim() : '';
  if (!task || /[\r\n]/.test(task)) bad('--task 必须是非空的单行');
  const destination = buildDestination(o);
  const poll = buildPoll(o, task);
  const experimental = EXPERIMENTAL.route.includes(o.route) || EXPERIMENTAL.poll.includes(poll.kind);
  if (experimental && !o.experimental) bad(`${o.route === 'orca-terminal' ? '路线 orca-terminal' : '轮询 orca-idle'} 是实验性的(真机未验证),要用必须显式加 --experimental`);
  const now = Date.now();
  return { schema: 2, event: o.event, task, route: o.route, destination, poll, experimental,
    created_at: new Date(now).toISOString(), created_ms: now, ...buildTiming(o) };
}

// 返回 { dir, config, created }。同一事件 ID、同样身份 → 复用;身份不同 → UsageError。
// 新事件先在暂存目录里写全 config.json 与 status.json,再整体 rename 成事件目录(发布是原子的)。
export function registerEvent(opts, stateRoot = defaultStateRoot(), prebuilt = null) {
  const config = prebuilt ?? buildConfig(opts);
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  secure(stateRoot, { recurse: false }, { isRoot: true });
  const dir = join(stateRoot, config.event);
  if (existsSync(dir)) { const have = reuse(dir, config); secure(dir); return { dir, config: have, created: false }; }

  if (config.route === 'orca-terminal') {
    let terminals;
    try { terminals = listTerminals(); } catch (e) { bad(`orca terminal list 失败:${e.message}`); }
    const hits = terminals.filter((t) => t.handle === config.destination.terminal);
    if (hits.length !== 1) bad(`找不到唯一的终端 ${config.destination.terminal}`);
    const problem = identityProblem(hits[0]);
    if (problem) bad(`终端身份不完整,不能登记:${problem}`);
    if (hits[0].worktreePath !== config.destination.cwd) bad(`终端的 worktreePath(${hits[0].worktreePath})与 --cwd 不同`);
    config.destination_snapshot = snapshotOf(hits[0]);
  }
  if (config.poll.kind === 'orca-idle') {
    let cur;
    try { cur = readStream(config.poll.watch).latestCursor; } catch (e) { bad(`读不到被观察的终端:${e.message}`); }
    if (!validCursor(cur)) bad(`被观察的终端没有可用的输出游标(${JSON.stringify(cur ?? null)}),不能用 orca-idle`);
    config.poll_baseline = { cursor: String(cur) };
  }
  if (config.poll.kind === 'report') config.poll_baseline = reportBaseline(config.poll.report);

  // 时间下限取在同步的 Orca 查询**之后**、发布之前的这一刻(与调用方给的下限取较晚者):查询期间的会话活动不算
  const publishAt = Date.now();
  if (config.poll.kind === 'codex-rollout') config.poll.since_ms = Math.max(config.poll.since_ms ?? 0, publishAt);
  config.created_ms = Math.max(config.created_ms, publishAt);
  config.created_at = new Date(config.created_ms).toISOString();
  const staging = join(stateRoot, `${STAGING_PREFIX}${config.event}-${randomBytes(4).toString('hex')}`);
  mkdirSync(staging, { mode: 0o700 });
  writeJson(F(staging, 'config.json'), config);
  writeJson(F(staging, 'status.json'), { event: config.event, state: 'registered', updated_at: iso() });
  try { renameSync(staging, dir); } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    if (e.code === 'EEXIST' || e.code === 'ENOTEMPTY' || e.code === 'EPERM') return { dir, config: reuse(dir, config), created: false };
    throw e;
  }
  return { dir, config, created: true };
}

function reuse(dir, wanted) {
  let have;
  try { have = readJson(F(dir, 'config.json')); } catch { bad(`事件目录 ${dir} 已存在但 config.json 读不出;人工检查后换一个事件 ID`); }
  if (identityOf(have) !== identityOf(wanted)) {
    bad(`事件 ${wanted.event} 已用于不同的任务/目的地/轮询(event reused with different identity);换一个新的事件 ID`);
  }
  return have;
}

// ---------- worker 进程 ----------
export function workerOwner(dir) { return readOwner(F(dir, 'worker.lock')); }
export function workerState(dir) {
  const owner = workerOwner(dir);
  const os = owner ? ownerStatus(owner) : 'dead';
  if (os !== 'dead') return os; // 'alive' | 'foreign' | 'unknown'
  try {
    const sp = readJson(F(dir, 'spawned.json'));
    if (Date.now() - Date.parse(sp.at) < WORKER_START_GRACE_MS && pidAlive(sp.pid)) return 'starting';
  } catch {}
  return 'dead';
}

// 拉起 worker。整个「检查 → spawn → 记下 spawned.json」在 spawn.lock 里做,并发的 start 只会真的拉起一个进程;
// 拿不到 spawn.lock 说明别人正在拉起,当作已在运行。
export function ensureWorker(dir) {
  const ws0 = workerState(dir);
  if (ws0 !== 'dead') return 'already-running';
  const lockPath = F(dir, 'spawn.lock');
  const me = selfOwner('spawner');
  if (tryLock(lockPath, me) !== 'acquired') return 'already-running';
  try {
    const ws = workerState(dir);
    if (ws !== 'dead') return 'already-running';
    const fd = openSync(F(dir, 'listener.log'), 'a', 0o600);
    const child = spawn(process.execPath, [LISTEN_SCRIPT, 'run', '--event-dir', dir], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
    closeSync(fd);
    if (!child.pid) throw new Error('spawn returned no pid');
    child.unref();
    writeJson(F(dir, 'spawned.json'), { pid: child.pid, at: iso(), by: process.pid });
    try { appendFileSync(F(dir, 'listener.log'), `[listener ${iso()}] spawned worker pid=${child.pid} by=${process.pid}\n`, { mode: 0o600 }); } catch {}
    return 'started';
  } catch (e) {
    setStatus(dir, 'launch-failed', { attention: true, reason: e.message });
    attention(dir, `launch-failed ${e.message}`);
    return 'launch-failed';
  } finally { releaseLock(lockPath, me); }
}

export async function runWorker(dir) {
  // 先独占取得所有权,之后才有任何副作用
  const owner = selfOwner('worker');
  if (tryLock(F(dir, 'worker.lock'), owner) !== 'acquired') { log('another worker holds the lock; exiting without side effects'); return 0; }
  log(`worker acquired pid=${process.pid}`);
  secure(dir);
  removeDeadTemps(dir);
  try {
    const config = readJson(F(dir, 'config.json'));
    if (isUncertain(dir)) { setStatus(dir, 'delivery-uncertain', { attention: true, reason: 'send attempted earlier without a receipt; never replayed' }); return 0; }
    if (existsSync(F(dir, 'cancel.json'))) { setStatus(dir, 'cancelled'); return 0; }
    const st = readStatus(dir);
    if (st?.state === 'delivered' || (st?.state === 'ready' && existsSync(F(dir, 'notification.txt')))) { log(`nothing to do (state ${st.state})`); return 0; }
    let result = existsSync(F(dir, 'poll-result.json')) ? readJson(F(dir, 'poll-result.json')) : null;
    if (!result) result = await pollLoop(dir, config);
    if (!result) return 0; // cancelled
    if (!existsSync(F(dir, 'notification.txt'))) {
      // 状态先于通知文件写出:等待者以 notification.txt 出现为准,之后状态只由送达方改
      setStatus(dir, config.route === 'none' ? 'ready' : 'notification-ready', { outcome: result.outcome });
      atomicWrite(F(dir, 'notification.txt'), renderNotification(dir, config, result));
      log(`notification written (${result.outcome})`);
    }
    if (config.route === 'orca-terminal') await deliverOrca(dir, config);
    return 0;
  } catch (e) {
    const msg = String(e && e.stack || e);
    if (isUncertain(dir)) setStatus(dir, 'delivery-uncertain', { attention: true, reason: `error after send attempt: ${e && e.message}` });
    else setStatus(dir, 'worker-error', { attention: true, reason: msg });
    attention(dir, `worker-error ${e && e.message}`);
    return 1;
  } finally {
    releaseLock(F(dir, 'worker.lock'), owner);
  }
}

async function pollLoop(dir, config) {
  setStatus(dir, 'polling');
  const poller = makePoller(config.poll, { createdMs: config.created_ms, baseline: config.poll_baseline });
  const deadline = config.created_ms + config.max_minutes * 60000;
  let lastKey, logged = new Set();
  for (;;) {
    if (existsSync(F(dir, 'cancel.json'))) { setStatus(dir, 'cancelled'); return null; }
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
    const key = `${interim}|${r.source ?? ''}`;
    if (key !== lastKey) {
      lastKey = key;
      setStatus(dir, 'polling', { ...(r.source ? { source: r.source } : {}), ...(r.candidates > 1 ? { candidates: r.candidates } : {}),
        ...(interim ? { interim, attention: true } : {}) });
      if (interim && !logged.has(interim)) { logged.add(interim); attention(dir, `interim ${interim}`); }
    }
    await sleep(config.interval_seconds * 1000);
  }
}

export function renderNotification(dir, config, result) {
  const ok = result.outcome === 'complete' && !result.auxiliary;
  if (result.outcome === 'unattributed') result = { ...result, verdict: null };
  const label = result.outcome === 'unattributed' ? '需要检查:回合归属无法确认(完成事件缺 turn_id,或本回合 ID 未知),不给结论,请对照来源核对'
    : ok ? (result.verdict ? `已完成,报告自称 ${result.verdict}(仍需独立核对)` : '已完成(仍需独立核对)')
    : result.auxiliary ? '需要检查(orca-idle 只是辅助信号:看到了完成标记且窗格空闲,不保证是最终回报)' : '需要检查';
  const dest = config.route === 'orca-terminal' ? ` ${config.destination.terminal} ${config.destination.cwd}` : '';
  const msg = result.message || '(无)';
  const shown = msg.length > NOTIFICATION_MAX_CHARS
    ? msg.slice(0, NOTIFICATION_MAX_CHARS) + `\n…(通知里只显示前 ${NOTIFICATION_MAX_CHARS} 字符;完整报告见 poll-result.json 的 message 与来源)`
    : msg;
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
    shown,
    '',
  ].join('\n');
}

// ---------- orca-terminal 送达(实验性)----------
// 刻意没有拆成小函数:「闸门读 → 独占写 send-attempt → 发送 → 送后核对身份 → 回执」这条单向的「可能已发送」顺序
// 放在一个函数里从上读到下,审计时能逐行对照;拆开后每一步的前置条件要跨函数去找,更难审。
async function deliverOrca(dir, config) {
  const st0 = readStatus(dir);
  if (st0?.state === 'delivered' || isUncertain(dir)) return;
  const dest = config.destination, snap = config.destination_snapshot;
  const token = `${TOKEN_PREFIX}${config.event}`;
  const t0 = performance.now();
  const hold = { since: null, attentionOn: false, noted: false };
  let attempts = 0;
  const failed = (reason) => { setStatus(dir, 'delivery-failed', { attention: true, reason: `nothing sent: ${reason}` }); attention(dir, `delivery-failed ${reason}`); };
  const retryOrFail = async (reason) => {
    attempts++;
    if (attempts >= config.max_delivery_attempts) { failed(`${reason} (after ${attempts} attempts)`); return false; }
    log(`preflight failed (${reason}); retry ${attempts}`);
    await sleep(Math.min(MAX_BACKOFF_SECONDS, config.initial_backoff_seconds * 2 ** (attempts - 1)) * 1000);
    return true;
  };
  const identity = () => checkIdentity(listTerminals(), dest, snap);
  const input = () => { const s = readScreen(dest.terminal); return classifyInput(s.lines, s.draft); };

  for (;;) {
    let id, box;
    try { id = identity(); } catch (e) { if (await retryOrFail(`orca list: ${e.message}`)) continue; return; }
    if (!id.ok) { failed(id.reason); return; }
    try { box = input(); } catch (e) { if (await retryOrFail(`orca read: ${e.message}`)) continue; return; }
    if (box !== 'empty') {
      if (await holdForInput(dir, config, hold, box) === 'gave-up') return;
      continue;
    }
    if (hold.since !== null && !hold.noted) {
      hold.noted = true;
      appendAtomic(F(dir, 'notification.txt'), `Send held ${Math.round((performance.now() - hold.since) / 1000)}s while the destination input box was not empty.\n`);
    }
    // 闸门读:状态 sending(还没发),再读一次;仍为空才发送
    setStatus(dir, 'sending', { phase: 'gate' });
    let gate;
    try { gate = input(); } catch { gate = 'unknown'; }
    if (gate !== 'empty') {
      if (hold.since === null) hold.since = performance.now();
      setStatus(dir, 'waiting-user-typing', { input: gate, deferred_seconds: 0, retrying: true });
      continue;
    }
    // 单向:先独占记下「要发了」,从此这个事件只能是 delivered(有合法回执)或 delivery-uncertain
    if (!createExclusive(F(dir, 'send-attempt.json'), JSON.stringify({ at: iso(), pid: process.pid, token }) + '\n')) {
      setStatus(dir, 'delivery-uncertain', { attention: true, reason: 'send-attempt marker already existed; never replayed' });
      return;
    }
    setStatus(dir, 'delivery-uncertain', { attention: true, phase: 'sending', reason: 'send in progress or interrupted; never replay automatically' });
    let sent;
    try { sent = sendLine(dest.terminal, token); } catch (e) {
      setStatus(dir, 'delivery-uncertain', { attention: true, reason: `send error (the token and Enter may have been delivered): ${e.message}` });
      attention(dir, 'delivery-uncertain send error');
      return;
    }
    let after;
    try { after = identity(); } catch (e) { after = { ok: false, reason: `orca list after send: ${e.message}` }; }
    if (!after.ok) {
      setStatus(dir, 'delivery-uncertain', { attention: true, reason: `token and Enter were sent, but the destination identity changed afterwards: ${after.reason}` });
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

// 输入框非空:不发送、不清空、不编辑。返回 'gave-up' 或 'retry'
async function holdForInput(dir, config, hold, box) {
  const now = performance.now();
  if (hold.since === null) hold.since = now;
  const held = (now - hold.since) / 1000;
  if (held >= config.typing_give_up_seconds) {
    setStatus(dir, 'deferred-user-typing', { input: box, deferred_seconds: Math.round(held), retrying: false, attention: true });
    attention(dir, `deferred-user-typing gave up after ${Math.round(held)}s (input ${box}); nothing sent`);
    return 'gave-up';
  }
  if ((box === 'dialog' || box === 'unknown') && held >= config.attention_after_seconds && !hold.attentionOn) {
    hold.attentionOn = true;
    attention(dir, `held input=${box} for ${Math.round(held)}s pane=${config.destination.terminal}`);
  }
  const deferred = held >= config.typing_defer_seconds;
  setStatus(dir, deferred ? 'deferred-user-typing' : 'waiting-user-typing',
    { input: box, deferred_seconds: Math.round(held), retrying: true, ...(hold.attentionOn ? { attention: true } : {}) });
  const wait = deferred ? Math.max(config.typing_slow_retry_seconds, config.typing_retry_seconds) : config.typing_retry_seconds;
  await sleep(Math.min(wait, Math.max(0.01, config.typing_give_up_seconds - held)) * 1000);
  return 'retry';
}

// ---------- 等待(exit-notify 等待者与验收脚本共用)----------
// 等到 notification.txt 出现;worker 不在就续跑(最多 MAX_RESPAWNS 次)。onTick 可以自行决定退出。
// 返回 { ready } | { uncertain } | { cancelled } | { gaveUp }
export async function awaitEvent(dir, { pollMs = WAIT_POLL_MS, onTick } = {}) {
  let respawns = 0;
  for (;;) {
    if (isUncertain(dir)) return { uncertain: true };
    if (existsSync(F(dir, 'notification.txt'))) return { ready: true };
    if (existsSync(F(dir, 'cancel.json'))) return { cancelled: true };
    if (onTick) await onTick();
    if (workerState(dir) === 'dead' && !existsSync(F(dir, 'notification.txt'))) {
      if (respawns >= MAX_RESPAWNS) return { gaveUp: true };
      respawns++;
      log(`worker not running; starting it (${respawns})`);
      if (ensureWorker(dir) === 'launch-failed') return { gaveUp: true };
    }
    await sleep(pollMs);
  }
}

// 每个等待者一个文件(waiters/<token>.json),互不覆写
export function registerWaiter(dir) {
  mkdirSync(F(dir, 'waiters'), { recursive: true, mode: 0o700 });
  const owner = selfOwner('waiter');
  const path = join(dir, 'waiters', `${owner.token}.json`);
  writeJson(path, owner);
  const release = () => { try { unlinkSync(path); } catch {} };
  process.on('exit', release);
  return release;
}
export function liveWaiters(dir) {
  let names = []; try { names = readdirSync(F(dir, 'waiters')); } catch {}
  return names.filter((n) => n.endsWith('.json')).map((n) => readOwner(join(dir, 'waiters', n))).filter((o) => ownerAlive(o)).length;
}

const uncertainMessage = (dir) => `事件 ${basename(dir)} 处于 delivery-uncertain:令牌与 Enter 可能已经发出,不会重放,也不再打印为成功。人工核对目的地窗格后,用新的事件 ID。目录:${dir}`;

// stdout 写完(回调)才算打印成功;stdout 已关(EPIPE 等)时 reject
const printStdout = (t) => new Promise((res, rej) => { process.stdout.on('error', () => {}); process.stdout.write(t, (e) => (e ? rej(e) : res())); });

// 顺序:通知已在事件目录里(持久化)→ 写 stdout 并等它写完 → 才写回执。stdout 失败:不写回执,退出 5,事件保持未送达。
export async function runWaiter(dir, { print = printStdout } = {}) {
  const config = readJson(F(dir, 'config.json'));
  const release = registerWaiter(dir);
  try {
    const r = await awaitEvent(dir);
    if (r.uncertain) { console.error(`refused: ${uncertainMessage(dir)}`); return 4; }
    if (r.cancelled) { console.error(`event ${config.event} was cancelled`); return 5; }
    if (r.gaveUp) { console.error(`worker for ${config.event} keeps dying; see ${F(dir, 'listener.log')}`); return 5; }
    try { await print(readFileSync(F(dir, 'notification.txt'), 'utf8')); }
    catch (e) { console.error(`stdout failed (${e.code || e.message}); not marked delivered; the notification is in ${F(dir, 'notification.txt')}`); return 5; }
    if (config.route === 'exit-notify') markExitDelivered(dir);
    return 0;
  } finally { release(); }
}

export function markExitDelivered(dir) {
  if (readStatus(dir)?.state === 'delivered') return;
  writeJson(F(dir, 'receipt.json'), { route: 'exit-notify', waiter_pid: process.pid, delivered_at: iso() });
  setStatus(dir, 'delivered', { via: 'exit-notify' });
}

// 取消:还没开始发送的事件可以取消(验收脚本发送失败时用)
export function cancelEvent(dir, reason) {
  if (sendAttempted(dir)) throw new RefusedError('已经尝试发送过,不能取消');
  writeJson(F(dir, 'cancel.json'), { at: iso(), reason: reason ?? null });
  const owner = workerOwner(dir);
  if (owner && ownerAlive(owner)) { try { process.kill(owner.pid, 'SIGTERM'); } catch {} }
  setStatus(dir, 'cancelled', { reason: reason ?? null });
}

// ---------- status / ack / prune ----------
export function eventLines(stateRoot, { all = false } = {}) {
  if (!existsSync(stateRoot)) return [];
  const out = [];
  // 根目录本身权限不是 0700(收紧失败会记进 <root>/attention.log):status 直接报出来,指向那个文件
  try {
    const mode = statSync(stateRoot).mode & 0o777;
    if (mode & 0o077) out.push({ level: 'attention', state: 'root-insecure', event: '(root)', dir: stateRoot,
      reasons: [`mode-${mode.toString(8)}`, `see-${join(stateRoot, 'attention.log')}`] });
  } catch {}
  for (const name of readdirSync(stateRoot).sort()) {
    if (name.startsWith('.')) continue; // 暂存目录、归档
    const dir = join(stateRoot, name);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    if (!all && existsSync(F(dir, 'ack.json'))) continue;
    let config = null; try { config = readJson(F(dir, 'config.json')); } catch {}
    const st = readStatus(dir);
    if (!config || !st) { out.push({ level: 'attention', state: 'invalid', event: name, dir, reasons: [!config ? 'config.json unreadable' : 'status.json unreadable'] }); continue; }
    const reasons = [];
    const state = isUncertain(dir) ? 'delivery-uncertain' : st.state;
    if (ATTENTION_STATES.has(state)) reasons.push(state === 'deferred-user-typing' && st.retrying ? 'deferred' : state);
    if (st.outcome === 'unattributed') reasons.push('turn-unattributed');
    if (st.attention === true && !reasons.length) reasons.push(st.interim ? `interim-${st.interim}` : `held-${st.input ?? 'unknown'}`);
    const ws = workerState(dir);
    const workerNeeded = ACTIVE_STATES.has(state) && !(state === 'notification-ready' && config.route === 'exit-notify')
      && !(state === 'deferred-user-typing' && st.retrying === false);
    // worker.lock 与 spawn.lock 各有自己的拆锁短锁;报出卡住的是哪一个文件
    for (const l of ['worker.lock', 'spawn.lock']) if (breakerStuck(F(dir, l))) reasons.push(`lock-breaker-stuck:${l}.break`);
    if (workerNeeded && ws !== 'alive' && ws !== 'starting') reasons.push(ws === 'foreign' || ws === 'unknown' ? `worker-${ws}` : 'worker-stopped');
    if (config.route === 'exit-notify' && state !== 'delivered' && state !== 'cancelled' && liveWaiters(dir) === 0) reasons.push('no-waiter');
    const level = reasons.length ? 'attention' : (state === 'delivered' || state === 'ready' || state === 'cancelled') ? 'unacked' : 'pending';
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
  if (!existsSync(F(dir, 'config.json'))) bad(`没有这个事件:${dir}`);
  if (!existsSync(F(dir, 'notification.txt')) && !existsSync(F(dir, 'cancel.json'))) bad('通知还没写出,不能 ack(先等结果,或检查 status)');
  writeJson(F(dir, 'ack.json'), { acked_at: iso(), note: note ?? null, state_at_ack: readStatus(dir)?.state ?? null });
}

// 只删超过 N 天的「已 ack」事件(按 ack 时间),和「已送达(有合法回执、没有不确定的发送)」的事件(按送达时间);
// 取消了但没人 ack 的、不确定送达的、还在等的一律保留。另删超过一天的暂存目录;attention.log 只保留 N 天内的行。
function closedAt(dir) {
  try { const t = Date.parse(readJson(F(dir, 'ack.json')).acked_at); if (Number.isFinite(t)) return t; } catch {}
  // 合法回执已经意味着「不是不确定的发送」(isUncertain = 有发送标记且没有合法回执)
  if (!validReceipt(dir) || readStatus(dir)?.state !== 'delivered') return null;
  // 送达时间按路线取:exit-notify 是 delivered_at(等待者打印完的时刻),orca-terminal 是 sent_at(令牌发出的时刻)
  const field = { 'exit-notify': 'delivered_at', 'orca-terminal': 'sent_at' };
  try { const r = readJson(F(dir, 'receipt.json')); const t = Date.parse(r[field[r.route]]); return Number.isFinite(t) ? t : null; } catch { return null; }
}
export function prune(stateRoot, days, { dryRun = false } = {}) {
  const cutoff = Date.now() - days * 86400000;
  const removed = [];
  if (!existsSync(stateRoot)) return removed;
  for (const name of readdirSync(stateRoot)) {
    const dir = join(stateRoot, name);
    let st; try { st = statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (name.startsWith(STAGING_PREFIX)) {
      if (Date.now() - st.mtimeMs > STAGING_STALE_MS) { removed.push(name); if (!dryRun) rmSync(dir, { recursive: true, force: true }); }
      continue;
    }
    if (name.startsWith('.')) continue;
    const at = closedAt(dir);
    if (at === null || at > cutoff) continue;
    if (workerState(dir) !== 'dead') continue;
    removed.push(name);
    if (!dryRun) rmSync(dir, { recursive: true, force: true });
  }
  const logPath = join(stateRoot, 'attention.log');
  if (!dryRun && existsSync(logPath)) {
    const kept = readFileSync(logPath, 'utf8').split('\n').filter((l) => l && !(Date.parse(l.split(' ')[0]) < cutoff));
    atomicWrite(logPath, kept.length ? kept.join('\n') + '\n' : '');
  }
  return removed;
}

// ---------- CLI ----------
const START_OPTS = ['event', 'task', 'route', 'terminal', 'cwd', 'poll', 'run-id', 'sessions-dir', 'report', 'watch', 'marker',
  'since-ms', 'locate-seconds', 'stall-seconds', 'interval', 'max-minutes', 'typing-retry-seconds', 'typing-slow-retry-seconds',
  'typing-defer-seconds', 'typing-give-up-seconds', 'attention-after-seconds', 'max-delivery-attempts', 'initial-backoff-seconds',
  'experimental', 'state-root'];
const ALLOWED = {
  start: START_OPTS, wait: ['event', 'appear-seconds', 'state-root'], status: ['state-root', 'all', 'json'],
  ack: ['event', 'note', 'state-root'], cancel: ['event', 'note', 'state-root'], prune: ['older-than', 'dry-run', 'state-root'],
  run: ['event-dir'],
};
const FLAGS = new Set(['all', 'json', 'experimental', 'dry-run']);

function parseArgs(cmd, argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) bad(`多余的参数:${a}`);
    const name = a.slice(2);
    if (!ALLOWED[cmd].includes(name)) bad(`${cmd} 不认识 --${name}`);
    const key = name.replace(/-/g, '_');
    if (FLAGS.has(name)) { o[key] = true; continue; }
    if (i + 1 >= argv.length) bad(`--${name} 缺值`);
    o[key] = argv[++i];
  }
  return o;
}

const USAGE = `usage:
  listen-notify.mjs start --event <ID> --task <task> --route exit-notify|none|orca-terminal(实验性)
        [--terminal <term_…> --cwd <abs> --experimental]       (orca-terminal)
        --poll codex-rollout [--run-id <ID>] [--sessions-dir <dir>] [--locate-seconds 180] [--stall-seconds 900]
             | report --report <abs path>                       (exactly one line "Report-Task: <task>" in the whole report)
             | orca-idle --watch <term_…> --marker <line> --experimental
        [--interval 15] [--max-minutes 240] [--typing-retry-seconds 5] [--typing-defer-seconds 900]
        [--typing-give-up-seconds 14400] [--attention-after-seconds 600] [--state-root <dir>]
  listen-notify.mjs wait --event <ID> [--appear-seconds 0]   (re-attach as the exit-notify waiter; run it in the background)
  listen-notify.mjs status [--all] [--json]  (exit 3 when any line needs attention)
  listen-notify.mjs ack --event <ID> [--note <text>]
  listen-notify.mjs cancel --event <ID> [--note <text>]     (only before any send attempt)
  listen-notify.mjs prune --older-than <days> [--dry-run]    (removes acked, or delivered, events older than that; never cancelled-unacked or uncertain)
exit: 0 ok | 2 usage / identity error | 3 status needs attention | 4 refused (delivery uncertain) | 5 waiter gave up / cancelled`;

async function cmdWait(o, root) {
  const dir = join(root, o.event);
  const appear = numOpt(o, 'appear_seconds', 0, 0, 86400);
  const until = Date.now() + appear * 1000;
  while (!existsSync(F(dir, 'config.json')) && Date.now() < until) await sleep(WAIT_POLL_MS);
  if (!existsSync(F(dir, 'config.json'))) bad(`没有这个事件:${dir}`);
  if (isUncertain(dir)) throw new RefusedError(uncertainMessage(dir));
  return runWaiter(dir);
}

async function cmdStart(o, root) {
  const { dir, config, created } = registerEvent(o, root);
  if (isUncertain(dir)) throw new RefusedError(uncertainMessage(dir));
  if (existsSync(F(dir, 'cancel.json'))) throw new RefusedError(`事件 ${config.event} 已取消;换一个新的事件 ID`);
  const already = readStatus(dir)?.state === 'delivered';
  const w = already ? 'not-needed' : ensureWorker(dir);
  console.error(`${created ? 'registered' : 'reused'} ${config.event} route=${config.route} worker=${w} dir=${dir}`);
  if (w === 'launch-failed') return 1;
  if (config.route === 'exit-notify') return runWaiter(dir);
  return 0;
}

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
    if (cmd === 'prune') {
      const days = numOpt(o, 'older_than', undefined, 0, 36500);
      if (days === undefined) bad('prune 需要 --older-than <天>');
      for (const n of prune(root, days, { dryRun: !!o.dry_run })) console.log(`${o.dry_run ? 'would remove' : 'removed'} ${n}`);
      return 0;
    }
    if (!o.event || !EVENT_PATTERN.test(o.event)) bad('--event 缺失或格式不对');
    if (cmd === 'ack') { ack(join(root, o.event), o.note); console.log(`acked ${o.event}`); return 0; }
    if (cmd === 'cancel') {
      const dir = join(root, o.event);
      if (!existsSync(F(dir, 'config.json'))) bad(`没有这个事件:${dir}`);
      cancelEvent(dir, o.note); console.log(`cancelled ${o.event}`); return 0;
    }
    if (cmd === 'wait') return await cmdWait(o, root);
    return await cmdStart(o, root);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`error: ${e.message}`); return 2; }
    if (e instanceof RefusedError) { console.error(`refused: ${e.message}`); return 4; }
    throw e;
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]) === LISTEN_SCRIPT;
// stdout 是管道时写入是异步的:等它写完再退出,否则长通知会被截断
const exitFlushed = (code) => process.stdout.write('', () => process.exit(code));
if (invoked) main().then((code) => exitFlushed(code ?? 0), (e) => { console.error(e?.stack || e); exitFlushed(1); });
