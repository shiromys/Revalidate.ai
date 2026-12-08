/**
 * Scopes a Nexus (Application Nexus) API key may hold.
 *
 * Per the integration spec v3, section 2: the key is "scoped to support
 * only ... can read tickets, messages and basic user info, and can post
 * replies and change ticket status. It can also read a user's billing
 * information and activity history, but read-only. It cannot delete
 * users, change billing or plans, take payments or refunds, or read
 * passwords, card details or bank details."
 *
 * v3 introduces two new permission scopes alongside the original "support"
 * bundle: `billing:read` (billing summary + billing events) and
 * `activity:read` (the user activity timeline, which used to ride on
 * `users:read` — v3 splits it out so it can be granted, or withheld,
 * independently, including via "a separate read-only key for billing and
 * activity"). Both are strictly read-only: there is deliberately no
 * `billing:write`, `users:delete` or `plans:*` scope defined anywhere in
 * this file.
 *
 * This list is the enforcement point for that boundary: lib/nexus/auth.ts
 * rejects any scope not in SUPPORT_API_SCOPES even if it somehow ended up
 * in the database, and no endpoint under /api/support/v1 ever checks a
 * scope outside this set.
 */
export const SUPPORT_API_SCOPES = [
  'tickets:read',
  'tickets:write', // status/priority/assignee changes (PATCH /tickets/{id})
  'messages:write', // POST /tickets/{id}/messages (reply or internal note)
  'users:read', // GET /users, GET /users/{id}, GET /users/{id}/tickets
  'users:write', // POST /users/{id}/actions — resend_verification / send_password_reset ONLY
  'activity:read', // GET /users/{id}/activity — split out from users:read in spec v3
  'billing:read', // GET /users/{id}/billing, GET /users/{id}/billing/events — spec v3, read-only
  'health:read',
] as const;

export type SupportApiScope = (typeof SUPPORT_API_SCOPES)[number];

/**
 * The default scope set issued to a new Nexus key — everything required
 * (section 1) plus optional endpoints. `billing:read` and `activity:read`
 * are deliberately NOT in the default set: per spec section 2, a separate
 * read-only key for billing/activity is the better pattern, so an operator
 * opts into those two explicitly per key rather than getting them by
 * default on every "support" key.
 */
export const DEFAULT_SUPPORT_SCOPES: SupportApiScope[] = [
  'tickets:read',
  'tickets:write',
  'messages:write',
  'users:read',
  'health:read',
];

export function isSupportApiScope(value: string): value is SupportApiScope {
  return (SUPPORT_API_SCOPES as readonly string[]).includes(value);
}

export function sanitizeScopes(requested: string[]): SupportApiScope[] {
  const unique = new Set(requested.filter(isSupportApiScope));
  return Array.from(unique);
}