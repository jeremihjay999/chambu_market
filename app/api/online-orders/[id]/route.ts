// ─── Internal POS: single online order ───────────────────────────────────────
// GET   /api/online-orders/[id]  — fetch one order (also marks it as seen)
//       Response includes `stockMap: { [productId]: number }` — live stock for
//       each item, pulled from product_inventory (not the deprecated products.stock).
// PATCH /api/online-orders/[id]  — update status / mark paid / link saleId
//
// Owner-only.

import { NextRequest, NextResponse } from 'next/server'
import { getAuthPayload } from '@/lib/jwt'
import { getTenantDB } from '@/lib/tenant/get-db'
import { Types } from 'mongoose'

type Params = { params: Promise<{ id: string }> }

// ── GET: single order + mark seen ────────────────────────────────────────────
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { id } = await params
    const { conn, models } = await getTenantDB(request)
    const ownerId = payload.userId

    const order = await models.OnlineOrder.findOne({ _id: id, userId: ownerId }).lean()
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    // Mark as seen on first open (fire-and-forget)
    if (!(order as any).seenAt) {
      models.OnlineOrder.updateOne({ _id: id }, { $set: { seenAt: new Date() } }).catch(() => {})
    }

    // ── Live stock from product_inventory (not deprecated products.stock) ─────
    // Aggregate total stock per productId across all branches, or scoped to the
    // order's chosen branch when available. Runs in parallel with the seen-mark.
    let stockMap: Record<string, number> = {}
    try {
      const orderDoc = order as any
      const productIds = (orderDoc.items || [])
        .map((i: any) => i.productId)
        .filter(Boolean)
        .map((pid: any) => new Types.ObjectId(pid.toString()))

      if (productIds.length > 0) {
        const matchStage: any = {
          userId:    new Types.ObjectId(ownerId),
          productId: { $in: productIds },
        }
        // Scope to the order's branch when available; else sum all branches
        if (orderDoc.branchId) {
          matchStage.branchId = new Types.ObjectId(orderDoc.branchId.toString())
        }

        const rows = await conn.db!.collection('product_inventory').aggregate([
          { $match: matchStage },
          { $group: { _id: '$productId', stock: { $sum: '$stock' } } },
        ]).toArray()

        for (const row of rows as any[]) {
          stockMap[row._id.toString()] = row.stock ?? 0
        }
      }
    } catch (stockErr) {
      // Non-fatal — order still returns, just without stock info
      console.warn('[online-orders/[id]] stock lookup failed:', stockErr)
    }

    return NextResponse.json({ order, stockMap })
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

    const VALID_STATUSES = ['pending', 'confirmed', 'processing', 'dispatched', 'fulfilled', 'completed', 'cancelled']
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
