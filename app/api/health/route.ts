import { NextResponse } from 'next/server';
import { Redis } from '@upstash/redis';
import { supabaseAdmin } from '@/lib/supabase/admin';

// Always run live: a cached "ok" would hide a real outage.
export const dynamic = 'force-dynamic';

type ServiceStatus = { status: 'up' | 'down'; latencyMs: number };

const CHECK_TIMEOUT_MS = 3000;

// Runs one check, measures how long it took and never throws.
async function timedCheck(check: () => Promise<boolean>): Promise<ServiceStatus> {
  const started = Date.now();
  try {
    const ok = await Promise.race<boolean>([
      check(),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CHECK_TIMEOUT_MS)),
    ]);
    return { status: ok ? 'up' : 'down', latencyMs: Date.now() - started };
  } catch {
    return { status: 'down', latencyMs: Date.now() - started };
  }
}

export async function GET(): Promise<NextResponse> {
  // 1. Database: the cheapest possible read (one id, one row) with the service
  //    client, so row-level security cannot hide the result.
  const database = await timedCheck(async () => {
    const { error } = await supabaseAdmin.from('profiles').select('id').limit(1);
    return !error;
  });

  // 2. Redis: a single PING (1 command).
  const redis = await timedCheck(async () => {
    const client = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL as string,
      token: process.env.UPSTASH_REDIS_REST_TOKEN as string,
    });
    const reply = await client.ping();
    return reply === 'PONG';
  });

  const healthy = database.status === 'up' && redis.status === 'up';

  // Public endpoint: only up/down and timings. No counts, no error text.
  return NextResponse.json(
    {
      status: healthy ? 'ok' : 'down',
      database,
      redis,
      checkedAt: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    }
  );
}