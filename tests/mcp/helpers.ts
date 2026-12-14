// 本地 MCP 测试的虚构库与信箱。只用虚构数据与临时目录,不碰真实库、用户目录或配置。
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFakeApp } from '../fakes/fake-app';
import { createDealAndOpen, createEngagementAndOpen } from '../../src/shell/actions';
import { saveCapture } from '../../src/shell/capture';
import { addAliasToDeal } from '../../src/shell/deal-identity';

export function tempDirs() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'odf-mcp-')));
  return { base, root: join(base, 'home'), vault: join(base, '示例库'), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** 一个虚构库:两个项目(一个带别名与跟进)、两条记录、一条有计划日期的待办。 */
export async function seedVault() {
  const fake = makeFakeApp();
  const app = fake.app as never;
  let n = 0;
  const rnd = () => (++n).toString(16).padStart(8, '0');
  const a = await createDealAndOpen(app, { name: '示例星云', sector: '虚构赛道' }, rnd, false);
  await addAliasToDeal(app, a.id, '星云甲');
  const b = await createDealAndOpen(app, { name: '示例溪谷' }, rnd, false);
  const { engagement } = await createEngagementAndOpen(app, { dealId: a.id, fund: '主基金' }, rnd, '2026-11-02', false);
  await saveCapture(app, '作者甲', { dealId: a.id, type: '进展', text: '首次沟通,约定访谈', day: '2026-12-01' }, undefined, { openNote: false });
  await saveCapture(app, '作者甲', { dealId: a.id, type: '待办', text: '安排技术交流', day: '2026-12-02', plannedDay: '2026-12-05' }, undefined, { openNote: false });
  await saveCapture(app, '作者乙', { dealId: b.id, type: '进展', text: '收到虚构清单', day: '2026-12-03' }, undefined, { openNote: false });
  return { fake, app, a, b, engagement };
}
