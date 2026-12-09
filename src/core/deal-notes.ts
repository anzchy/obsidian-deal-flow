import { brokenBlockData, frontmatterProblems, isSimplePropertyArea, parseFrontmatter, propertyLine, propertyValueKind } from './frontmatter';
import { listDeals, type Deal } from './deals';
import { FOLDERS } from './paths';
import type { VaultFiles } from './bases';

/**
 * 项目笔记被手工编辑之后的检查(DATA-03):读不懂、或会让台账/时间线显示不对的地方,逐条说出「哪篇笔记、第几行(或哪个属性)、怎么改」。
 * 只读、不改任何文件;核心读取(listDeals 等)已经尽量容忍这些写法,这里负责把容忍不了或有副作用的说清楚。
 */
export interface NoteProblem { path: string; /** 整篇笔记里的行号(从 1 起);说不出具体行时为 null */ line: number | null; message: string }

/** 插件从项目笔记里读的属性:格式检查只管它们(审计 r1 H1)。 */
const DEAL_KEYS = ['deal_id', 'name', 'aliases', 'sector', 'tags'] as const;
const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
const show = (v: unknown): string => (Array.isArray(v) ? `[${v.map(x => String(x)).join(', ')}]` : String(v));

/** Obsidian 的 file.hasTag("deal"):属性 tags(或旧写法 tag)里有 deal / #deal / deal/子标签,或正文里有 #deal 标签;不区分大小写。 */
function hasDealTag(data: Record<string, unknown>, body: string): boolean {
  const isDeal = (t: unknown): boolean => typeof t === 'string' && /^#?deal(\/\S*)?$/i.test(t.trim());
  for (const key of ['tags', 'tag']) {
    const v = data[key];
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : [];
    if (list.some(isDeal)) return true;
  }
  // 代码围栏(``` 与 ~~~)里的 #deal 不是标签(审计 r3 M3)
  return /(^|\s)#deal(\/\S*)?(?=\s|$)/im.test(withoutCodeFences(body));
}

/** 去掉正文里的代码围栏块(``` 或 ~~~ 开头的行到同样的结束行;没有结束行就到文末)。 */
function withoutCodeFences(body: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const l of body.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (fence === null) { if (m) { fence = m[1]!; continue; } out.push(l); }
    else if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && l.trim() === m[1]) fence = null;
  }
  return out.join('\n');
}

export function findDealNoteProblems(vault: VaultFiles): NoteProblem[] {
  const deals = listDeals(vault);
  const byPath = new Map<string, Deal>(deals.map(d => [d.path, d]));
  const out: NoteProblem[] = [];
  for (const [path, content] of vault) {
    if (!path.startsWith(`${FOLDERS.deals}/`) || !path.endsWith('.md')) continue;
    const deal = byPath.get(path);
    const fp = frontmatterProblems(content, DEAL_KEYS);
    const { data, body } = parseFrontmatter(content);
    // 项目目录里也可能有用户自己的普通笔记:只看项目笔记——读得出的、有 deal_id 键的、带 deal 标签的(审计 r1 M1),
    // 或者属性区整块读不出来、但原文里看得出是项目笔记的
    // 属性区读不出来时,只在「本来是属性区」的那一块里找 deal_id 与 deal 标签,标签整词比较(审计 r2 M2:
    // 正文里的 `tags: [deal-flow]` 不算,`deal` 也不能匹配 `deal-flow`)
    const broken = brokenBlockData(content);
    const tagged = hasDealTag(data, body) || (broken !== null && hasDealTag(broken, ''));
    const looksLikeDeal = deal !== undefined || 'deal_id' in data || tagged || (broken !== null && 'deal_id' in broken);
    if (!looksLikeDeal) continue;
    const at = (key: string): number | null => propertyLine(content, key);
    for (const p of fp) out.push({ path, line: p.line, message: p.message });
    if (deal === undefined) {
      if (fp.length === 0 && !('deal_id' in data)) {
        // 带 deal 标签却没有 deal_id(多半是误删):项目从台账、联想与时间线里消失,必须点名(审计 r1 M1)
        out.push({ path, line: at('tags'), message: '这篇笔记带 deal 标签,但缺少属性 deal_id,插件认不出这个项目,它不会出现在写周报的联想和时间线里;项目 ID 一经创建不应改动,如果是误删,请从同步历史或备份里找回原来的 deal_id 写回(写一个新的会和已有的跟进、事件对不上)' });
      } else if (fp.length === 0 && isBlank(data.deal_id)) {
        // deal_id: 留空或 [](审计 r1 G4):说出是哪一行,不引用并不存在的「上面的问题」
        out.push({ path, line: at('deal_id'), message: '属性 deal_id 是空的,插件认不出这个项目,它不会出现在台账、写周报的联想和时间线里;请补回原来的项目 ID(可从同步历史或备份里找回;写一个新的会和已有的跟进、事件对不上)' });
      } else if (fp.length === 0) {
        out.push({ path, line: at('deal_id'), message: `属性 deal_id 不是一段文字(现在是「${show(data.deal_id)}」),插件认不出这个项目;请改回一段文字,如 deal_id: d-1a2b3c4d` });
      } else {
        out.push({ path, line: null, message: '因为上面的格式问题,插件读不到这篇笔记的项目 ID(deal_id),这个项目暂时不会出现在台账、写周报的联想和时间线里;改好之后会自动恢复' });
      }
      continue;
    }
    if (Array.isArray(data.deal_id)) {
      out.push({ path, line: at('deal_id'), message: `属性 deal_id 写成了列表;插件仍能认出这个项目,但项目页里的「跟进」「时间线」表按 deal_id 匹配,会是空的。请改回一段文字:deal_id: ${deal.id}` });
    }
    // aliases 写成 true/false 或行内映射:插件忽略或误读了它(审计 r2 M1)
    const al = data.aliases;
    if (typeof al === 'boolean' || propertyValueKind(content, 'aliases') === 'map') { // 按词法区分映射与引号里的文字(审计 r3 M2)
      out.push({ path, line: at('aliases'), message: `属性 aliases 应是别名列表(如 aliases: [甲, 乙]),现在是「${show(al)}」,插件没法把它当成别名;请改成列表` });
    }
    // 属性区不是简单属性区:台账照常读,但插件不会改这篇笔记(审计 r3)
    const simple = fp.length === 0 ? isSimplePropertyArea(content) : { ok: true as const };
    if (!simple.ok) out.push({ path, line: simple.line, message: `从这一行起的写法插件读不全(${simple.why});台账照常显示,但「重命名项目」「为项目添加别名」与派生属性(如「最近一次」)不会修改这篇笔记。要让插件能改,请把属性区改成简单写法(一行一个属性,不带注释、嵌套与多行文字)` });
    if (deal.nameless) out.push({ path, line: at('name'), message: '缺少属性 name(或它不是一段文字),插件用笔记路径代替项目名显示;请写上 name: 项目名' });
    if (!hasDealTag(data, body)) out.push({ path, line: at('tags'), message: '没有 deal 标签,不会出现在「项目台账」视图里(写周报的联想和时间线不受影响);在属性 tags 里加上 deal 即可' });
  }
  // 两篇笔记的 deal_id 相同(多半是同步冲突的副本):写周报时可能选错
  const byId = new Map<string, string[]>();
  for (const d of deals) byId.set(d.id, [...(byId.get(d.id) ?? []), d.path]);
  for (const [id, paths] of byId) {
    if (paths.length < 2) continue;
    for (const p of paths) {
      const others = paths.filter(x => x !== p).map(x => `「${x}」`).join('、');
      out.push({ path: p, line: propertyLine(vault.get(p) ?? '', 'deal_id'), message: `项目 ID ${id} 与 ${others} 相同,插件会把它们当成两个同 ID 的项目,写周报时可能选错;可能是同步冲突的副本,请核对后只留一篇` });
    }
  }
  // 说不出行号的(如「因为上面的格式问题…」)排在同一篇笔记有行号的后面
  const ord = (p: NoteProblem): number => p.line ?? Number.MAX_SAFE_INTEGER;
  return out.sort((a, b) => a.path.localeCompare(b.path) || ord(a) - ord(b));
}

/** 写成给人看的几行:每条带笔记路径与行号,最多列 max 条,其余只给数量;最后说怎么再查。没有问题返回空串。 */
export function describeDealNoteProblems(ps: readonly NoteProblem[], max: number): string {
  if (ps.length === 0) return '';
  const lines = ps.slice(0, max).map(p => `· ${p.path}${p.line === null ? ':' : ` 第 ${p.line} 行:`}${p.message}`);
  const more = ps.length > max ? [`……还有 ${ps.length - max} 处`] : [];
  return [`有 ${ps.length} 处项目笔记的属性需要看一下(可能是在 Obsidian 里手工改过):`, ...lines, ...more, '改好后可以用命令「检查跟进数据」再查一遍。'].join('\n');
}
