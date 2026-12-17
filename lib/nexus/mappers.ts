/**
 * Maps this app's internal DB rows onto the exact field names the Nexus
 * spec requires (section 4). Extra internal fields are fine to include —
 * the spec allows "extra fields" — but the required fields below must
 * never be renamed or dropped.
 */

export interface NexusTicket {
  id: string;
  subject: string;
  status: 'open' | 'pending' | 'resolved' | 'closed';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  channel: 'email' | 'in_app' | 'form' | 'chat';
  user_id: string | null;
  user_email: string;
  assignee: string | null;
  created_at: string;
  updated_at: string;
  last_message_preview: string;
}

export interface NexusMessage {
  id: string;
  ticket_id: string;
  type: 'user' | 'reply' | 'note';
  author: string;
  body_text: string;
  body_html: string | null;
  attachments: { name: string; size: number; url: string }[];
  created_at: string;
}

export interface NexusUser {
  id: string;
  name: string | null;
  email: string;
  plan: string;
  account_status: 'active' | 'suspended' | 'trial' | 'cancelled';
  created_at: string;
  last_active_at: string | null;
  admin_url: string;
  email_verified: boolean;
  // account_type (spec v4.2 addendum): "guest" or "registered". Revalidate.ai
  // has no guest-checkout path — app/api/checkout-session/route.ts requires
  // a logged-in Supabase session before any purchase, and the Stripe webhook
  // (app/api/webhook/route.ts) requires a userId tied to an existing
  // `profiles` row — so every account here is, and always will be,
  // "registered". Hardcoded rather than derived, since there's nothing to
  // derive it from.
  account_type: 'registered';
}

// Row shapes as read from Supabase — kept loose (unknown-ish) because
// Supabase's JS client doesn't give us generated types in this project.
type SupportTicketRow = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  channel: string;
  user_id: string | null;
  email: string;
  assignee: string | null;
  created_at: string;
  updated_at: string;
  message: string;
};

type SupportMessageRow = {
  id: string;
  ticket_id: string;
  type: string;
  author: string;
  body_text: string;
  body_html: string | null;
  attachments: unknown;
  created_at: string;
};

type ProfileRow = {
  id: string;
  email: string;
  wallet_credits: number | null;
  monthly_basic_used: number | null;
  is_suspended: boolean | null;
  created_at: string;
};

export function getAppUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.revalidate.ai').replace(/\/$/, '');
}

export function toNexusTicket(row: SupportTicketRow, lastMessagePreview: string): NexusTicket {
  return {
    id: row.id,
    subject: row.subject,
    status: (row.status as NexusTicket['status']) ?? 'open',
    priority: (row.priority as NexusTicket['priority']) ?? 'normal',
    channel: (row.channel as NexusTicket['channel']) ?? 'form',
    user_id: row.user_id,
    user_email: row.email,
    assignee: row.assignee,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_message_preview: lastMessagePreview.slice(0, 200),
  };
}

export function toNexusMessage(row: SupportMessageRow): NexusMessage {
  const attachments = Array.isArray(row.attachments) ? (row.attachments as NexusMessage['attachments']) : [];
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    type: row.type as NexusMessage['type'],
    author: row.author,
    body_text: row.body_text,
    body_html: row.body_html,
    attachments,
    created_at: row.created_at,
  };
}

/**
 * Revalidate.ai has no subscription tiers today — billing is pay-as-you-go
 * wallet credits plus a monthly free allowance (see lib/credits.ts). There
 * is no "plan" column to read, so this derives a label the spec's `plan`
 * field can hold without inventing a tier system that doesn't exist here.
 * `hasPurchased` should be true if the user has at least one completed
 * Stripe transaction (see users/[id]/route.ts, which looks this up).
 */
export function derivePlanLabel(hasPurchased: boolean): string {
  return hasPurchased ? 'Pay-as-you-go (credits purchased)' : 'Free tier';
}

export function toNexusUser(
  row: ProfileRow,
  opts: { lastActiveAt: string | null; hasPurchased: boolean; emailVerified: boolean }
): NexusUser {
  return {
    id: row.id,
    name: null, // not collected at signup in this app
    email: row.email,
    plan: derivePlanLabel(opts.hasPurchased),
    account_status: row.is_suspended ? 'suspended' : 'active',
    created_at: row.created_at,
    last_active_at: opts.lastActiveAt,
    admin_url: `${getAppUrl()}/admin/users?search=${encodeURIComponent(row.email)}`,
    // email_verified (spec v3): sourced from auth.users.email_confirmed_at
    // via the nexus_get_email_verified() RPC (see migration
    // 20261208_nexus_email_verified.sql) — not a column on `profiles`, so
    // every caller must look it up and pass it in explicitly.
    email_verified: opts.emailVerified,
    account_type: 'registered',
  };
}

// ----------------------------------------------------------------------------
// Billing (spec v3, section 4). Revalidate.ai has no recurring subscription —
// see derivePlanLabel above — so these shapes describe a pay-as-you-go wallet
// rather than a subscription lifecycle. Every field the spec requires is
// still present; the values just reflect what "billing" means for this app:
// there is no renewal date, no amount ever "due" (credits are prepaid), and
// every recorded transaction is a successful one-time payment, because the
// Stripe webhook (app/api/webhook/route.ts) only ever writes a `transactions`
// row on a paid `checkout.session.completed` event — failed payments never
// reach this table at all, so there is nothing to backfill a `payment_failed`
// event from.
// ----------------------------------------------------------------------------

// Billing summary "items" (spec v4.1 addendum, section 3). Revalidate.ai
// sells one thing — wallet credit packs, one-time, never expiring — so
// every item here is type 'credit_pack', always 'active' (fulfilled, and
// credits don't expire or lapse), with no plan/course/addon distinction to
// make.
export interface NexusBillingItem {
  name: string;
  type: 'plan' | 'course' | 'addon' | 'credit_pack' | 'other';
  status: 'active' | 'expired' | 'refunded' | 'pending' | 'past_due';
  price: string;
  currency: string;
  period: 'monthly' | 'yearly' | 'one_time';
  purchased_at: string;
  expires_at: string | null;
}

export interface NexusBillingSummary {
  user_id: string;
  plan: string;
  plan_status: 'active' | 'trialing' | 'past_due' | 'cancelled' | 'none';
  billing_period: 'monthly' | 'yearly' | 'one_time' | 'none';
  next_renewal_at: string | null;
  current_period_end: string | null;
  amount_due: string;
  currency: string;
  payment_method_type: 'card' | 'bank_transfer' | 'wallet' | 'other' | 'none';
  billing_admin_url: string;
  // New in spec v4.1 addendum, section 3 — optional, additive.
  items: NexusBillingItem[];
  last_payment_at: string | null;
  total_paid: string;
}

export interface NexusBillingEvent {
  id: string;
  type:
    | 'invoice_created'
    | 'payment_succeeded'
    | 'payment_failed'
    | 'refunded'
    | 'plan_changed'
    | 'subscription_cancelled';
  occurred_at: string;
  amount: string;
  currency: string;
  status: 'paid' | 'open' | 'failed' | 'refunded';
  invoice_number: string | null;
  description: string;
  failure_reason: string | null;
  // New in spec v4.1 addendum, section 4 — optional, additive.
  item_name: string | null;
  item_type: 'plan' | 'course' | 'addon' | 'credit_pack' | 'other' | null;
  payment_method_type: 'card' | 'bank_transfer' | 'wallet' | 'other' | null;
  document_number: string | null;
  receipt_status: 'sent' | 'not_sent' | 'failed' | 'not_applicable';
  receipt_sent_at: string | null;
  invoice_sent_at: string | null;
  sent_to: string | null;
}

type TransactionRow = {
  id: string;
  amount_usd: number | null;
  credits_added: number | null;
  stripe_session_id: string | null;
  created_at: string;
};

export function toNexusBillingSummary(
  profile: ProfileRow,
  opts: { hasPurchased: boolean; transactions: TransactionRow[] }
): NexusBillingSummary {
  const { transactions } = opts;

  // transactions is expected newest-first (billing route queries
  // `.order('created_at', { ascending: false })`), so the first row is the
  // most recent payment.
  const lastPaymentAt = transactions.length > 0 ? transactions[0].created_at : null;
  const totalPaid = transactions
    .reduce((sum, t) => sum + (t.amount_usd ?? 0), 0)
    .toFixed(2);

  const items: NexusBillingItem[] = transactions.map((t) => {
    const credits = t.credits_added ?? 0;
    return {
      name: `${credits} credit${credits === 1 ? '' : 's'}`,
      type: 'credit_pack',
      // Credits are paid up front and never expire or lapse in this app —
      // every recorded purchase stays "active" indefinitely.
      status: 'active',
      price: (t.amount_usd ?? 0).toFixed(2),
      currency: 'USD',
      period: 'one_time',
      purchased_at: t.created_at,
      expires_at: null,
    };
  });

  return {
    user_id: profile.id,
    plan: derivePlanLabel(opts.hasPurchased),
    // No subscription to lapse or renew in a prepaid-wallet model, so
    // "active" here means "the account is in good standing", not "has an
    // open subscription" — matches account_status in toNexusUser above.
    plan_status: 'active',
    billing_period: 'one_time',
    next_renewal_at: null,
    current_period_end: null,
    // Credits are paid up front; nothing is ever owed afterward.
    amount_due: '0.00',
    currency: 'USD',
    payment_method_type: opts.hasPurchased ? 'card' : 'none',
    billing_admin_url: `${getAppUrl()}/admin/users?search=${encodeURIComponent(profile.email)}`,
    items,
    last_payment_at: lastPaymentAt,
    total_paid: totalPaid,
  };
}

// ----------------------------------------------------------------------------
// Activity (spec v3, section 4). This app's `user_activities` table (see
// lib/supabase/admin.ts logUserActivity) stores one of a small, fixed set
// of internal activity strings — 'login', 'logout', 'single_email' are the
// only ones written anywhere in this codebase today. Each maps onto the
// spec's enumerated `type` plus a one-sentence, human-readable `summary`,
// which the table's raw internal string isn't.
// ----------------------------------------------------------------------------

export interface NexusActivityEvent {
  id: string;
  type:
    | 'signup'
    | 'sign_in'
    | 'sign_in_failed'
    | 'action'
    | 'error'
    | 'plan_change'
    | 'payment'
    | 'ticket'
    | 'other';
  occurred_at: string;
  summary: string;
  area: string | null;
  outcome: 'success' | 'failed' | null;
  device: string | null;
  country: string | null;
}

type ActivityRow = {
  id: string;
  activity: string;
  created_at: string;
};

const ACTIVITY_LABELS: Record<string, { type: NexusActivityEvent['type']; summary: string; area: string | null }> = {
  login: { type: 'sign_in', summary: 'Signed in', area: null },
  logout: { type: 'other', summary: 'Signed out', area: null },
  single_email: { type: 'action', summary: 'Verified a single email address', area: 'email_verification' },
  bulk_email: { type: 'action', summary: 'Ran a bulk email verification', area: 'email_verification' },
};

export function toNexusActivityEvent(row: ActivityRow): NexusActivityEvent {
  const known = ACTIVITY_LABELS[row.activity];
  return {
    id: row.id,
    type: known?.type ?? 'other',
    occurred_at: row.created_at,
    // Fall back to the raw internal string (still a short plain-text
    // description, never longer than the 200-char limit) for any activity
    // value this app starts logging later but this map hasn't been
    // updated for yet — better than silently mislabeling it.
    summary: known?.summary ?? row.activity,
    area: known?.area ?? null,
    // This app doesn't currently record success/failure on these events.
    outcome: null,
    // Nor device or country — logUserActivity doesn't collect them, and
    // the spec explicitly forbids exact location / IP-derived data here
    // anyway, so there's nothing to add even as a future enhancement.
    device: null,
    country: null,
  };
}

// ----------------------------------------------------------------------------
// Sections (spec v4, section 9). App-specific per-user data, in one of the
// spec's four standard layouts. This app offers two: a "summary" of wallet
// credits / free-tier usage, and a "table" of recent bulk verification jobs
// (the `jobs` table — see app/api/jobs/route.ts, which creates these rows,
// and app/api/bulk-download/route.ts, which reads them back). Both are
// read-only account data, never the uploaded CSV contents or verification
// results themselves (spec section 9: "Never include resumes, documents,
// uploaded files or message bodies").
// ----------------------------------------------------------------------------

export interface NexusSummarySection {
  id: string;
  title: string;
  layout: 'summary';
  admin_url: string;
  items: { label: string; value: string }[];
}

export interface NexusTableSection {
  id: string;
  title: string;
  layout: 'table';
  admin_url: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string>[];
}

export type NexusSection = NexusSummarySection | NexusTableSection;

type JobRow = {
  id: string;
  file_name: string | null;
  status: string | null;
  email_count: number | null;
  created_at: string;
};

export function toUsageCreditsSection(profile: ProfileRow): NexusSummarySection {
  const freeRemaining = Math.max(0, 100 - (profile.monthly_basic_used ?? 0));
  return {
    id: 'usage_credits',
    title: 'Usage & Credits',
    layout: 'summary',
    admin_url: `${getAppUrl()}/admin/users?search=${encodeURIComponent(profile.email)}`,
    items: [
      { label: 'Wallet credits', value: String(profile.wallet_credits ?? 0) },
      { label: 'Free verifications used this month', value: `${profile.monthly_basic_used ?? 0} / 100` },
      { label: 'Free verifications remaining this month', value: String(freeRemaining) },
    ],
  };
}

/**
 * Maps this app's own job-status strings (app/api/jobs/route.ts: 'PENDING'
 * on creation, presumably 'PROCESSING', 'COMPLETED', 'FAILED' as the worker
 * updates it) onto the spec's row-colour enum. Per spec section 9, this
 * `status` key is row metadata that sets colour — separate from whatever
 * human-readable text a row's declared columns display — so it's set
 * alongside the columns' data, not displayed as one of them.
 */
function jobRowStatus(status: string | null): 'ok' | 'warning' | 'error' | 'info' {
  const s = (status ?? '').toUpperCase();
  if (s === 'COMPLETED') return 'ok';
  if (s === 'FAILED') return 'error';
  if (s === 'PENDING' || s === 'PROCESSING') return 'info';
  return 'info';
}

/** Human-readable text for the displayed "Status" column, distinct from the colour enum above. */
function jobStatusLabel(status: string | null): string {
  const s = (status ?? '').toUpperCase();
  if (s === 'COMPLETED') return 'Completed';
  if (s === 'FAILED') return 'Failed';
  if (s === 'PROCESSING') return 'Processing';
  if (s === 'PENDING') return 'Pending';
  return status ?? 'Unknown';
}

export function toRecentJobsSection(jobs: JobRow[], userEmail: string): NexusTableSection {
  return {
    id: 'recent_jobs',
    title: 'Recent Verification Jobs',
    layout: 'table',
    admin_url: `${getAppUrl()}/admin/users?search=${encodeURIComponent(userEmail)}`,
    columns: [
      { key: 'file_name', label: 'File' },
      { key: 'email_count', label: 'Emails' },
      { key: 'status_label', label: 'Status' },
      { key: 'started_at', label: 'Started' },
    ],
    rows: jobs.map((j) => ({
      file_name: j.file_name ?? 'Untitled upload',
      email_count: String(j.email_count ?? 0),
      status_label: jobStatusLabel(j.status),
      started_at: j.created_at,
      // Row-colour metadata (spec section 9), not one of the displayed columns above.
      status: jobRowStatus(j.status),
    })),
  };
}

export function toNexusBillingEvent(row: TransactionRow): NexusBillingEvent {
  const credits = row.credits_added ?? 0;
  return {
    id: row.id,
    type: 'payment_succeeded',
    occurred_at: row.created_at,
    amount: (row.amount_usd ?? 0).toFixed(2),
    currency: 'USD',
    status: 'paid',
    // Stripe Checkout sessions, not Stripe Invoicing — there is no invoice
    // number to report; the session id isn't one and would leak an internal
    // Stripe identifier for no benefit to a support agent.
    invoice_number: null,
    description: `${credits} credit${credits === 1 ? '' : 's'} purchased`,
    failure_reason: null,
    // item_name / item_type (spec v4.1 addendum, section 4): this app only
    // ever sells credit packs, so these are always the same shape as the
    // billing-summary items above.
    item_name: `${credits} credit${credits === 1 ? '' : 's'}`,
    item_type: 'credit_pack',
    // app/actions/stripe.ts hardcodes `payment_method_types: ['card']` on
    // every Checkout Session this app creates — never bank transfer or
    // anything else.
    payment_method_type: 'card',
    // Same reasoning as invoice_number above — no separate receipt number
    // exists anywhere in this app's data.
    document_number: null,
    // Stripe Checkout can email its own receipt, but this app never reads
    // that back or records whether it actually sent — there is nothing in
    // the codebase to check (no receipt_email / invoice tracking anywhere
    // in app/api/webhook or app/actions/stripe.ts). 'not_applicable' is the
    // honest value here, not a guess of 'sent'.
    receipt_status: 'not_applicable',
    receipt_sent_at: null,
    invoice_sent_at: null,
    sent_to: null,
  };
}

// ----------------------------------------------------------------------------
// Failed payments. Backed by the `payment_failures` table (migration
// 20261216_nexus_payment_failures.sql), populated by the new
// `payment_intent.payment_failed` branch in app/api/webhook/route.ts — a
// separate table from `transactions`, which stays "successful purchases
// only" so the wallet-crediting logic that depends on it is untouched.
// ----------------------------------------------------------------------------

type PaymentFailureRow = {
  id: string;
  amount_usd: number | null;
  credits_requested: number | null;
  failure_reason: string | null;
  created_at: string;
};

export function toNexusFailedBillingEvent(row: PaymentFailureRow): NexusBillingEvent {
  const credits = row.credits_requested ?? null;
  return {
    id: row.id,
    type: 'payment_failed',
    occurred_at: row.created_at,
    amount: (row.amount_usd ?? 0).toFixed(2),
    currency: 'USD',
    status: 'failed',
    invoice_number: null,
    description: credits
      ? `Attempted purchase of ${credits} credit${credits === 1 ? '' : 's'} failed`
      : 'Payment attempt failed',
    failure_reason: row.failure_reason ?? 'Unknown error',
    item_name: credits ? `${credits} credit${credits === 1 ? '' : 's'}` : null,
    item_type: credits ? 'credit_pack' : null,
    // app/actions/stripe.ts only ever offers 'card' as a payment method.
    payment_method_type: 'card',
    document_number: null,
    // Nothing is ever sent for a failed payment.
    receipt_status: 'not_applicable',
    receipt_sent_at: null,
    invoice_sent_at: null,
    sent_to: null,
  };
}