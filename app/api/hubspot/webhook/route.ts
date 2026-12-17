import { NextResponse } from 'next/server';
import { verifyHubspotSignature } from '@/lib/hubspot/webhookVerify';
import { getValidConnection, getContactEmail, updateContactValidationStatus } from '@/lib/hubspot/client';
import { validateEmailBasic } from '@/lib/validators/validateEmail';
import { spendBasicCredits } from '@/lib/credits';

interface HubspotWebhookEvent {
  portalId: number;
  objectId: number;
  subscriptionType: string;
  propertyName?: string;
  propertyValue?: string;
}

export async function POST(request: Request) {
  const rawBody = await request.text();

  const signatureOk = verifyHubspotSignature({
    method: request.method,
    uri: request.url,
    rawBody,
    signatureHeader: request.headers.get('x-hubspot-signature-v3'),
    timestampHeader: request.headers.get('x-hubspot-request-timestamp'),
  });
  if (!signatureOk) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });

  let events: HubspotWebhookEvent[];
  try {
    events = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  for (const event of events) {
    try {
      await handleEvent(event);
    } catch (err) {
      console.error('Failed to process HubSpot webhook event:', event, err);
    }
  }

  return NextResponse.json({ received: true });
}

async function handleEvent(event: HubspotWebhookEvent) {
  const isCreation = event.subscriptionType === 'contact.creation';
  const isEmailChange = event.subscriptionType === 'contact.propertyChange' && event.propertyName === 'email';
  if (!isCreation && !isEmailChange) return;

  const connection = await getValidConnection(event.portalId);
  const email = isEmailChange ? event.propertyValue ?? null : await getContactEmail(connection.access_token, String(event.objectId));
  if (!email) return;

  const allowed = await spendBasicCredits(connection.revalidate_user_id, 1);
  if (!allowed) {
    await updateContactValidationStatus(connection.access_token, String(event.objectId), 'Validation skipped (limit reached)');
    return;
  }

  const result = await validateEmailBasic(email);
  await updateContactValidationStatus(connection.access_token, String(event.objectId), result.customStatus);
}