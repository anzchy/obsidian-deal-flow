import { expect, it, vi } from 'vitest';

// 唯一的网络模块:只验证它把已确认的请求原样交给 requestUrl(替身),不真的联网。
const calls: unknown[] = [];
vi.mock('obsidian', async importOriginal => ({
  ...(await importOriginal<object>()),
  requestUrl: async (req: unknown) => { calls.push(req); return { status: 200, text: '{"ok":true}' }; },
}));

it('postJson sends one POST with throw:false and returns status and text', async () => {
  const { postJson, PROVIDER_BASES } = await import('../../src/ai/transport');
  const r = await postJson({ url: 'https://llm.test/v1/chat/completions', headers: { Authorization: 'Bearer sk-fake' }, body: '{"a":1}' });
  expect(r).toEqual({ status: 200, text: '{"ok":true}' });
  expect(calls).toEqual([{ url: 'https://llm.test/v1/chat/completions', method: 'POST', contentType: 'application/json', headers: { Authorization: 'Bearer sk-fake' }, body: '{"a":1}', throw: false }]);
  expect(Object.keys(PROVIDER_BASES)).toEqual(['openai', 'gemini']);
});
