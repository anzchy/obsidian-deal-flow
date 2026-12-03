export const FOLDERS = { deals: '项目', engagements: '跟进', reports: '周报', events: '事件', views: '视图', settings: '设置' } as const;

const ILLEGAL = /[\\/:*?"<>|#^[\]]/g;

const MAX_BYTES = 200;

/** 把项目名变成可用的文件名:去掉非法字符、控制字符和开头的点(点开头的文件会被 Obsidian 当成隐藏文件),并限制长度;空结果返回空串。 */
export function sanitizeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(ILLEGAL, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  const enc = new TextEncoder();
  while (enc.encode(s).length > MAX_BYTES) s = Array.from(s).slice(0, -1).join('');
  return s.trim();
}

/** 在目录下为 base 名找一个未被占用的 .md 路径,冲突时追加 (2)、(3)…。 */
export function uniqueNotePath(dir: string, base: string, taken: (path: string) => boolean): string {
  let path = `${dir}/${base}.md`;
  for (let n = 2; taken(path); n++) path = `${dir}/${base} (${n}).md`;
  return path;
}

/** 大小写不敏感的路径集合(macOS 默认文件系统大小写不敏感):把 `abc.md` 和 `ABC.md` 视为同一个文件。 */
export function pathSet(paths: Iterable<string>): (path: string) => boolean {
  const low = new Set<string>();
  for (const p of paths) low.add(p.toLowerCase());
  return p => low.has(p.toLowerCase());
}
