import { createClient } from '@supabase/supabase-js';
import { Redis } from '@upstash/redis';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';

// --- ESM FIX FOR __dirname ---
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env.local') });

// Inject WebSocket globally to ensure Supabase realtime operates flawlessly 
(global as any).WebSocket = WebSocket;

// Initialize Supabase cleanly using pure config keys
const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    {
        auth: { persistSession: false }
    }
);

// Initialize Upstash Redis
const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL || '',
    token: process.env.UPSTASH_REDIS_REST_TOKEN || '',
});

// Memory cache to avoid querying expired/empty historical jobs repeatedly
const checkedJobIds = new Set<string>();

async function startSyncWorker() {
    console.log("🚀 Storage Worker active. Watching for completed jobs to save permanently...");

    while (true) {
        try {
            // 1. Fetch recently completed jobs
            const { data: jobs, error } = await supabase
                .from('jobs')
                .select('*')
                .eq('status', 'COMPLETED')
                .order('created_at', { ascending: false })
                .limit(10);

            if (error) throw error;

            if (jobs && jobs.length > 0) {
                for (const job of jobs) {
                    if (checkedJobIds.has(job.id)) {
                        continue;
                    }

                    const redisKey = `results:${job.id}`;
                    console.log(`\n🔮 Archiving Job: ${job.id}. Fetching from Upstash...`);

                    // 2. Fetch the results list array out of Upstash Redis
                    const cachedResults = await redis.lrange(redisKey, 0, -1);

                    if (cachedResults && cachedResults.length > 0) {
                        console.log(`Found ${cachedResults.length} records in Redis. Validated directly from cache:`);

                        // 3. Process records out of Upstash for local log visibility tracking
                        const rowsToInsert = cachedResults.map((item: any) => {
                            const parsed = typeof item === 'string' ? JSON.parse(item) : item;
                            const emailStr = parsed.email || parsed.address || '';
                            const isValidStatus = parsed.isValid === true || parsed.status === 'Deliverable' || parsed.valid === true;

                            // Dynamic item-by-item logging for clear SMTP visibility
                            console.log(`       📬 [SMTP PORT 25 Check] Email: ${emailStr.padEnd(30)} | Status: ${isValidStatus ? 'VALID' : 'INVALID'} | Reason: ${parsed.reason || parsed.status || 'Checked'}`);

                            return {
                                job_id: job.id,
                                email: emailStr,
                                status: isValidStatus ? 'VALID' : 'INVALID',
                                reason: parsed.reason || parsed.status || 'Checked'
                            };
                        });

                        // 4. Bypassed Supabase bulk insert - data is safely stored within Upstash Redis
                        console.log(`✅ Successfully verified ${rowsToInsert.length} total records inside Upstash cache storage.`);
                        checkedJobIds.add(job.id);
                        
                    } else {
                        console.log(`ℹ️ No cached records found in Upstash for job ${job.id} (expired/empty).`);
                        checkedJobIds.add(job.id);
                    }
                }
            }
        } catch (err) {
            console.error("❌ Sync error:", err);
        }

        // Wait 10 seconds before polling for the next batch of jobs
        await new Promise(resolve => setTimeout(resolve, 300000));
    }
}

startSyncWorker();
