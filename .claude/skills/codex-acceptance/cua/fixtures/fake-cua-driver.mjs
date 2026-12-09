#!/usr/bin/env node
// 假的 cua-driver,仅测试用。状态放在 FAKE_CUA_STATE 指向的 JSON 文件里,每次调用都记进 calls。
// 输出形状照真机(cua-driver 0.73.1):status 在跑时写 stdout、退出 0;没在跑时 stderr 一行「Cua Driver daemon is not running」、退出 1。
// 状态字段:
//   permissions: { accessibility, screen_recording, exitCode }
//   daemons: { "<socket 路径或 default>": { mode, manifestValid, sha, stopAt } }   stopAt:stop 之后延迟退出的时刻
//   statusMode: { "<socket 或 default>": "timeout" | "error" | "garbled" | "stdout-not-running" | "noisy-stderr" | "conflict" }
//   serve: { mode, manifestValid, sha, fail, alsoDefault, hang, lateBind, breakManifest }
//     hang:一直不监听、忽略 SIGTERM(只有 SIGKILL 杀得掉);lateBind:看到第一次 stop 之后才开始监听,然后退出
//     breakManifest:起来后把清单改成不可读(让脚本之后读清单失败)
//   serve.starting / daemons[key].starting:在停止前模拟三行 starting;remaining 限定返回次数,省略则持续返回
//   statusMode 另有 "garbled-once":只认不出一次,之后恢复正常(serve.unknownOnce 在绑定后设置它)
//   stopHang: ["<socket>"]   这些 socket 上 stop 永远挂起(不生效)
//   stopDelayMs:stop 后守护进程延迟多久才真正退出(默认 300)
//   windows / listError / windowsShape: call list_windows 的结果
//   stopFails: ["<socket>"]   这些 socket 上 stop 不生效
import { readFileSync, writeFileSync, mkdirSync, rmdirSync, chmodSync, renameSync } from 'node:fs';

const file = process.env.FAKE_CUA_STATE;
// 脚本会把 serve 放到后台、同时轮询 status:读改写状态文件要加锁,否则互相覆盖
const lockDir = `${file}.lock`;
let locked = false;
function lock() {
  for (let i = 0; ; i++) {
    try { mkdirSync(lockDir); locked = true; return; } catch { if (i > 2000) throw new Error('fake lock timeout'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); }
  }
}
function unlock() { if (locked) { locked = false; try { rmdirSync(lockDir); } catch {} } }
process.on('exit', unlock);
const load = () => {
  const st = JSON.parse(readFileSync(file, 'utf8'));
  st.daemons ??= {};
  for (const [k, d] of Object.entries(st.daemons)) if (d.stopAt && Date.now() >= d.stopAt) delete st.daemons[k];
  return st;
};

lock();
let st = load();
const argv = process.argv.slice(2);
st.calls = [...(st.calls ?? []), argv];
// 原子写:测试会在脚本运行期间读这个文件,不能读到写了一半的内容
const save = () => { const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(st, null, 2)); renameSync(tmp, file); };
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const key = opt('--socket') ?? 'default';
const NOT_RUNNING = 'Cua Driver daemon is not running';
const hangForever = () => { unlock(); setInterval(() => {}, 1000); };
const runningText = (d) => ['Cua Driver daemon is running', `  socket: ${key}`, '  pid: 4242',
  `  permission mode: ${d.mode}${d.mode === 'bounded' ? ' (trusted_startup_configuration)' : ''}`,
  `  capability manifest: configured=${d.mode === 'bounded'}, approved_at_startup=true, ${d.manifestValid === false ? 'valid=false' : 'valid=true'}`,
  `  capability manifest sha256: ${d.sha ?? 'f00d'}`].join('\n');

const [cmd, sub] = argv;
if (cmd === 'permissions' && sub === 'status') {
  save();
  const p = st.permissions ?? {};
  const answer = () => {
    console.log(JSON.stringify({ accessibility: p.accessibility ?? true, screen_recording: p.screen_recording ?? true, daemon_running: false }, null, 2));
    process.exit(p.exitCode ?? 0);
  };
  // delayMs:慢一点回答(测「还没起停任何东西时收到信号」)
  if (p.delayMs) { unlock(); setTimeout(answer, p.delayMs); } else answer();
} else if (cmd === 'status') {
  save();
  const sm = st.statusMode?.[key];
  const d = st.daemons[key];
  const starting = d?.starting;
  if (!sm && starting && !d.stopAt && starting.remaining !== 0) {
    if (starting.remaining !== undefined) starting.remaining--;
    save();
    const socket = starting.socket ?? key;
    const lock = starting.lock ?? `${key}.lock`;
    const separator = starting.separator ?? '\n';
    process.stdout.write(starting.stdout ?? '');
    console.error(['Cua Driver daemon is starting', `  socket: ${socket}`, `  lock held: ${lock}`].join(separator) + (starting.extra ?? ''));
    process.exit(starting.code ?? 1);
  }
  // 超时前先在 stderr 打印「not running」:只有按超时(退出码为空)判成 unknown 才不会被骗
  if (sm === 'timeout') { console.error(NOT_RUNNING); hangForever(); }
  else if (sm === 'error') { console.error('internal error'); process.exit(3); }
  else if (sm === 'garbled') { console.log('¿qué?'); process.exit(0); }
  else if (sm === 'garbled-once') { delete st.statusMode[key]; save(); console.log('¿qué?'); process.exit(0); }
  else if (sm === 'stdout-not-running') { console.log(NOT_RUNNING); process.exit(1); }
  else if (sm === 'noisy-stderr') { console.error(`${NOT_RUNNING}\nwarning: socket permission denied`); process.exit(1); }
  else if (sm === 'conflict') { console.log(runningText(d ?? { mode: 'bounded' })); console.error(NOT_RUNNING); process.exit(0); }
  else if (!d) { console.error(NOT_RUNNING); process.exit(1); }
  else { console.log(runningText(d)); process.exit(0); }
} else if (cmd === 'stop' && (st.stopHang ?? []).includes(key)) {
  save();
  hangForever();
} else if (cmd === 'stop') {
  const d = st.daemons[key];
  if (d && !(st.stopFails ?? []).includes(key)) d.stopAt ??= Date.now() + (st.stopDelayMs ?? 300);
  save();
  console.log('stopped');
  process.exit(0);
} else if (cmd === 'serve') {
  const s = st.serve ?? {};
  const pidFile = opt('--pid-file');
  st.servePid = process.pid;
  if (pidFile) writeFileSync(pidFile, `${process.pid}\n`);
  const bind = () => {
    if (!s.fail) st.daemons[key] = { mode: s.mode ?? 'bounded', manifestValid: s.manifestValid ?? true, sha: s.sha ?? 'f00d', starting: s.starting };
    if (s.alsoDefault) st.daemons.default = { mode: 'standard' };
    if (s.breakManifest) chmodSync(opt('--capability-manifest'), 0o000);
    if (s.unknownOnce) st.statusMode = { ...(st.statusMode ?? {}), [key]: 'garbled-once' };
  };
  if (s.hang) { process.on('SIGTERM', () => {}); save(); hangForever(); }
  else if (s.lateBind) {
    process.on('SIGTERM', () => {});
    save();
    unlock();
    setInterval(() => {
      lock();
      st = load();
      if ((st.calls ?? []).some((c) => c[0] === 'stop' && c.includes(key))) { bind(); st.lateBound = true; save(); unlock(); process.exit(0); }
      unlock();
    }, 50);
  } else {
    bind();
    save();
    process.exit(s.fail ? 1 : 0);
  }
} else if (cmd === 'call' && argv.includes('list_windows')) {
  save();
  if (!st.daemons[key]) { console.error(`no Cua Driver daemon listening on ${key}`); process.exit(1); }
  if (st.listError) { console.log(st.listError); console.error(st.listError); process.exit(1); }
  const w = st.windows ?? [];
  const answer = () => {
    console.log(JSON.stringify(st.windowsShape === 'array' ? w : st.windowsShape === 'structured' ? { structuredContent: { windows: w } } : { windows: w }));
    process.exit(0);
  };
  // listDelayMs:慢一点回答(测「同步步骤途中收到信号」)
  if (st.listDelayMs) { unlock(); setTimeout(answer, st.listDelayMs); } else answer();
} else {
  save();
  console.error(`fake cua-driver: 不认识的调用 ${argv.join(' ')}`);
  process.exit(64);
}
