
const { Redis } = require('@upstash/redis');
const { createClient } = require('@supabase/supabase-js');
const dns = require('dns').promises;
require('dotenv').config({ path: '.env.local' });

// Node 20 WebSocket polyfill
global.WebSocket = require('ws');

// Connect securely using environment variables
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Email Validation Engine
async function validateEmail(email, mode) {
  const result = {
    email,
    syntax_valid: false,
    mx_valid: false,
    not_disposable: true,
    not_role_based: true,
    status: 'Undeliverable'
  };

  if (!email) return result;

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) return result;
  result.syntax_valid = true;

  const domain = email.split('@')[1];
  try {
    const mxRecords = await dns.resolveMx(domain);
    if (mxRecords && mxRecords.length > 0) {
      result.mx_valid = true;
      result.status = 'Deliverable';
    }
  } catch (err) {
    result.mx_valid = false;
  }

  return result;
}

// Main Polling Loop
let consecutiveErrors = 0;
const BASE_DELAY_MS = 5000;
const MAX_DELAY_MS = 5 * 60 * 1000; // cap at 5 minutes between retries

async function startWorker() {
  console.log('🚀 Worker running. Checking Upstash queue every 10 seconds...');

  while (true) {
    try {
      // 1. Check for tasks
      const task = await redis.rpop('tasks');
      consecutiveErrors = 0; // any successful Redis call resets the backoff

      if (!task) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
        continue;
      }

      // 2. Parse the task data securely
      let parsedTask;
      try {
        parsedTask = typeof task === 'string' ? JSON.parse(task) : task;
      } catch (e) {
        console.error('Skipping invalid task data format.');
        continue;
      }

      const { jobId, email, mode } = parsedTask;
      console.log(`Processing: ${email} for Job: ${jobId}`);

      // 3. Verify the email
      const validation = await validateEmail(email, mode);

      // 4. Save result to Upstash
      await redis.lpush(`results:${jobId}`, JSON.stringify(validation));

      // 5. Calculate Progress Percentage
      const processedCount = await redis.incr(`job:${jobId}:processed`);
      const totalCountStr = await redis.get(`job:${jobId}:total`);
      const totalCount = parseInt(totalCountStr || '1', 10);
      const progressPercent = Math.min(Math.round((processedCount / totalCount) * 100), 100);

      // 6. Update UI and Handle Completion
      if (progressPercent >= 100) {
        const { error } = await supabase.from('jobs').update({ status: 'COMPLETED', progress_percentage: 100 }).eq('id', jobId);
        if (error) console.error('DB Update Error:', error.message);

        await redis.expire(`results:${jobId}`, 86400); // Vanish in 24 hrs
        await redis.del(`job:${jobId}:processed`);
        await redis.del(`job:${jobId}:total`);

        console.log(`✅ Job ${jobId} finished. Data will vanish in 24 hours.`);
      } else {
        const { error } = await supabase.from('jobs').update({ progress_percentage: progressPercent }).eq('id', jobId);
        if (error) console.error('DB Update Error:', error.message);
      }

    } catch (loopError) {
      consecutiveErrors++;
      const delay = Math.min(BASE_DELAY_MS * (2 ** (consecutiveErrors - 1)), MAX_DELAY_MS);
      console.error(`🚨 Worker Loop Error (attempt ${consecutiveErrors}, retrying in ${Math.round(delay / 1000)}s):`, loopError.message);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

startWorker();
