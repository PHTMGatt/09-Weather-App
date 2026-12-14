import { VisitorBudgetError } from './callBudget.js';

export class LookupBusyError extends Error {}

export class LookupCache<T> {
  private results = new Map<string, { value: T; expires: number }>();
  private pending = new Map<string, { visitor: string; lookup: Promise<T> }>();

  async get(key: string, visitor: string, load: () => Promise<T>): Promise<T> {
    const hit = this.results.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    this.results.delete(key);

    const running = this.pending.get(key);
    if (running) {
      try {
        return await running.lookup;
      } catch (error) {
        if (!(error instanceof VisitorBudgetError) || running.visitor === visitor) throw error;
        return this.get(key, visitor, load);
      }
    }
    if (this.pending.size >= 32) throw new LookupBusyError();

    const lookup = load();
    this.pending.set(key, { visitor, lookup });
    try {
      const value = await lookup;
      if (this.results.size >= 256) {
        const oldest = this.results.keys().next().value;
        if (oldest !== undefined) this.results.delete(oldest);
      }
      this.results.set(key, { value, expires: Date.now() + 5 * 60_000 });
      return value;
    } finally {
      this.pending.delete(key);
    }
  }
}
