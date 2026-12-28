'use server'

import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { format } from 'date-fns'

// Security Guard
async function verifyAdmin() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || !user.email) return false
  
  const { data: adminRecord } = await supabaseAdmin
    .from('admins')
    .select('email')
    .ilike('email', user.email)
    .maybeSingle()
    
  return !!adminRecord
}

/**
 * ACTION: Ping the VPS Health Endpoint
 */
export async function checkVpsHealth() {
  try {
    const response = await fetch('https://worker.revalidate.ai/health', { 
      method: 'GET',
      signal: AbortSignal.timeout(3000) 
    })
    return { status: response.ok ? 'online' : 'degraded' }
  } catch { 
    return { status: 'offline' }
  }
}

/**
 * ACTION: Fetch Abuse Logs
 */
export async function getAbuseLogs() {
  const isAdmin = await verifyAdmin()
  if (!isAdmin) throw new Error("Unauthorized")

  const { data, error } = await supabaseAdmin
    .from('rate_limit_violations')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(20)

  if (error) throw error
  return data || []
}

/**
 * ACTION: Fetch 100% Real, Database-Driven Chart Data (Last 7 Days)
 * S-11: the database counts per day (admin_daily_counts); no table rows are downloaded.
 */
export async function getDashboardData() {
  const isAdmin = await verifyAdmin()
  if (!isAdmin) throw new Error("Unauthorized")

  const { data, error } = await supabaseAdmin.rpc('admin_daily_counts', { p_days: 7 })
  if (error) throw error

  type DailyRow = { day: string; signups: number | string | null; revenue: number | string | null; validations: number | string | null }

  return ((data as DailyRow[] | null) || []).map((row) => {
    const [y, m, d] = String(row.day).split('-').map(Number)
    return {
      date: format(new Date(y, m - 1, d), 'MMM dd'),
      signups: Number(row.signups) || 0,
      revenue: Number(row.revenue) || 0,
      validations: Number(row.validations) || 0
    }
  })
}
export type AnalyticsRevenueSummary = {
  today_revenue: number | string | null
  today_count: number | string | null
  seven_revenue: number | string | null
  seven_count: number | string | null
  all_revenue: number | string | null
  all_count: number | string | null
  custom_revenue: number | string | null
  custom_count: number | string | null
}

export type AnalyticsTransaction = {
  id: string
  user_id: string | null
  amount_usd: number | null
  amount: number | string | null
  credits_added: number | null
  created_at: string
  email: string | null
}

/**
 * ACTION: Everything the Revenue and Analytics page needs, in ONE database call.
 * S-11: the admin check runs at the same time as the data call (not before it),
 * and the data is thrown away if the caller is not an admin.
 */
export async function getAnalyticsPageData(startDate: string, endDate: string, rowLimit: number) {
  const hasRange = Boolean(startDate && endDate)

  const [isAdmin, result] = await Promise.all([
    verifyAdmin(),
    supabaseAdmin.rpc('admin_analytics_page', {
      p_start: hasRange ? `${startDate}T00:00:00.000Z` : null,
      p_end: hasRange ? `${endDate}T23:59:59.999Z` : null,
      p_days: 7,
      p_limit: rowLimit
    })
  ])

  if (!isAdmin) throw new Error("Unauthorized")
  if (result.error) throw result.error

  type DailyRow = { day: string; signups: number | string | null; revenue: number | string | null; validations: number | string | null }
  const data = (result.data || {}) as {
    summary?: AnalyticsRevenueSummary
    daily?: DailyRow[]
    transactions?: AnalyticsTransaction[]
  }

  const chartData = (data.daily || []).map((row) => {
    const [y, m, d] = String(row.day).split('-').map(Number)
    return {
      date: format(new Date(y, m - 1, d), 'MMM dd'),
      signups: Number(row.signups) || 0,
      revenue: Number(row.revenue) || 0,
      validations: Number(row.validations) || 0
    }
  })

  return {
    chartData,
    summary: data.summary || null,
    transactions: data.transactions || []
  }
}