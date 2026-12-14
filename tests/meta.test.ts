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
  // 两道检查:最可靠的是**真的执行一遍打包产物**,看它加载期间 require 了什么;源码检查是快速旁证,会更早指出是哪个文件。
  const ALLOWED_AT_LOAD = ['obsidian', 'electron'];
  const BUILD_OPTIONS = {
    entryPoints: ['src/main.ts'], bundle: true, write: false, outfile: 'main.js', format: 'cjs' as const, platform: 'node' as const,
    target: 'es2022', external: ['obsidian', 'electron'], logLevel: 'silent' as const,
  };

  it('uses the same build options as esbuild.config.mjs (so the bundle checked here is the one that ships)', () => {
    const cfg = readFileSync('esbuild.config.mjs', 'utf8');
    expect(cfg).toMatch(/format:\s*'cjs'/);
    expect(cfg).toMatch(/platform:\s*'node'/);
    expect(cfg).toMatch(/target:\s*'es2022'/);
    expect(cfg).toMatch(/external:\s*\['obsidian',\s*'electron'\]/);
    expect(cfg).toMatch(/entryPoints:\s*\['src\/main\.ts'\]/);
    expect(cfg).not.toMatch(/minify/);
  });

  it('the built plugin requires nothing but obsidian and electron while it loads (the bundle is actually evaluated)', async () => {
    const { build } = await import('esbuild');
    const result = await build(BUILD_OPTIONS);
    const text = result.outputFiles?.[0]?.text ?? '';
    expect(text.length, 'esbuild produced no output').toBeGreaterThan(1000);
    const obsidianStub = await import('./mocks/obsidian');
    const requested: string[] = [];
    const fakeRequire = (id: string): unknown => {
      requested.push(id);
      if (id === 'obsidian') return obsidianStub;
      if (id === 'electron') return {};
      throw new Error(`the plugin loads "${id}" while it is being loaded, before onload() can check the platform`);
    };
    const mod = { exports: {} as { default?: unknown } };
    // 执行产物:模块加载期间发生的每一次 require 都会经过 fakeRequire,不管它写在哪一行、缩进多少
    // 遮蔽 process/globalThis.require 之类的旁路(process.getBuiltinModule、process.binding):加载期不许碰它们
    new Function('require', 'module', 'exports', 'process', text)(fakeRequire, mod, mod.exports, undefined);
    await new Promise<void>(r => setImmediate(r));                // 让加载期发起的动态 import() 等微任务也跑完再断言
    expect(requested).toContain('obsidian');                       // 防止什么都没执行到
    expect(requested.filter(m => !ALLOWED_AT_LOAD.includes(m))).toEqual([]);
    expect(typeof mod.exports.default).toBe('function');           // 插件类确实导出了
    expect(text).toMatch(/require\(\s*["']node:fs["']\s*\)/);      // node:fs 仍在,只是在函数里按需加载
  }, 20_000);

  it('no plugin source file imports or re-exports a node builtin statically', () => {
    for (const f of walk('src').filter(f => f.endsWith('.ts'))) {
      expect(staticNodeImports(readFileSync(f, 'utf8')), `${f} loads a node builtin at module load`).toEqual([]);
    }
  });

  it('lazily requires node:fs where it is needed', () => {
    expect(readFileSync('src/shell/folder-port.ts', 'utf8')).toMatch(/require\(\s*['"]node:fs['"]\s*\)/);
  });

  describe('the detector (so it cannot silently match nothing)', () => {
    it('staticNodeImports sees every static form, and ignores type-only imports, non-node modules and ordinary exports', () => {
      expect(staticNodeImports(`import x from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`import { a } from "node:path";`)).toEqual(['node:path']);
      expect(staticNodeImports(`import {\n  a,\n  b\n} from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`import {statSync}from 'fs';`)).toEqual(['fs']);
      expect(staticNodeImports(`import 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`export { statSync } from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`export * from "fs/promises";`)).toEqual(['fs/promises']);
      expect(staticNodeImports(`export * as fs from 'node:fs';`)).toEqual(['node:fs']);
      expect(staticNodeImports(`import type { Stats } from 'node:fs';`)).toEqual([]);
      expect(staticNodeImports(`import { Modal } from 'obsidian';\nimport { x } from './local';`)).toEqual([]);
      expect(staticNodeImports("export const msg = `loaded from 'path'`;")).toEqual([]);
      expect(staticNodeImports(`export function f() { return 1; }`)).toEqual([]);
    });
    it('treats an inline `type` modifier as a static import (it is erased, but writing `import type` is clearer)', () => {
      expect(staticNodeImports(`import { type Stats } from 'node:fs';`)).toEqual(['node:fs']);
    });
  });
});

/**
 * 静态 import / re-export / 副作用 import 的模块名里,属于 node 内置模块的。纯类型导入(`import type`)会被擦除,不产生运行时加载,忽略;
 * 内联的 `import { type X }` 会被当作静态导入(误报可接受,改写成 `import type` 更清楚)。
 * 真正的把关是上面「执行打包产物」那条,这个只用来更早指出是哪个文件。
 */
function staticNodeImports(source: string): string[] {
  const out: string[] = [];
  const re = /^[ \t]*(?:import\s+(?!type\b)(?:[^'";]*?\bfrom\s*)?|export\s+(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*)['"]([^'"]+)['"]/gm;
  for (const m of source.matchAll(re)) {
    const spec = m[1]!;
    if (spec.startsWith('node:') || builtinModules.includes(spec)) out.push(spec);
  }
  return out;
}

describe('local only (DATA-02)', () => {
  const sources = walk('src').filter(f => f.endsWith('.ts'));
  const banned = [/\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bajax(Promise)?\b/, /sendBeacon/, /\bEventSource\b/, /navigator\.connection/, /https?:\/\//, /(?:from\s+|require\(\s*)['"](node:)?(http|https|http2|net|dgram|tls|dns)['"]/, /requestUrl/];
  // ADR-0004 / ADR-0006 的唯一受限例外:AI 整理的传输模块只放行 `requestUrl` 与网址字面量;
  // 它照样不得用 fetch、XMLHttpRequest、WebSocket、node 网络模块等,其余所有源码的禁令不变。
  const AI_TRANSPORT = 'src/ai/transport.ts';
  const EXEMPT_IN_TRANSPORT: readonly RegExp[] = [banned[7]!, banned[9]!];
  const violations = (file: string, text: string): string[] =>
    banned.filter(re => re.test(text) && !(file === AI_TRANSPORT && EXEMPT_IN_TRANSPORT.includes(re))).map(String);
  it('has no network access in plugin source', () => {
    for (const f of sources) {
      const text = readFileSync(f, 'utf8');
      expect(violations(f, text), `${f}`).toEqual([]);
    }
  });
  it('the exemption covers exactly the URL-literal and requestUrl patterns', () => {
    expect(EXEMPT_IN_TRANSPORT.map(String)).toEqual([String(/https?:\/\//), String(/requestUrl/)]);
  });
  it('the AI transport module is the only user of requestUrl, and only src/ai imports it', () => {
    expect(sources.filter(f => /requestUrl/.test(readFileSync(f, 'utf8')))).toEqual([AI_TRANSPORT]);
    const importers = sources.filter(f => /from\s+['"][^'"]*\/transport['"]/.test(readFileSync(f, 'utf8')));
    expect(importers.length).toBeGreaterThan(0);
    for (const f of importers) expect(f.startsWith('src/ai/'), f).toBe(true);
  });
  it('negative control: the exception does not extend to other paths or other network APIs', () => {
    expect(violations('src/ai/transport2.ts', 'requestUrl({})')).not.toEqual([]);
    expect(violations('src/shell/transport.ts', 'requestUrl({})')).not.toEqual([]);
    expect(violations('src/ai/client.ts', "const u = 'https://x.invalid';")).not.toEqual([]);
    expect(violations('src/ai/settings.ts', 'requestUrl')).not.toEqual([]);
    for (const bad of ['fetch(u)', 'new XMLHttpRequest()', 'new WebSocket(u)', "import x from 'node:https'", "require('net')", 'navigator.sendBeacon(u)', 'new EventSource(u)']) {
      expect(violations(AI_TRANSPORT, bad), bad).not.toEqual([]);
    }
    expect(violations(AI_TRANSPORT, "requestUrl({ url: 'https://x.invalid' })")).toEqual([]);
  });
});
