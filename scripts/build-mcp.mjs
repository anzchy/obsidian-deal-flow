// 构建 Deal Flow 本地 MCP 服务端(stdio):把 mcp/main.ts 打包成一个不依赖 node_modules 的 CommonJS 文件。
// 用法:npm run build:mcp  → mcp/dist/deal-flow-mcp.cjs
import { fileURLToPath } from 'node:url';

export function mcpBuildOptions(outfile = 'mcp/dist/deal-flow-mcp.cjs') {
  return {
    entryPoints: ['mcp/main.ts'], bundle: true, outfile, format: 'cjs', platform: 'node', target: 'node18',
    banner: { js: '#!/usr/bin/env node' }, logLevel: 'info',
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const esbuild = await import('esbuild');
  await esbuild.build(mcpBuildOptions());
}
