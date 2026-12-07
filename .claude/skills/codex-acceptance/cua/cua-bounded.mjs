#!/usr/bin/env node
// 起、停、查 Cua Driver 的受限(bounded)守护进程,让 Codex 验收时只能碰 Obsidian。设计见 docs/design/cua-bounded.md。
// 用法:node cua-bounded.mjs <check|start|stop|status> [--state-dir <目录>] [--manifest <清单>] [--start-timeout-s <秒>]
// 退出码:0 通过、1 有规则不通过、2 用法错误。零依赖、不联网;只调用 cua-driver 的
//   status / stop / serve / permissions status / call list_windows,绝不调用会动界面的工具。
// CUA_DRIVER_BIN 仅测试用(指向假的 cua-driver);设置后每次输出都带「driver: custom」,正式使用不得设置。
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, openSync, closeSync, renameSync, rmSync, accessSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const VAULT_TITLE = '- vault - Obsidian';
const START_RECORD = 'bounded-start.json';

class UsageError extends Error {}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!['check', 'start', 'stop', 'status'].includes(cmd)) throw new UsageError(`不认识的子命令:${cmd ?? '(空)'}`);
  const o = { cmd, stateDir: join(homedir(), '.deal-flow/cua'), manifest: join(here, 'obsidian-bounded.yaml'), startTimeoutS: 15 };
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (v === undefined) throw new UsageError(`${k} 缺少值`);
    if (k === '--state-dir') o.stateDir = resolve(v);
    else if (k === '--manifest') o.manifest = resolve(v);
    else if (k === '--start-timeout-s' && Number(v) > 0) o.startTimeoutS = Number(v);
    else throw new UsageError(`不认识的参数:${k} ${v}`);
  }
  o.socket = join(o.stateDir, 'cua.sock');
  o.pidFile = join(o.stateDir, 'cua.pid');
  return o;
}

function findDriver() {
  if (process.env.CUA_DRIVER_BIN) return { bin: process.env.CUA_DRIVER_BIN, custom: true };
  const cands = [join(homedir(), '.local/bin/cua-driver'), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'cua-driver'))];
  return { bin: cands.find(isExecutable) ?? cands[0], custom: false };
}

function isExecutable(p) {
  try { accessSync(p, constants.X_OK); return true; } catch { return false; }
}

const out = (line) => console.log(line);
const pass = (msg) => out(`PASS ${msg}`);
const fail = (msg) => { out(`FAIL ${msg}`); return false; };

function makeDriver(bin) {
  const run = (args) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 60000 });
    return { code: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error.message) : '') };
  };
  const sockArgs = (socket) => (socket ? ['--socket', socket] : []);
  return {
    /** 守护进程状态;socket 为空表示默认 socket */
    status(socket) {
      const r = run(['status', ...sockArgs(socket)]);
      const text = r.stdout + r.stderr;
      const running = r.code === 0 && /daemon is running/.test(text);
      const mode = text.match(/permission mode:\s*(\S+)/)?.[1] ?? null;
      const manifestValid = /capability manifest:[^\n]*\bvalid=true\b/.test(text);
      const sha = text.match(/capability manifest sha256:\s*(\S+)/)?.[1] ?? null;
      return { running, mode, manifestValid, sha };
    },
    stop(socket) { return run(['stop', ...sockArgs(socket)]); },
    permissions() {
      const r = run(['permissions', 'status', '--json']);
      try { return JSON.parse(r.stdout); } catch { return { error: (r.stdout + r.stderr).trim() || `退出码 ${r.code}` }; }
    },
    listWindows(socket) { return run(['call', 'list_windows', JSON.stringify({ app: 'Obsidian' }), '--socket', socket]); },
    startServe(o) {
      mkdirSync(o.stateDir, { recursive: true });
      const log = openSync(join(o.stateDir, 'serve.log'), 'a');
      const child = spawn(bin, ['serve', '--permission-mode', 'bounded', '--capability-manifest', o.manifest,
        '--approve-capability-manifest', '--socket', o.socket, '--pid-file', o.pidFile], { detached: true, stdio: ['ignore', log, log] });
      child.unref();
      closeSync(log);
    },
  };
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// ---------- 规则 ----------

function ruleDriverExists(drv) {
  return isExecutable(drv.bin) ? (pass(`R1 cua-driver 存在(${drv.custom ? 'custom' : drv.bin})`), true) : fail(`R1 cua-driver 不存在:${drv.bin}`);
}

function rulePermissions(d) {
  const p = d.permissions();
  if (p.error) return fail(`R2 读不到权限状态:${p.error}`);
  const missing = [p.accessibility !== true && '辅助功能', p.screen_recording !== true && '屏幕录制'].filter(Boolean);
  return missing.length ? fail(`R2 缺少权限:${missing.join('、')}(运行 cua-driver permissions grant)`) : (pass('R2 辅助功能与屏幕录制权限已授予'), true);
}

function ruleDefaultSocketIdle(d) {
  const s = d.status(null);
  return s.running
    ? fail(`R3 默认 socket 上有守护进程在跑(模式 ${s.mode ?? '未知'}),按无限制处理;先运行 cua-bounded.mjs stop`)
    : (pass('R3 默认 socket 上没有守护进程'), true);
}

function ruleManifest(o) {
  if (!existsSync(o.manifest)) return fail(`R4 清单不存在:${o.manifest}`);
  pass(`R4 清单 ${o.manifest} sha256=${sha256(o.manifest)}`);
  return true;
}

function isBounded(s) { return s.running && s.mode === 'bounded' && s.manifestValid; }

function parseWindows(text) {
  const j = JSON.parse(text);
  const list = Array.isArray(j) ? j : j.windows ?? j.structuredContent?.windows;
  if (!Array.isArray(list)) throw new Error('list_windows 输出里找不到窗口列表');
  return list.filter((w) => w?.kind !== 'window_sharing_indicator');
}

function ruleSingleVaultWindow(d, o) {
  const r = d.listWindows(o.socket);
  if (r.code !== 0) return fail(`R5 list_windows 失败:${(r.stderr || r.stdout).trim().split('\n')[0]}(授权过期就 stop 再 start)`);
  let wins;
  try { wins = parseWindows(r.stdout); } catch (e) { return fail(`R5 ${e.message}`); }
  // 不输出任何窗口标题,只报数量
  if (wins.length !== 1) return fail(`R5 Obsidian 窗口数=${wins.length},必须只开着临时 vault「vault」一个窗口`);
  if (!String(wins[0].title ?? '').includes(VAULT_TITLE)) return fail(`R5 Obsidian 窗口数=1,但它不是临时 vault「vault」`);
  pass('R5 只开着临时 vault「vault」一个 Obsidian 窗口');
  return true;
}

// ---------- 子命令 ----------

function preflight(drv, d, o) {
  if (!ruleDriverExists(drv)) return false;
  const results = [rulePermissions(d), ruleDefaultSocketIdle(d), ruleManifest(o)];
  return results.every(Boolean);
}

function cmdCheck(drv, d, o) {
  let ok = preflight(drv, d, o);
  if (!ok && !isExecutable(drv.bin)) return false;
  const s = d.status(o.socket);
  if (isBounded(s)) ok = ruleSingleVaultWindow(d, o) && ok;
  else if (s.running) ok = fail(`R6 受限 socket 上的守护进程不是 bounded(模式 ${s.mode ?? '未知'})`);
  else out('SKIP R5 窗口检查未执行:受限守护进程没在跑(不绕过它直接调用,以免拉起无限制守护进程);start 会在启动后执行');
  return ok;
}

function rollback(d, o, why) {
  fail(why);
  d.stop(o.socket);
  const s = d.status(o.socket);
  out(s.running ? `FAIL 回滚:受限守护进程没停掉,请手动 cua-driver stop --socket ${o.socket}` : '已停掉受限守护进程');
  return false;
}

async function cmdStart(drv, d, o) {
  if (!preflight(drv, d, o)) { out('拒绝启动。'); return false; }
  let s = d.status(o.socket);
  // 已在跑:是 bounded 就只做核对;不是 bounded(曾见过无限制守护进程占了这个 socket)就在下面的 R6 被停掉并失败
  if (s.running) out('受限 socket 上已有守护进程,只做核对');
  else {
    d.startServe(o);
    const deadline = Date.now() + o.startTimeoutS * 1000;
    while (!(s = d.status(o.socket)).running && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    if (!s.running) return rollback(d, o, `受限守护进程 ${o.startTimeoutS}s 内没起来,日志见 ${join(o.stateDir, 'serve.log')}`);
  }
  if (!isBounded(s)) return rollback(d, o, `R6 受限 socket 上 permission mode=${s.mode ?? '未知'}、清单有效=${s.manifestValid},不是 bounded`);
  pass('R6 受限 socket:permission mode bounded,清单有效');
  if (!ruleSingleVaultWindow(d, o)) return rollback(d, o, 'R5 窗口检查不通过');
  if (!ruleDefaultSocketIdle(d)) return rollback(d, o, '启动后默认 socket 上出现了守护进程');
  const rec = { startedAt: new Date().toISOString(), socket: o.socket, manifest: o.manifest, manifestSha256: sha256(o.manifest), daemonManifestSha256: s.sha };
  const file = join(o.stateDir, START_RECORD);
  mkdirSync(o.stateDir, { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  out(`受限守护进程就绪:${o.socket}(启动记录 ${file})`);
  return true;
}

function cmdStop(d, o) {
  d.stop(o.socket);
  d.stop(null);
  const b = d.status(o.socket);
  const def = d.status(null);
  out(`受限 socket:${b.running ? 'running' : 'not running'}`);
  out(`默认 socket:${def.running ? 'running' : 'not running'}`);
  if (!b.running) rmSync(join(o.stateDir, START_RECORD), { force: true });
  return !b.running && !def.running ? (pass('两边都 not running'), true) : fail('还有守护进程在跑');
}

function readRecord(o) {
  try { return JSON.parse(readFileSync(join(o.stateDir, START_RECORD), 'utf8')); } catch { return null; }
}

function cmdStatus(d, o) {
  const b = d.status(o.socket);
  const def = d.status(null);
  out(`受限 socket ${o.socket}:${b.running ? `running,mode=${b.mode},清单有效=${b.manifestValid}` : 'not running'}`);
  out(`默认 socket:${def.running ? `running,mode=${def.mode}(无限制,应 stop)` : 'not running'}`);
  let ok = !def.running && (!b.running || isBounded(b));
  const rec = readRecord(o);
  if (b.running && rec && rec.daemonManifestSha256 !== b.sha) ok = fail(`守护进程报告的清单哈希 ${b.sha} 与启动记录 ${rec.daemonManifestSha256} 不同:守护进程换过,请 stop 再 start`);
  return ok;
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n用法:node cua-bounded.mjs <check|start|stop|status> [--state-dir <目录>] [--manifest <清单>] [--start-timeout-s <秒>]`);
    return 2;
  }
  const drv = findDriver();
  out(`driver: ${drv.custom ? 'custom' : drv.bin}`);
  const d = makeDriver(drv.bin);
  let ok;
  if (o.cmd === 'check') ok = cmdCheck(drv, d, o);
  else if (o.cmd === 'start') ok = await cmdStart(drv, d, o);
  else if (!ruleDriverExists(drv)) ok = false;
  else ok = o.cmd === 'stop' ? cmdStop(d, o) : cmdStatus(d, o);
  return ok ? 0 : 1;
}

process.exitCode = await main();
