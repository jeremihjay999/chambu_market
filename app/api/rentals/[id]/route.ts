import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const rental = await models.Rental.findOne({ _id: id, userId: new Types.ObjectId(ownerId) })
    if (!rental) return NextResponse.json({ error: 'Rental not found' }, { status: 404 })
    return NextResponse.json({ rental })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch rental' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)
    const data = await request.json()

    const rental = await models.Rental.findOne({ _id: id, userId: new Types.ObjectId(ownerId) })
    if (!rental) return NextResponse.json({ error: 'Rental not found' }, { status: 404 })
    if (rental.status === 'returned') return NextResponse.json({ error: 'Rental already returned' }, { status: 400 })

    const endTime = new Date()
    const durationMinutes = Math.ceil((endTime.getTime() - new Date(rental.startTime).getTime()) / (1000 * 60))

    // Restore stock for returned items — branch-scoped, ledger-recorded
    if (!branchContext) {
      return NextResponse.json({
        error: 'No branch context available — stock cannot be restored for this rental return.',
      }, { status: 400 })
    }

    for (const item of rental.items) {
      const productId = new Types.ObjectId(item.productId)

      const inv = await models.ProductInventory.findOneAndUpdate(
        {
          userId: ownerId,
          branchId: branchContext,
          productId,
        },
        {
          $inc: { stock: item.quantity },
          $set: { lastUpdated: new Date() },
          $setOnInsert: {
            userId: ownerId,
            branchId: branchContext,
            productId,
            reserved: 0,
          },
        },
        { upsert: true, new: true }
      )

      const prevStock = (inv?.stock ?? item.quantity) - item.quantity

      await (models as any).StockLedger.create({
        userId: ownerId,
        branchId: new Types.ObjectId(branchContext),
        productId: productId,
        type: 'RETURN',
        quantity: item.quantity,
        previousStock: prevStock,
        newStock: inv?.stock ?? item.quantity,
        reason: 'Rental return',
        notes: `Returned from rental ${rental._id}`,
        timestamp: new Date(),
      })
    }

    rental.endTime = endTime
    rental.duration = durationMinutes
    rental.totalAmount = data.totalAmount
    rental.paymentMethod = data.paymentMethod
    rental.mpesaCode = data.mpesaCode
    rental.mpesaPhone = data.mpesaPhone
    rental.status = 'returned'
    await rental.save()
    return NextResponse.json({ rental })
  } catch (error) {
    console.error('[rentals] PATCH error:', error)
    return NextResponse.json({ error: 'Failed to process return' }, { status: 500 })
  }
}
