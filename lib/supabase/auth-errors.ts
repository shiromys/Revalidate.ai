// S-8: shared helpers for login, signup, OTP and middleware.
// Pure functions only (no server-only imports), so this file can be used from the middleware,
// server actions and client pages.

export const SERVICE_UNAVAILABLE_MESSAGE = 'Service temporarily unavailable, please try again.'

// Internal headers the middleware uses to hand the already-verified user to the dashboard layout.
// The middleware always overwrites these on the way in, so a visitor cannot forge them.
export const VERIFIED_USER_ID_HEADER = 'x-revalidate-user-id'
export const VERIFIED_USER_EMAIL_HEADER = 'x-revalidate-user-email'

type AuthErrorLike = {
  name?: unknown
  status?: unknown
  code?: unknown
  message?: unknown
}

function asAuthErrorLike(error: unknown): AuthErrorLike {
  if (error && typeof error === 'object') return error as AuthErrorLike
  return { message: error === undefined || error === null ? '' : String(error) }
}

const NETWORK_MESSAGE_PATTERN =
  /fetch failed|failed to fetch|network|econnrefused|enotfound|etimedout|econnreset|socket hang up/i

/**
 * True when the failure means "Supabase could not be reached or had a server problem"
 * (network error, timeout, or HTTP 5xx), and NOT a normal answer such as a wrong password.
 */
export function isServiceUnavailable(error: unknown): boolean {
  if (!error) return false
  const e = asAuthErrorLike(error)

  // supabase-js wraps network failures as AuthRetryableFetchError (status 0) and
  // non-JSON gateway pages (for example a 502 HTML page) as AuthUnknownError.
  if (e.name === 'AuthRetryableFetchError' || e.name === 'AuthUnknownError') return true

  if (typeof e.status === 'number' && (e.status === 0 || e.status >= 500)) return true

  // Raw exceptions thrown by fetch itself (no status): TypeError "fetch failed", DNS, refused...
  if (typeof e.status !== 'number') {
    if (e.name === 'TypeError') return true
    if (typeof e.message === 'string' && NETWORK_MESSAGE_PATTERN.test(e.message)) return true
  }

  return false
}

/** The real error details for the logs: name, status, code and message. */
export function describeAuthError(error: unknown): {
  name: string
  status: number | null
  code: string | null
  message: string
  unavailable: boolean
} {
  const e = asAuthErrorLike(error)
  return {
    name: typeof e.name === 'string' && e.name ? e.name : 'UnknownError',
    status: typeof e.status === 'number' ? e.status : null,
    code: typeof e.code === 'string' ? e.code : null,
    message: typeof e.message === 'string' ? e.message : '',
    unavailable: isServiceUnavailable(error),
  }
}

export function logAuthError(label: string, error: unknown) {
  console.error(`🚨 ${label}:`, JSON.stringify(describeAuthError(error)))
}