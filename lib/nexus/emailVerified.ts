import { supabaseAdmin } from '@/lib/supabase/admin';

export async function getEmailVerifiedMap(userIds: string[]): Promise<Map<string, boolean>> {
  const map = new Map<string, boolean>();
  if (userIds.length === 0) return map;

  const { data, error } = await supabaseAdmin.rpc('nexus_get_email_verified', { user_ids: userIds });
  if (error) {
    console.error('🚨 Nexus getEmailVerifiedMap error:', error.message);
    return map;
  }

  for (const row of (data ?? []) as { id: string; email_verified: boolean }[]) {
    map.set(row.id, row.email_verified);
  }
  return map;
}