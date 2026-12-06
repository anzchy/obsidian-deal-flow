// 测试共用:临时目录、假 orca 状态、假 Codex 会话文件、等待条件、清理残留 worker。全部是虚构数据。
import { mkdtempSync, writeFileSync, readFileSync, renameSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

export const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LISTEN = join(SCRIPTS, 'listen-notify.mjs');
export const FAKE_ORCA = join(SCRIPTS, 'fixtures', 'fake-orca.mjs');

// 模拟会话被杀:杀掉整个进程组(后台命令被中止时通常就是这样),不只是一个 pid
export const killGroup = (c) => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} return c.done; };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}

export const RULE = '─'.repeat(60);
export const claudeScreen = (box = '❯ ', extra = []) =>
  ['⏺ 上一轮的回复(虚构)', ...extra, RULE, ...(Array.isArray(box) ? box : [box]), RULE, '  [Opus] │ demo-wt', '  ⏵⏵ auto mode on'].join('\n');

export function makeEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'listener-test-'));
  const root = join(dir, 'listeners');
  const sessions = join(dir, 'sessions');
  const cwd = join(dir, 'wt', 'demo');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const statePath = join(dir, 'orca-state.json');
  const env = { ...process.env, ORCA_CLI_COMMAND: FAKE_ORCA, FAKE_ORCA_STATE: statePath };
  const children = [];
  const h = {
    dir, root, sessions, cwd, statePath, env,
    terminal: { handle: 'term_demo-1', tabId: 'tab-1', leafId: 'leaf-1', incarnationId: 'inc-1', worktreePath: cwd,
      connected: true, writable: true, agentIdentity: 'claude', title: '调度者(虚构)' },
    setOrca(s) { const tmp = `${statePath}.w`; writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, statePath); },
    orca() { return JSON.parse(readFileSync(statePath, 'utf8')); },
    patchOrca(p) { h.setOrca({ ...h.orca(), ...p }); },
    sends() { const f = `${statePath}.sends.jsonl`; return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    eventDir: (ev) => join(root, ev),
    file: (ev, name) => join(root, ev, name),
    has: (ev, name) => existsSync(join(root, ev, name)),
    json: (ev, name) => JSON.parse(readFileSync(join(root, ev, name), 'utf8')),
    text: (ev, name) => readFileSync(join(root, ev, name), 'utf8'),
    status: (ev) => h.json(ev, 'status.json'),
    workerPid: (ev) => { try { return JSON.parse(readFileSync(join(root, ev, 'worker.lock'), 'utf8')).pid; } catch { return null; } },
    waiterFiles: (ev) => { try { return readdirSync(join(root, ev, 'waiters')).filter((n) => n.endsWith('.json')).length; } catch { return 0; } },
    logCount: (ev, re) => { try { return (readFileSync(join(root, ev, 'listener.log'), 'utf8').match(re) || []).length; } catch { return 0; } },
    // 同步跑一次 CLI
    cli(args, extraEnv = {}) {
      const r = spawnSync(process.execPath, [LISTEN, ...args, '--state-root', root], { env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 20000 });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    // 后台跑(用来当 exit-notify 等待者,测试可以杀掉它)
    spawnCli(args) {
      const c = spawn(process.execPath, [LISTEN, ...args, '--state-root', root], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      c.outText = ''; c.errText = '';
      c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
      c.stdout.on('data', (d) => { c.outText += d; });
      c.stderr.on('data', (d) => { c.errText += d; });
      c.done = new Promise((r) => c.on('exit', (code, sig) => r({ code, sig })));
      children.push(c);
      return c;
    },
    spawnNode(script, args, extraEnv = {}) {
      const c = spawn(process.execPath, [script, ...args], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      c.outText = ''; c.errText = '';
      c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
      c.stdout.on('data', (d) => { c.outText += d; });
      c.stderr.on('data', (d) => { c.errText += d; });
      c.done = new Promise((r) => c.on('exit', (code, sig) => r({ code, sig })));
      children.push(c);
      return c;
    },
    // 假 Codex 会话文件
    writeRollout(name, lines) {
      const d = join(sessions, '2026', '12', '05');
      mkdirSync(d, { recursive: true });
      const p = join(d, `rollout-${name}.jsonl`);
      const tmp = `${p}.w`;
      writeFileSync(tmp, lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
      renameSync(tmp, p);
      return p;
    },
  };
  h.setOrca({ terminals: [h.terminal], screens: { [h.terminal.handle]: claudeScreen() }, idle: {} });
  t.after(() => {
    for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} }
    if (existsSync(root)) {
      for (const ev of readdirSync(root)) {
        for (const [f, k] of [['worker.lock', 'pid'], ['spawned.json', 'pid']]) {
          try { const pid = JSON.parse(readFileSync(join(root, ev, f), 'utf8'))[k]; if (pid !== process.pid) process.kill(pid, 'SIGKILL'); } catch {}
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return h;
}

// 形状照本机真实的 Codex 会话文件(字段名核对过):每行有 timestamp;用户消息带 internal_chat_message_metadata_passthrough.turn_id;
// 回合开始 event_msg/task_started{turn_id},结束 event_msg/task_complete{turn_id,last_agent_message}。
// 默认都在同一个回合 turn-demo 里(真实文件总带 turn_id);turn: null 表示不带
export const userPrompt = (text, { at = Date.now(), turn = 'turn-demo' } = {}) => ({ timestamp: new Date(at).toISOString(), type: 'response_item',
  payload: { type: 'message', role: 'user', content: text, ...(turn ? { internal_chat_message_metadata_passthrough: { turn_id: turn } } : {}) } });
export const taskStarted = (turn) => ({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: turn } });
export const taskAborted = (turn = 'turn-demo') => ({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', ...(turn ? { turn_id: turn } : {}) } });
export const taskComplete = (message, { turn = 'turn-demo' } = {}) => ({ timestamp: new Date().toISOString(), type: 'event_msg',
  payload: { type: 'task_complete', last_agent_message: message, ...(turn ? { turn_id: turn } : {}) } });
export const toolCall = () => ({ type: 'response_item', payload: { type: 'function_call' } });
