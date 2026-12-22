import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    // Fire-and-forget: mark overdue rentals without blocking the read.
    // The new { userId, status, startTime } index makes this update efficient.
    models.Rental.updateMany(
      { userId: ownerId, status: 'active', startTime: { $lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      { $set: { status: 'overdue' } }
    ).catch((err: Error) => console.error('[Rentals] overdue update failed:', err))

    const rentals = await models.Rental.find({ userId: ownerId }).sort({ createdAt: -1 }).lean()
    return NextResponse.json({ rentals })
  } catch (error) {
    console.error('[Rentals] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch rentals' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const data = await request.json()
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    // ── Idempotency check ─────────────────────────────────────────────────────
    // Client sends X-Idempotency-Key (UUID minted when the cashier opens the
    // rental form). Checked before any inventory writes.
    const idempotencyKey = request.headers.get('X-Idempotency-Key') || null
    if (idempotencyKey) {
      const existing = await models.Rental.findOne({ userId: ownerId, idempotencyKey }).lean() as any
      if (existing) {
        return NextResponse.json({ rental: existing }, { status: 200 })
      }
    }

    // Validate stock for all items
    for (const item of data.items) {
      if (!item.productId || item.productId.toString().startsWith('demo_')) continue
      
      const productId = new Types.ObjectId(item.productId)
      let availableStock = 0

      if (branchContext) {
        const inventory = await models.ProductInventory.findOne({
          userId: ownerId,
          branchId: branchContext,
          productId,
        })
        availableStock = inventory?.stock || 0
      } else {
        // No branch context — sum across all branches for this product.
        // Product.stock does not exist.
        const invAgg = await models.ProductInventory.aggregate([
          { $match: { userId: ownerId, productId } },
          { $group: { _id: null, total: { $sum: '$stock' } } },
        ])
        availableStock = invAgg[0]?.total ?? 0
      }

      if (availableStock < item.quantity) {
        return NextResponse.json({ 
          error: `Insufficient stock for ${item.productName}. Available: ${availableStock}` 
        }, { status: 400 })
      }
    }

    // Deduct stock for all items
    for (const item of data.items) {
      if (!item.productId || item.productId.toString().startsWith('demo_')) continue
      
      const productId = new Types.ObjectId(item.productId)

      if (branchContext) {
        // Branch-scoped deduction — conditional atomic decrement, floor at 0
        const inv = await models.ProductInventory.findOneAndUpdate(
          {
            userId: ownerId,
            branchId: branchContext,
            productId,
            stock: { $gte: item.quantity },
          },
          { $inc: { stock: -item.quantity }, $set: { lastUpdated: new Date() } },
          { new: true }
        )
        if (!inv) {
          const current = await models.ProductInventory.findOne({
            userId: ownerId, branchId: branchContext, productId,
          })
          await models.ProductInventory.updateOne(
            { userId: ownerId, branchId: branchContext, productId },
            { stock: Math.max(0, (current?.stock ?? 0) - item.quantity), lastUpdated: new Date() }
          )
        }
      }
      // No legacy Product.stock update
    }

    const rental = new models.Rental({
      customer: data.customer, items: data.items,
      startTime: data.startTime || new Date(),
      deposit: data.deposit || 0, depositPaymentMethod: data.depositPaymentMethod || '',
      status: 'active', userId: ownerId,
      staffId: payload.type === 'staff' ? payload.userId : null,
      notes: data.notes,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    })
    await rental.save()
    return NextResponse.json({ rental }, { status: 201 })
  } catch (error) {
    console.error('[Rentals] POST error:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to create rental' }, { status: 500 })
  }
}
