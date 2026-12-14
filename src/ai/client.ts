/**
 * AI 整理的请求(#98):组装 → 给用户逐字预览 → 用户点「同意并发送」→ 经唯一的网络模块发出。
 * - 外发内容只有:固定的整理说明(含参考日期与可选的整理偏好)+ 用户在输入框里写的原文(默认脱敏)。
 *   不附带 vault 里的任何其他内容:没有项目清单、别名表、其他笔记、作者名。
 * - 同意绑定「地址 + 模型 + 完整请求正文」:发送前重新组装并逐字比对,有任何不同就不发,重新请用户确认。
 * - 超时、撤销、换作者/换周或改了原文之后才回来的响应一律丢弃(迟到响应)。
 * 本模块不引用 obsidian,网络由调用方注入(生产用 `transport.ts` 的 postJson,测试用替身)。
 */
import type { Deal } from '../core/deals';
import { OUTCOMES, STAGES } from '../core/stages';
import { addDays, mondayOf } from '../core/weeks';
import { redact, type Redaction } from './redact';
import { PROVIDERS, effectiveModel, endpointFor, secretIdFor, type AiSettings, type ProviderId } from './settings';

export interface WireRequest { url: string; headers: Record<string, string>; body: string }
export interface WireResponse { status: number; text: string }
export type Transport = (req: WireRequest) => Promise<WireResponse>;

export interface PreparedRequest {
  provider: ProviderId; providerLabel: string; url: string; model: string; secretId: string;
  /** 固定说明(system)与原文(user),预览里逐字展示 */ system: string; user: string;
  /** 实际发送的完整请求正文(不含 key) */ body: string;
  /** null:没有脱敏(设置里关了) */ redaction: Redaction | null;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export function systemPrompt(refDay: string, preferences: string): string {
  const monday = mondayOf(refDay);
  const weekday = WEEKDAYS[(new Date(`${refDay}T12:00:00Z`).getUTCDay() + 6) % 7];
  return [
    '你是投资团队的周报整理助手。把用户的一段口述拆成多条待核对的记录。',
    '只依据用户原文,不补充原文没有的事实、人名、数字或日期;拿不准的写进 note。',
    `参考日期是 ${refDay}(星期${weekday}),目标周是 ${monday} 至 ${addDays(monday, 6)}。把「昨天」「周一」「下周一」等相对日期按参考日期换算成 YYYY-MM-DD。`,
    'kind 只能是:进展、决策、待办、公司事务(公司事务指不属于任何被投或在看公司的内部事务)。',
    'company 照抄原文里对公司的称呼(包括「项目A」这类代号),不要改写、不要猜测;公司事务写 null。',
    'day 是事情发生或记录的日期;plannedDay 只用于待办,是计划完成的日期,没有就写 null。',
    `stage 只在原文明确说到阶段变化时给出:{"to": 阶段} 或 {"outcome": 结局, "reason": 原因}。阶段只能是 ${STAGES.join('、')};结局只能是 ${OUTCOMES.join('、')}。否则写 null。`,
    'quote 是这条记录对应的原文片段,逐字摘录,不要改写。',
    '只输出一个 JSON 对象,不要输出其他文字。格式示例(虚构):',
    '{"items":[{"kind":"进展","company":"项目A","text":"与创始人通话,对方将补充材料","day":"2026-01-05","plannedDay":null,"stage":null,"quote":"周一和项目A创始人通了电话","note":null}]}',
    ...(preferences.trim() ? [`用户的整理偏好(只影响拆分与措辞,不得据此编造内容):${preferences.trim()}`] : []),
  ].join('\n');
}

export function prepareRequest(s: AiSettings, text: string, refDay: string, deals: readonly Deal[], bases: Readonly<Record<'openai' | 'gemini', string>>): PreparedRequest | { error: string } {
  if (!s.enabled) return { error: 'AI 整理已关闭(设置里可开启)。关闭时不会发送任何内容。' };
  if (!text.trim()) return { error: '原文是空的。' };
  if (text.length > 8000) return { error: `原文有 ${text.length} 字,超过一次 8000 字的上限,请分几次整理。` };
  const ep = endpointFor(s, bases);
  if ('error' in ep) return ep;
  const model = effectiveModel(s);
  if (!model) return { error: '请填写模型名称。' };
  const redaction = s.redact ? redact(text, deals) : null;
  const user = redaction ? redaction.text : text;
  const system = systemPrompt(refDay, s.preferences);
  const body = JSON.stringify({
    model, temperature: 0.2, response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  return {
    provider: s.provider, providerLabel: PROVIDERS.find(p => p.id === s.provider)!.label, url: ep.url, model,
    secretId: secretIdFor(s.provider, ep.url), system, user, body, redaction,
  };
}

/** 两次组装是否完全相同(用户看到并同意的,就是将要发出的)。 */
export function sameRequest(a: PreparedRequest, b: PreparedRequest): boolean {
  return a.url === b.url && a.model === b.model && a.body === b.body && a.secretId === b.secretId;
}

export type AiErrorCode = 'no-key' | 'timeout' | 'network' | 'auth' | 'quota' | 'not-found' | 'service' | 'http' | 'format' | 'empty' | 'cancelled';
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, message: string) { super(message); this.name = 'AiError'; }
}

const FALLBACK = '可以改用「按行整理到周报(离线)」手动整理。';
const clean = (s: string, key: string) => (key ? s.split(key).join('***') : s).replace(/\s+/g, ' ').slice(0, 200);

function serviceMessage(text: string, key: string): string {
  try {
    const v = JSON.parse(text) as { error?: { message?: unknown } | unknown };
    const m = (v.error && typeof v.error === 'object' ? (v.error as { message?: unknown }).message : undefined);
    return typeof m === 'string' && m.trim() ? `(服务返回:${clean(m, key)})` : '';
  } catch { return ''; }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new AiError('timeout', `等了 ${Math.round(ms / 1000)} 秒还没有返回,已放弃这次结果。${FALLBACK}`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

/** 取出模型返回的文字;HTTP 与格式问题说清原因。 */
function contentOf(res: WireResponse, key: string): string {
  if (res.status === 401 || res.status === 403) throw new AiError('auth', `服务拒绝了这个 key(${res.status}),请在设置里检查或重新填写。${serviceMessage(res.text, key)}`);
  if (res.status === 402 || res.status === 429) throw new AiError('quota', `额度不足或请求太频繁(${res.status}),请稍后再试或检查账户额度。${serviceMessage(res.text, key)}${FALLBACK}`);
  if (res.status === 404) throw new AiError('not-found', `地址或模型不存在(404),请检查设置里的服务地址与模型。${serviceMessage(res.text, key)}`);
  if (res.status >= 500) throw new AiError('service', `服务暂时出错(${res.status})。${FALLBACK}`);
  if (res.status < 200 || res.status >= 300) throw new AiError('http', `请求失败(${res.status})。${serviceMessage(res.text, key)}${FALLBACK}`);
  let v: unknown;
  try { v = JSON.parse(res.text); } catch { throw new AiError('format', `服务返回的不是 JSON,无法使用。${FALLBACK}`); }
  const content = (v as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  if (content === null || content === undefined || content === '') return '';
  if (typeof content !== 'string') throw new AiError('format', `服务返回的格式不对(没有文字内容)。${FALLBACK}`);
  return content;
}

export interface SendOptions { timeoutMs: number; /** 每次等待之后检查:撤销、换格、改原文后返回 false,结果丢弃 */ isCurrent(): boolean }

/** 发送已同意的请求。返回模型文字;空白内容自动重试一次(ADR-0004)。key 只进 Authorization 头。 */
export async function sendPrepared(p: PreparedRequest, key: string | null, transport: Transport, opts: SendOptions): Promise<string> {
  if (!key) throw new AiError('no-key', `还没有为「${p.providerLabel}」的这个地址保存 key(改过地址也需要重新填写)。${FALLBACK}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: WireResponse;
    try {
      res = await withTimeout(transport({ url: p.url, headers: { Authorization: `Bearer ${key}` }, body: p.body }), opts.timeoutMs);
    } catch (e) {
      if (!opts.isCurrent()) throw new AiError('cancelled', '已撤销,迟到的结果不会使用。');
      if (e instanceof AiError) throw e;
      throw new AiError('network', `连不上服务(可能离线或地址不可达)。${FALLBACK}`);
    }
    if (!opts.isCurrent()) throw new AiError('cancelled', '已撤销,迟到的结果不会使用。');
    const content = contentOf(res, key);
    if (content.trim()) return content;
  }
  throw new AiError('empty', `服务两次都返回了空内容。${FALLBACK}`);
}
