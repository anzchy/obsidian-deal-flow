export type EngagementErrorCode = 'fund-not-in-list' | 'deal-not-found' | 'id-exhausted';

export class EngagementError extends Error {
  constructor(public readonly code: EngagementErrorCode, message: string) { super(message); this.name = 'EngagementError'; }
}
