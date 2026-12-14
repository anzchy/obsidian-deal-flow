/**
 * AI 设置(#98):存在插件数据的 `ai` 键里,只有开关、服务、模型、地址、脱敏、偏好与超时——**不含密钥**。
 * 密钥只在 Obsidian 安全存储里(`secrets.ts`),按「服务 + 目标地址」分开存放:改了地址就找不到旧 key,必须重新填写(重新授权)。
 * 本模块不引用 obsidian,也不出现网址字面量(默认地址由唯一的网络模块 `transport.ts` 提供)。
 */
export type ProviderId = 'openai' | 'gemini' | 'compatible';
export const PROVIDERS: ReadonlyArray<{ id: ProviderId; label: string }> = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'gemini', label: 'Gemini(官方 OpenAI 兼容接口)' },
  { id: 'compatible', label: 'OpenAI 兼容服务(自填地址)' },
];
/** 默认模型只是起点,以服务商当前文档为准,可在设置里改。兼容服务没有默认,必须填写。 */
export const DEFAULT_MODELS: Record<ProviderId, string> = { openai: 'gpt-4.1-mini', gemini: 'gemini-2.5-flash', compatible: '' };

export interface AiSettings {
  /** 总开关,默认关闭:关闭时不发送任何内容 */ enabled: boolean;
  provider: ProviderId;
  /** 空串表示用该服务的默认模型 */ model: string;
  /** 空串表示用该服务的默认地址;兼容服务必须填写 */ baseUrl: string;
  /** 默认开:已知公司名与别名替换成代号再发送 */ redact: boolean;
  /** 可选的整理偏好(会随请求发送,预览里可见) */ preferences: string;
  timeoutSec: number;
}
export const DEFAULT_AI: AiSettings = { enabled: false, provider: 'openai', model: '', baseUrl: '', redact: true, preferences: '', timeoutSec: 60 };

/** 读插件数据里的 `ai`:缺的、类型不对的一律回到默认值(开关回到关闭,脱敏回到开)。 */
export function normalizeAiSettings(raw: unknown): AiSettings {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const provider = PROVIDERS.some(p => p.id === v.provider) ? v.provider as ProviderId : DEFAULT_AI.provider;
  const text = (x: unknown, max: number) => typeof x === 'string' ? x.trim().slice(0, max) : '';
  const timeout = typeof v.timeoutSec === 'number' && Number.isFinite(v.timeoutSec) ? Math.min(300, Math.max(10, Math.round(v.timeoutSec))) : DEFAULT_AI.timeoutSec;
  return {
    enabled: v.enabled === true, provider, model: text(v.model, 200), baseUrl: text(v.baseUrl, 500),
    redact: v.redact !== false, preferences: typeof v.preferences === 'string' ? v.preferences.slice(0, 2000) : '', timeoutSec: timeout,
  };
}

export function effectiveModel(s: AiSettings): string { return s.model || DEFAULT_MODELS[s.provider]; }

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * 实际请求地址:服务的基础地址 + `/chat/completions`。只接受 https;http 仅限本机(localhost、127.0.0.1、::1)上的兼容服务。
 * 不接受带账号密码、查询串或片段的地址(避免把凭据或别的参数藏进地址)。
 */
export function endpointFor(s: AiSettings, bases: Readonly<Record<'openai' | 'gemini', string>>): { url: string } | { error: string } {
  const base = s.baseUrl || (s.provider === 'compatible' ? '' : bases[s.provider]);
  if (!base) return { error: '兼容服务需要填写服务地址。' };
  let u: URL;
  try { u = new URL(base); } catch { return { error: `服务地址不是有效的网址:${base}` }; }
  const secure = u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname));
  if (!secure) return { error: '服务地址必须以 https 开头(http 只允许本机地址)。' };
  if (u.username || u.password) return { error: '服务地址里不能带账号或密码;key 请填在「API key」里。' };
  if (u.search || u.hash) return { error: '服务地址里不能带查询参数或 # 片段。' };
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, '')}/chat/completions` };
}

const fnv = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
};
/** 安全存储里的 key 名:服务 + 完整请求地址的散列。地址一变,名字就变,旧 key 不会被发往新地址。 */
export function secretIdFor(provider: ProviderId, url: string): string { return `deal-flow-ai-${provider}-${fnv(url)}`; }
