import { NextRequest } from 'next/server';
import { requireRbac } from '@/lib/auth/resolve-bearer-security';
import { toUserFacingError } from '@/lib/utils/user-facing-errors';
import { buildMb51MovementsCsvStream } from '@/modules/mb51-aging/server/movements-csv-export';

export const runtime = 'nodejs';
export const maxDuration = 300;

function csvList(v: string | null): string[] {
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireRbac(req, { pageId: 'mb51_aging' });
    if (!auth.ok) return auth.response;
    const sp = req.nextUrl.searchParams;
    const dateFrom = sp.get('dateFrom');
    const dateTo = sp.get('dateTo');
    return await buildMb51MovementsCsvStream({
      importId: sp.get('importId'),
      dateFrom: dateFrom != null && dateFrom !== '' ? Number(dateFrom) : null,
      dateTo: dateTo != null && dateTo !== '' ? Number(dateTo) : null,
      plants: csvList(sp.get('plants')),
      vendors: csvList(sp.get('vendors')),
      groups: csvList(sp.get('groups')),
      materials: csvList(sp.get('materials')),
      movements: csvList(sp.get('movements')),
      q: sp.get('q') || '',
    });
  } catch (err) {
    console.error('[mb51-aging movements export]', err);
    return Response.json({ error: toUserFacingError(err) }, { status: 500 });
  }
}
