import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { buildAuthorizeUrl } from '@/lib/hubspot/oauth';

export async function GET() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://revalidate.ai';

  if (!user) {
    return NextResponse.redirect(new URL('/auth/login?next=/dashboard/integrations/hubspot', appUrl));
  }

  return NextResponse.redirect(buildAuthorizeUrl(user.id));
}