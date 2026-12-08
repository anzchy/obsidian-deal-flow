import { describe, it, expect, beforeEach } from 'vitest';
import { makeFakeApp } from '../fakes/fake-app';
import { ensureScaffold, createDealAndOpen, createEngagementAndOpen, saveReport, loadSavedReport } from '../../src/shell/actions';
import { recoverPending, JOURNAL_PATH, STAGE_ROOT } from '../../src/shell/journal';
import { unblockWrites } from '../../src/shell/lock';
import type { Row } from '../../src/core/reports';

/**
 * WEEK-11 / issue #11:对「编辑已存周报」这一次保存的**每一次**写盘操作逐个注入故障,而不是只挑几个步骤。
 * 这次保存同时有:新建事件、整篇替换事件与周报、把移除的事件移到暂存区、阶段变化改跟进与项目笔记、写提交标记、提交后清理。
 *
 * 四种故障:
 * - error:第 k 次写盘报错、没有生效(之后照常运行,保存自己回滚);
 * - error-after:第 k 次写盘生效了,但报错;
 * - crash:从第 k 次起所有写盘都失败、没有生效——等同于进程在这一刻死掉(读盘不改变磁盘,所以放行);
 * - crash-after:第 k 次写盘生效,之后全部失败。
 * 然后「重启」(新进程:写入暂停清零、故障解除)跑启动恢复。要求:磁盘上(设置目录之外)要么与保存前逐字节相同,要么与一次完整成功的保存逐字节相同;
 * 保存日志与暂存区都清干净;之后能正常再保存。
 * 恢复本身也逐步注入 crash:恢复做到第 j 步时死掉,再重启一次,结果仍一致。
 *
 * 全部为虚构数据。
 */

const W = '2026-11-30';
const rng = (start: number) => { let i = start; return () => String(i++); };
beforeEach(() => unblockWrites());

type Fake = ReturnType<typeof makeFakeApp>;
type Mode = 'error' | 'error-after' | 'crash' | 'crash-after';

/** 已存一份周报(甲 3 条,其中第 3 条之后会推进阶段),项目甲有一条主基金跟进。每次调用得到完全相同的起点。 */
async function seed(): Promise<{ fake: Fake; dealId: string }> {
  const fake = makeFakeApp();
  await ensureScaffold(fake.app as never);
  const deal = await createDealAndOpen(fake.app as never, { name: '示例项目甲' }, () => 'a1b2c3d4');
  await createEngagementAndOpen(fake.app as never, { dealId: deal.id, fund: '主基金' }, () => '11111111', '2026-09-01');
  const rows: Row[] = ['第一条', '第二条', '第三条'].map(text => ({ dealId: deal.id, type: '进展', text, day: '2026-12-03' }));
  await saveReport(fake.app as never, { author: '作者甲', week: W, rows }, rng(10000000));
  return { fake, dealId: deal.id };
}

/** 编辑:改第 1 条、删第 2 条、插入一条新待办、再加一条推进阶段的决策(会改跟进笔记与项目笔记)。 */
async function editInput(fake: Fake, dealId: string) {
  const l = (await loadSavedReport(fake.app as never, '作者甲', W))!;
  const [a, , c] = l.rows;
  const rows: Row[] = [
    { ...a!, text: '第一条(改过)' },
    { dealId, type: '待办', text: '新插入', day: '2026-12-04' },
    c!,
    { dealId, type: '决策', text: '决定推进', day: '2026-12-04', stage: { toStage: '初聊' } },
  ];
  return { author: '作者甲', week: W, rows, base: l.snapshot, confirmedRemovals: ['ev-10000001'] };
}

/** 设置目录(保存日志、暂存区)之外的全部笔记:这是用户看得见的状态。 */
const visible = (store: Map<string, string>) => new Map([...store].filter(([k]) => !k.startsWith('设置/')).sort(([a], [b]) => a.localeCompare(b)));
/** 设置目录里的残留:保存日志、暂存的笔记,以及暂存区下的批次目录(空的也算,审计 r1 M3) */
const settingsLeftovers = (fake: Fake) => [
  ...[...fake.store.keys()].filter(k => k === JOURNAL_PATH || k.startsWith(`${STAGE_ROOT}/`)),
  ...[...fake.folders].filter(d => d.startsWith(`${STAGE_ROOT}/`)).map(d => `${d}/`),
];

/**
 * 参照保存应有的写盘序列(批次目录名随时间变,换成 <批次>)。写入步骤增减时这里先失败,
 * 而不是让逐次注入的循环跟着少测(审计 r1 M3)。
 */
const EXPECTED_WRITES = [
  'create:设置/保存日志.json', // 建日志
  'create:事件/ev-20000000.md', 'create:事件/ev-20000001.md', // 新建事件(新插入的待办、推进阶段的决策)
  'process:跟进/eng-11111111.md', 'process:项目/示例项目甲.md', // 阶段变化与派生属性改跟进、项目笔记
  'process:事件/ev-10000000.md', 'process:周报/2026-W49-作者甲.md', // 整篇替换改过的事件与周报
  'createFolder:设置/保存暂存', 'createFolder:设置/保存暂存/<批次>', // 建暂存目录
  'rename:事件/ev-10000001.md', // 把移除的事件移入暂存区
  'process:设置/保存日志.json', // 写提交标记
  'delete:设置/保存暂存/<批次>/0-ev-10000001.md', 'rmdir:设置/保存暂存/<批次>', 'delete:设置/保存日志.json', // 提交后清理
];
const normLog = (log: readonly string[]) => log.map(l => l.replace(/^\d+:/, '').replace(/保存暂存\/[0-9a-z]+-[0-9a-z]+/, '保存暂存/<批次>'));

/** 恢复之后在当前状态上**真的改一笔**再保存,并读盘确认它落盘了:恢复没有留下暂停或残留,写入链路照常可用 */
async function saveARealChange(fake: Fake): Promise<void> {
  const l = (await loadSavedReport(fake.app as never, '作者甲', W))!;
  const first = l.rows[0]!;
  const rows = l.rows.map((r, i) => (i === 0 ? { ...r, text: `${r.text}(恢复后再改)` } : r));
  await saveReport(fake.app as never, { author: '作者甲', week: W, rows, base: l.snapshot }, rng(30000000));
  expect(fake.store.get(`事件/${first.eventId}.md`)).toContain('(恢复后再改)');
  expect(fake.store.get('周报/2026-W49-作者甲.md')).toContain('(恢复后再改)');
  expect(settingsLeftovers(fake)).toEqual([]);
}

const WRITE_OPS = ['create', 'createFolder', 'delete', 'rename', 'process'] as const;

/**
 * 给 fake 的写盘操作计数并按计划注入故障。armed=false 时只计数。返回控制器。
 * 读盘(read、getFiles、adapter.list/exists)不计数、不失败:它们不改变磁盘。
 */
function instrument(fake: Fake) {
  const ctl = { count: 0, at: -1, mode: 'error' as Mode, dead: false, log: [] as string[], hit: false };
  const v = fake.app.vault as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const wrap = (name: string, target: Record<string, (...a: unknown[]) => Promise<unknown>>, key: string) => {
    const orig = target[key]!.bind(target);
    target[key] = async (...args: unknown[]) => {
      ctl.count++;
      const n = ctl.count;
      const p = (args[0] as { path?: string } | string | undefined);
      ctl.log.push(`${n}:${name}:${typeof p === 'string' ? p : p?.path ?? ''}`);
      if (ctl.dead) throw new Error('进程已退出(模拟)');
      if (n === ctl.at) {
        ctl.hit = true;
        if (ctl.mode === 'error') throw new Error('磁盘错误(模拟)');
        if (ctl.mode === 'crash') { ctl.dead = true; throw new Error('进程已退出(模拟)'); }
        const r = await orig(...args);
        if (ctl.mode === 'crash-after') ctl.dead = true;
        void r;
        throw new Error(ctl.mode === 'crash-after' ? '进程已退出(模拟)' : '写入已生效但报错(模拟)');
      }
      return orig(...args);
    };
  };
  for (const k of WRITE_OPS) wrap(k, v, k);
  wrap('rmdir', fake.app.vault.adapter as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, 'rmdir');
  return ctl;
}

/** 新进程:解除故障、写入暂停清零,跑启动恢复。 */
async function restart(fake: Fake, ctl: ReturnType<typeof instrument>): Promise<void> {
  ctl.dead = false; ctl.at = -1;
  unblockWrites();
  const warned: string[] = [];
  await recoverPending(fake.app as never, m => warned.push(m));
  // 没有任何外部改动,恢复不该有「没有自动还原」之类的说明(审计 r1 G6)
  expect(warned).toEqual([]);
}

/** 参照:一次完整成功的保存之后的状态,以及这次保存一共做了几次写盘。 */
async function reference() {
  const { fake, dealId } = await seed();
  const before = visible(fake.store);
  const ctl = instrument(fake);
  const input = await editInput(fake, dealId);
  await saveReport(fake.app as never, input, rng(20000000));
  return { before, after: visible(fake.store), ops: ctl.count, log: ctl.log };
}

describe('fault injection at every write of an edit save (WEEK-11, issue #11)', () => {
  it('the reference save does exactly the expected writes, in order (a step added or dropped fails here first)', async () => {
    const r = await reference();
    expect(normLog(r.log)).toEqual(EXPECTED_WRITES);
    expect(r.ops).toBe(EXPECTED_WRITES.length);
  });

  for (const mode of ['error', 'error-after', 'crash', 'crash-after'] as const) {
    it(`${mode} at each write k -> after restart the vault is exactly the old or the new version, nothing left in 设置/`, async () => {
      const ref = await reference();
      expect(ref.before).not.toEqual(ref.after);
      const outcomes: string[] = [];
      for (let k = 1; k <= ref.ops; k++) {
        const { fake, dealId } = await seed();
        const input = await editInput(fake, dealId);
        const ctl = instrument(fake);
        ctl.at = k; ctl.mode = mode;
        let failed = false;
        try { await saveReport(fake.app as never, input, rng(20000000)); } catch { failed = true; }
        expect(ctl.hit, `${mode} at ${k}: injection did not fire`).toBe(true);
        expect(normLog(ctl.log).slice(0, k), `${mode} at ${k}: writes before the fault differ from the reference`).toEqual(EXPECTED_WRITES.slice(0, k));
        await restart(fake, ctl);
        const now = visible(fake.store);
        const isOld = JSON.stringify([...now]) === JSON.stringify([...ref.before]);
        const isNew = JSON.stringify([...now]) === JSON.stringify([...ref.after]);
        expect(isOld || isNew, `${mode} at write ${k} (${ref.log[k - 1]}): neither old nor new;\n${[...now.keys()].join('\n')}`).toBe(true);
        // 保存报告失败时,磁盘上不能是「已经完整保存」以外的任何东西;报告成功时一定是新版本
        if (!failed) expect(isNew, `${mode} at ${k}: save reported success but vault is not the new version`).toBe(true);
        expect(settingsLeftovers(fake), `${mode} at ${k}`).toEqual([]);
        outcomes.push(isNew ? 'N' : 'O');
        await saveARealChange(fake);
      }
      expect(outcomes).toHaveLength(EXPECTED_WRITES.length);
      // 一定同时覆盖到「回到旧版本」和「完整新版本」两种结局(提交标记前后)
      if (mode.startsWith('crash')) expect(new Set(outcomes)).toEqual(new Set(['O', 'N']));
    }, 60_000);
  }

  it('a crash during restart recovery, at each of its writes, is finished by the next restart', async () => {
    const ref = await reference();
    // 找出「重启时恢复要做事」的崩溃点:保存在第 k 次写盘时死掉,磁盘上留下了未提交的日志
    const recoverySizes: Array<{ k: number; steps: number }> = [];
    for (let k = 1; k <= ref.ops; k++) {
      const { fake, dealId } = await seed();
      const input = await editInput(fake, dealId);
      const ctl = instrument(fake);
      ctl.at = k; ctl.mode = 'crash-after';
      try { await saveReport(fake.app as never, input, rng(20000000)); } catch { /* 预期 */ }
      if (!fake.store.has(JOURNAL_PATH)) continue;
      ctl.dead = false; ctl.at = -1; unblockWrites();
      const start = ctl.count;
      await recoverPending(fake.app as never, () => undefined);
      recoverySizes.push({ k, steps: ctl.count - start });
    }
    // 恢复要做事的崩溃点与每个点恢复的写盘次数也钉死:恢复步骤增减时这里先失败,而不是让下面的循环少测(审计 r1 M3)
    expect(recoverySizes).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7], [8, 7], [9, 8], [10, 9], [11, 3], [12, 2], [13, 1]].map(([k, steps]) => ({ k, steps })));
    let checked = 0;
    for (const { k, steps } of recoverySizes) {
      for (let j = 1; j <= steps; j++) {
        for (const mode of ['crash', 'crash-after'] as const) {
          const { fake, dealId } = await seed();
          const input = await editInput(fake, dealId);
          const ctl = instrument(fake);
          ctl.at = k; ctl.mode = 'crash-after';
          try { await saveReport(fake.app as never, input, rng(20000000)); } catch { /* 预期 */ }
          // 第一次重启:恢复做到第 j 次写盘时死掉
          ctl.dead = false; unblockWrites();
          ctl.at = ctl.count + j; ctl.mode = mode; ctl.hit = false;
          try { await recoverPending(fake.app as never, () => undefined); } catch { /* 预期 */ }
          expect(ctl.hit, `save crash at ${k}, recovery ${mode} at ${j}: injection did not fire`).toBe(true);
          // 第二次重启:恢复完成
          await restart(fake, ctl);
          const now = JSON.stringify([...visible(fake.store)]);
          expect(now === JSON.stringify([...ref.before]) || now === JSON.stringify([...ref.after]), `save crash at ${k}, recovery ${mode} at ${j}`).toBe(true);
          expect(settingsLeftovers(fake), `save crash at ${k}, recovery ${mode} at ${j}`).toEqual([]);
          await saveARealChange(fake);
          checked++;
        }
      }
    }
    expect(checked).toBe(2 * (1 + 2 + 3 + 4 + 5 + 6 + 7 + 7 + 8 + 9 + 3 + 2 + 1));
  }, 120_000);
});
