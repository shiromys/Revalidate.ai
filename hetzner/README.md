# Hetzner services

Code that runs on the Hetzner server `Revalidate.ai-Ubuntu`, in `/root/revalidate-worker`.
Brought into Git by ticket S-2. Snapshot taken 18 Dec 2026, bulk worker replaced by ticket S-7 on 22 Dec 2026. No secrets are stored here.

This is the code as deployed. It has not been fully cleaned up. The known problems are
listed below and belong to other tickets.

## Processes

All processes run under PM2. Names and ids are from `pm2 list` on 18 Dec 2026.

| PM2 name (id) | Script | What it does |
|---|---|---|
| `api-server` (10) | `api.js` | Express API. `POST /api/verify` does the single-email SMTP check, with catch-all and accept-all-gateway detection. Called by `app/api/verify-single` through `REVALIDATE_BACKEND_URL`. |
| `email-worker` (13) | `worker.js` | **The only bulk worker** (ticket S-7). See "The bulk flow" below. |
| `sync-worker` (14) | `src/index.ts` (run with `tsx watch`) | Reads the last 10 COMPLETED jobs from Supabase and their Redis results. Stores nothing: the insert is bypassed. Loop interval is 5 minutes (ticket S-1). |

Retired by S-7 on 22 Dec 2026 (stopped in PM2, not running):

- `revalidate-email-worker` (9): a second copy of the old `worker.js`.
- `greylist-tester` (8): ran `proof-worker.cjs`. Its SMTP and greylist logic is now inside `worker.js`.

Files that are not PM2 processes:

- `proof-worker.cjs`: the old bulk worker with the SMTP check. No longer used. Kept for now so the old setup can be started again if needed. Remove in a later clean-up.
- `queue-worker.js`: a queue consumer that was never running. Uses different Redis key names and a different Supabase env var name.
- `debug-push.js`: pushes one test task into `tasks`. Run by hand only.
- `src/check-schema.ts`: one-off debug script. It writes a test row to a `finder_results` table. Run by hand only.
- `src/validator.ts`: not imported by anything. It is separate from `worker/smtp-validator.ts` in the main app repo, which it does not use.

## The bulk flow

There is one bulk path. The web app does not process emails itself (the unused `/api/cron/process-bulk` route and `worker/index.ts` were removed from the app by S-7).

1. The web app (`app/api/jobs/bulk`) inserts a row in Supabase `jobs`, pushes one task per email onto the Redis list `tasks`, and sets `job:{id}:pending` to the email count. Each task is `{ jobId, email, mode }`. `mode` is `basic` or `advanced` (the "Full Deep AI" option).
2. `worker.js` pops tasks. It checks up to 3 emails at the same time. When the queue is empty it looks again after 3 seconds, then 6, 12, 24 and every 30 seconds while it stays empty. It goes back to 3 seconds as soon as a task arrives, so a new job starts within 30 seconds at the most.
3. Each email is checked according to its own `mode`:

| Check | Basic | Full Deep AI (`advanced`) |
|---|---|---|
| 1. Email format | yes | yes |
| 2. Mail server (MX records) | yes | yes |
| 3. Temporary email (disposable domain list) | yes | yes |
| 4. Personal vs shared inbox (role prefix list) | yes | yes |
| 5. SMTP mailbox check, retried after 1 s, 3 s and 9 s when the server answers 421, 450 or 451 | no | yes |

   Checks 3 and 4 use the same lists as `app/api/verify-single/route.ts`. A missing or unknown `mode` is treated as `advanced`, so a check is never skipped by accident.
4. The result is pushed to `results:{id}`. Statuses: `Deliverable`, `Undeliverable`, `Risky (Temporary Email)` and `Unknown` (reason `Greylisted - retry later`, used when the server is still greylisting after the retries). A shared inbox only sets `not_role_based` to false and does not change the status, the same as the single check.
5. `worker.js` counts finished emails in `job:{id}:processed`. It writes to Supabase `jobs` only every 50 emails (`progress_percentage`) and once at the end (`status` COMPLETED, 100), so a 100-email job makes 2 writes. It reads the job total from `job:{id}:pending`, and from `jobs.email_count` if that key has expired.
6. The browser polls `/api/jobs/status`, which compares the length of `results:{id}` with `job:{id}:pending`. It does not read the progress written to `jobs`.
7. The results expire from Redis 24 hours after the job finishes.

## Environment variables

Names only, in `.env.example`.

- `worker.js` and `src/index.ts` read `.env.local`.
- `api.js`, `debug-push.js` and `queue-worker.js` read `.env`.
- `api.js` also needs `VERIFY_API_TOKEN` in `.env`. The same value is set as `VERIFY_API_TOKEN` in the Railway app (staging and production).
- `worker.js` also reads `DISPOSABLE_DOMAINS` and `ROLE_EMAIL_PREFIXES` if they are set (comma-separated). They are not set today, so the built-in lists are used, the same as the single check in the app. If you set them for one, set them for both.

## Rebuilding the server from this folder

Process settings below come from `pm2 describe` on 21 Dec 2026. All run in fork mode with
working directory `/root/revalidate-worker`. PM2 is registered with systemd (`pm2-root` is enabled), so
the processes come back after a reboot once `pm2 save` has been run.

```bash
cd /root/revalidate-worker
npm ci
# create .env and .env.local from .env.example (values come from the owner, never from Git)

pm2 start api.js            --name api-server
pm2 start worker.js         --name email-worker
pm2 start "npx tsx watch src/index.ts" --name sync-worker
pm2 save
pm2 startup                 # only on a new server; run the command it prints
```

Do not start `revalidate-email-worker` or `greylist-tester` on a new server. Two bulk workers on one queue would give different check depths in one job.

Not verified:

- The value of `REVALIDATE_BACKEND_URL` in Railway. `app/api/verify-single/route.ts` falls back to port 3000, and a comment in `lib/config.ts` mentions port 4000.

Deploying a change: first run `cd /root/revalidate-worker` (the prompt must then show `~/revalidate-worker`; on 28 Dec 2026 a copy was made in `/root` by mistake and the old file kept running). Copy the changed file from `hetzner/` over the file in that folder (never `.env*` or `node_modules`),
run `npm ci` only if `package.json` changed, then `pm2 restart <name>` for the affected process only. Check that the new code is running: the first line in `pm2 logs email-worker` after the restart must say "Bulk worker running".
Restart `email-worker` when no bulk job is running. Emails that are being checked at that moment are lost, and their job would never finish.

## Change log

| Date | Change | Ticket |
|---|---|---|
| 18 Dec 2026 | `src/index.ts`: loop sleep changed from 10000 ms to 300000 ms. Only `sync-worker` was restarted. | S-1 |
| 18 Dec 2026 | `proof-worker.cjs`: `MOCK_GREYLIST_TEST` changed from `true` to `false`. Only `greylist-tester` was restarted. This was not in the ticket list. The owner approved it. | none |
| 21 Dec 2026 | `api.js`: `POST /api/verify` now requires the `X-Verify-Token` header to equal `VERIFY_API_TOKEN` in `.env` (401 without it, 503 if the variable is not set). Only `api-server` was restarted. | S-3 |
| 22 Dec 2026 | `worker.js` replaced by one worker that follows the job mode (basic or advanced), does the temporary-email and shared-inbox checks, writes the job status once per job, and marks greylisted addresses `Unknown`. `revalidate-email-worker` and `greylist-tester` stopped. The owner approved the extra mode and check handling. | S-7 |
| 28 Dec 2026 | `worker.js`: idle queue checks now slow down from 3 s to 30 s (Upstash free quota ran out). The owner approved this change, which was not in the ticket. | S-7 |

## Known issues

Fixed by S-7 (22 Dec 2026): three bulk consumers sharing one queue, the wrong Redis key for the job total (one Supabase write per email), the hard-coded `not_disposable` and `not_role_based`, the ignored `mode` field, and the older copy running as `revalidate-email-worker`.

Still open:

1. **Idle polling uses Upstash commands.** Every look at the queue is one command, and the free plan allows 500,000 a month. The free quota ran out on 28 Dec 2026 (error `ERR max requests limit exceeded`), which stopped all bulk uploads for staging and production, because they share one Redis. The old three workers used about 46,000 commands a day when idle. `worker.js` now uses about 2,900 a day when idle (a look every 30 seconds) plus about 3 commands per email. Other users of the same Redis, such as `sync-worker` (every 5 minutes) and the app's progress polling, have not been measured.
2. **`sync-worker` runs in development mode** (`tsx watch`). The `start` script (`node dist/index.js`) is not used, and `"type": "commonjs"` does not match the ESM-style `src/index.ts`.
3. **`queue-worker.js`** reads `SUPABASE_URL`, which is not set elsewhere, and uses `progress:{id}` instead of the other workers' keys. It is not running.
4. **Not changed by S-7, carried over from the old SMTP worker.** A connection failure or timeout to the mail server is reported as `Undeliverable`. The second MX host is never tried, because every SMTP result returns from the first host. The bulk worker has no catch-all detection (the single check has).