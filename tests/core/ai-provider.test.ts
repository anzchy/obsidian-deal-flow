import { describe, expect, it, vi } from 'vitest';
import { AiError, prepareRequest, sameRequest, sendPrepared, type PreparedRequest, type Transport } from '../../src/ai/client';
import { codeOwner, redact, restore } from '../../src/ai/redact';
import { KeyVault } from '../../src/ai/secrets';
import { DEFAULT_AI, endpointFor, normalizeAiSettings, secretIdFor, type AiSettings } from '../../src/ai/settings';
import type { Deal } from '../../src/core/deals';

// 全部为虚构数据;没有真实 key、没有真实请求。
const BASES = { openai: 'https://openai.test/v1', gemini: 'https://gemini.test/v1beta/openai' };
const deals: Deal[] = [
  { id: 'd1', name: '示例星河科技', aliases: ['星河', 'XH'], path: '项目/示例星河科技.md' },
  { id: 'd2', name: '示例青禾', aliases: [], path: '项目/示例青禾.md' },
  { id: 'd3', name: '另一星河', aliases: ['星河'], path: '项目/另一星河.md' },
  { id: 'd4', name: '从未提到的项目丙', aliases: ['丙'], path: '项目/丙.md' },
];
const on = (patch: Partial<AiSettings> = {}): AiSettings => ({ ...DEFAULT_AI, enabled: true, ...patch });
const prep = (s: AiSettings, text: string) => prepareRequest(s, text, '2026-12-09', deals, BASES) as PreparedRequest;
const ok = (content: unknown) => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content } }] }) });

describe('settings (#98 AC-1)', () => {
  it('defaults to off with redaction on, and repairs bad data', () => {
    expect(normalizeAiSettings(undefined)).toEqual(DEFAULT_AI);
    expect(DEFAULT_AI.enabled).toBe(false);
    const n = normalizeAiSettings({ enabled: 'yes', provider: 'deepseek', redact: 0, timeoutSec: 1e9, apiKey: 'sk-should-be-dropped' });
    expect(n).toEqual({ ...DEFAULT_AI, redact: true, timeoutSec: 300 });
    expect(JSON.stringify(n)).not.toContain('sk-should');
  });
  it('builds the chat/completions endpoint, accepts only https (http only for localhost) and no credentials in the URL', () => {
    expect(endpointFor(on(), BASES)).toEqual({ url: 'https://openai.test/v1/chat/completions' });
    expect(endpointFor(on({ provider: 'gemini' }), BASES)).toEqual({ url: 'https://gemini.test/v1beta/openai/chat/completions' });
    expect(endpointFor(on({ provider: 'compatible' }), BASES)).toHaveProperty('error');
    expect(endpointFor(on({ provider: 'compatible', baseUrl: 'https://llm.test/v1/' }), BASES)).toEqual({ url: 'https://llm.test/v1/chat/completions' });
    expect(endpointFor(on({ provider: 'compatible', baseUrl: 'http://localhost:11434/v1' }), BASES)).toEqual({ url: 'http://localhost:11434/v1/chat/completions' });
    for (const bad of ['http://llm.test/v1', 'https://u:p@llm.test/v1', 'https://llm.test/v1?key=1', 'ftp://llm.test', 'not a url']) {
      expect(endpointFor(on({ provider: 'compatible', baseUrl: bad }), BASES), bad).toHaveProperty('error');
    }
  });
  it('secret ids are bound to provider and the full address (changing the address needs the key again)', () => {
    const a = secretIdFor('compatible', 'https://a.test/v1/chat/completions');
    expect(a).toMatch(/^deal-flow-ai-compatible-[0-9a-f]{8}$/);
    expect(secretIdFor('compatible', 'https://b.test/v1/chat/completions')).not.toBe(a);
    expect(secretIdFor('openai', 'https://a.test/v1/chat/completions')).not.toBe(a);
  });
});

describe('KeyVault: secure storage only, no plaintext fallback', () => {
  const mem = () => { const m = new Map<string, string>(); return { m, setSecret: (k: string, v: string) => { m.set(k, v); }, getSecret: (k: string) => m.get(k) ?? null, deleteSecret: (k: string) => { m.delete(k); } }; };
  it('stores, reads and clears', () => {
    const s = mem(); const v = new KeyVault(s);
    v.set('deal-flow-ai-openai-00000000', '  sk-fake-123  ');
    expect(v.get('deal-flow-ai-openai-00000000')).toBe('sk-fake-123');
    v.clear('deal-flow-ai-openai-00000000');
    expect(v.has('deal-flow-ai-openai-00000000')).toBe(false);
  });
  it('refuses to store when storage is missing or encryption is unavailable', () => {
    expect(new KeyVault(undefined).available()).toBe(false);
    expect(() => new KeyVault(undefined).set('x', 'sk-fake')).toThrow('不会改存成明文');
    const s = { ...mem(), isEncryptionAvailable: () => false };
    expect(() => new KeyVault(s).set('x', 'sk-fake')).toThrow('安全存储不可用');
    expect(s.m.size).toBe(0);
  });
  it('clears without deleteSecret by blanking', () => {
    const m = new Map<string, string>(); const v = new KeyVault({ setSecret: (k, s) => { m.set(k, s); }, getSecret: k => m.get(k) ?? null });
    v.set('x', 'sk-fake'); v.clear('x'); expect(v.get('x')).toBeNull();
  });
});

describe('redaction (aliases and overlaps)', () => {
  it('replaces names and aliases, longest first, one code per company, ambiguous names get their own code', () => {
    const r = redact('示例星河科技(XH)和示例青禾开会;星河也来了。ｘｈ 再说', deals);
    expect(r.text).toBe('项目A(项目A)和项目B开会;项目C也来了。项目A 再说');
    expect(r.codes).toEqual([
      { code: '项目A', dealIds: ['d1'], name: '示例星河科技' },
      { code: '项目B', dealIds: ['d2'], name: '示例青禾' },
      { code: '项目C', dealIds: ['d1', 'd3'], name: '星河' },
    ]);
    expect(r.text).not.toContain('丙');
  });
  it('switches prefix when the text already uses it, and restores codes back', () => {
    const r = redact('项目A 是内部称呼,示例青禾是公司', deals);
    expect(r.text).toBe('项目A 是内部称呼,代号A是公司');
    expect(restore('代号A 推进了', r)).toBe('示例青禾 推进了');
    expect(codeOwner('代号A', r)?.dealIds).toEqual(['d2']);
  });
  it('a longer name starting at the same place wins regardless of registration order', () => {
    const r = redact('星河科技和星河', [{ id: 's', name: '星河', aliases: [], path: 's.md' }, { id: 'l', name: '星河科技', aliases: [], path: 'l.md' }]);
    expect(r.text).toBe('项目A和项目B');
    expect(r.codes.map(c => c.dealIds)).toEqual([['l'], ['s']]);
  });
  it('restores longer codes first and keeps a following latin letter apart', () => {
    const r = redact('XHAI 平台', deals);
    expect(r.text).toBe('项目A AI 平台');
    expect(restore('项目A AI', r)).toBe('示例星河科技 AI');
  });
});

describe('prepareRequest: minimum outgoing content (#98 AC-2)', () => {
  it('sends only the fixed instructions and the (redacted) input; no project list, aliases or author', () => {
    const p = prep(on({ preferences: '电话记为进展' }), '周二和示例青禾通话');
    const body = JSON.parse(p.body);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
    expect(body.messages[1].content).toBe('周二和项目A通话');
    expect(p.body).not.toContain('示例青禾');
    for (const leak of ['示例星河科技', '星河', '从未提到的项目丙', '项目/', 'd1', 'd4']) expect(p.body).not.toContain(leak);
    expect(p.system).toContain('2026-12-09');
    expect(p.system).toContain('电话记为进展');
    expect(body.model).toBe('gpt-4.1-mini');
    expect(p.body).not.toMatch(/sk-|Bearer/);
  });
  it('sends the raw text when redaction is off, and refuses when disabled, empty or too long', () => {
    expect(JSON.parse(prep(on({ redact: false }), '和示例青禾').body).messages[1].content).toBe('和示例青禾');
    expect(prepareRequest(DEFAULT_AI, 'x', '2026-12-09', deals, BASES)).toHaveProperty('error');
    expect(prepareRequest(on(), '  ', '2026-12-09', deals, BASES)).toHaveProperty('error');
    expect(prepareRequest(on(), 'x'.repeat(8001), '2026-12-09', deals, BASES)).toHaveProperty('error');
    expect(prepareRequest(on({ provider: 'compatible', baseUrl: 'https://llm.test/v1' }), 'x', '2026-12-09', deals, BASES)).toHaveProperty('error'); // 兼容服务必须填模型
  });
  it('consent is bound to target and body', () => {
    const a = prep(on(), '和示例青禾'), b = prep(on(), '和示例青禾');
    expect(sameRequest(a, b)).toBe(true);
    expect(sameRequest(a, prep(on(), '和示例青禾!'))).toBe(false);
    expect(sameRequest(a, prep(on({ model: 'other' }), '和示例青禾'))).toBe(false);
    expect(sameRequest(a, prep(on({ baseUrl: 'https://other.test/v1' }), '和示例青禾'))).toBe(false);
  });
});

describe('sendPrepared: failures with doubles only (#98 AC-3)', () => {
  const p = prep(on(), '和示例青禾');
  const opts = { timeoutMs: 1000, isCurrent: () => true };
  const KEY = 'sk-fake-not-real';
  it('puts the key only in the Authorization header and returns content', async () => {
    const calls: Parameters<Transport>[0][] = [];
    const out = await sendPrepared(p, KEY, async r => { calls.push(r); return ok('{"items":[]}'); }, opts);
    expect(out).toBe('{"items":[]}');
    expect(calls).toEqual([{ url: p.url, headers: { Authorization: `Bearer ${KEY}` }, body: p.body }]);
    expect(calls[0]!.body).not.toContain(KEY);
  });
  it('no key → no request', async () => {
    const t = vi.fn<Transport>();
    await expect(sendPrepared(p, null, t, opts)).rejects.toMatchObject({ code: 'no-key' });
    expect(t).not.toHaveBeenCalled();
  });
  it.each([
    [401, 'auth'], [403, 'auth'], [402, 'quota'], [429, 'quota'], [404, 'not-found'], [500, 'service'], [418, 'http'],
  ])('status %i → %s, and the key never appears in the message', async (status, code) => {
    const t: Transport = async () => ({ status, text: JSON.stringify({ error: { message: `bad key ${KEY}` } }) });
    const e = await sendPrepared(p, KEY, t, opts).then(() => { throw new Error("should fail"); }, (x: unknown) => x as AiError);
    expect(e).toBeInstanceOf(AiError);
    expect(e.code).toBe(code);
    expect(e.message).not.toContain(KEY);
  });
  it('format errors', async () => {
    await expect(sendPrepared(p, KEY, async () => ({ status: 200, text: '<html>' }), opts)).rejects.toMatchObject({ code: 'format' });
    await expect(sendPrepared(p, KEY, async () => ok({ x: 1 }), opts)).rejects.toMatchObject({ code: 'format' });
  });
  it('retries an empty reply once, then gives up', async () => {
    const t = vi.fn<Transport>().mockResolvedValueOnce(ok('  ')).mockResolvedValueOnce(ok('{"items":[]}'));
    await expect(sendPrepared(p, KEY, t, opts)).resolves.toBe('{"items":[]}');
    expect(t).toHaveBeenCalledTimes(2);
    const t2 = vi.fn<Transport>().mockResolvedValue(ok(null));
    await expect(sendPrepared(p, KEY, t2, opts)).rejects.toMatchObject({ code: 'empty' });
    expect(t2).toHaveBeenCalledTimes(2);
  });
  it('network failure and timeout', async () => {
    await expect(sendPrepared(p, KEY, async () => { throw new Error(`ECONNREFUSED ${KEY}`); }, opts)).rejects.toMatchObject({ code: 'network' });
    const e = await sendPrepared(p, KEY, () => new Promise(() => {}), { timeoutMs: 20, isCurrent: () => true }).then(() => { throw new Error("should fail"); }, (x: unknown) => x as AiError);
    expect(e.code).toBe('timeout');
    expect(e.message).not.toContain(KEY);
  });
  it('a response arriving after cancel is discarded (and not retried)', async () => {
    let current = true;
    const t = vi.fn<Transport>(async () => { current = false; return ok(''); });
    await expect(sendPrepared(p, KEY, t, { timeoutMs: 1000, isCurrent: () => current })).rejects.toMatchObject({ code: 'cancelled' });
    expect(t).toHaveBeenCalledTimes(1);
  });
});
