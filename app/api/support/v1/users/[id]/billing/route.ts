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

    const { data: transactions, error: txnError } = await supabaseAdmin
      .from('transactions')
      .select('id, amount_usd, credits_added, stripe_session_id, created_at')
      .eq('user_id', profile.id)
      .order('created_at', { ascending: false });

    if (txnError) {
      console.error('🚨 Nexus GET /users/:id/billing transactions error:', txnError.message);
      return NexusErrors.serverError();
    }

    const rows = transactions ?? [];

    return NextResponse.json(
      toNexusBillingSummary(profile, { hasPurchased: rows.length > 0, transactions: rows })
    );
  });
}