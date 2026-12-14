/**
 * 服务端这一侧的信箱客户端:读插件写的会话说明、写请求、等回复。目录必须只属于当前用户(0700),否则拒绝使用。
 * 不读库、不读笔记,只碰 <根>/<通道名>/ 下的文件。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { channelName, HEARTBEAT_STALE_MS, MCP_PROTOCOL, SESSION_ID, type McpRequest, type McpResponse, type McpSession } from '../src/core/mcp/protocol';
import type { ChannelPort } from './server-core';

export function mailboxRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.DEAL_FLOW_MCP_HOME && env.DEAL_FLOW_MCP_HOME.trim() !== '' ? env.DEAL_FLOW_MCP_HOME : join(homedir(), '.deal-flow', 'mcp');
}

export function fileChannel(root: string, vaultRealPath: string, now: () => number = Date.now): ChannelPort & { dir: string } {
  const dir = join(root, channelName(vaultRealPath));
  const NOT_OPEN = '这个库还没有在 Obsidian 里开启本地 MCP:请在 Obsidian 里打开这个库,运行命令「开启本地 MCP」。';
  const privateDir = (p: string): string | null => {
    let st;
    try { st = statSync(p); } catch { return null; }
    if (!st.isDirectory()) return '通道路径不是目录';
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return '通道目录不属于当前用户,已拒绝使用';
    if ((st.mode & 0o077) !== 0) return '通道目录的权限过宽(应只有当前用户可读写),已拒绝使用';
    return null;
  };
  const readSession = (): McpSession | { reason: string } => {
    if (!existsSync(dir)) return { reason: NOT_OPEN };
    const bad = privateDir(dir);
    if (bad) return { reason: bad };
    let s: McpSession;
    try { s = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')) as McpSession; }
    catch { return { reason: NOT_OPEN }; }
    if (s.v !== MCP_PROTOCOL || typeof s.session !== 'string' || !SESSION_ID.test(s.session)) return { reason: '会话说明格式不对,请在 Obsidian 里重新开启本地 MCP。' };
    if (now() - s.heartbeatAt > HEARTBEAT_STALE_MS) return { reason: 'Obsidian 没有响应(可能已退出或插件已停用);请打开 Obsidian 并重新开启本地 MCP。' };
    return s;
  };
  return {
    dir,
    status() {
      const s = readSession();
      if ('reason' in s) return { open: false, reason: s.reason };
      return { open: true, vaultName: s.vaultName, allow: s.allow };
    },
    async call(tool, args, timeoutMs) {
      const s = readSession();
      const id = `r-${randomBytes(8).toString('hex')}`;
      if ('reason' in s) return { v: MCP_PROTOCOL, id, ok: false, error: { code: 'session', message: s.reason } };
      const req: McpRequest = { v: MCP_PROTOCOL, id, session: s.session, tool, args, createdAt: now() };
      const reqDir = join(dir, 'requests');
      const respPath = join(dir, 'responses', `${id}.json`);
      mkdirSync(reqDir, { recursive: true, mode: 0o700 });
      const tmp = join(reqDir, `.${id}.tmp`);
      writeFileSync(tmp, JSON.stringify(req), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, join(reqDir, `${id}.json`));
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        await new Promise(r => setTimeout(r, 50));
        let text: string;
        try { text = readFileSync(respPath, 'utf8'); } catch { continue; }
        try { unlinkSync(respPath); } catch { /* 已清理 */ }
        try {
          const resp = JSON.parse(text) as McpResponse;
          if (resp.id === id) return resp;
        } catch { /* 坏回复:按失败处理 */ }
        return { v: MCP_PROTOCOL, id, ok: false, error: { code: 'failed', message: '插件的回复读不懂。' } };
      }
      // 撤回:原子改名,与插件的认领互斥。撤回成功 = 插件没有、也不会再处理它;撤回失败 = 插件已经取走,结果不能确定
      const reqPath = join(reqDir, `${id}.json`);
      let withdrawn = false;
      try { renameSync(reqPath, `${reqPath}.withdrawn`); withdrawn = true; unlinkSync(`${reqPath}.withdrawn`); } catch { /* 插件已取走 */ }
      if (withdrawn) return { v: MCP_PROTOCOL, id, ok: false, error: { code: 'expired', message: '等待 Obsidian 回复超时(Obsidian 可能忙或已关闭);这条请求没有被取走,已撤回,没有被处理,可以重试。' } };
      return {
        v: MCP_PROTOCOL, id, ok: false, error: {
          code: 'expired',
          message: '等待 Obsidian 回复超时:插件已经收到这条请求,但还没有回复,不能确定它是否已处理(写入提议可能已经弹出确认)。'
            + '查询可以直接重试;写入提议请先用相关查询或 deal_flow_proposal_status 核对,重试时带上与第一次相同的 requestKey——同一次开启内会得到同一项提议,不会重复提出;'
            + 'Obsidian 里关闭再开启本地 MCP 或重启之后,requestKey 不再去重,重试会作为新提议再弹一次确认。',
        },
      };
    },
  };
}
