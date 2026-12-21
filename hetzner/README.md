# Hetzner services

Code that runs on the Hetzner server `Revalidate.ai-Ubuntu`, in `/root/revalidate-worker`.
Brought into Git by ticket S-2. Snapshot taken 18 Dec 2026. No secrets are stored here.

This is a snapshot of the code as deployed. It has not been cleaned up. The known problems are
listed below and belong to other tickets.

## Processes

All processes run under PM2. Names and ids are from `pm2 list` on 18 Dec 2026.

| PM2 name (id) | Script | What it does |
|---|---|---|
| `api-server` (10) | `api.js` | Express API. `POST /api/verify` does the single-email SMTP check, with catch-all and accept-all-gateway detection. Called by `app/api/verify-single` through `REVALIDATE_BACKEND_URL`. |
| `email-worker` (13) | `worker.js` | Bulk worker. Pops the Redis list `tasks`. Checks syntax and MX only. |
| `revalidate-email-worker` (9) | `worker.js` | A second instance of the same file. See known issue 6. |
| `greylist-tester` (8) | `proof-worker.cjs` | Bulk worker. Pops `tasks`. Does a real SMTP check with greylist retries (1s, 3s, 9s). |
| `sync-worker` (14) | `src/index.ts` (run with `tsx watch`) | Reads the last 10 COMPLETED jobs from Supabase and their Redis results. Stores nothing: the insert is bypassed. Loop interval is 5 minutes (ticket S-1). |

Files that are not PM2 processes:

- `queue-worker.js`: a third queue consumer. Not running. Uses different Redis key names and a different Supabase env var name.
- `debug-push.js`: pushes one test task into `tasks`. Run by hand only.
- `src/check-schema.ts`: one-off debug script. It writes a test row to a `finder_results` table. Run by hand only.
- `src/validator.ts`: not imported by anything. It is separate from `worker/smtp-validator.ts` in the main app repo, which it does not use.

## How data flows

1. The web app (`app/api/jobs/bulk`) inserts a row in Supabase `jobs`, pushes one task per email onto Redis `tasks`, and sets `job:{id}:pending` to the email count.
2. A bulk worker pops a task, validates the email, pushes the result to `results:{id}`, and updates `jobs` in Supabase.
3. The browser polls `/api/jobs/status`, which compares the length of `results:{id}` with `job:{id}:pending`.
4. The results expire from Redis after 24 hours.

## Environment variables

Names only, in `.env.example`.

- `worker.js`, `proof-worker.cjs` and `src/index.ts` read `.env.local`.
- `api.js`, `debug-push.js` and `queue-worker.js` read `.env`.
- `api.js` also needs `VERIFY_API_TOKEN` in `.env`. The same value is set as `VERIFY_API_TOKEN` in the Railway app (staging and production).

## Rebuilding the server from this folder

Process settings below come from `pm2 describe` on 21 Dec 2026. All five run in fork mode with
working directory `/root/revalidate-worker`. PM2 is registered with systemd (`pm2-root` is enabled), so
the processes come back after a reboot once `pm2 save` has been run.

```bash
cd /root/revalidate-worker
npm ci
# create .env and .env.local from .env.example (values come from the owner, never from Git)

pm2 start api.js            --name api-server
pm2 start worker.js         --name email-worker
pm2 start proof-worker.cjs  --name greylist-tester
pm2 start "npx tsx watch src/index.ts" --name sync-worker
pm2 save
pm2 startup                 # only on a new server; run the command it prints
```

`revalidate-email-worker` is a second copy of `worker.js` (`pm2 start worker.js --name revalidate-email-worker`).
It is listed for completeness. Whether it should run at all is decided in ticket S-7, so do not add it to a new server.

Not verified:

- The value of `REVALIDATE_BACKEND_URL` in Railway. `app/api/verify-single/route.ts` falls back to port 3000, and a comment in `lib/config.ts` mentions port 4000.

Deploying a change: copy the changed file from `hetzner/` over `/root/revalidate-worker` (never `.env*` or `node_modules`),
run `npm ci` only if `package.json` changed, then `pm2 restart <name>` for the affected process only.

## Change log

| Date | Change | Ticket |
|---|---|---|
| 18 Dec 2026 | `src/index.ts`: loop sleep changed from 10000 ms to 300000 ms. Only `sync-worker` was restarted. | S-1 |
| 18 Dec 2026 | `proof-worker.cjs`: `MOCK_GREYLIST_TEST` changed from `true` to `false`. Only `greylist-tester` was restarted. This was not in the ticket list. The owner approved it. | none |
| 21 Dec 2026 | `api.js`: `POST /api/verify` now requires the `X-Verify-Token` header to equal `VERIFY_API_TOKEN` in `.env` (401 without it, 503 if the variable is not set). Only `api-server` was restarted. | S-3 |

## Known issues (recorded here, not fixed by S-2)

1. **Three bulk consumers share one queue** (`worker.js` twice and `proof-worker.cjs`). Which one handles an email is random, so the depth of the check varies within one job. Ticket S-7.
2. **Wrong Redis key for the job total.** The app writes `job:{id}:pending`. The workers read `job:{id}:total`, which nothing creates. The total falls back to 1, so every email marks the job COMPLETED and writes to Supabase. Ticket S-7.
3. **The bulk workers never check disposable domains or role addresses.** `not_disposable` and `not_role_based` are hardcoded to `true`.
4. **The `mode` field (basic or advanced) is ignored** by every bulk worker.
5. **Idle polling uses Upstash commands.** `proof-worker.cjs` polls every 3 seconds and `worker.js` every 10 seconds. The free quota is 500,000 commands a month, and it was exhausted once before 18 Dec 2026.
6. **`revalidate-email-worker` probably runs an older copy of `worker.js`.** It has been up since 20 July, and its error message format differs from the current file. Restarting it would load the file on disk.
7. **`sync-worker` runs in development mode** (`tsx watch`). The `start` script (`node dist/index.js`) is not used, and `"type": "commonjs"` does not match the ESM-style `src/index.ts`.
8. **`queue-worker.js`** reads `SUPABASE_URL`, which is not set elsewhere, and uses `progress:{id}` instead of the other workers' keys.
