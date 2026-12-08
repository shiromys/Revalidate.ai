import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toNexusBillingEvent } from '@/lib/nexus/mappers';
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

    if (type && type !== 'payment_succeeded') {
      return NextResponse.json({ items: [] });
    }

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
    const effectiveSince =
      since && new Date(since) > twelveMonthsAgo ? since : twelveMonthsAgo.toISOString();

    let query = supabaseAdmin
      .from('transactions')
      .select('id, amount_usd, credits_added, stripe_session_id, created_at')
      .eq('user_id', profile.id)
      .gte('created_at', effectiveSince)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (until) query = query.lte('created_at', until);
    if (cursor) query = query.lt('created_at', cursor);

    const { data: rows, error } = await query;
    if (error) {
      console.error('🚨 Nexus GET /users/:id/billing/events error:', error.message);
      return NexusErrors.serverError();
    }

    const items = (rows ?? []).map(toNexusBillingEvent);
    const nextCursor =
      rows && rows.length === limit ? encodeCursor(rows[rows.length - 1].created_at) : undefined;

    return NextResponse.json({ items, next_cursor: nextCursor });
  });
}