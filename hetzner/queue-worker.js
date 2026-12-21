require('dotenv').config();
const { Redis } = require('@upstash/redis');
const { createClient } = require('@supabase/supabase-js');
const dns = require('dns').promises;

// --- INITIALIZE CONNECTIONS ---
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// --- VALIDATION LOGIC ---
async function validateEmailDeep(email) {
    try {
        // 1. Basic Syntax Check
        const syntaxRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!syntaxRegex.test(email)) {
            return { overallStatus: 'INVALID', syntax: false, mx: false, notDisposable: true, notRole: true, accuracy: 100 };
        }

        // 2. Domain & MX Record Check
        const domain = email.split('@')[1];
        const records = await dns.resolveMx(domain);
        
        if (!records || records.length === 0) {
             return { overallStatus: 'INVALID', syntax: true, mx: false, notDisposable: true, notRole: true, accuracy: 100 };
        }
        
        // Return valid if syntax and MX pass (Add SMTP/Disposable logic here if needed)
        return { overallStatus: 'VALID', syntax: true, mx: true, notDisposable: true, notRole: true, accuracy: 99 };
        
    } catch (error) {
         // If DNS fails or domain doesn't exist
         return { overallStatus: 'INVALID', syntax: true, mx: false, notDisposable: true, notRole: true, accuracy: 100 };
    }
}

// --- THE MAIN QUEUE PROCESSOR ---
async function processQueue() {
  console.log('🚀 Upgraded Bulk Worker Started! Watching Upstash...');

  while (true) {
    try {
      // 1. Check for a task
      const data = await redis.rpop('tasks');

      if (data) {
        // --- WE HAVE WORK TO DO ---
        const job = typeof data === 'string' ? JSON.parse(data) : data;
        console.log(`\n🛠️ Analyzing: ${job.email}`);

        const result = await validateEmailDeep(job.email);
        
        const finalData = JSON.stringify({ 
            email: job.email, 
            status: result.overallStatus,
            syntax: result.syntax,
            mx: result.mx,
            notDisposable: result.notDisposable,
            notRole: result.notRole,
            accuracy: result.accuracy
        });
        
        // Push result and increment progress
        await redis.lpush(`results:${job.jobId}`, finalData);
        const currentProgress = await redis.incr(`progress:${job.jobId}`);
        const totalExpected = parseInt(job.totalEmails, 10);

        // Auto-delete data after 24 hours (86400 seconds)
        await redis.expire(`results:${job.jobId}`, 86400);
        await redis.expire(`progress:${job.jobId}`, 86400);

        // If this was the last email, update Supabase!
        if (currentProgress === totalExpected) {
            console.log(`🎉 Job ${job.jobId} Complete! Marking in Supabase...`);
            await supabase.from('jobs').update({ status: 'COMPLETED', progress_percentage: 100 }).eq('id', job.jobId);
        }
        
        // DO NOT SLEEP HERE! We process the next email instantly.
        
      } else {
        // --- QUEUE IS EMPTY ---
        // Sleep for 10 seconds to save Upstash credits!
        await new Promise((r) => setTimeout(r, 10000));
      }
    } catch (err) {
      console.error('❌ Error:', err.message);
      // If there's a network error, sleep for 5 seconds so we don't spam errors
      await new Promise((r) => setTimeout(r, 5000)); 
    }
  }
}

// Start the worker loop
processQueue();
