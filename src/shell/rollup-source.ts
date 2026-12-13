import type { App } from 'obsidian';
import { meetingRollup, weeksWithReports } from '../core/rollup';
import { localToday } from './actions';
import { serialized } from './lock';
import { asFile, readVaultFiles } from './vault-port';
import type { RollupSource } from './RollupView';

/** One consistent snapshot supplies both the selected summary and week picker. */
export function rollupSource(app: App): RollupSource {
  return {
    load: week => serialized(async () => {
      const files = await readVaultFiles(app, true);
      return { rollup: meetingRollup(files, week), weeks: weeksWithReports(files) };
    }, { allowWhenBlocked: true }),
    open: async path => {
      const file = asFile(app, path);
      if (!file) throw new Error(`「${path}」找不到`);
      await app.workspace.getLeaf('tab').openFile(file);
    },
    today: localToday,
  };
}
