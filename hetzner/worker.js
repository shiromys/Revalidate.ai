'use strict';

/**
 * Bulk validation worker (ticket S-7). This is the ONLY bulk worker.
 *
 * It pops tasks from the Redis list `tasks`. Each task is JSON:
 *   { jobId, email, mode }   where mode is 'basic' or 'advanced'
 * (the web app writes 'advanced' for the "Full Deep AI" option).
 *
 * Checks done, per mode (same rules as the single check in
 * app/api/verify-single/route.ts):
 *
 *   basic     1. email format
 *             2. mail server (MX records)
 *             3. temporary email (disposable domain list)
 *             4. personal vs shared inbox (role prefix list)
 *             No SMTP handshake.
 *
 *   advanced  checks 1-4, plus
 *             5. SMTP mailbox check, with retries (1 s, 3 s, 9 s) when the
 *                mail server answers with a greylist code (421, 450, 451).
 *                If it is still greylisted after the retries the result is
 *                status "Unknown" (reason "Greylisted - retry later").
 *
 * Statuses written to results:{jobId} (same words the single check uses):
 *   Deliverable, Undeliverable, Risky (Temporary Email), Unknown
 *
 * Job rows in Supabase `jobs` are written only:
 *   - every PROGRESS_EVERY emails (progress_percentage), and
 *   - once when the job is finished (status COMPLETED, 100).
 *
 * Run: node worker.js   (PM2 process name: email-worker)
 */

// ---------------------------------------------------------------------------
// Lists. Same built-in defaults as app/api/verify-single/route.ts, and the
// same optional environment variable names, so bulk and single agree.
// ---------------------------------------------------------------------------
const DISPOSABLE_DOMAINS = new Set(
  (process.env.DISPOSABLE_DOMAINS
    ? process.env.DISPOSABLE_DOMAINS.split(',').map((d) => d.trim().toLowerCase())
    : [
        'mailinator.com',
        '10minutemail.com',
        'guerrillamail.com',
        'yopmail.com',
        'tempmail.com',
        'burnermail.io',
        'temp-mail.org',
        'throwaway.email',
      ]
  ).filter((d) => d.length > 0)
);

const ROLE_PREFIXES = new Set(
  (process.env.ROLE_EMAIL_PREFIXES
    ? process.env.ROLE_EMAIL_PREFIXES.split(',').map((r) => r.trim().toLowerCase())
    : [
        'admin',
        'support',
        'info',
        'sales',
        'contact',
        'jobs',
        'marketing',
        'billing',
        'help',
        'team',
        'office',
        'noreply',
        'no-reply',
      ]
  ).filter((r) => r.length > 0)
);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const CONCURRENCY = 3; // emails checked at the same time (replaces the old 3 separate workers)
const MIN_IDLE_POLL_MS = 3000; // first wait after the queue turns out to be empty
const MAX_IDLE_POLL_MS = 30000; // longest wait while the queue stays empty (keeps Upstash usage low)
const PROGRESS_EVERY = 50; // write jobs.progress_percentage every N emails
const RESULT_TTL_SECONDS = 86400; // results vanish 24 h after the job finishes
const COUNTER_TTL_SECONDS = 90000; // same lifetime the app gives job:{id}:pending
const BACKOFF_DELAYS_MS = [1000, 3000, 9000]; // greylist retries
const GREYLIST_CODES = [421, 450, 451];
const BASE_ERROR_DELAY_MS = 5000;
const MAX_ERROR_DELAY_MS = 5 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Idle waits double each time the queue is empty (3 s, 6 s, 12 s, 24 s, then 30 s)
// and start again at 3 s as soon as a task arrives. Every look at the queue is
// one Upstash command, and the free plan allows 500,000 a month.
function nextIdleDelay(previous) {
  if (!previous) return MIN_IDLE_POLL_MS;
  return Math.min(previous * 2, MAX_IDLE_POLL_MS);
}

// ---------------------------------------------------------------------------
// SMTP handshake (unchanged from the previous proof-worker.cjs)
// ---------------------------------------------------------------------------
function checkSMTP(mxHost, email, localAddress = null) {
  const net = require('net');
  return new Promise((resolve) => {
    const socket = net.createConnection({
      port: 25,
      host: mxHost,
      localAddress: localAddress || undefined,
    });

    let stage = 'CONNECT';
    let responseBuffer = '';

    socket.setTimeout(10000); // 10 s socket timeout

    socket.on('data', (data) => {
      responseBuffer += data.toString();

      if (!responseBuffer.endsWith('\r\n')) return;

      const lines = responseBuffer.trim().split('\r\n');
      const lastLine = lines[lines.length - 1];
      const code = parseInt(lastLine.slice(0, 3), 10);
      responseBuffer = '';

      if (stage === 'CONNECT') {
        if (code >= 400) return resolve({ code, msg: lastLine });
        socket.write('HELO revalidate.ai\r\n');
        stage = 'HELO';
      } else if (stage === 'HELO') {
        if (code >= 400) return resolve({ code, msg: lastLine });
        socket.write('MAIL FROM:<verify@revalidate.ai>\r\n');
        stage = 'MAIL';
      } else if (stage === 'MAIL') {
        if (code >= 400) return resolve({ code, msg: lastLine });
        socket.write(`RCPT TO:<${email}>\r\n`);
        stage = 'RCPT';
      } else if (stage === 'RCPT') {
        socket.write('QUIT\r\n');
        socket.end();
        return resolve({ code, msg: lastLine });
      }
    });

    socket.on('error', (err) => resolve({ code: 599, msg: err.message }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ code: 598, msg: 'Timeout' });
    });
  });
}

function defaultDeps() {
  const dns = require('dns').promises;
  return {
    resolveMx: (domain) => dns.resolveMx(domain),
    smtpCheck: checkSMTP,
    sleep,
  };
}

// ---------------------------------------------------------------------------
// One email -> one result. `mode` decides how deep the check goes.
// ---------------------------------------------------------------------------
async function validateEmail(email, mode, deps = defaultDeps()) {
  const isBasic = mode === 'basic'; // anything else is treated as the full check

  const rawEmail = typeof email === 'string' ? email : '';
  const normalized = rawEmail.toLowerCase().trim();
  const atIndex = normalized.indexOf('@');
  const prefix = atIndex >= 0 ? normalized.slice(0, atIndex) : '';
  const lowerDomain = atIndex >= 0 ? normalized.slice(atIndex + 1) : '';

  // Checks 3 and 4 (both modes). Same rules as the single check.
  const isDisposable = lowerDomain ? DISPOSABLE_DOMAINS.has(lowerDomain) : false;
  const isRoleBased = prefix ? ROLE_PREFIXES.has(prefix) : false;

  const result = {
    email,
    syntax_valid: false,
    mx_valid: false,
    not_disposable: !isDisposable,
    not_role_based: !isRoleBased,
    status: 'Undeliverable',
    reason: 'Invalid Syntax',
  };

  // Check 1: format
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(rawEmail)) return result;
  result.syntax_valid = true;

  // Check 2: mail server
  const domain = rawEmail.split('@')[1];
  let mxRecords = [];
  try {
    mxRecords = await deps.resolveMx(domain);
    if (!mxRecords || mxRecords.length === 0) throw new Error('No MX records');
    mxRecords = [...mxRecords].sort((a, b) => a.priority - b.priority);
    result.mx_valid = true;
  } catch (dnsErr) {
    result.mx_valid = false;
    result.reason = 'Missing MX Records';
    return result;
  }

  // Basic mode stops here: no SMTP handshake.
  if (isBasic) {
    result.status = isDisposable ? 'Risky (Temporary Email)' : 'Deliverable';
    result.reason = isDisposable ? 'Temporary Email' : 'Valid Email Address';
    return result;
  }

  // Check 5 (full mode only): SMTP mailbox check with greylist retries
  const outboundIPs = process.env.OUTBOUND_IPS ? process.env.OUTBOUND_IPS.split(',') : [null];
  const chosenIP = outboundIPs[Math.floor(Math.random() * outboundIPs.length)];

  result.reason = 'Unknown';

  for (let i = 0; i < Math.min(mxRecords.length, 2); i++) {
    const mxHost = mxRecords[i].exchange;
    let attempt = 0;

    while (attempt <= BACKOFF_DELAYS_MS.length) {
      const smtpRes = await deps.smtpCheck(mxHost, rawEmail, chosenIP);
      const code = smtpRes.code;

      if (GREYLIST_CODES.includes(code)) {
        if (attempt < BACKOFF_DELAYS_MS.length) {
          await deps.sleep(BACKOFF_DELAYS_MS[attempt]);
          attempt++;
          continue;
        }
        // Still greylisted after every retry: we do not know. Say so.
        result.status = 'Unknown';
        result.reason = `Greylisted - retry later (${code})`;
        return result;
      }

      if (code === 250) {
        result.status = isDisposable ? 'Risky (Temporary Email)' : 'Deliverable';
        result.reason = isDisposable ? 'Temporary Email' : 'Inbox Exists';
        return result;
      }

      result.status = 'Undeliverable';
      result.reason = `SMTP Code ${code}: ${smtpRes.msg}`;
      return result;
    }
  }

  result.reason = 'All MX options failed connection';
  return result;
}

// ---------------------------------------------------------------------------
// Job bookkeeping. Writes to Supabase `jobs` are rare on purpose.
// ---------------------------------------------------------------------------
function createProcessor({ redis, supabase, validate = validateEmail, log = console, sleepFn = sleep }) {
  const totalCache = new Map(); // jobId -> total number of emails

  // The app stores the total once, as job:{id}:pending, and never changes it.
  // If that key has expired, fall back to jobs.email_count (one read per job).
  // The lookup is shared (cached as a promise) so emails checked at the same
  // moment at the start of a job make one lookup, not several.
  function getTotal(jobId) {
    if (!totalCache.has(jobId)) {
      const lookup = (async () => {
        const pendingRaw = await redis.get(`job:${jobId}:pending`);
        if (pendingRaw !== null && pendingRaw !== undefined && Number(pendingRaw) > 0) {
          return Number(pendingRaw);
        }
        const { data, error } = await supabase
          .from('jobs')
          .select('email_count')
          .eq('id', jobId)
          .maybeSingle();
        if (!error && data && Number(data.email_count) > 0) return Number(data.email_count);
        return null;
      })();
      totalCache.set(jobId, lookup);
      // Do not remember a failed or empty lookup: try again on the next email.
      lookup.then(
        (total) => {
          if (total === null) totalCache.delete(jobId);
        },
        () => totalCache.delete(jobId)
      );
    }
    return totalCache.get(jobId);
  }

  async function updateJob(jobId, fields) {
    // Try up to 3 times: the final COMPLETED write happens only once now.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { error } = await supabase.from('jobs').update(fields).eq('id', jobId);
      if (!error) return true;
      log.error(`DB Update Error (attempt ${attempt}/3) for job ${jobId}:`, error.message);
      if (attempt < 3) await sleepFn(1000 * attempt);
    }
    return false;
  }

  async function handleTask(rawTask) {
    let task;
    try {
      task = typeof rawTask === 'string' ? JSON.parse(rawTask) : rawTask;
    } catch (e) {
      log.error('Skipping invalid task data format.');
      return;
    }
    if (!task || !task.jobId) {
      log.error('Skipping task without a jobId.');
      return;
    }

    const { jobId, email, mode } = task;

    let validation;
    try {
      validation = await validate(email, mode === 'basic' ? 'basic' : 'advanced');
    } catch (err) {
      // Never lose an email: record it as unknown so the job can still finish.
      log.error(`Check failed for ${email} (job ${jobId}):`, err && err.message);
      validation = {
        email,
        syntax_valid: true,
        mx_valid: false,
        not_disposable: true,
        not_role_based: true,
        status: 'Unknown',
        reason: 'Check failed - retry later',
      };
    }

    await redis.lpush(`results:${jobId}`, JSON.stringify(validation));

    const processed = await redis.incr(`job:${jobId}:processed`);
    if (processed === 1) await redis.expire(`job:${jobId}:processed`, COUNTER_TTL_SECONDS);

    const total = await getTotal(jobId);
    if (!total) return; // cannot tell how far along we are; the app tracks progress from Redis

    if (processed === total) {
      await updateJob(jobId, { status: 'COMPLETED', progress_percentage: 100 });
      await redis.expire(`results:${jobId}`, RESULT_TTL_SECONDS);
      await redis.del(`job:${jobId}:processed`);
      totalCache.delete(jobId);
      log.log(`✅ Job ${jobId} finished (${total} emails). Results vanish in 24 hours.`);
    } else if (processed % PROGRESS_EVERY === 0) {
      const percent = Math.min(Math.round((processed / total) * 100), 99);
      await updateJob(jobId, { progress_percentage: percent });
    }
  }

  return { handleTask, getTotal };
}

// ---------------------------------------------------------------------------
// Main loop: one polling loop, up to CONCURRENCY emails in flight.
// ---------------------------------------------------------------------------
async function startWorker() {
  require('dotenv').config({ path: '.env.local' });
  global.WebSocket = require('ws'); // Node 20 WebSocket polyfill (as before)

  const { Redis } = require('@upstash/redis');
  const { createClient } = require('@supabase/supabase-js');

  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
  });
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const processor = createProcessor({ redis, supabase });

  let active = 0;
  let stopping = false;
  let consecutiveErrors = 0;
  let idleDelay = 0;

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping: finishing the emails already in progress...');
    const startedAt = Date.now();
    while (active > 0 && Date.now() - startedAt < 20000) await sleep(200);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(
    `🚀 Bulk worker running (up to ${CONCURRENCY} emails at once, idle check every ${MIN_IDLE_POLL_MS / 1000}s, slowing to ${MAX_IDLE_POLL_MS / 1000}s when the queue stays empty).`
  );

  while (!stopping) {
    try {
      if (active >= CONCURRENCY) {
        await sleep(50);
        continue;
      }

      const task = await redis.rpop('tasks');
      consecutiveErrors = 0;

      if (!task) {
        idleDelay = nextIdleDelay(idleDelay);
        await sleep(idleDelay);
        continue;
      }

      idleDelay = 0;
      active++;
      processor
        .handleTask(task)
        .catch((err) => console.error('🚨 Task error:', err && err.message))
        .finally(() => {
          active--;
        });
    } catch (loopError) {
      consecutiveErrors++;
      const delay = Math.min(BASE_ERROR_DELAY_MS * 2 ** (consecutiveErrors - 1), MAX_ERROR_DELAY_MS);
      console.error(
        `🚨 Worker Loop Error (attempt ${consecutiveErrors}, retrying in ${Math.round(delay / 1000)}s):`,
        loopError.message
      );
      await sleep(delay);
    }
  }
}

module.exports = {
  validateEmail,
  createProcessor,
  nextIdleDelay,
  DISPOSABLE_DOMAINS,
  ROLE_PREFIXES,
  PROGRESS_EVERY,
  MIN_IDLE_POLL_MS,
  MAX_IDLE_POLL_MS,
};

if (require.main === module) {
  startWorker();
}