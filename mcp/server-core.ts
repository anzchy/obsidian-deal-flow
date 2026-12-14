/**
 * 本地 MCP stdio 服务端的协议处理(与传输无关,便于测试):JSON-RPC 2.0 的 initialize、ping、tools/list、tools/call。
 * 不读库、不读笔记:每一次工具调用都转交给 Obsidian 里的插件(经信箱),由插件校验并回答。
 * 日志只写方法名与结果类别,绝不写参数或结果内容。
 */
import { allTools, STATUS_TOOL, validateArgs, type McpResponse, type ToolDef } from '../src/core/mcp/protocol';
import { PROPOSAL_TOOLS } from '../src/core/mcp/proposal-tools';

export const SERVER_NAME = 'deal-flow-local';
export const SERVER_VERSION = '0.1.0';
export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export interface ChannelPort {
  /** 插件那一端是否开着;不开时给出原因(中文) */ status(): { open: true; vaultName: string; allow: { query: boolean; propose: boolean } } | { open: false; reason: string };
  /** 发一条请求并等回复 */ call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<McpResponse>;
}

export interface ServerOptions {
  channel: ChannelPort; log?: (line: string) => void;
  queryTimeoutMs?: number; /** 写入提议等待用户决定的最长时间 */ proposalWaitMs?: number; pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface RpcRequest { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }

export const TOOLS: readonly ToolDef[] = allTools(PROPOSAL_TOOLS);

const text = (s: string) => ({ content: [{ type: 'text', text: s }] });
const ok = (result: unknown) => ({ ...text(JSON.stringify(result, null, 2)), structuredContent: result as Json });
const fail = (message: string) => ({ ...text(message), isError: true });
const FINAL = new Set(['done', 'failed', 'rejected', 'expired', 'cancelled', 'noop']);

export function createServer(o: ServerOptions) {
  const log = o.log ?? (() => undefined);
  const sleep = o.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const queryTimeout = o.queryTimeoutMs ?? 20_000;
  const wait = o.proposalWaitMs ?? 45_000;
  const pollMs = o.pollMs ?? 1_000;

  async function callTool(name: string, args: Record<string, unknown>) {
    const def = TOOLS.find(t => t.name === name);
    if (!def) return fail(`不认识的工具:${name.slice(0, 64)}`);
    const problem = validateArgs(def.inputSchema, args);
    if (problem) return fail(`参数不对:${problem}`);
    const st = o.channel.status();
    if (def.name === STATUS_TOOL.name) {
      return ok(st.open ? { open: true, vaultName: st.vaultName, allow: st.allow } : { open: false, reason: st.reason });
    }
    if (!st.open) return fail(st.reason);
    let resp = await o.channel.call(name, args, queryTimeout);
    if (!resp.ok) { log(`tools/call ${name} -> ${resp.error.code}`); return fail(resp.error.message); }
    // 写入提议:等用户在 Obsidian 里决定(或超时后返回「待确认」,之后用 deal_flow_proposal_status 查)
    let result = resp.result as { status?: string; proposalId?: string } | null;
    if (def.kind === 'proposal' && result && result.status && !FINAL.has(result.status) && typeof result.proposalId === 'string') {
      const until = Date.now() + wait;
      while (Date.now() < until) {
        await sleep(pollMs);
        resp = await o.channel.call('deal_flow_proposal_status', { proposalId: result.proposalId }, queryTimeout);
        if (!resp.ok) { log(`proposal status -> ${resp.error.code}`); return fail(resp.error.message); }
        result = resp.result as typeof result;
        if (result?.status && FINAL.has(result.status)) break;
      }
    }
    log(`tools/call ${name} -> ok${result && typeof result === 'object' && 'status' in result ? ` (${String(result.status)})` : ''}`);
    if (result && typeof result === 'object' && (result.status === 'failed' || result.status === 'rejected' || result.status === 'expired' || result.status === 'cancelled')) {
      return { ...ok(result), isError: true };
    }
    return ok(result);
  }

  /** 处理一条 JSON-RPC 消息;通知返回 null。 */
  async function handle(raw: unknown): Promise<Json | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as RpcRequest).jsonrpc !== '2.0' || typeof (raw as RpcRequest).method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const req = raw as RpcRequest;
    const isNotification = req.id === undefined;
    const reply = (result: unknown): Json | null => (isNotification ? null : { jsonrpc: '2.0', id: req.id as Json, result: result as Json });
    const error = (code: number, message: string): Json | null => (isNotification ? null : { jsonrpc: '2.0', id: req.id as Json, error: { code, message } });
    switch (req.method) {
      case 'initialize': {
        const asked = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '';
        log('initialize');
        return reply({
          protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: 'Deal Flow 本地库:先调用 deal_flow_status 确认 Obsidian 里已开启。查询只返回有限字段;写入只能提出,需要用户在 Obsidian 里确认。查询结果会交给你的模型,请只在需要时调用。',
        });
      }
      case 'notifications/initialized': case 'notifications/cancelled': return null;
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      case 'tools/call': {
        const name = req.params?.name;
        const args = req.params?.arguments ?? {};
        if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) return error(-32602, 'Invalid params');
        try { return reply(await callTool(name, args as Record<string, unknown>)); }
        catch (e) { log(`tools/call ${name} -> exception`); return reply(fail(e instanceof Error ? e.message : '调用失败')); }
      }
      default:
        return error(-32601, 'Method not found');
    }
  }
  return { handle };
}
