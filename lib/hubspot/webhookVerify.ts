import crypto from 'crypto';

const MAX_TIMESTAMP_AGE_MS = 5 * 60 * 1000;

export function verifyHubspotSignature(params: {
  method: string;
  uri: string;
  rawBody: string;
  signatureHeader: string | null;
  timestampHeader: string | null;
}): boolean {
  const { method, uri, rawBody, signatureHeader, timestampHeader } = params;
  if (!signatureHeader || !timestampHeader) return false;

  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) return false;
  if (Math.abs(Date.now() - timestamp) > MAX_TIMESTAMP_AGE_MS) return false;

  const clientSecret = process.env.HUBSPOT_CLIENT_SECRET;
  if (!clientSecret) throw new Error('Missing HUBSPOT_CLIENT_SECRET');

  const sourceString = `${method.toUpperCase()}${uri}${rawBody}${timestamp}`;
  const expected = crypto.createHmac('sha256', clientSecret).update(sourceString).digest('base64');

  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(signatureHeader);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}