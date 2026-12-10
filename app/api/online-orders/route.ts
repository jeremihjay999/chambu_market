// ─── Internal POS: online orders list ────────────────────────────────────────
// GET /api/online-orders
//   ?status=pending|confirmed|processing|completed|cancelled  (default: all)
//   ?unreadOnly=true   only orders where seenAt is null
//   ?limit=<n>         default 100
//
// Owner-only. Staff cannot access this route.

import { NextRequest, NextResponse } from 'next/server'
import { getAuthPayload } from '@/lib/jwt'
import { getTenantDB } from '@/lib/tenant/get-db'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.userId
    const { searchParams } = new URL(request.url)

    const status     = searchParams.get('status')
    const unreadOnly = searchParams.get('unreadOnly') === 'true'
    const limit      = Math.min(parseInt(searchParams.get('limit') || '100'), 200)

    const query: any = { userId: ownerId }
    if (status) query.status = status
    if (unreadOnly) query.seenAt = null

    const orders = await models.OnlineOrder
      .find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()

    // Unread count — always returned regardless of filter so the badge stays accurate
    const unreadCount = await models.OnlineOrder.countDocuments({ userId: ownerId, seenAt: null })

    return NextResponse.json({ orders, unreadCount })
  } catch (err) {
    console.error('[online-orders GET]', err)
    return NextResponse.json({ error: 'Failed to fetch online orders' }, { status: 500 })
  }
}
