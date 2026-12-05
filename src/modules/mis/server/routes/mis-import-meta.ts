import { NextRequest, NextResponse } from 'next/server';
import { loadUserAuth } from '@/lib/auth/load-user-auth';
import { requireRbac } from '@/lib/auth/resolve-bearer-security';
import { listAllSourcesWithBatches, summarizeImportBatches } from '@/modules/mis/client-import/services/config';
import { countClientRowsInRangeBySource } from '@/modules/mis/client-import/services/aggregate';
import { canDeleteClientMis, canUploadClientMis } from '@/modules/mis/client-import/services/upload-access';
import { toUserFacingError } from '@/lib/utils/user-facing-errors';

export async function GET(req: NextRequest) {
  try {
    const auth = await requireRbac(req, { pageId: 'mis_reports', shared: true });
    if (!auth.ok) return auth.response;

    const userAuth = await loadUserAuth(auth.userId);
    const permissions = userAuth?.permissions ?? [];

    const { searchParams } = new URL(req.url);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    // Batch list + date counts in parallel (counts used to block the whole /meta).
    const sourcesPromise = listAllSourcesWithBatches();
    const countsPromise =
      startDate && endDate
        ? countClientRowsInRangeBySource({
            sourceCode: 'all',
            startDate,
            endDate,
          })
        : Promise.resolve(null);

    const [sources, counts] = await Promise.all([sourcesPromise, countsPromise]);
    const stats = summarizeImportBatches(sources);
    let rowsInDateRange: number | null = null;
    const rowsInDateRangeBySource: Record<string, number> = {};
    if (counts) {
      rowsInDateRange = counts.total;
      for (const source of sources) {
        rowsInDateRangeBySource[source.sourceCode] =
          counts.bySource[source.sourceCode.toLowerCase()] ?? 0;
      }
    }

    return NextResponse.json({
      canUpload: canUploadClientMis(permissions),
      canDelete: canDeleteClientMis(permissions),
      sources,
      stats,
      rowsInDateRange,
      rowsInDateRangeBySource,
    });
  } catch (err: unknown) {
    console.error('MIS client import meta error:', err);
    return NextResponse.json({ error: toUserFacingError(err) }, { status: 500 });
  }
}
