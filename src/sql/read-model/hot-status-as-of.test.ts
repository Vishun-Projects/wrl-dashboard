import { describe, expect, it } from 'vitest';
import { hotOpenAsOfSql, hotStatusBucketAsOfSql } from '@/sql/read-model/hot-status-as-of';

describe('hotStatusBucketAsOfSql', () => {
  it('rewinds post–as-on solves and cancels to open', () => {
    const sql = hotStatusBucketAsOfSql('h', '$2');
    expect(sql).toContain("status_bucket IN ('solved', 'tech_solved')");
    expect(sql).toContain('solved_at');
    expect(sql).toContain("status_bucket = 'cancelled'");
    expect(sql).toContain('cancelled_at');
    expect(sql).toContain('$2::timestamptz');
    expect(sql).toContain("'open_unallocated'");
    expect(sql).toContain("'assigned'");
  });

  it('open helper wraps as-of status', () => {
    expect(hotOpenAsOfSql('h', '$3')).toContain(
      "IN ('open_unallocated', 'assigned')"
    );
  });
});
