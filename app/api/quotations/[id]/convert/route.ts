import { NextRequest, NextResponse } from 'next/server'
import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { Types } from 'mongoose'

// Convert quotation to sale
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { id } = await params
    const branchContext = await getBranchContext(request)

    const quotation = await models.Quotation.findOne({ _id: id, userId: ownerId })
    if (!quotation) {
      return NextResponse.json({ error: 'Quotation not found' }, { status: 404 })
    }

    // Check if expired (no point claiming it if it's expired)
    if (new Date() > quotation.validUntil) {
      return NextResponse.json(
        { error: 'Quotation has expired. Please create a new quotation or extend the validity date.' },
        { status: 400 }
      )
    }

    // ── Atomic idempotency gate ───────────────────────────────────────────────
    // Transition quotation from convertible → 'converting' as the FIRST write.
    // If status is already 'converted' or 'converting', another request already
    // claimed it — return immediately before any inventory is touched. This
    // eliminates the TOCTOU race between reading status and writing inventory.
    const claimed = await models.Quotation.findOneAndUpdate(
      {
        _id: id,
        userId: ownerId,
        status: { $nin: ['converted', 'converting'] },
      },
      { $set: { status: 'converting' } },
      { new: false }
    )
    if (!claimed) {
      return NextResponse.json(
        { error: 'Quotation has already been converted to a sale' },
        { status: 400 }
      )
    }

    // Get payment details from request body
    const body = await request.json()
    const { 
      paymentMethod,
      amountPaid,
      mpesaCode,
      mpesaPhone,
      payments,
      notes
    } = body

    // Validation
    if (!paymentMethod && (!payments || payments.length === 0)) {
      return NextResponse.json(
        { error: 'Payment method is required' },
        { status: 400 }
      )
    }

    // Verify stock availability for each product
    const stockIssues = []
    for (const item of claimed.items) {
      const productId = new Types.ObjectId(item.productId)
      let availableStock = 0

      if (branchContext) {
        // Multi-branch: check ProductInventory
        const inventory = await models.ProductInventory.findOne({
          userId: ownerId,
          branchId: branchContext,
          productId,
        })
        availableStock = inventory?.stock || 0
      } else {
        // No branch context — sum across all branches.
        // Product.stock does not exist.
        const invAgg = await models.ProductInventory.aggregate([
          { $match: { userId: ownerId, productId } },
          { $group: { _id: null, total: { $sum: '$stock' } } },
        ])
        availableStock = invAgg[0]?.total ?? 0
      }
      
      if (availableStock < item.quantity) {
        stockIssues.push(`${item.productName}: only ${availableStock} in stock (need ${item.quantity})`)
      }
    }

    if (stockIssues.length > 0) {
      return NextResponse.json(
        { 
          error: 'Stock availability issues',
          details: stockIssues 
        },
        { status: 400 }
      )
    }

    // Generate order number for sale
    const lastSale = await models.Sale
      .findOne({ userId: ownerId })
      .sort({ createdAt: -1 })
      .select('orderNumber')
      .lean()

    let orderNumber = 'ORD-001'
    if (lastSale?.orderNumber) {
      const match = lastSale.orderNumber.match(/ORD-(\d+)/)
      if (match) {
        const nextNum = parseInt(match[1]) + 1
        orderNumber = `ORD-${nextNum.toString().padStart(3, '0')}`
      }
    }

    // Create sale from quotation using the claimed snapshot
    const sale = new models.Sale({
      userId: ownerId,
      branchId: claimed.branchId || payload.branchId || null,
      staffId: payload.type === 'staff' ? payload.userId : null,
      orderNumber,
      customerId: claimed.customerId,
      customerName: claimed.customerName,
      items: claimed.items.map((item: any) => ({
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        price: item.unitPrice,
        discount: 0,
      })),
      subtotal: claimed.subtotal,
      discount: claimed.discount,
      total: claimed.total,
      amountPaid: amountPaid || claimed.total,
      paymentMethod: paymentMethod || 'cash',
      mpesaCode: mpesaCode || '',
      mpesaPhone: mpesaPhone || '',
      payments: payments || [{
        method: paymentMethod || 'cash',
        amount: amountPaid || claimed.total,
        timestamp: new Date(),
      }],
      debt: Math.max(0, claimed.total - (amountPaid || claimed.total)),
      paymentStatus: (amountPaid || claimed.total) >= claimed.total ? 'paid' : 'partial',
      notes: notes || `Converted from quotation ${claimed.quotationNumber}`,
      status: 'completed',
      createdAt: new Date(),
    })

    await sale.save()

    // Update product stock — branch-scoped, no legacy field
    for (const item of claimed.items) {
      if (!item.productId) continue
      const productId = new Types.ObjectId(item.productId)

      if (branchContext) {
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
          // Floor at 0 when branch stock is insufficient
          const current = await models.ProductInventory.findOne({
            userId: ownerId, branchId: branchContext, productId,
          })
          const newStock = Math.max(0, (current?.stock ?? 0) - item.quantity)
          await models.ProductInventory.updateOne(
            { userId: ownerId, branchId: branchContext, productId },
            { stock: newStock, lastUpdated: new Date() }
          )
        }
      }
      // No legacy Product.stock update — ProductInventory is the sole source
    }

    // Update quotation status and link to sale — finalise from 'converting' to 'converted'
    await models.Quotation.findByIdAndUpdate(id, {
      status: 'converted',
      convertedToSaleId: sale._id,
    })

    return NextResponse.json({
      success: true,
      sale: {
        ...sale.toObject(),
        _id: sale._id.toString(),
        userId: sale.userId.toString(),
        customerId: sale.customerId?.toString() || null,
        branchId: sale.branchId?.toString() || null,
        staffId: sale.staffId?.toString() || null,
      },
      quotation: {
        ...claimed.toObject(),
        _id: claimed._id.toString(),
        userId: claimed.userId.toString(),
        customerId: claimed.customerId.toString(),
        branchId: claimed.branchId?.toString() || null,
        createdBy: claimed.createdBy?.toString() || null,
        convertedToSaleId: sale._id.toString(),
        status: 'converted',
      }
    })
  } catch (error: any) {
    console.error('Convert quotation error:', error)
    return NextResponse.json(
      { error: 'Failed to convert quotation to sale', details: error.message },
      { status: 500 }
    )
  }
}
