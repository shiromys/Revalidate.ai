import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import type { User } from '@supabase/supabase-js'
import {
  VERIFIED_USER_ID_HEADER,
  VERIFIED_USER_EMAIL_HEADER,
  isServiceUnavailable,
  logAuthError,
} from '@/lib/supabase/auth-errors'

// S-8: how long the middleware waits for Supabase before giving up.
const AUTH_CHECK_TIMEOUT_MS = 5000

/**
 * S-8: getUser() with a time limit. "unavailable" means Supabase did not answer in time or
 * answered with a network / 5xx error. That is different from "nobody is logged in".
 */
async function getUserWithTimeout(
  supabase: ReturnType<typeof createServerClient>
): Promise<{ user: User | null; unavailable: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), AUTH_CHECK_TIMEOUT_MS)
  })

  try {
    const result = await Promise.race([supabase.auth.getUser(), timeout])

    if (result === 'timeout') {
      console.error(`🚨 MIDDLEWARE: Supabase getUser() did not answer within ${AUTH_CHECK_TIMEOUT_MS} ms`)
      return { user: null, unavailable: true }
    }

    if (result.error && isServiceUnavailable(result.error)) {
      logAuthError('MIDDLEWARE getUser ERROR', result.error)
      return { user: null, unavailable: true }
    }

    return { user: result.data?.user ?? null, unavailable: false }
  } catch (error) {
    logAuthError('MIDDLEWARE getUser THREW', error)
    return { user: null, unavailable: true }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Content Security Policy Header definition
  const cspHeader = "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://js.stripe.com https://challenges.cloudflare.com https://www.googletagmanager.com https://www.google-analytics.com; frame-src 'self' https://js.stripe.com https://challenges.cloudflare.com; connect-src 'self' https://*.supabase.co https://*.supabase.in https://challenges.cloudflare.com https://revalidate.ai https://revalidateai-production.up.railway.app https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com; img-src 'self' blob: data: https:; style-src 'self' 'unsafe-inline';"
  // --- 1. INSTANT PUBLIC ROUTE & WEBHOOK BYPASS ---
  if (pathname.startsWith('/api/webhook')) {
    const response = NextResponse.next()
    response.headers.set('Content-Security-Policy', cspHeader)
    return response
  }

  // S-8: copy of the request headers with the two internal "verified user" headers removed, so a
  // visitor can never send them. Only this middleware sets them, after getUser() has succeeded.
  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(VERIFIED_USER_ID_HEADER)
  requestHeaders.delete(VERIFIED_USER_EMAIL_HEADER)

  let response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })

  // Set Security Header on initial response
  response.headers.set('Content-Security-Policy', cspHeader)

  // Define route categories
  const isDashboardRoute = pathname.startsWith('/dashboard')
  const isAdminRoute = pathname.startsWith('/admin')
  const isAuthRoute = pathname.startsWith('/auth')
  const isAdminApiRoute = pathname.startsWith('/api/admin')

  // --- 2. FAST PATH: SKIP SUPABASE NETWORK CALL IF ROUTE IS NOT AUTH/PROTECTED ---
  if (!isDashboardRoute && !isAdminRoute && !isAuthRoute && !isAdminApiRoute) {
    return response
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value
        },
        set(name: string, value: string, options: CookieOptions) {
          request.cookies.set({ name, value, ...options })
          response = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          })
          response.headers.set('Content-Security-Policy', cspHeader)
          response.cookies.set({ name, value, ...options })
        },
        remove(name: string, options: CookieOptions) {
          request.cookies.set({ name, value: '', ...options })
          response = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          })
          response.headers.set('Content-Security-Policy', cspHeader)
          response.cookies.set({ name, value: '', ...options })
        },
      },
    }
  )

  // Only run session verification for protected or auth routes (S-8: with a time limit)
  const { user, unavailable } = await getUserWithTimeout(supabase)
  
  // Define fallback app URL for canonical redirects
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.revalidate.ai';

  // S-8: Supabase did not answer in time (or had a server problem). This is not the same as
  // "logged out", so do not send people to the login page.
  if (unavailable) {
    if (isAdminApiRoute) {
      return NextResponse.json({ error: 'Service temporarily unavailable. Please try again.' }, { status: 503 })
    }
    if (isDashboardRoute || isAdminRoute) {
      const busyUrl = request.nextUrl.clone()
      busyUrl.pathname = '/service-busy'
      busyUrl.search = ''
      return NextResponse.redirect(busyUrl)
    }
    // /auth pages: let the page load as usual so the login form can show the real message.
    return response
  }

  // S-5: admin APIs answer 401 (not a redirect) when nobody is logged in. The route itself
  // still checks the admins table.
  if (isAdminApiRoute && !user) {
    return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 })
  }

  // 1. PROTECTION LOGIC: Redirect unauthenticated users away from dashboard/admin
  if ((isDashboardRoute || isAdminRoute) && !user) {
    return NextResponse.redirect(new URL('/auth/login', appUrl))
  }

  // 2. CONVENIENCE LOGIC: Redirect logged-in users away from auth pages to dashboard
  const isResetFlow = pathname.startsWith('/auth/reset-password') || pathname.startsWith('/auth/verify-otp')
  const isSignout = pathname.startsWith('/auth/signout')

  if (isAuthRoute && user && !isResetFlow && !isSignout) {
    return NextResponse.redirect(new URL('/dashboard', appUrl))
  }

  // S-8: hand the verified user to the dashboard layout so it does not ask Supabase again.
  if (isDashboardRoute && user) {
    requestHeaders.set(VERIFIED_USER_ID_HEADER, user.id)
    requestHeaders.set(VERIFIED_USER_EMAIL_HEADER, encodeURIComponent(user.email ?? ''))
    const withUser = NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    })
    // keep any refreshed session cookies that were set while getUser() ran
    response.cookies.getAll().forEach((cookie) => withUser.cookies.set(cookie))
    withUser.headers.set('Content-Security-Policy', cspHeader)
    response = withUser
  }

  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - api/webhook (STRICT EXCLUSION)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder assets (.svg, .png, .jpg, .css, .js, etc.)
     */
    '/((?!api/webhook|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js)$).*)',
  ],
}