/**
 * Server-side verification for Cloudflare Turnstile tokens.
 * Call this from any API route or server action that collects a Turnstile
 * token from the client, BEFORE trusting the rest of the submission.
 */
export async function verifyTurnstileToken(
  token: string | undefined | null,
  remoteIp?: string
): Promise<boolean> {
  if (!token) return false

  const secret = process.env.TURNSTILE_SECRET_KEY

  if (!secret) {
    console.error('🚨 TURNSTILE CONFIG ERROR: TURNSTILE_SECRET_KEY is not set')
    return false
  }

  try {
    const formData = new URLSearchParams()
    formData.append('secret', secret)
    formData.append('response', token)
    if (remoteIp) formData.append('remoteip', remoteIp)

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
    })

    const data = await res.json()

    if (data?.success !== true) {
      // Cloudflare returns an `error-codes` array explaining exactly why a
      // token was rejected (e.g. "invalid-input-secret" = the secret key
      // doesn't belong to the site key that issued the token,
      // "timeout-or-duplicate" = token already used/expired,
      // "invalid-input-response" = malformed/garbled token). Logging this
      // is what makes a failed verification diagnosable from Railway logs
      // instead of a guess.
      console.error('🚨 TURNSTILE VERIFY FAILED:', JSON.stringify(data))
      return false
    }

    return true
  } catch (err) {
    console.error('🚨 TURNSTILE VERIFY ERROR:', err)
    return false
  }
}