import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth-guards';

export async function GET() {
  // S-5: admins only.
  const { response: authResponse } = await requireAdmin();
  if (authResponse) return authResponse;

  return NextResponse.json({ unreadCount: 0 });
}