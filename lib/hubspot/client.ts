import { supabaseAdmin } from '@/lib/supabase/admin';
import { refreshAccessToken } from '@/lib/hubspot/oauth';

const HUBSPOT_API_BASE = 'https://api.hubapi.com';
const REVALIDATE_STATUS_PROPERTY = 'revalidate_status';

interface HubspotConnectionRow {
  id: string;
  portal_id: number;
  revalidate_user_id: string;
  access_token: string;
  refresh_token: string;
  token_expires_at: string;
}

export async function getValidConnection(portalId: number): Promise<HubspotConnectionRow> {
  const { data, error } = await supabaseAdmin
    .from('hubspot_connections')
    .select('*')
    .eq('portal_id', portalId)
    .eq('status', 'active')
    .maybeSingle();

  if (error) throw new Error(`Failed to load hubspot_connections: ${error.message}`);
  if (!data) throw new Error(`No active HubSpot connection for portal ${portalId}`);

  const expiresAt = new Date(data.token_expires_at).getTime();
  if (expiresAt - Date.now() >= 5 * 60 * 1000) return data as HubspotConnectionRow;

  const tokens = await refreshAccessToken(data.refresh_token);
  const newExpiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('hubspot_connections')
    .update({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_expires_at: newExpiresAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', data.id)
    .select('*')
    .single();

  if (updateError) throw new Error(`Failed to persist refreshed tokens: ${updateError.message}`);
  return updated as HubspotConnectionRow;
}

export async function getContactEmail(accessToken: string, contactId: string): Promise<string | null> {
  const res = await fetch(`${HUBSPOT_API_BASE}/crm/v3/objects/contacts/${contactId}?properties=email`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    console.error('getContactEmail failed', res.status, await res.text());
    return null;
  }
  const json = await res.json();
  return json?.properties?.email ?? null;
}

export async function updateContactValidationStatus(accessToken: string, contactId: string, status: string): Promise<void> {
  const res = await fetch(`${HUBSPOT_API_BASE}/crm/v3/objects/contacts/${contactId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties: { [REVALIDATE_STATUS_PROPERTY]: status } }),
  });
  if (!res.ok) console.error('updateContactValidationStatus failed', res.status, await res.text());
}

export async function ensureValidationPropertyExists(accessToken: string): Promise<void> {
  const checkRes = await fetch(`${HUBSPOT_API_BASE}/crm/v3/properties/contacts/${REVALIDATE_STATUS_PROPERTY}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (checkRes.ok) return;

  const createRes = await fetch(`${HUBSPOT_API_BASE}/crm/v3/properties/contacts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: REVALIDATE_STATUS_PROPERTY,
      label: 'Revalidate.AI Email Status',
      type: 'string',
      fieldType: 'text',
      groupName: 'contactinformation',
    }),
  });
  if (!createRes.ok) console.error('ensureValidationPropertyExists: create failed', createRes.status, await createRes.text());
}