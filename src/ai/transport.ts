/**
 * AI 整理唯一的网络出口(ADR-0004、ADR-0006)。插件其余源码一律不得出现网络 API,
 * `tests/meta.test.ts` 只对这一个文件放行 `requestUrl` 与网址字面量,并有负控锁定它是唯一例外。
 *
 * 这里只做「把已经由用户逐字确认过的请求发出去」:不拼正文、不读 vault、不读密钥、不写日志。
 * 调用方(`client.ts`)负责同意核对、超时、撤销与迟到响应;密钥只在 headers 里经过这里,不落盘、不打印。
 */
import { requestUrl } from 'obsidian';
import type { WireRequest, WireResponse } from './client';

/** 两家官方服务的默认地址。Gemini 走官方的 OpenAI 兼容接口,三种服务共用同一个 chat/completions 请求格式。 */
export const PROVIDER_BASES = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
} as const;

/** 设置里「兼容服务地址」的示例占位(保留域名,不可解析)。 */
export const COMPATIBLE_EXAMPLE = 'https://llm.example.invalid/v1';

/** 发一次 POST。HTTP 错误不抛(由调用方按状态码给出原因);连不上时抛出,调用方记为「无网络」。 */
export async function postJson(req: WireRequest): Promise<WireResponse> {
  const r = await requestUrl({ url: req.url, method: 'POST', contentType: 'application/json', headers: req.headers, body: req.body, throw: false });
  return { status: r.status, text: r.text };
}
