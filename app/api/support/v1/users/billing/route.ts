import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toNexusBillingSummary } from '@/lib/nexus/mappers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withNexusAuth(req, 'billing:read', async () => {
    const { data: profile, error } = await supabaseAdmin
      .from('profiles')
      .select('id, email, wallet_credits, monthly_basic_used, is_suspended, created_at')
      .eq('id', params.id)
      .maybeSingle();

    if (error) {
      console.error('🚨 Nexus GET /users/:id/billing error:', error.message);
      return NexusErrors.serverError();
    }
    if (!profile) return NexusErrors.notFound('User not found.');

    const { data: txn } = await supabaseAdmin
      .from('transactions')
      .select('id')
      .eq('user_id', profile.id)
      .limit(1)
      .maybeSingle();

    return NextResponse.json(toNexusBillingSummary(profile, { hasPurchased: Boolean(txn) }));
  });
}