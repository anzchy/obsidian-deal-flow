// 把构建产物复制进指定 vault 的插件目录,用于在真实 Obsidian 里试用。
// 用法: npm run build && npm run install-dev -- /path/to/vault
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const vault = process.argv[2];
if (!vault) { console.error('用法: npm run install-dev -- /path/to/vault'); process.exit(1); }
const root = resolve(vault);
if (!existsSync(join(root, '.obsidian'))) { console.error(`不是 Obsidian vault(找不到 .obsidian): ${root}`); process.exit(1); }
const dest = join(root, '.obsidian', 'plugins', 'deal-flow');
mkdirSync(dest, { recursive: true });
for (const f of ['main.js', 'manifest.json', 'styles.css']) {
  if (!existsSync(f)) { console.error(`缺少 ${f},请先运行 npm run build`); process.exit(1); }
  copyFileSync(f, join(dest, f));
}
console.log(`已安装到 ${dest}\n在 Obsidian 里:设置 → 第三方插件 → 启用 Deal Flow(如在列表里没看到,点刷新)。`);
