// ─── Internal POS: single online order ───────────────────────────────────────
// GET   /api/online-orders/[id]  — fetch one order (also marks it as seen)
// PATCH /api/online-orders/[id]  — update status / mark paid / link saleId
//
// Owner-only.

import { NextRequest, NextResponse } from 'next/server'
import { getAuthPayload } from '@/lib/jwt'
import { getTenantDB } from '@/lib/tenant/get-db'

type Params = { params: Promise<{ id: string }> }

// ── GET: single order + mark seen ────────────────────────────────────────────
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { id } = await params
    const { models } = await getTenantDB(request)
    const ownerId = payload.userId

    const order = await models.OnlineOrder.findOne({ _id: id, userId: ownerId }).lean()
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    // Mark as seen on first open (fire-and-forget)
    if (!(order as any).seenAt) {
      models.OnlineOrder.updateOne({ _id: id }, { $set: { seenAt: new Date() } }).catch(() => {})
    }

    return NextResponse.json({ order })
  } catch (err) {
    console.error('[online-orders/[id] GET]', err)
    return NextResponse.json({ error: 'Failed to fetch order' }, { status: 500 })
  }
}

// ── PATCH: update order ───────────────────────────────────────────────────────
// Accepted body fields (all optional — send only what you want to change):
//   status:  'confirmed' | 'processing' | 'completed' | 'cancelled'
//   paidAt:  true  → sets paidAt to now;  false → clears it
//   saleId:  string ObjectId  → links the POS sale that fulfilled this order
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { id } = await params
    const { models } = await getTenantDB(request)
    const ownerId = payload.userId

    const body = await request.json()
    const update: any = {}

    const VALID_STATUSES = ['pending', 'confirmed', 'processing', 'completed', 'cancelled']
    if (body.status !== undefined) {
      if (!VALID_STATUSES.includes(body.status)) {
        return NextResponse.json({ error: `Invalid status: ${body.status}` }, { status: 400 })
      }
      update.status = body.status
    }

    if (body.paidAt === true)  update.paidAt = new Date()
    if (body.paidAt === false) update.paidAt = null

    if (body.saleId) update.saleId = body.saleId

    if (Object.keys(update).length === 0) {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    }

    const order = await models.OnlineOrder.findOneAndUpdate(
      { _id: id, userId: ownerId },
      { $set: update },
      { new: true }
    ).lean()

    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    return NextResponse.json({ order })
  } catch (err) {
    console.error('[online-orders/[id] PATCH]', err)
    return NextResponse.json({ error: 'Failed to update order' }, { status: 500 })
  }
}
