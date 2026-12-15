/**
 * Generates and persists a real Nexus Support API key against whatever
 * Supabase project your .env.local / shell environment points at.
 *
 * Run it from the project root with your real production/staging secrets
 * loaded (SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL) — the raw
 * key is only ever printed here, once, and is NOT recoverable afterward.
 *
 * Usage:
 *   npm run nexus:generate-key -- --env=staging
 *   npm run nexus:generate-key -- --env=production --scopes=tickets:read,tickets:write,messages:write,users:read
 *   npm run nexus:generate-key -- --env=staging --ip=203.0.113.10
 *
 * Requires the migration in supabase/migrations/20261118_nexus_support_api.sql
 * to have been run against the target project first.
 */
import * as dotenv from 'dotenv';
import * as path from 'path';
import { createApiKey } from '../lib/nexus/apiKeys';
import { DEFAULT_SUPPORT_SCOPES, sanitizeScopes } from '../lib/nexus/scopes';

dotenv.config({ path: path.resolve(__dirname, '../.env.local') });

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const match = args.find((a) => a.startsWith(`--${flag}=`));
    return match ? match.split('=').slice(1).join('=') : undefined;
  };
  return {
    environment: (get('env') === 'production' ? 'production' : 'staging') as 'staging' | 'production',
    scopes: get('scopes')?.split(',').map((s) => s.trim()),
    allowedIp: get('ip') || null,
  };
}

async function main() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error(
      '❌ Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. ' +
        'Set them in .env.local (or your shell) for the target project before running this.'
    );
    process.exit(1);
  }

  const { environment, scopes, allowedIp } = parseArgs();
  const resolvedScopes = sanitizeScopes(scopes ?? DEFAULT_SUPPORT_SCOPES);

  if (environment === 'production') {
    console.warn(
      '⚠️  Generating a PRODUCTION key. Per the integration spec: do not hand this to the ' +
        'Nexus team until the staging key has passed testing.'
    );
  }

  const { rawKey, row } = await createApiKey({
    environment,
    scopes: resolvedScopes,
    allowedIp,
    createdBy: 'cli-script',
  });

  console.log('\n✅ Nexus Support API key created.\n');
  console.log(`   Environment : ${row.environment}`);
  console.log(`   Scopes      : ${row.scopes.join(', ')}`);
  console.log(`   Key id      : ${row.id}`);
  console.log(`   Prefix      : ${row.key_prefix}\n`);
  console.log('   RAW KEY (shown once — save it to a password manager now):\n');
  console.log(`   ${rawKey}\n`);
  console.log('   Send this via your secrets tool, never by email or chat (spec section 7).\n');
}

main()
  .catch((err) => {
    console.error('❌ Failed to generate key:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => process.exit(0));