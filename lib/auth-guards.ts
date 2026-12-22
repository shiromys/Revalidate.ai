import { NextResponse } from 'next/server';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';

type GuardResult = { user: User; response: null } | { user: null; response: NextResponse };

/** Requires a logged-in Supabase session (cookie). Use in API routes. */
export async function requireUser(): Promise<GuardResult> {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { user: null, response: NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 }) };
  }
  return { user, response: null };
}

/**
 * Requires a logged-in user whose email is in the 'admins' table.
 * Same rule the admin pages already use (verifyAdmin in app/admin/actions.ts).
 */
export async function requireAdmin(): Promise<GuardResult> {
  const guard = await requireUser();
  if (guard.response) return guard;

  const email = guard.user.email;
  if (!email) {
    return { user: null, response: NextResponse.json({ error: 'Forbidden.' }, { status: 403 }) };
  }

  // Escape LIKE wildcards so an email such as "a_b@x.com" cannot match a different admin.
  const safeEmail = email.replace(/[\\%_]/g, (c) => '\\' + c);
  const { data: adminRecord } = await supabaseAdmin
    .from('admins')
    .select('email')
    .ilike('email', safeEmail)
    .maybeSingle();

  if (!adminRecord) {
    return { user: null, response: NextResponse.json({ error: 'Forbidden.' }, { status: 403 }) };
  }
  return guard;
}

/**
 * Confirms the job belongs to this user (a lookup by the jobs primary key).
 * Returns null when the user owns the job, otherwise a 404 response
 * (404 rather than 403 so job ids cannot be probed).
 */
export async function requireJobOwner(jobId: string, userId: string): Promise<NextResponse | null> {
  const { data, error } = await supabaseAdmin
    .from('jobs')
    .select('id')
    .eq('id', jobId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }
  return null;
}
