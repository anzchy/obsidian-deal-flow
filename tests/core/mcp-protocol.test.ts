import { describe, expect, it } from 'vitest';
import { allTools, channelName, clip, parseRequest, QUERY_TOOLS, requestExpired, validateArgs } from '../../src/core/mcp/protocol';

const schema = (name: string) => QUERY_TOOLS.find(t => t.name === name)!.inputSchema;

describe('validateArgs', () => {
  it('accepts well-formed arguments and rejects unknown fields, wrong types, bounds and bad dates without echoing values', () => {
    expect(validateArgs(schema('deal_flow_search_deals'), { query: '星云', limit: 5 })).toBeNull();
    expect(validateArgs(schema('deal_flow_search_deals'), { query: '星云', path: '/etc/passwd' })).toContain('不认识的字段「path」');
    expect(validateArgs(schema('deal_flow_search_deals'), {})).toBe('缺少 query');
    expect(validateArgs(schema('deal_flow_search_deals'), { query: '  ' })).toContain('不能为空');
    expect(validateArgs(schema('deal_flow_search_deals'), { query: 'x', limit: 999 })).toContain('不能大于 20');
    expect(validateArgs(schema('deal_flow_search_deals'), { query: 'x', limit: 1.5 })).toContain('整数');
    expect(validateArgs(schema('deal_flow_search_deals'), { query: 7 })).toContain('类型不对');
    const bad = validateArgs(schema('deal_flow_read_report'), { author: '作者甲', week: '秘密内容' });
    expect(bad).toContain('格式不对');
    expect(bad).not.toContain('秘密内容');
    expect(validateArgs(schema('deal_flow_search_deals'), [])).toContain('类型不对');
  });
  it('every tool schema is a closed object (no arbitrary path or export parameter)', () => {
    for (const t of allTools()) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(t.inputSchema.properties ?? {}).some(k => /path|file|dir|script|export/i.test(k))).toBe(false);
    }
  });
});

describe('mailbox format', () => {
  const good = { v: 1, id: 'r-0123456789abcdef', session: 's-0123456789abcdef', tool: 'deal_flow_overdue', args: {}, createdAt: 1000 };
  it('parses only well-formed requests', () => {
    expect(parseRequest(JSON.stringify(good))).toEqual(good);
    expect(parseRequest('not json')).toBeNull();
    expect(parseRequest(JSON.stringify({ ...good, id: '../../x' }))).toBeNull();
    expect(parseRequest(JSON.stringify({ ...good, v: 2 }))).toBeNull();
    expect(parseRequest(JSON.stringify({ ...good, args: [] }))).toBeNull();
  });
  it('treats old and future-dated requests as expired', () => {
    expect(requestExpired(1000, 1000 + 29_000)).toBe(false);
    expect(requestExpired(1000, 1000 + 31_000)).toBe(true);
    expect(requestExpired(100_000, 1000)).toBe(true);
  });
  it('channel name is stable, NFC-normalised and ignores trailing slashes', () => {
    const nfd = '/Users/示例/库/Café';
    expect(channelName(nfd)).toBe(channelName('/Users/示例/库/Café/'));
    expect(channelName('/a')).not.toBe(channelName('/b'));
    expect(channelName('/a')).toMatch(/^v-[0-9a-f]{16}$/);
  });
  it('clips long text to one line', () => {
    expect(clip('a\n  b')).toBe('a b');
    expect(clip('x'.repeat(400))).toHaveLength(301);
  });
});
