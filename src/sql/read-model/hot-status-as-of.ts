/**
 * Effective hot status as of a period-end timestamptz param (e.g. `$2`).
 *
 * Midnight sync freezes hot through yesterday; daytime digests must not drift.
 * If hot was re-touched after as-on, rewind closes that landed after period end
 * so open/solved/cancelled match “as of yesterday” (same grain as the morning mail).
 */
export function hotStatusBucketAsOfSql(alias: string, periodEndParam: string): string {
  const a = alias;
  const pe = `${periodEndParam}::timestamptz`;
  return `CASE
    WHEN ${a}.status_bucket IN ('solved', 'tech_solved')
      AND COALESCE(${a}.solved_at, ${a}.edited_at, ${a}.source_editedon) > ${pe}
    THEN CASE
      WHEN COALESCE(${a}.nengineer, 0) = 0 THEN 'open_unallocated'
      ELSE 'assigned'
    END
    WHEN ${a}.status_bucket = 'cancelled'
      AND COALESCE(${a}.cancelled_at, ${a}.edited_at, ${a}.source_editedon) > ${pe}
    THEN CASE
      WHEN COALESCE(${a}.nengineer, 0) = 0 THEN 'open_unallocated'
      ELSE 'assigned'
    END
    ELSE ${a}.status_bucket::text
  END`;
}

/** Open pipeline as of period end (assigned + unallocated). */
export function hotOpenAsOfSql(alias: string, periodEndParam: string): string {
  return `(${hotStatusBucketAsOfSql(alias, periodEndParam)}) IN ('open_unallocated', 'assigned')`;
}
