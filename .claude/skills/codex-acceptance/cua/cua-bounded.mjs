#!/usr/bin/env node
// 起、停、查 Cua Driver 的受限(bounded)守护进程,让 Codex 验收时只能碰 Obsidian。设计见 docs/design/cua-bounded.md。
// 用法:node cua-bounded.mjs <check|start|stop|status> [--state-dir <目录>] [--manifest <清单>]
//        [--start-timeout-s <秒>] [--stop-timeout-s <秒>] [--driver-timeout-s <秒>]
// 退出码:0 通过、1 有规则不通过或状态无法确认、2 用法错误。零依赖、不联网;只调用 cua-driver 的
//   status / stop / serve / permissions status / call list_windows,绝不调用会动界面的工具。
// 安全原则:判断不了就当失败(守护进程状态 unknown、停止未确认、窗口不确定都不放行);不回显 cua-driver 的输出(可能含窗口标题)。
// CUA_DRIVER_BIN 仅测试用(指向假的 cua-driver):设置后必须显式给一个非默认的 --state-dir,且每次输出都带「driver: custom」。
// --manifest 也只给测试用:只在显式给了 --state-dir 时允许;正式使用固定用仓库里的清单,并核对它的 sha256(PINNED_MANIFEST_SHA256)。
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, renameSync, rmSync, accessSync, lstatSync, chmodSync, constants } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = join(homedir(), '.deal-flow/cua');
const START_RECORD = 'bounded-start.json';
const REPO_MANIFEST = join(here, 'obsidian-bounded.yaml');
// 仓库清单的 sha256;改清单时同步改这里(测试会核对两者一致)。正式路径只接受这份内容。
export const PINNED_MANIFEST_SHA256 = '47fb15f1a313d8cd80fed835ede7bfe18518158ccc400843e3dff31a6d684aab';
// 真实标题形如「<笔记> - vault - Obsidian 1.15.1」:vault 名必须是结尾倒数第二段;版本号必须含数字
const VAULT_TITLE = / - vault - Obsidian(?: v?\d+(?:\.\d+)*)?$/;
// 已知真实库名:标题任一段包含它们(不区分大小写)就拒绝
const REAL_VAULTS = ['obsidian_2026', 'obsidian-vault'];
const USAGE = '用法:node cua-bounded.mjs <check|start|stop|status> [--state-dir <目录>] [--manifest <清单>] [--start-timeout-s <秒>] [--stop-timeout-s <秒>] [--driver-timeout-s <秒>]';

class UsageError extends Error {}
class Interrupted extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (line) => console.log(line);
const pass = (msg) => out(`PASS ${msg}`);
const fail = (msg) => { out(`FAIL ${msg}`); return false; };

// ---------- 参数 ----------

function seconds(k, v) {
  const n = Number(v);
  if (!(Number.isFinite(n) && n > 0 && n <= 600)) throw new UsageError(`${k} 必须是 (0, 600] 内的秒数`);
  return n;
}

function pathArg(k, v) {
  if (!v || !v.trim()) throw new UsageError(`${k} 不能为空`);
  return resolve(v);
}

export function parseArgs(argv, env = process.env) {
  const [cmd, ...rest] = argv;
  if (!['check', 'start', 'stop', 'status'].includes(cmd)) throw new UsageError(`不认识的子命令:${cmd ?? '(空)'}`);
  const o = { cmd, stateDir: DEFAULT_STATE_DIR, stateDirGiven: false, manifest: REPO_MANIFEST, manifestPinned: true, startTimeoutS: 15, stopTimeoutS: 5, driverTimeoutS: 30 };
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (v === undefined) throw new UsageError(`${k} 缺少值`);
    if (k === '--state-dir') { o.stateDir = pathArg(k, v); o.stateDirGiven = true; }
    else if (k === '--manifest') { o.manifest = pathArg(k, v); o.manifestPinned = false; }
    else if (k === '--start-timeout-s') o.startTimeoutS = seconds(k, v);
    else if (k === '--stop-timeout-s') o.stopTimeoutS = seconds(k, v);
    else if (k === '--driver-timeout-s') o.driverTimeoutS = seconds(k, v);
    else throw new UsageError(`不认识的参数:${k}`);
  }
  if (env.CUA_DRIVER_BIN && (!o.stateDirGiven || o.stateDir === DEFAULT_STATE_DIR)) {
    throw new UsageError('设置了 CUA_DRIVER_BIN(仅测试用)时必须显式给一个非默认的 --state-dir');
  }
  if (!o.manifestPinned && !o.stateDirGiven) {
    throw new UsageError('--manifest 只给测试用,必须同时显式给 --state-dir;正式使用固定用仓库里的清单');
  }
  const m = lstatOrNull(o.manifest);
  if (m && !m.isFile()) throw new UsageError(`清单路径不是普通文件:${o.manifest}`);
  o.socket = join(o.stateDir, 'cua.sock');
  o.pidFile = join(o.stateDir, 'cua.pid');
  o.record = join(o.stateDir, START_RECORD);
  return o;
}

// ---------- 文件 ----------

function lstatOrNull(p) {
  try { return lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function isExecutable(p) {
  try { accessSync(p, constants.X_OK); return true; } catch { return false; }
}

/** 状态目录:0700,不许是符号链接 */
function ensureStateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`状态目录不是真实目录(拒绝符号链接):${dir}`);
  chmodSync(dir, 0o700);
}

/** 不跟随符号链接地打开,权限 0600 */
function openNoFollow(file, flags) {
  return openSync(file, flags | constants.O_NOFOLLOW, 0o600);
}

/** 原子写:随机临时名 + 排他创建 + rename */
function atomicWrite(file, text) {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
  try { renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** 只删普通文件;符号链接或别的东西不碰 */
function removeRegular(file) {
  const st = lstatOrNull(file);
  if (st?.isFile()) rmSync(file);
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** 启动记录:{ ok:true, rec } | { ok:false, missing:true } | { ok:false, error } */
function readRecord(o) {
  const st = lstatOrNull(o.record);
  if (!st) return { ok: false, missing: true };
  if (!st.isFile()) return { ok: false, error: '启动记录不是普通文件' };
  try {
    const rec = JSON.parse(readFileSync(o.record, 'utf8'));
    if (typeof rec?.manifestSha256 !== 'string' || typeof rec?.daemonManifestSha256 !== 'string') return { ok: false, error: '启动记录缺字段' };
    return { ok: true, rec };
  } catch { return { ok: false, error: '启动记录损坏(不是合法 JSON)' }; }
}

// ---------- cua-driver ----------

function findDriver() {
  if (process.env.CUA_DRIVER_BIN) return { bin: process.env.CUA_DRIVER_BIN, custom: true };
  const cands = [join(homedir(), '.local/bin/cua-driver'), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'cua-driver'))];
  return { bin: cands.find(isExecutable) ?? cands[0], custom: false };
}

const NOT_RUNNING_LINE = 'Cua Driver daemon is not running';

/**
 * 守护进程状态,三态:running / not-running / unknown。只认真机实测的两种形状(cua-driver 0.73.1):
 * - running:退出码 0,stdout 第一行是「Cua Driver daemon is running」,两个流里都没有「not running」;
 * - not-running:退出码 1,stdout 为空,stderr 恰好只有一行「Cua Driver daemon is not running」。
 * 超时(code 为 null)、别的退出码、两个说法冲突、stderr 里多了别的诊断文字、认不出的输出,都是 unknown。
 */
export function parseStatus(code, stdout, stderr = '') {
  const both = `${stdout}\n${stderr}`;
  if (code === 0 && stdout.split('\n')[0].trim() === 'Cua Driver daemon is running' && !/not running/i.test(both)) {
    return {
      state: 'running',
      mode: stdout.match(/permission mode:\s*(\S+)/)?.[1] ?? null,
      manifestValid: /capability manifest:[^\n]*\bvalid=true\b/.test(stdout),
      sha: stdout.match(/capability manifest sha256:\s*([0-9a-f]+)/)?.[1] ?? null,
    };
  }
  if (code === 1 && stdout.trim() === '' && stderr.trim() === NOT_RUNNING_LINE) return { state: 'not-running' };
  return { state: 'unknown' };
}

function makeDriver(bin, o) {
  // timeoutMs:调用方可按剩余期限截短单次调用(最少 200ms)
  const run = (args, timeoutMs = o.driverTimeoutS * 1000) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: Math.max(200, Math.min(timeoutMs, o.driverTimeoutS * 1000)), killSignal: 'SIGKILL' });
    return { code: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const sockArgs = (socket) => (socket ? ['--socket', socket] : []);
  return {
    /** socket 为空表示默认 socket */
    status(socket, timeoutMs) { const r = run(['status', ...sockArgs(socket)], timeoutMs); return parseStatus(r.code, r.stdout, r.stderr); },
    stop(socket, timeoutMs) { run(['stop', ...sockArgs(socket)], timeoutMs); },
    permissions() {
      const r = run(['permissions', 'status', '--json']);
      if (r.code !== 0) return null;
      try { return JSON.parse(r.stdout); } catch { return null; }
    },
    listWindows(socket) { return run(['call', 'list_windows', JSON.stringify({ app: 'Obsidian' }), '--socket', socket]); },
    startServe() {
      ensureStateDir(o.stateDir);
      const pidSt = lstatOrNull(o.pidFile);
      if (pidSt && !pidSt.isFile()) throw new Error(`pid 文件不是普通文件(拒绝符号链接):${o.pidFile}`);
      const log = openNoFollow(join(o.stateDir, 'serve.log'), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND);
      const child = spawn(bin, ['serve', '--permission-mode', 'bounded', '--capability-manifest', o.manifest,
        '--approve-capability-manifest', '--socket', o.socket, '--pid-file', o.pidFile], { detached: true, stdio: ['ignore', log, log] });
      closeSync(log);
      const handle = { pid: child.pid, exited: false };
      child.on('exit', () => { handle.exited = true; });
      child.on('error', () => { handle.exited = true; });
      child.unref();
      return handle;
    },
  };
}

const isBounded = (s) => s.state === 'running' && s.mode === 'bounded' && s.manifestValid && !!s.sha;
const describe = (s) => (s.state === 'running' ? `running,mode=${s.mode ?? '未知'},清单有效=${s.manifestValid}` : s.state);

// 启动期间收到的 SIGINT/SIGTERM:记下来,在检查点抛 Interrupted,由 cmdStart 统一回滚
let interruptedBy = null;
function checkpoint() {
  if (interruptedBy) throw new Interrupted(interruptedBy);
}

/** 带上限轮询(单次查询按剩余期限截短),直到 pred(status) 为真;每轮都过检查点;返回最后一次状态 */
async function pollStatus(d, socket, pred, timeoutS) {
  const deadline = Date.now() + timeoutS * 1000;
  let s = d.status(socket, deadline - Date.now());
  while (!pred(s) && Date.now() < deadline) {
    await sleep(200);
    checkpoint();
    s = d.status(socket, deadline - Date.now());
  }
  return s;
}

async function killChild(child) {
  const alive = () => {
    if (child.exited) return false;
    try { process.kill(child.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };
  for (const [sig, waitMs] of [['SIGTERM', 3000], ['SIGKILL', 2000]]) {
    if (!alive()) return true;
    try { process.kill(child.pid, sig); } catch { /* 已经没了 */ }
    const deadline = Date.now() + waitMs;
    while (alive() && Date.now() < deadline) await sleep(100);
  }
  return !alive();
}

/**
 * 停掉两个 socket 上的守护进程(有后台子进程也杀掉),然后在 --stop-timeout-s 内反复**新查**两个 socket:
 * 还在跑的(例如子进程在第一次 stop 之后才开始监听)再停一次;两边都 not-running 才算确认。返回 true 表示确认停掉。
 * 这里不过检查点:回滚本身不能被中断。
 */
async function stopAll(d, o, child) {
  d.stop(o.socket);
  d.stop(null);
  const childGone = child ? await killChild(child) : true;
  const gone = (s) => s.state === 'not-running';
  const deadline = Date.now() + o.stopTimeoutS * 1000;
  let b;
  let def;
  for (;;) {
    b = d.status(o.socket, deadline - Date.now());
    def = d.status(null, deadline - Date.now());
    if ((gone(b) && gone(def)) || Date.now() >= deadline) break;
    if (b.state === 'running') d.stop(o.socket, deadline - Date.now());
    if (def.state === 'running') d.stop(null, deadline - Date.now());
    await sleep(Math.max(0, Math.min(200, deadline - Date.now())));
  }
  out(`受限 socket:${describe(b)}`);
  out(`默认 socket:${describe(def)}`);
  if (child) out(`后台 serve 子进程(pid ${child.pid}):${childGone ? '已退出' : '仍在运行'}`);
  return gone(b) && gone(def) && childGone;
}

async function rollback(d, o, why, child) {
  fail(why);
  if (await stopAll(d, o, child)) {
    removeRegular(o.pidFile);
    removeRegular(o.record);
    out('回滚:两个 socket 上的守护进程都已确认停掉');
  } else {
    fail('回滚:停止未确认,请手动运行 cua-bounded.mjs stop 并核对');
  }
  return false;
}

// ---------- 规则 ----------

function ruleDriverExists(drv) {
  return isExecutable(drv.bin) ? (pass(`R1 cua-driver 存在(${drv.custom ? 'custom' : drv.bin})`), true) : fail(`R1 cua-driver 不存在:${drv.bin}`);
}

function rulePermissions(d) {
  const p = d.permissions();
  if (!p) return fail('R2 读不到权限状态(cua-driver permissions status --json 没给出可解析的结果)');
  const missing = [p.accessibility !== true && '辅助功能', p.screen_recording !== true && '屏幕录制'].filter(Boolean);
  return missing.length ? fail(`R2 缺少权限:${missing.join('、')}(运行 cua-driver permissions grant)`) : (pass('R2 辅助功能与屏幕录制权限已授予'), true);
}

function ruleDefaultSocketIdle(d) {
  const s = d.status(null);
  if (s.state === 'not-running') return (pass('R3 默认 socket 上没有守护进程'), true);
  if (s.state === 'running') return fail(`R3 默认 socket 上有守护进程在跑(模式 ${s.mode ?? '未知'}),按无限制处理;先运行 cua-bounded.mjs stop`);
  return fail('R3 无法确认默认 socket 的状态(cua-driver status 超时、出错或输出认不出),按失败处理');
}

/** 正式路径的清单问题:不存在、不是普通文件、内容与固定哈希不符;没问题返回 null */
export function pinnedManifestProblem(file, pinned = PINNED_MANIFEST_SHA256) {
  const st = lstatOrNull(file);
  if (!st) return `清单不存在:${file}`;
  if (!st.isFile()) return `清单不是普通文件(拒绝符号链接):${file}`;
  const got = sha256(file);
  return got === pinned ? null : `清单内容与固定哈希不符(${got} ≠ ${pinned}):仓库清单被改过,先核对再同步 PINNED_MANIFEST_SHA256`;
}

function ruleManifest(o) {
  if (o.manifestPinned) {
    const problem = pinnedManifestProblem(o.manifest);
    if (problem) return fail(`R4 ${problem}`);
    pass(`R4 仓库清单 ${o.manifest} sha256=${PINNED_MANIFEST_SHA256}(与固定哈希一致)`);
    return true;
  }
  if (!lstatOrNull(o.manifest)) return fail(`R4 清单不存在:${o.manifest}`);
  pass(`R4 测试清单 ${o.manifest} sha256=${sha256(o.manifest)}`);
  return true;
}

function parseWindows(text) {
  const j = JSON.parse(text);
  const list = Array.isArray(j) ? j : j?.windows ?? j?.structuredContent?.windows;
  if (!Array.isArray(list)) throw new Error('no list');
  return list.filter((w) => w?.kind !== 'window_sharing_indicator');
}

/** 标题必须以「 - vault - Obsidian[ 版本]」结尾,且任何一段都不包含已知真实库名(不区分大小写) */
export function isTempVaultTitle(title) {
  const t = String(title ?? '');
  if (!VAULT_TITLE.test(t)) return false;
  return !t.split(' - ').some((seg) => REAL_VAULTS.some((v) => seg.toLowerCase().includes(v)));
}

// 只输出固定文字与数量,不回显 cua-driver 的输出(可能含窗口标题)
function ruleSingleVaultWindow(d, o) {
  const r = d.listWindows(o.socket);
  if (r.code !== 0) return fail('R5 list_windows 调用失败(输出不回显;授权过期时 stop 再 start)');
  let wins;
  try { wins = parseWindows(r.stdout); } catch { return fail('R5 list_windows 的输出认不出窗口列表'); }
  if (wins.length !== 1) return fail(`R5 Obsidian 窗口数=${wins.length},必须只开着临时 vault「vault」一个窗口`);
  if (!isTempVaultTitle(wins[0].title)) return fail('R5 Obsidian 窗口数=1,但它不是临时 vault「vault」');
  pass('R5 只开着临时 vault「vault」一个 Obsidian 窗口');
  return true;
}

// ---------- 子命令 ----------

function preflight(drv, d, o) {
  if (!ruleDriverExists(drv)) return false;
  return [rulePermissions(d), ruleDefaultSocketIdle(d), ruleManifest(o)].every(Boolean);
}

function cmdCheck(drv, d, o) {
  if (!preflight(drv, d, o)) return false;
  const s = d.status(o.socket);
  if (s.state === 'not-running') {
    out('SKIP R5 窗口检查未执行:受限守护进程没在跑(不绕过它直接调用,以免拉起无限制守护进程);start 会在启动后执行');
    return true;
  }
  if (!isBounded(s)) return fail(`R6 受限 socket 不是确认的 bounded(状态 ${describe(s)}),按失败处理`);
  return ruleSingleVaultWindow(d, o) && ruleDefaultSocketIdle(d);
}

/** 已在跑的 bounded 守护进程能否沿用:启动记录完好,且清单文件与守护进程哈希都没变 */
function canReuse(o, s) {
  const r = readRecord(o);
  if (!r.ok) return fail(`已有受限守护进程,但${r.missing ? '没有启动记录' : r.error};将停掉重起`);
  if (r.rec.manifest !== o.manifest || r.rec.manifestSha256 !== sha256(o.manifest)) return fail('已有受限守护进程,但清单文件与启动记录不同;将停掉重起');
  if (r.rec.daemonManifestSha256 !== s.sha) return fail('已有受限守护进程,但它报告的清单哈希与启动记录不同;将停掉重起');
  return true;
}

async function cmdStart(drv, d, o) {
  if (!preflight(drv, d, o)) { out('拒绝启动。'); return false; }
  let s = d.status(o.socket);
  if (s.state === 'unknown') return fail('无法确认受限 socket 的状态,拒绝启动');
  let reused = false;
  if (s.state === 'running') {
    if (!isBounded(s)) return rollback(d, o, `R6 受限 socket 上已有非 bounded 守护进程(${describe(s)}),停掉它`, null);
    if (canReuse(o, s)) { reused = true; out('受限守护进程已在跑且与启动记录一致,只做核对'); }
    else if (!(await stopAll(d, o, null))) return fail('停止未确认,拒绝重起');
    else removeRegular(o.record);
  }
  // 从起子进程(或沿用已有守护进程)开始,任何异常或 SIGINT/SIGTERM 都走完整回滚
  const box = { child: null };
  const onSignal = (sig) => { interruptedBy = sig; };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    return await startOwned(d, o, s, reused, box);
  } catch (e) {
    const why = e instanceof Interrupted ? `收到 ${e.message},启动被中断` : `启动途中出错:${e.message}`;
    return rollback(d, o, why, box.child);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

async function startOwned(d, o, s, reused, box) {
  if (!reused) {
    box.child = d.startServe();
    checkpoint();
    s = await pollStatus(d, o.socket, (x) => x.state === 'running', o.startTimeoutS);
    if (s.state !== 'running') return rollback(d, o, `受限守护进程 ${o.startTimeoutS}s 内没起来(状态 ${s.state}),日志见 ${join(o.stateDir, 'serve.log')}`, box.child);
  }
  checkpoint();
  if (!isBounded(s)) return rollback(d, o, `R6 受限 socket 上不是 bounded(${describe(s)})`, box.child);
  pass('R6 受限 socket:permission mode bounded,清单有效');
  if (!ruleSingleVaultWindow(d, o)) return rollback(d, o, 'R5 窗口检查不通过', box.child);
  checkpoint();
  if (!ruleDefaultSocketIdle(d)) return rollback(d, o, '启动后默认 socket 上不是确认空闲(可能有无限制守护进程)', box.child);
  checkpoint();
  if (!reused) {
    const rec = { startedAt: new Date().toISOString(), pid: box.child.pid, socket: o.socket, manifest: o.manifest, manifestSha256: sha256(o.manifest), daemonManifestSha256: s.sha };
    atomicWrite(o.record, `${JSON.stringify(rec, null, 2)}\n`);
  }
  checkpoint();
  out(`受限守护进程就绪:${o.socket}(启动记录 ${o.record})`);
  return true;
}

async function cmdStop(d, o) {
  if (!(await stopAll(d, o, null))) return fail('停止未确认:还有守护进程在跑或状态无法确认');
  removeRegular(o.record);
  removeRegular(o.pidFile);
  pass('两边都 not running');
  return true;
}

function cmdStatus(d, o) {
  const b = d.status(o.socket);
  const def = d.status(null);
  out(`受限 socket ${o.socket}:${describe(b)}`);
  out(`默认 socket:${def.state === 'running' ? `${describe(def)}(无限制,应 stop)` : describe(def)}`);
  let ok = true;
  if (b.state === 'unknown' || def.state === 'unknown') ok = fail('有 socket 的状态无法确认');
  if (def.state === 'running') ok = fail('默认 socket 上有守护进程在跑');
  if (b.state === 'running') {
    if (!isBounded(b)) ok = fail('受限 socket 上的守护进程不是 bounded');
    const r = readRecord(o);
    if (!r.ok) ok = fail(r.missing ? '受限守护进程在跑,但没有启动记录(不是 start 起的?请 stop 再 start)' : r.error);
    else if (r.rec.daemonManifestSha256 !== b.sha) ok = fail('守护进程报告的清单哈希与启动记录不同:守护进程换过,请 stop 再 start');
  }
  return ok;
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  const drv = findDriver();
  out(`driver: ${drv.custom ? 'custom' : drv.bin}`);
  const d = makeDriver(drv.bin, o);
  if (o.cmd === 'check') return cmdCheck(drv, d, o) ? 0 : 1;
  if (!ruleDriverExists(drv)) return 1;
  if (o.cmd === 'start') return (await cmdStart(drv, d, o)) ? 0 : 1;
  if (o.cmd === 'stop') return (await cmdStop(d, o)) ? 0 : 1;
  return cmdStatus(d, o) ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch (e) { console.error(`出错:${e.message}`); process.exitCode = 1; }
}
