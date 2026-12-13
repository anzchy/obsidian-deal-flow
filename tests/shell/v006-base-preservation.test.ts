import { expect, it } from 'vitest';
import DealFlowPlugin from '../../src/main';
import { makeFakeApp } from '../fakes/fake-app';
import { type Command } from '../mocks/obsidian';
import { PROJECT_BASE_PATH } from '../../src/core/bases';

it('the retained native Base command opens the current user columns/filter and never rewrites custom configuration', async () => {
  const fake = makeFakeApp(), plugin = new DealFlowPlugin(fake.app as never, {} as never);
  await plugin.onload(); await fake.runLayoutReady(); await new Promise(resolve => setTimeout(resolve, 30));
  const originalLeaf = fake.app.workspace.getLeaf;
  const seen: string[] = [];
  fake.app.workspace.getLeaf = () => ({ openFile: async file => {
    seen.push(await fake.app.vault.read(file)); await originalLeaf().openFile(file);
  } });
  const command = (plugin as unknown as { commands: Command[] }).commands.find(item => item.id === 'open-project-table')!;
  for (const [column, filter] of [['行业', 'sector == "虚构赛道"'], ['名称', 'name != "示例排除公司"']]) {
    const custom = `filters:\n  and:\n    - file.inFolder("项目")\n    - '${filter}'\nproperties:\n  name:\n    displayName: ${column}\nviews:\n  - type: table\n    name: 自定义视图\n    order:\n      - file.name\n      - sector\n`;
    const file = fake.app.vault.getAbstractFileByPath(PROJECT_BASE_PATH)!;
    await fake.app.vault.process(file as never, () => custom);
    const before = new Map(fake.store);
    await command.callback!();
    expect(fake.opened.at(-1)).toBe(PROJECT_BASE_PATH);
    expect(seen.at(-1)).toBe(custom);
    expect(fake.store).toEqual(before);
  }
});
