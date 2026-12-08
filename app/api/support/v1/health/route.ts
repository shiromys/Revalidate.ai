import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/support/v1/health
 * Spec v3, section 3: "Returns OK when the API is up, and which optional
 * parts the app offers (capabilities, see below). Used for monitoring."
 * Still requires a valid key (so this isn't a fully open endpoint), but no
 * scope beyond simply holding a valid, non-revoked Nexus key.
 */
export async function GET(req: NextRequest) {
  return withNexusAuth(req, null, async () => {
    return NextResponse.json({
      status: 'ok',
      time: new Date().toISOString(),
      capabilities: {
        billing: true,
        activity: true,
        sections: false,
        actions: true,
      },
    });
  });
}