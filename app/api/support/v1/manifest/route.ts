import { NextRequest, NextResponse } from 'next/server';
import { withNexusAuth } from '@/lib/nexus/auth';
import { getAppUrl } from '@/lib/nexus/mappers';

export const dynamic = 'force-dynamic';

/**
 * GET /api/support/v1/manifest (spec v4, section 9 — new, required).
 * "The app describing itself: name, what to call its users, which parts
 * it offers, its sections and links." The Nexus reads this on every
 * health check and draws the UI from it — no scope beyond a valid key,
 * same as /health, since this is just self-description, not user data.
 *
 * `capabilities` here must always match GET /health's capabilities
 * object exactly (both are hand-maintained — there's no single source
 * of truth to derive them from in this codebase, so keep them in sync
 * whenever a capability changes).
 *
 * `sections` lists the two sections GET /users/{id}/sections actually
 * returns (see that route) — ids and layouts must match exactly.
 */
export async function GET(req: NextRequest) {
  return withNexusAuth(req, null, async () => {
    return NextResponse.json({
      app_name: 'Revalidate.ai',
      user_label: 'account',
      spec_version: '1',
      capabilities: {
        billing: true,
        activity: true,
        sections: true,
        actions: true,
      },
      sections: [
        { id: 'usage_credits', title: 'Usage & Credits', layout: 'summary' },
        { id: 'recent_jobs', title: 'Recent Verification Jobs', layout: 'table' },
      ],
      admin_url: `${getAppUrl()}/admin`,
      status_page_url: null,
    });
  });
}