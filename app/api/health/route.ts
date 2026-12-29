import { NextResponse } from 'next/server';
import { Redis } from '@upstash/redis';
import { createClient } from '@supabase/supabase-js';

// Always run live: a cached "ok" would hide a real outage.
export const dynamic = 'force-dynamic';

type ServiceStatus = { status: 'up' | 'down'; latencyMs: number };

const CHECK_TIMEOUT_MS = 3000;

// Next.js can keep the answer of a server-side fetch() and hand it back later,
// which would make this check say "up" without ever asking the database.
// This fetch always goes to the network.
const liveFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, cache: 'no-store' });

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
  // 1. Database: the cheapest possible read (one id, one row) with a service
  //    client, so row-level security cannot hide the result. This client is
  //    private to the health check and always asks the database live.
  const database = await timedCheck(async () => {
    const client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.SUPABASE_SERVICE_ROLE_KEY as string,
      {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { fetch: liveFetch },
      }
    );
    const { error } = await client.from('profiles').select('id').limit(1);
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