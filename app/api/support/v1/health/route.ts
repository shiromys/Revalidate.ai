import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/support/v1/health
 * Spec v3, section 3: "Returns OK when the API is up, and which optional
 * parts the app offers (capabilities, see below). Used for monitoring."
 * Still requires a valid key (so this isn't a fully open endpoint), but no
 * scope beyond simply holding a valid, non-revoked Nexus key.
 *
 * Capabilities reported here must match what's actually wired up, and
 * must match GET /manifest's capabilities object exactly (spec section 9):
 *   - billing: true   — GET /users/{id}/billing(/events) are built (gated
 *     on billing:read).
 *   - activity: true  — GET /users/{id}/activity is built (gated on
 *     activity:read).
 *   - sections: true  — GET /users/{id}/sections is built (spec section
 *     9): "Usage & Credits" and "Recent Verification Jobs" for this app.
 *   - actions: true    — POST /users/{id}/actions is built, both
 *     resend_verification and send_password_reset actually work (see
 *     that route for why those are the only two implemented).
 */
export async function GET(req: NextRequest) {
  return withNexusAuth(req, null, async () => {
    return NextResponse.json({
      status: 'ok',
      time: new Date().toISOString(),
      capabilities: {
        billing: true,
        activity: true,
        sections: true,
        actions: true,
      },
    });
  });
}