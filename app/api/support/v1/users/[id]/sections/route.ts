import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { NexusErrors } from '@/lib/nexus/errors';
import { toUsageCreditsSection, toRecentJobsSection } from '@/lib/nexus/mappers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withNexusAuth(req, 'users:read', async () => {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, email, wallet_credits, monthly_basic_used, is_suspended, created_at')
      .eq('id', params.id)
      .maybeSingle();
    if (profileError) {
      console.error('🚨 Nexus GET /users/:id/sections profile error:', profileError.message);
      return NexusErrors.serverError();
    }
    if (!profile) return NexusErrors.notFound('User not found.');

    const { data: jobs, error: jobsError } = await supabaseAdmin
      .from('jobs')
      .select('id, file_name, status, email_count, created_at')
      .eq('user_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(20);

    if (jobsError) {
      console.error('🚨 Nexus GET /users/:id/sections jobs error:', jobsError.message);
      return NexusErrors.serverError();
    }

    return NextResponse.json({
      items: [toUsageCreditsSection(profile), toRecentJobsSection(jobs ?? [], profile.email)],
    });
  });
}