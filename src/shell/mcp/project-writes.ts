/**
 * #95 的写入提议:初始化、新建项目、别名、改名、新建/重新跟进、阶段与结局。
 * 每项先按当前快照校验并生成给用户看的详情;用户确认后,再读一次盘核对快照没变,然后调用插件已有的动作写入,最后读回结果。
 */
import { BASE_SPECS, ensureBaseFiles } from '../../core/bases';
import { addAlias, checkNewDeal, listDeals, renameDeal, type Deal } from '../../core/deals';
import { listEngagements, type Engagement } from '../../core/engagements';
import { ensureFundsFile, FUNDS_PATH, normalizeFund, parseFunds } from '../../core/funds';
import { FOLDERS } from '../../core/paths';
import { describeStageChange, resolveStageChange } from '../../core/stages';
import { oneLine } from '../../core/report-format';
import { createDealAndOpen, createEngagementAndOpen, ensureScaffold, randomHex, saveStageDecision } from '../actions';
import { addAliasToDeal, renameDealNote } from '../deal-identity';
import { serialized } from '../lock';
import { existingPaths } from '../vault-port';
import { readSettled } from './read';
import type { Planner } from './proposals';

const STALE = '在你确认之前,相关笔记已经被别处改动过;为避免按旧内容写入,已取消,没有写任何东西。请让客户端重新提出。';
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const brief = (d: Deal) => ({ dealId: d.id, name: d.name, aliases: d.aliases.slice(0, 5), ...(d.sector ? { sector: d.sector } : {}) });
const engBrief = (e: Engagement) => ({ engagementId: e.id, fund: e.fund, stage: e.outcome ? null : e.stage, outcome: e.outcome, started: e.started });
const state = (es: readonly Engagement[]) => JSON.stringify(es.map(e => [e.id, e.stage, e.outcome]).sort());

function oneDeal(files: ReadonlyMap<string, string>, dealId: string): Deal {
  const hits = listDeals(files).filter(d => d.id === dealId);
  if (hits.length > 1) throw new Error('这个项目 ID 对应多篇项目笔记,请先在 Obsidian 里核对。');
  if (!hits[0]) throw new Error('找不到这个项目 ID,请先用 deal_flow_search_deals 查。');
  return hits[0];
}

function duplicatesOf(files: ReadonlyMap<string, string>, names: readonly string[], except?: string): Deal[] {
  const out = new Map<string, Deal>();
  for (const n of names) for (const d of checkNewDeal(files, n)) if (d.id !== except) out.set(d.id, d);
  return [...out.values()];
}
const dupMessage = (ds: readonly Deal[]): string =>
  `已有同名或同别名的项目:${ds.slice(0, 5).map(d => `「${d.name}」(${d.id})`).join('、')}。不会重复创建或自动合并;如确是另一家公司,请在 Obsidian 里用「新建项目」。`;

const MANAGED_DIRS = Object.values(FOLDERS);

export const initPlanner: Planner = async ({}, { app }) => {
  const missingDirs = MANAGED_DIRS.filter(d => !app.vault.getAbstractFileByPath(d));
  const present = existingPaths(app, [...BASE_SPECS.map(x => x.path), FUNDS_PATH]);
  const writes = [...ensureBaseFiles(present), ...ensureFundsFile(present)];
  if (missingDirs.length === 0 && writes.length === 0) return { noop: { message: '这个库已经初始化过:目录、受管视图与基金列表都在,没有要写的。' } };
  const lines = [
    ...(missingDirs.length ? [`新建目录:${missingDirs.join('、')}`] : []),
    ...writes.map(w => `新建${w.path === FUNDS_PATH ? '基金列表' : '受管视图'}:${w.path}`),
    '已有的视图、笔记与目录一律不动,不另建数据库。',
  ];
  return {
    title: '初始化 Deal Flow', lines,
    execute: async () => {
      await serialized(async () => {
        for (const d of MANAGED_DIRS) {
          if (app.vault.getAbstractFileByPath(d)) continue;
          try { await app.vault.createFolder(d); } catch (e) { if (!app.vault.getAbstractFileByPath(d)) throw e; }
        }
      });
      const created = await ensureScaffold(app);
      return {
        createdFiles: created, missingDirs: MANAGED_DIRS.filter(d => !app.vault.getAbstractFileByPath(d)),
        presentFiles: [...existingPaths(app, [...BASE_SPECS.map(x => x.path), FUNDS_PATH]).keys()].length,
      };
    },
  };
};

export const newDealPlanner: Planner = async (args, { app }) => {
  const name = s(args.name);
  const aliases = [...new Set((Array.isArray(args.aliases) ? args.aliases : []).map(s).filter(a => a !== '' && a !== name))];
  const sector = s(args.sector);
  const files = await readSettled(app);
  const dup = duplicatesOf(files, [name, ...aliases]);
  if (dup.length > 0) throw new Error(dupMessage(dup));
  return {
    title: `新建项目「${name}」`,
    lines: [`正式名:${name}`, `别名:${aliases.length ? aliases.join('、') : '(无)'}`, ...(sector ? [`赛道:${sector}`] : []), '查重:没有同名或同别名的项目', '将新建一篇项目笔记,项目 ID 由插件生成'],
    execute: async () => {
      const again = duplicatesOf(await readSettled(app), [name, ...aliases]);
      if (again.length > 0) throw new Error(`确认之前出现了同名项目。${dupMessage(again)}`);
      const deal = await createDealAndOpen(app, { name, aliases, ...(sector ? { sector } : {}) }, randomHex, false);
      return { deal: brief(oneDeal(await readSettled(app), deal.id)) };
    },
  };
};

export const addAliasPlanner: Planner = async (args, { app }) => {
  const files = await readSettled(app);
  const deal = oneDeal(files, s(args.dealId));
  const r = addAlias(files, deal.id, s(args.alias));
  const alias = r.aliases.at(-1)!;
  const dup = duplicatesOf(files, [alias], deal.id);
  if (dup.length > 0) throw new Error(`别名「${alias}」与别的项目重名:${dup.map(d => `「${d.name}」`).join('、')}。别名只用于联想,请换一个能区分的写法。`);
  const before = JSON.stringify(deal.aliases);
  return {
    title: `为「${deal.name}」添加别名「${alias}」`,
    lines: [`项目:${deal.name}(${deal.id})`, `现有别名:${deal.aliases.length ? deal.aliases.join('、') : '(无)'}`, `新增别名:${alias}`, '只改项目笔记的 aliases 一行'],
    execute: async () => {
      const now = oneDeal(await readSettled(app), deal.id);
      if (now.name !== deal.name || JSON.stringify(now.aliases) !== before) throw new Error(STALE);
      await addAliasToDeal(app, deal.id, alias);
      return { deal: brief(oneDeal(await readSettled(app), deal.id)) };
    },
  };
};

export const renamePlanner: Planner = async (args, { app }) => {
  const files = await readSettled(app);
  const deal = oneDeal(files, s(args.dealId));
  const plan = renameDeal(files, deal.id, s(args.newName));
  const dup = duplicatesOf(files, [plan.newName], deal.id);
  if (dup.length > 0) throw new Error(`新名字与别的项目重名:${dup.map(d => `「${d.name}」`).join('、')}。不会改名。`);
  const before = JSON.stringify([deal.name, deal.aliases, deal.path]);
  return {
    title: `把「${plan.oldName}」改名为「${plan.newName}」`,
    lines: [
      `项目 ID 不变:${deal.id}`, `新名字:${plan.newName}`,
      `别名改为:${plan.aliases.length ? plan.aliases.join('、') : '(无)'}`,
      plan.toPath !== deal.path ? `笔记文件改名为:${plan.toPath}(由 Obsidian 更新指向它的链接)` : '笔记文件名不变',
    ],
    execute: async () => {
      const now = oneDeal(await readSettled(app), deal.id);
      if (JSON.stringify([now.name, now.aliases, now.path]) !== before) throw new Error(STALE);
      await renameDealNote(app, deal.id, plan.newName);
      return { deal: brief(oneDeal(await readSettled(app), deal.id)) };
    },
  };
};

export const engagementPlanner: Planner = async (args, { app, today }) => {
  const files = await readSettled(app, true);
  const deal = oneDeal(files, s(args.dealId));
  const fund = normalizeFund(s(args.fund), parseFunds(files));
  const mine = listEngagements(files).filter(e => e.dealId === deal.id);
  const live = mine.filter(e => e.outcome === null);
  const kind = mine.length === 0 ? '新建跟进' : live.length === 0 ? '重新跟进(之前的跟进都已结束)' : '再开一条并行的跟进';
  const before = state(mine);
  const day = today(); // 确认框里显示的起始日就是写入的起始日:跨午夜确认也不改
  return {
    title: `为「${deal.name}」${mine.length > 0 && live.length === 0 ? '重新跟进' : '新建跟进'}:${fund}`,
    lines: [
      `项目:${deal.name}(${deal.id})`, `基金:${fund}`, `类型:${kind}`, `阶段从「线索」开始,起始日 ${day}`,
      ...(mine.length ? [`已有跟进:${mine.map(e => `${e.fund} · ${e.outcome ?? e.stage ?? '?'}`).join(';')}`] : []),
      ...(live.some(e => e.fund === fund) ? [`注意:这个项目在「${fund}」下已有一条进行中的跟进`] : []),
    ],
    execute: async () => {
      if (state(listEngagements(await readSettled(app, true)).filter(e => e.dealId === deal.id)) !== before) throw new Error(STALE);
      const { engagement, warnings } = await createEngagementAndOpen(app, { dealId: deal.id, fund }, randomHex, day, false);
      const e = listEngagements(await readSettled(app, true)).find(x => x.id === engagement.id);
      if (!e) throw new Error('写入后没有读到这条跟进,请在 Obsidian 里核对。');
      return { engagement: engBrief(e), warnings };
    },
  };
};

export const stagePlanner: Planner = async (args, { app, today }) => {
  const files = await readSettled(app, true);
  const deal = oneDeal(files, s(args.dealId));
  const es = listEngagements(files).filter(e => e.id === s(args.engagementId));
  if (es.length !== 1) throw new Error(es.length > 1 ? '这个跟进 ID 对应多篇跟进笔记,请先在 Obsidian 里核对。' : '找不到这条跟进。');
  const e = es[0]!;
  if (e.dealId !== deal.id) throw new Error('这条跟进不属于给定的项目,不会修改。');
  const change = { ...(s(args.toStage) ? { toStage: s(args.toStage) } : {}), ...(s(args.outcome) ? { outcome: s(args.outcome) } : {}), ...(s(args.reason) ? { reason: s(args.reason) } : {}) };
  const res = resolveStageChange(e, change);
  if ('problem' in res) throw new Error(res.problem);
  const author = s(args.author), text = s(args.text);
  const before = JSON.stringify([e.stage, e.outcome]);
  const day = today(); // 同上:决策事件的日期锁定为确认框里显示的那天
  return {
    title: `${deal.name} · ${e.fund}:${describeStageChange(res.change)}`,
    lines: [
      `项目:${deal.name}(${deal.id})`, `跟进:${e.fund}(${e.id}),当前「${e.outcome ?? e.stage}」`,
      describeStageChange(res.change), `记录人:${author}`, `日期:${day}`, ...(text ? [`说明:${oneLine(text)}`] : []),
      '将写一条决策事件,并更新跟进笔记与项目摘要(全有或全无);阶段与结局写入后不可删除,只能用新事件更正',
    ],
    execute: async () => {
      const now = listEngagements(await readSettled(app, true)).find(x => x.id === e.id);
      if (!now || JSON.stringify([now.stage, now.outcome]) !== before || now.dealId !== deal.id) throw new Error(STALE);
      const { summary, warnings } = await saveStageDecision(app, { engagementId: e.id, change, author, day, ...(text ? { text } : {}) });
      const after = listEngagements(await readSettled(app, true)).find(x => x.id === e.id)!;
      return { summary, engagement: engBrief(after), warnings };
    },
  };
};

export const PROJECT_PLANNERS: Record<string, Planner> = {
  deal_flow_propose_init: initPlanner,
  deal_flow_propose_new_deal: newDealPlanner,
  deal_flow_propose_add_alias: addAliasPlanner,
  deal_flow_propose_rename_deal: renamePlanner,
  deal_flow_propose_engagement: engagementPlanner,
  deal_flow_propose_stage_change: stagePlanner,
};
