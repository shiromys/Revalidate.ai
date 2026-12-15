import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toNexusUser } from '@/lib/nexus/mappers';
import { getEmailVerifiedMap } from '@/lib/nexus/emailVerified';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withNexusAuth(req, 'users:read', async () => {
    const { data: profile, error } = await supabaseAdmin
      .from('profiles')
      .select('id, email, wallet_credits, monthly_basic_used, is_suspended, created_at')
      .eq('id', params.id)
      .maybeSingle();

    if (error) {
      console.error('🚨 Nexus GET /users/:id error:', error.message);
      return NexusErrors.serverError();
    }
    if (!profile) return NexusErrors.notFound('User not found.');

    const [{ data: lastActivity }, { data: txn }, emailVerifiedMap] = await Promise.all([
      supabaseAdmin
        .from('user_activities')
        .select('created_at')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabaseAdmin.from('transactions').select('id').eq('user_id', profile.id).limit(1).maybeSingle(),
      getEmailVerifiedMap([profile.id]),
    ]);

    return NextResponse.json(
      toNexusUser(profile, {
        lastActiveAt: lastActivity?.created_at ?? null,
        hasPurchased: Boolean(txn),
        emailVerified: emailVerifiedMap.get(profile.id) ?? false,
      })
    );
  });
}
