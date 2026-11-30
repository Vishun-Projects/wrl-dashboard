import { describe, expect, it, vi, afterEach } from 'vitest';
import { digestCacheExpiresAt } from '@/modules/mis-email/services/digest-cache';

describe('digestCacheExpiresAt', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('freezes closed as-on until next IST midnight', () => {
    vi.useFakeTimers();
    // 2026-11-06 10:00 IST = 04:30 UTC
    vi.setSystemTime(new Date('2026-11-06T04:30:00.000Z'));
    const expires = digestCacheExpiresAt({
      startDate: '2026-01-01',
      endDate: '2026-11-05',
      label: 'as on',
    });
    expect(expires).toBe(new Date('2026-11-06T18:30:00.000Z').getTime());
  });

  it('uses short TTL when endDate is today IST', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-06T04:30:00.000Z'));
    const now = Date.now();
    const expires = digestCacheExpiresAt({
      startDate: '2026-11-01',
      endDate: '2026-11-06',
      label: 'today',
    });
    expect(expires).toBe(now + 10 * 60 * 1000);
  });
});
