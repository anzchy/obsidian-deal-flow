import type { VaultFiles } from '../core/bases';
import { loadReport, type LoadedReport } from '../core/reports';

/** Share one in-flight disk snapshot across report/recent/calendar reads.
 * The opening snapshot can serve startup readers only until a fresh lookup begins.
 */
export class ReportReader {
  private pending: Promise<VaultFiles> | null = null;
  constructor(private readonly read: () => Promise<VaultFiles>, private initial?: VaultFiles) {}
  snapshot(initial = false): Promise<VaultFiles> {
    if (initial && this.initial) return Promise.resolve(this.initial);
    this.initial = undefined; // A later initial=true must never resurrect the opening snapshot.
    if (!this.pending) this.pending = this.read().finally(() => { this.pending = null; });
    return this.pending;
  }
  async load(author: string, week: string, initial = false): Promise<LoadedReport | null> {
    return loadReport(await this.snapshot(initial), author.trim(), week);
  }
  async weeks(author: string, weeks: readonly string[]): Promise<ReadonlyMap<string, LoadedReport | null | Error>> {
    const files = await this.snapshot();
    return new Map<string, LoadedReport | null | Error>(weeks.map(week => {
      try { return [week, loadReport(files, author.trim(), week)] as const; }
      catch (e) { return [week, e instanceof Error ? e : new Error(String(e))] as const; }
    }));
  }
}
