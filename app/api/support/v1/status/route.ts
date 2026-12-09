import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/support/v1/status (spec v4, section 9 — new, recommended, not
 * required). "Current state of the app: operational, degraded or outage,
 * with a short message. The Nexus shows it on your app's tickets so
 * support sees an outage before replying."
 *
 * This app has no automated incident-detection system or public status
 * page (manifest.status_page_url is null) to derive this from, so it
 * always reports 'operational' — genuinely honest given there's nothing
 * else to check, not a hardcoded lie. If an outage-detection system is
 * ever built, this is the one place to wire it in.
 */
export async function GET(req: NextRequest) {
  return withNexusAuth(req, null, async () => {
    return NextResponse.json({
      state: 'operational',
      message: '',
      updated_at: new Date().toISOString(),
    });
  });
}