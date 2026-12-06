#!/usr/bin/env node
// 把 .claude/agents/*.md(唯一源文件)同步给另外两家:
//  - Codex 只认 TOML:生成 .codex/agents/<name>.toml(不写 model,继承父会话;沙箱由父会话决定)
//  - agy 读 .agent/agents:用软链接指向 ../.claude/agents(不生成文件)
// 用法:node scripts/sync-agents.mjs [--check]   (--check 只比较,不一致时退出码 1)
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, '.claude/agents');
const codexDir = join(root, '.codex/agents');
const check = process.argv.includes('--check');

function parse(text, file) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: 缺少 frontmatter`);
  const fm = {};
  for (const line of m[1].split('\n')) {
    const k = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (k) fm[k[1]] = k[2].trim();
  }
  if (!fm.name || !fm.description) throw new Error(`${file}: 缺少 name 或 description`);
  return { fm, body: m[2].trim() };
}

const q = (s) => JSON.stringify(s); // TOML 基本字符串与 JSON 字符串兼容(含转义)

function toToml({ fm, body }) {
  if (body.includes("'''")) throw new Error(`${fm.name}: 正文含 ''',无法放进 TOML 多行字面量`);
  const notes = [
    '> 本文件由 scripts/sync-agents.mjs 从 .claude/agents 生成,不要手改。',
    fm.disallowedTools
      ? `> 源文件对 Claude 禁用了工具:${fm.disallowedTools}。Codex 的权限由父会话的沙箱决定,请自觉遵守:不要做这些写操作。`
      : '',
  ].filter(Boolean).join('\n');
  return `name = ${q(fm.name)}\ndescription = ${q(fm.description)}\ndeveloper_instructions = '''\n${notes}\n\n${body}\n'''\n`;
}

let bad = 0;
mkdirSync(codexDir, { recursive: true });
for (const f of readdirSync(srcDir).filter((x) => x.endsWith('.md')).sort()) {
  const out = join(codexDir, f.replace(/\.md$/, '.toml'));
  const want = toToml(parse(readFileSync(join(srcDir, f), 'utf8'), f));
  const have = existsSync(out) ? readFileSync(out, 'utf8') : null;
  if (have !== want) {
    if (check) { console.error(`过期:${out}`); bad = 1; } else { writeFileSync(out, want); console.log(`写入 ${out}`); }
  }
}

const link = join(root, '.agent/agents');
const target = '../.claude/agents';
if (!existsSync(link)) {
  if (check) { console.error(`缺少软链接:${link}`); bad = 1; }
  else { mkdirSync(dirname(link), { recursive: true }); symlinkSync(target, link); console.log(`软链接 ${link} -> ${target}`); }
} else if (lstatSync(link).isSymbolicLink() && readlinkSync(link) !== target) {
  console.error(`软链接指向不对:${link} -> ${readlinkSync(link)}`); bad = 1;
}
process.exit(bad);
