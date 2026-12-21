const { Redis } = require('@upstash/redis');
const { createClient } = require('@supabase/supabase-js');
const dns = require('dns').promises;
const net = require('net');
require('dotenv').config({ path: '.env.local' });

global.WebSocket = require('ws');

// =========================================================================
// 🛠️ LIVE SIMULATION FLAG FOR YOUR SIR
// Set to true: Forces a 451 Greylist loop on the first try of EVERY email.
// Set to false: Normal live production validation mode.
const MOCK_GREYLIST_TEST = false; 
// =========================================================================

// Connect securely using environment variables
const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

/**
 * Executes a raw SMTP handshake checking for Greylisting responses.
 * Implements Rule: Full 3-digit SMTP response code parser
 */
function checkSMTP(mxHost, email, localAddress = null) {
    return new Promise((resolve) => {
        const socket = net.createConnection({
            port: 25,
            host: mxHost,
            localAddress: localAddress || undefined
        });

        let stage = 'CONNECT';
        let responseBuffer = '';

        socket.setTimeout(10000); // 10s socket timeout

        socket.on('data', (data) => {
            responseBuffer += data.toString();
            
            if (!responseBuffer.endsWith('\r\n')) return;
            
            const lines = responseBuffer.trim().split('\r\n');
            const lastLine = lines[lines.length - 1];
            const code = parseInt(lastLine.slice(0, 3), 10); // 3-digit status code parser
            responseBuffer = ''; 

            if (stage === 'CONNECT') {
                if (code >= 400) return resolve({ code, msg: lastLine });
                socket.write(`HELO revalidate.ai\r\n`);
                stage = 'HELO';
            } else if (stage === 'HELO') {
                if (code >= 400) return resolve({ code, msg: lastLine });
                socket.write(`MAIL FROM:<verify@revalidate.ai>\r\n`);
                stage = 'MAIL';
            } else if (stage === 'MAIL') {
                if (code >= 400) return resolve({ code, msg: lastLine });
                socket.write(`RCPT TO:<${email}>\r\n`);
                stage = 'RCPT';
            } else if (stage === 'RCPT') {
                socket.write(`QUIT\r\n`);
                socket.end();
                return resolve({ code, msg: lastLine });
            }
        });

        socket.on('error', (err) => resolve({ code: 599, msg: err.message }));
        socket.on('timeout', () => { socket.destroy(); resolve({ code: 598, msg: 'Timeout' }); });
    });
}

/**
 * Core validation coordinator logic.
 * Implements: MX Priority Fallback, Retry loops, and Exponential Backoff tracking.
 */
async function validateEmail(email) {
    const result = {
        email,
        syntax_valid: true,
        mx_valid: false,
        not_disposable: true,
        not_role_based: true,
        status: 'Undeliverable',
        reason: 'Unknown'
    };

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        result.syntax_valid = false;
        return result;
    }

    const domain = email.split('@')[1];
    let mxRecords = [];

    try {
        mxRecords = await dns.resolveMx(domain);
        if (!mxRecords || mxRecords.length === 0) throw new Error('No MX records');
        mxRecords.sort((a, b) => a.priority - b.priority); // MX Priority Sorting
        result.mx_valid = true;
    } catch (dnsErr) {
        result.mx_valid = false;
        result.reason = 'Missing MX Records';
        return result;
    }

    const outboundIPs = process.env.OUTBOUND_IPS ? process.env.OUTBOUND_IPS.split(',') : [null];
    const chosenIP = outboundIPs[Math.floor(Math.random() * outboundIPs.length)];

    // Rule: Exponential Backoff sequence definitions (1s, 3s, 9s)
    const backoffDelays = [1000, 3000, 9000]; 
    
    // Rule: MX Fallback loop (Try primary MX1, if fails, try fallback MX2)
    for (let i = 0; i < Math.min(mxRecords.length, 2); i++) {
        const mxHost = mxRecords[i].exchange;
        let attempt = 0;

        while (attempt <= backoffDelays.length) {
            console.log(`📡 [ANTI-GREYLIST PROOF] Connecting to ${mxHost} for email: ${email} (Attempt ${attempt + 1})`);
            
            let smtpRes = await checkSMTP(mxHost, email, chosenIP);
            
            // 🛠️ MOCK INJECTION: Simulates a greylist response on the primary attempt
            if (MOCK_GREYLIST_TEST && attempt === 0) {
                console.log(`⚙️ [ANTI-GREYLIST PROOF] Simulating a defensive server block! Forcing code 451.`);
                smtpRes = { code: 451, msg: "451 4.7.1 Greylisting enabled, try again later" };
            }

            const code = smtpRes.code;
            console.log(`📩 [ANTI-GREYLIST PROOF] Server returned SMTP Code: ${code}`);

            // Rule: Identify Greylisting codes (421, 450, 451)
            if (code === 421 || code === 450 || code === 451) {
                if (attempt < backoffDelays.length) {
                    const delay = backoffDelays[attempt];
                    console.log(`⏳ [ANTI-GREYLIST PROOF] Greylist Code ${code} detected! Activating Backoff Rule: Waiting ${delay / 1000} seconds before retrying...`);
                    await new Promise(r => setTimeout(r, delay));
                    attempt++;
                    continue; // Rerun loop with active backoff calculation
                } else {
                    result.status = 'Risky';
                    result.reason = `Greylist Timeout (${code})`;
                    return result;
                }
            }

            // Normal deliverable handle paths
            if (code === 250) {
                result.status = 'Deliverable';
                result.reason = 'Inbox Exists';
                return result;
            } else {
                result.status = 'Undeliverable';
                result.reason = `SMTP Code ${code}: ${smtpRes.msg}`;
                return result;
            }
        }
    }

    result.reason = 'All MX options failed connection';
    return result;
}

// Main Polling Loop with Frontend Sync Integrations
async function startWorker() {
    console.log('🚀 Standalone Proof Engine Active with Frontend Syncing.');
    if (MOCK_GREYLIST_TEST) {
        console.log('⚠️⚠️ TEST MODE ACTIVE: Will simulate greylisting behavior on the first try of every email.');
    }

    while (true) {
        try {
            const task = await redis.rpop('tasks');

            if (!task) {
                await new Promise((resolve) => setTimeout(resolve, 3000));
                continue;
            }

            const { jobId, email } = typeof task === 'string' ? JSON.parse(task) : task;
            console.log(`\n⏳ Processing Task: ${email} for Job Pipeline: ${jobId}`);

            // 1. Run the validation engine logic
            const validation = await validateEmail(email);

            // 2. Save individual outcome back to Upstash results stack
            await redis.lpush(`results:${jobId}`, JSON.stringify(validation));

            // 3. Calculate progress tracker variables
            const processedCount = await redis.incr(`job:${jobId}:processed`);
            const totalCountStr = await redis.get(`job:${jobId}:total`);
            const totalCount = parseInt(totalCountStr || '1', 10);
            const progressPercent = Math.min(Math.round((processedCount / totalCount) * 100), 100);

            // 4. Update Database statuses to reflect progress instantly to UI components
            if (progressPercent >= 100) {
                await supabase.from('jobs').update({ status: 'COMPLETED', progress_percentage: 100 }).eq('id', jobId);
                await redis.expire(`results:${jobId}`, 86400); // 24hr lifetime
                await redis.del(`job:${jobId}:processed`);
                await redis.del(`job:${jobId}:total`);
                console.log(`✅ Finished handling task for ${email}. Job ${jobId} completely finished and updated in Supabase.`);
            } else {
                await supabase.from('jobs').update({ progress_percentage: progressPercent }).eq('id', jobId);
                console.log(`✅ Finished handling task for ${email}. Progress updated to ${progressPercent}%.`);
            }

        } catch (loopError) {
            console.error('🚨 Engine Worker Loop Error:', loopError);
            await new Promise((resolve) => setTimeout(resolve, 3000));
        }
    }
}

startWorker();
