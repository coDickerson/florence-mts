import { describe, expect, it } from 'vitest';
import { caseTimeAt } from '@/domain/clock';

describe('case time for thread timestamps', () => {
  it('messages before a skip-ahead keep their time; messages after it jump forward', () => {
    const start = new Date('2026-12-14T16:00:00Z');
    const skipAt = new Date('2026-12-14T16:10:00Z');
    const at = caseTimeAt(start, 24 * 3600_000, [{ at: skipAt, ms: 24 * 3600_000 }]);
    // SIM_SPEED is 1 in tests
    expect(at(new Date('2026-12-14T16:05:00Z')).toISOString()).toBe('2026-12-14T16:05:00.000Z');
    expect(at(new Date('2026-12-14T16:15:00Z')).toISOString()).toBe('2026-12-15T16:15:00.000Z');
  });
});
