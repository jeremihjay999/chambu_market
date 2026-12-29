import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET /api/notifications/unread-count
 *
 * Returns only { count: number } using a single countDocuments call.
 * Replaces the full GET /api/notifications?unreadOnly=true&limit=100 that the
 * notification bell used to call every 60 seconds — that query materialised up
 * to 100 full notification documents just to read a badge number.
 */
export async function GET(_request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(_request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const count = await models.Notification.countDocuments({
      userId:        ownerId,
      recipientId:   payload.userId,
      recipientType: payload.type,
      isRead:        false,
    })

    return NextResponse.json({ count })
  } catch (error) {
    console.error('[notifications/unread-count] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch unread count' }, { status: 500 })
  }
}
