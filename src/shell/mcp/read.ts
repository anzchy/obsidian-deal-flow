/**
 * 本地 MCP 的读盘:排进插件共用的写入串行锁(与周报保存、新建项目等同一把),所以不会读到一次多文件保存的中间状态。
 * 写入暂停时也允许读(只读,不改任何东西)。只在锁外调用:不要在 serialized 的回调里再调用它(会互相等待)。
 */
import type { App } from 'obsidian';
import { serialized } from '../lock';
import { readVaultFiles } from '../vault-port';

export function readSettled(app: App, withReports = false): Promise<Map<string, string>> {
  return serialized(() => readVaultFiles(app, withReports), { allowWhenBlocked: true });
}
