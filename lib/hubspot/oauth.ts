const HUBSPOT_AUTHORIZE_URL = 'https://app.hubspot.com/oauth/authorize';
const HUBSPOT_TOKEN_URL = 'https://api.hubapi.com/oauth/v1/token';

function getEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export interface HubSpotTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export function buildAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: getEnv('HUBSPOT_CLIENT_ID'),
    redirect_uri: getEnv('HUBSPOT_REDIRECT_URI'),
    scope: getEnv('HUBSPOT_SCOPES').split(',').join(' '),
  });
  return `${HUBSPOT_AUTHORIZE_URL}?${params.toString()}&state=${encodeURIComponent(state)}`;
}

export async function exchangeCodeForTokens(code: string): Promise<HubSpotTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: getEnv('HUBSPOT_CLIENT_ID'),
    client_secret: getEnv('HUBSPOT_CLIENT_SECRET'),
    redirect_uri: getEnv('HUBSPOT_REDIRECT_URI'),
    code,
  });
  const res = await fetch(HUBSPOT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`HubSpot token exchange failed (${res.status}): ${await res.text()}`);
  return res.json();
}

export async function refreshAccessToken(refreshToken: string): Promise<HubSpotTokens> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: getEnv('HUBSPOT_CLIENT_ID'),
    client_secret: getEnv('HUBSPOT_CLIENT_SECRET'),
    refresh_token: refreshToken,
  });
  const res = await fetch(HUBSPOT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`HubSpot token refresh failed (${res.status}): ${await res.text()}`);
  return res.json();
}