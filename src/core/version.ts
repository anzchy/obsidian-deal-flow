/** 比较 x.y.z 版本号;current ≥ min 返回 true。无法解析时按"不满足"处理。 */
export function versionAtLeast(current: string, min: string): boolean {
  const parse = (v: string) => v.trim().split('.').map(n => Number.parseInt(n, 10));
  const a = parse(current), b = parse(min);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

export const MIN_APP_VERSION = '1.15.1';
