#!/usr/bin/env node
// 假的 cua-driver,仅测试用。状态放在 FAKE_CUA_STATE 指向的 JSON 文件里,每次调用都记进 calls。
// 状态字段:
//   permissions: { accessibility, screen_recording }
//   daemons: { "<socket 路径或 default>": { mode, manifestValid, sha } }
//   serve: { mode, manifestValid, sha, fail, alsoDefault }   serve 起来后守护进程报告的样子
//   windows: [...] 或 listError: "..."                       call list_windows 的结果
//   stopFails: ["<socket>"]                                  这些 socket 上 stop 不生效
import { readFileSync, writeFileSync, mkdirSync, rmdirSync } from 'node:fs';

const file = process.env.FAKE_CUA_STATE;
// 脚本会把 serve 放到后台、同时轮询 status:读改写状态文件要加锁,否则互相覆盖
const lock = `${file}.lock`;
for (let i = 0; ; i++) {
  try { mkdirSync(lock); break; } catch { if (i > 2000) throw new Error('fake lock timeout'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); }
}
process.on('exit', () => { try { rmdirSync(lock); } catch {} });
const st = JSON.parse(readFileSync(file, 'utf8'));
const argv = process.argv.slice(2);
st.calls = [...(st.calls ?? []), argv];
const save = () => writeFileSync(file, JSON.stringify(st, null, 2));
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const key = opt('--socket') ?? 'default';
st.daemons ??= {};

const [cmd, sub] = argv;
if (cmd === 'permissions' && sub === 'status') {
  save();
  console.log(JSON.stringify({ accessibility: st.permissions?.accessibility ?? true, screen_recording: st.permissions?.screen_recording ?? true, daemon_running: false }, null, 2));
  process.exit(0);
}
if (cmd === 'status') {
  save();
  const d = st.daemons[key];
  if (!d) { console.log('Cua Driver daemon is not running'); process.exit(1); }
  const m = d.manifestValid === false ? 'valid=false' : 'valid=true';
  console.log(['Cua Driver daemon is running', `  socket: ${key}`, '  pid: 4242',
    `  permission mode: ${d.mode}${d.mode === 'bounded' ? ' (trusted_startup_configuration)' : ''}`,
    `  capability manifest: configured=${d.mode === 'bounded'}, approved_at_startup=true, ${m}`,
    `  capability manifest sha256: ${d.sha ?? 'f00d'}`].join('\n'));
  process.exit(0);
}
if (cmd === 'stop') {
  if (!(st.stopFails ?? []).includes(key)) delete st.daemons[key];
  save();
  console.log('stopped');
  process.exit(0);
}
if (cmd === 'serve') {
  const s = st.serve ?? {};
  if (!s.fail) st.daemons[key] = { mode: s.mode ?? 'bounded', manifestValid: s.manifestValid ?? true, sha: s.sha ?? 'f00d' };
  if (s.alsoDefault) st.daemons.default = { mode: 'standard' };
  save();
  process.exit(s.fail ? 1 : 0);
}
if (cmd === 'call' && argv.includes('list_windows')) {
  save();
  if (!st.daemons[key]) { console.error(`no Cua Driver daemon listening on ${key}`); process.exit(1); }
  if (st.listError) { console.error(st.listError); process.exit(1); }
  console.log(JSON.stringify(st.windowsShape === 'array' ? st.windows : { windows: st.windows ?? [] }));
  process.exit(0);
}
save();
console.error(`fake cua-driver: 不认识的调用 ${argv.join(' ')}`);
process.exit(64);
