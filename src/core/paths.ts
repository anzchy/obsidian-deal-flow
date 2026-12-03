export const FOLDERS = { deals: '项目', engagements: '跟进', reports: '周报', events: '事件', views: '视图', settings: '设置' } as const;

const ILLEGAL = /[\\/:*?"<>|#^[\]]/g;

/** 把项目名变成可用的文件名;空结果返回空串。 */
export function sanitizeFileName(name: string): string {
  return name.replace(ILLEGAL, '').replace(/\s+/g, ' ').trim();
}

/** 在目录下为 base 名找一个未被占用的 .md 路径,冲突时追加 (2)、(3)…。 */
export function uniqueNotePath(dir: string, base: string, taken: (path: string) => boolean): string {
  let path = `${dir}/${base}.md`;
  for (let n = 2; taken(path); n++) path = `${dir}/${base} (${n}).md`;
  return path;
}
