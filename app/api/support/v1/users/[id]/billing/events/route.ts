import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toNexusBillingEvent, toNexusFailedBillingEvent } from '@/lib/nexus/mappers';
import { decodeCursor, encodeCursor, parseLimit } from '@/lib/nexus/pagination';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withNexusAuth(req, 'billing:read', async () => {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('id', params.id)
      .maybeSingle();
    if (profileError) {
      console.error('🚨 Nexus GET /users/:id/billing/events profile error:', profileError.message);
      return NexusErrors.serverError();
    }
    if (!profile) return NexusErrors.notFound('User not found.');

    const { searchParams } = new URL(req.url);
    const since = searchParams.get('since');
    const until = searchParams.get('until');
    const type = searchParams.get('type');
    const limit = parseLimit(searchParams.get('limit'));
    const cursor = decodeCursor(searchParams.get('cursor'));

    const wantSuccesses = !type || type === 'payment_succeeded';
    const wantFailures = !type || type === 'payment_failed';

    if (!wantSuccesses && !wantFailures) {
      return NextResponse.json({ items: [] });
    }

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
    const effectiveSince =
      since && new Date(since) > twelveMonthsAgo ? since : twelveMonthsAgo.toISOString();

    const [successResult, failureResult] = await Promise.all([
      wantSuccesses
        ? (() => {
            let q = supabaseAdmin
              .from('transactions')
              .select('id, amount_usd, credits_added, stripe_session_id, created_at')
              .eq('user_id', profile.id)
              .gte('created_at', effectiveSince)
              .order('created_at', { ascending: false })
              .limit(limit);
            if (until) q = q.lte('created_at', until);
            if (cursor) q = q.lt('created_at', cursor);
            return q;
          })()
        : Promise.resolve({ data: [], error: null }),
      wantFailures
        ? (() => {
            let q = supabaseAdmin
              .from('payment_failures')
              .select('id, amount_usd, credits_requested, failure_reason, created_at')
              .eq('user_id', profile.id)
              .gte('created_at', effectiveSince)
              .order('created_at', { ascending: false })
              .limit(limit);
            if (until) q = q.lte('created_at', until);
            if (cursor) q = q.lt('created_at', cursor);
            return q;
          })()
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (successResult.error) {
      console.error('🚨 Nexus GET /users/:id/billing/events transactions error:', successResult.error.message);
      return NexusErrors.serverError();
    }
    if (failureResult.error) {
      console.error('🚨 Nexus GET /users/:id/billing/events payment_failures error:', failureResult.error.message);
      return NexusErrors.serverError();
    }

    type MergedRow =
      | { kind: 'success'; createdAt: string; row: NonNullable<typeof successResult.data>[number] }
      | { kind: 'failure'; createdAt: string; row: NonNullable<typeof failureResult.data>[number] };

    const merged: MergedRow[] = [
      ...(successResult.data ?? []).map((row) => ({ kind: 'success' as const, createdAt: row.created_at, row })),
      ...(failureResult.data ?? []).map((row) => ({ kind: 'failure' as const, createdAt: row.created_at, row })),
    ];
    merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const page = merged.slice(0, limit);

    const items = page.map((m) =>
      m.kind === 'success' ? toNexusBillingEvent(m.row) : toNexusFailedBillingEvent(m.row)
    );
    const nextCursor = page.length === limit ? encodeCursor(page[page.length - 1].createdAt) : undefined;

    return NextResponse.json({ items, next_cursor: nextCursor });
  });
}