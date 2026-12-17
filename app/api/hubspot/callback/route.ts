import { NextResponse } from 'next/server';
import { exchangeCodeForTokens } from '@/lib/hubspot/oauth';
import { ensureValidationPropertyExists } from '@/lib/hubspot/client';
import { supabaseAdmin } from '@/lib/supabase/admin';

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://revalidate.ai';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');

  if (!code || !state) {
    return NextResponse.redirect(new URL('/dashboard/integrations/hubspot?error=missing_code', APP_URL));
  }

  try {
    const tokens = await exchangeCodeForTokens(code);

    const tokenInfoRes = await fetch(`https://api.hubapi.com/oauth/v1/access-tokens/${tokens.access_token}`);
    if (!tokenInfoRes.ok) throw new Error('Failed to resolve HubSpot portal id');
    const { hub_id: portalId } = await tokenInfoRes.json();

    const { error } = await supabaseAdmin.from('hubspot_connections').upsert(
      {
        portal_id: portalId,
        revalidate_user_id: state,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
        scopes: process.env.HUBSPOT_SCOPES ?? '',
        status: 'active',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'portal_id' }
    );
    if (error) throw new Error(`Failed to save connection: ${error.message}`);

    await ensureValidationPropertyExists(tokens.access_token);

    return NextResponse.redirect(new URL('/dashboard/integrations/hubspot?connected=1', APP_URL));
  } catch (err) {
    console.error('HubSpot OAuth callback failed:', err);
    return NextResponse.redirect(new URL('/dashboard/integrations/hubspot?error=oauth_failed', APP_URL));
  }
}