import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-guards';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL as string,
  process.env.SUPABASE_SERVICE_ROLE_KEY as string
);

// Shape returned by the database function public.admin_metrics_summary()
interface MetricsSummary {
  total_accounts: number | string | null;
  bulk_total: number | string | null;
  bulk_basic: number | string | null;
  bulk_full: number | string | null;
  single_total: number | string | null;
  single_basic: number | string | null;
  single_full: number | string | null;
}

const num = (value: number | string | null | undefined): number => Number(value) || 0;

export async function GET() {
  // S-5: admins only.
  const { response: authResponse } = await requireAdmin();
  if (authResponse) return authResponse;

  try {
    // S-11: the database counts and groups; no table rows are downloaded.
    const { data, error } = await supabase.rpc('admin_metrics_summary');

    if (error || !data) {
      console.error('Metrics route error:', error);
      return NextResponse.json({ error: 'Failed to fetch metrics' }, { status: 500 });
    }

    const m = data as MetricsSummary;

    const bulkUploadsCount = num(m.bulk_total);
    const bulkBasicCount = num(m.bulk_basic);
    const bulkFullCount = num(m.bulk_full);

    const singleChecksCount = num(m.single_total);
    const singleBasicCount = num(m.single_basic);
    const singleFullCount = num(m.single_full);

    const totalValidations = bulkUploadsCount + singleChecksCount;
    const basicChecksCount = bulkBasicCount + singleBasicCount;
    const fullDeepAiCount = bulkFullCount + singleFullCount;

    return NextResponse.json({
      // Core Metrics
      totalAccounts: num(m.total_accounts),
      totalValidations: totalValidations,

      // Upload Type Split
      bulkUploads: bulkUploadsCount,
      singleChecks: singleChecksCount,

      // Engine Mode Split
      basicChecks: basicChecksCount,
      fullDeepAi: fullDeepAiCount,

      // Legacy Aliases (preserved for other dashboards like System Health)
      total: totalValidations,
      success: fullDeepAiCount,
      failed: 0
    }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });

  } catch (error) {
    console.error('Metrics route error:', error);
    return NextResponse.json({ error: 'Failed to fetch metrics' }, { status: 500 });
  }
}