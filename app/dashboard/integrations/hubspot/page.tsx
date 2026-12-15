import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { redirect } from 'next/navigation';

export default async function HubspotIntegrationPage({
  searchParams,
}: {
  searchParams: { connected?: string; error?: string };
}) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/auth/login?next=/dashboard/integrations/hubspot');

  const { data: connection } = await supabaseAdmin
    .from('hubspot_connections')
    .select('portal_id, status, installed_at')
    .eq('revalidate_user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();

  return (
    <div style={{ padding: 32, maxWidth: 640 }}>
      <h1>HubSpot Integration</h1>

      {searchParams.connected === '1' && (
        <p style={{ color: 'green' }}>Successfully connected to HubSpot!</p>
      )}
      {searchParams.error && (
        <p style={{ color: 'red' }}>Something went wrong: {searchParams.error}</p>
      )}

      {connection ? (
        <>
          <p>Connected to HubSpot portal <strong>{connection.portal_id}</strong>.</p>
          <p>New and updated contacts will be automatically validated.</p>
        </>
      ) : (
        <>
          <p>Connect your HubSpot account to automatically validate contact emails.</p>
          <a href="/api/hubspot/install"><button>Connect to HubSpot</button></a>
        </>
      )}
    </div>
  );
}