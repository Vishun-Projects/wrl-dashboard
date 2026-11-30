import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMisEmailSendJob,
  failStaleMisEmailSendJobs,
  getMisEmailSendJob,
  resetMisEmailSendJobsForTests,
  updateMisEmailSendJob,
} from '@/modules/mis-email/services/send-jobs';

vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(async (sql: string) => {
      if (typeof sql === 'string' && sql.includes('information_schema.tables')) {
        return [{ exists: false }];
      }
      throw Object.assign(new Error('relation "mis_email_send_jobs" does not exist'), { code: '42P01' });
    }),
  },
}));

describe('mis-email send jobs', () => {
  beforeEach(() => {
    resetMisEmailSendJobsForTests();
    vi.clearAllMocks();
  });

  it('creates and updates a job for a user in memory fallback', async () => {
    const job = await createMisEmailSendJob('user-1');
    expect(job.status).toBe('queued');

    await updateMisEmailSendJob(job.id, { status: 'running', message: 'Working…' });
    const loaded = await getMisEmailSendJob(job.id, 'user-1');
    expect(loaded?.status).toBe('running');
    expect(loaded?.message).toBe('Working…');
  });

  it('reuses an active job for the same user', async () => {
    const first = await createMisEmailSendJob('user-2');
    const second = await createMisEmailSendJob('user-2');
    expect(second.id).toBe(first.id);
  });

  it('does not expose jobs to other users', async () => {
    const job = await createMisEmailSendJob('user-3');
    expect(await getMisEmailSendJob(job.id, 'other-user')).toBeNull();
  });

  it('fails stale running jobs so a new send can start', async () => {
    const job = await createMisEmailSendJob('user-4');
    await updateMisEmailSendJob(job.id, { status: 'running', message: 'Building…' });
    // Backdate updatedAt past stale window (memory jobs).
    const loaded = await getMisEmailSendJob(job.id, 'user-4');
    expect(loaded?.status).toBe('running');
    Object.assign(loaded as object, { updatedAt: Date.now() - 13 * 60 * 1000 });

    const n = await failStaleMisEmailSendJobs(12 * 60 * 1000);
    expect(n).toBeGreaterThanOrEqual(1);
    const after = await getMisEmailSendJob(job.id, 'user-4');
    expect(after?.status).toBe('failed');

    const next = await createMisEmailSendJob('user-4');
    expect(next.id).not.toBe(job.id);
    expect(next.status).toBe('queued');
  });
});
