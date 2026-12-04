import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { builtinModules } from 'node:module';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => {
  const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p];
});

describe('manifest (DIST-01 / UI-05)', () => {
  it('is desktop-only with the verified minimum version', () => {
    expect(manifest.id).toBe('deal-flow');
    expect(manifest.isDesktopOnly).toBe(true);
    expect(manifest.minAppVersion).toBe('1.15.1');
  });
  it('lists the same minimum in versions.json', () => {
    const versions = JSON.parse(readFileSync('versions.json', 'utf8'));
    expect(versions[manifest.version]).toBe(manifest.minAppVersion);
  });
});

describe('desktop-only guard works (UI-05)', () => {
  // 顶层加载 node 模块会在插件被加载的那一刻就执行,早于 onload 里「仅支持桌面版」的检查(真机验收 Z3 发现:
  // 模拟移动端时控制台出现 `Attempting to load NodeJS package: "node:fs"`)。需要 node 模块的地方必须在用到时才 require。
  // 两道检查:最可靠的是看**打包产物**的顶层;源码检查是它的快速旁证,会更早指出是哪个文件。
  const ALLOWED_TOP_LEVEL = ['obsidian', 'electron'];

  it('the built plugin loads nothing but obsidian and electron at module level (checked on the real bundle)', async () => {
    const { build } = await import('esbuild');
    const out = await build({
      entryPoints: ['src/main.ts'], bundle: true, write: false, outfile: 'main.js', format: 'cjs', platform: 'node',
      target: 'es2022', external: ['obsidian', 'electron'], logLevel: 'silent',
    });
    const text = out.outputFiles[0]!.text;
    const top = topLevelRequires(text);
    expect(top.length).toBeGreaterThan(0);                       // 至少有 obsidian:防止解析器什么都没匹配到
    expect(top.filter(m => !ALLOWED_TOP_LEVEL.includes(m))).toEqual([]);
    expect(text).toMatch(/require\(\s*["']node:fs["']\s*\)/);    // node:fs 仍然存在,只是在函数里按需加载
  });

  it('no plugin source file imports or re-exports a node builtin statically', () => {
    for (const f of walk('src').filter(f => f.endsWith('.ts'))) {
      expect(staticNodeImports(readFileSync(f, 'utf8')), `${f} loads a node builtin at module load`).toEqual([]);
    }
  });

  it('lazily requires node:fs where it is needed', () => {
    expect(readFileSync('src/shell/folder-port.ts', 'utf8')).toMatch(/require\(\s*['"]node:fs['"]\s*\)/);
  });

  describe('the detectors themselves (so they cannot silently match nothing)', () => {
    it('staticNodeImports sees every static form, and ignores type-only imports and non-node modules', () => {
      expect(staticNodeImports(`import x from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`import { a } from "node:path";`)).toEqual(['node:path']);
      expect(staticNodeImports(`import {\n  a,\n  b\n} from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`import {statSync}from 'fs';`)).toEqual(['fs']);
      expect(staticNodeImports(`import 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`export { statSync } from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`export * from "fs/promises";`)).toEqual(['fs/promises']);
      expect(staticNodeImports(`import type { Stats } from 'node:fs';`)).toEqual([]);
      expect(staticNodeImports(`import { Modal } from 'obsidian';\nimport { x } from './local';`)).toEqual([]);
    });
    it('topLevelRequires only counts require calls at module level, not inside functions', () => {
      const bundle = `"use strict";\nvar import_obsidian = require("obsidian");\nvar x = require('node:path');\nfunction f() {\n  const { statSync } = require("node:fs");\n  return statSync;\n}\n`;
      expect(topLevelRequires(bundle)).toEqual(['obsidian', 'node:path']);
    });
  });
});

/** 静态 import / re-export / 副作用 import 的模块名里,属于 node 内置模块的(纯类型导入不产生运行时加载,忽略)。 */
function staticNodeImports(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/^[ \t]*(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]/gm)) {
    const spec = m[1]!;
    if (spec.startsWith('node:') || builtinModules.includes(spec)) out.push(spec);
  }
  return out;
}

/** 打包产物里位于模块顶层(行首没有缩进)的 require("…") 调用的模块名。 */
function topLevelRequires(bundle: string): string[] {
  return [...bundle.matchAll(/^(?![ \t])[^\n]*?\brequire\(\s*(["'])([^"']+)\1\s*\)/gm)].map(m => m[2]!);
}

describe('local only (DATA-02)', () => {
  const sources = walk('src').filter(f => f.endsWith('.ts'));
  const banned = [/\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bajax(Promise)?\b/, /sendBeacon/, /\bEventSource\b/, /navigator\.connection/, /https?:\/\//, /from ['"](node:)?(http|https|net|dgram|tls)['"]/, /requestUrl/];
  it('has no network access in plugin source', () => {
    for (const f of sources) {
      const text = readFileSync(f, 'utf8');
      for (const re of banned) expect(text, `${f} matches ${re}`).not.toMatch(re);
    }
  });
});
