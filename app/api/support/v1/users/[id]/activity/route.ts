import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toNexusActivityEvent } from '@/lib/nexus/mappers';
import { decodeCursor, encodeCursor, parseLimit } from '@/lib/nexus/pagination';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withNexusAuth(req, 'activity:read', async () => {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('id', params.id)
      .maybeSingle();
    if (profileError) {
      console.error('🚨 Nexus GET /users/:id/activity profile error:', profileError.message);
      return NexusErrors.serverError();
    }
    if (!profile) return NexusErrors.notFound('User not found.');

    const { searchParams } = new URL(req.url);
    const since = searchParams.get('since');
    const until = searchParams.get('until');
    const type = searchParams.get('type');
    const limit = parseLimit(searchParams.get('limit'));
    const cursor = decodeCursor(searchParams.get('cursor'));

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
    const effectiveSince =
      since && new Date(since) > twelveMonthsAgo ? since : twelveMonthsAgo.toISOString();

    let query = supabaseAdmin
      .from('user_activities')
      .select('id, activity, created_at')
      .eq('user_id', profile.id)
      .gte('created_at', effectiveSince)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (until) query = query.lte('created_at', until);
    if (cursor) query = query.lt('created_at', cursor);

    const { data: rows, error } = await query;
    if (error) {
      console.error('🚨 Nexus GET /users/:id/activity error:', error.message);
      return NexusErrors.serverError();
    }

    let items = (rows ?? []).map(toNexusActivityEvent);
    if (type) items = items.filter((e) => e.type === type);

    const nextCursor =
      rows && rows.length === limit ? encodeCursor(rows[rows.length - 1].created_at) : undefined;

    return NextResponse.json({ items, next_cursor: nextCursor });
  });
}
