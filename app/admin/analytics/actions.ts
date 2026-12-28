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