import { FolderError } from '../core/folders';

/** 核实目录的端口;测试里整体替换,不触碰真实磁盘。 */
export interface FolderPort {
  /** 核实路径存在且是目录(只读,不修改任何东西)。 */
  assertDirectory(path: string): void;
}

type StatLike = (path: string) => { isDirectory(): boolean };

/** 按真实的错误原因报告:不存在、没有权限、或其他系统错误,不一律说"不存在"。 */
export function makeFolderPort(stat: StatLike): FolderPort {
  return {
    assertDirectory(path) {
      let isDir: boolean;
      try { isDir = stat(path).isDirectory(); }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (code === 'ENOENT' || code === 'ENOTDIR') throw new FolderError(`路径不存在:${path}`);
        if (code === 'EACCES' || code === 'EPERM') throw new FolderError(`没有权限访问这个路径:${path}。请在 系统设置 → 隐私与安全性 里给 Obsidian 授权,或换一个路径。`);
        throw new FolderError(`无法读取这个路径(${code || '未知错误'}):${path}`);
      }
      if (!isDir) throw new FolderError(`这不是一个文件夹:${path}`);
    },
  };
}

/**
 * 用到时才加载 `node:fs`,不在模块顶层 import。顶层 import 会在插件被加载的那一刻就 require node 模块,
 * 早于 onload 里「仅支持桌面版」的检查:在不提供 Node 的环境里插件会直接加载失败、抛难懂的错误,走不到友好提示
 * (真机验收 Z3:模拟移动端时控制台出现 `Attempting to load NodeJS package: "node:fs"`)。
 */
export const systemFolderPort: FolderPort = makeFolderPort(p => {
  const { statSync } = require('node:fs') as typeof import('node:fs');
  return statSync(p);
});
