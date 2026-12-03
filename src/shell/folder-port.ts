import { statSync } from 'node:fs';
import { FolderError } from '../core/folders';

/** 核实目录的端口;测试里整体替换,不触碰真实磁盘。 */
export interface FolderPort {
  /** 核实路径存在且是目录(只读,不修改任何东西)。 */
  assertDirectory(path: string): void;
}

export const systemFolderPort: FolderPort = {
  assertDirectory(path) {
    let isDir = false;
    try { isDir = statSync(path).isDirectory(); } catch { throw new FolderError(`路径不存在:${path}`); }
    if (!isDir) throw new FolderError(`这不是一个文件夹:${path}`);
  },
};
