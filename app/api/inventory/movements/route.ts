// ─── /api/inventory/movements ─────────────────────────────────────────────────
// Record manual stock movements (Damage, Wastage, Loss, Expired)
// Creates typed movements in ledger and updates product stock

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

type ManualMovementType = 'DAMAGE' | 'WASTAGE' | 'EXPIRED' | 'LOSS'

const VALID_TYPES: ManualMovementType[] = ['DAMAGE', 'WASTAGE', 'EXPIRED', 'LOSS']

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)
    const staffId = payload.type === 'staff' ? payload.userId : null
    
    const body = await request.json()
    const { type, productId, quantity, reason, notes } = body

    // Manual write-offs are branch-scoped — no ambient branch means we cannot
    // attribute the deduction, so refuse rather than corrupt balances.
    if (!branchContext) {
      return NextResponse.json(
        { error: 'Branch context is required to record a stock movement' },
        { status: 400 }
      )
    }

    // Validate required fields
    if (!type || !productId || !quantity || !reason) {
      return NextResponse.json(
        { error: 'Type, product, quantity, and reason are required' },
        { status: 400 }
      )
    }

    // Validate movement type
    if (!VALID_TYPES.includes(type as ManualMovementType)) {
      return NextResponse.json(
        { error: `Invalid movement type. Must be one of: ${VALID_TYPES.join(', ')}` },
        { status: 400 }
      )
    }

    // Validate quantity is positive
    if (quantity <= 0) {
      return NextResponse.json(
        { error: 'Quantity must be greater than 0' },
        { status: 400 }
      )
    }

    // Get product
    const productObjId = new Types.ObjectId(productId)
    const product = await models.Product.findOne({
      _id: productObjId,
      userId: ownerId,
    })

    if (!product) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }

    // ── Branch-scoped deduction ──────────────────────────────────────────────
    // previousStock/newStock come from ProductInventory.stock for the request's
    // branch — the authoritative per-branch figure the POS trades on.
    const inventory = await models.ProductInventory.findOne({
      userId:    ownerId,
      branchId:  branchContext,
      productId: productObjId,
    })

    if (!inventory) {
      return NextResponse.json(
        { error: `No inventory record for this product in the current branch. Record stock-in first.` },
        { status: 400 }
      )
    }

    const prevStock = inventory.stock ?? 0

    // Validate sufficient stock against the branch record
    if (quantity > prevStock) {
      return NextResponse.json(
        { error: `Insufficient stock. Current branch stock: ${prevStock}, requested: ${quantity}` },
        { status: 400 }
      )
    }

    const newStock = prevStock - quantity

    inventory.stock       = newStock
    inventory.lastUpdated = new Date()
    await inventory.save()

    // Create movement entry (quantity is negative for stock reduction)
    const movement = await (models as any).StockLedger.create({
      userId: ownerId,
      branchId: new Types.ObjectId(branchContext),
      productId: productObjId,
      staffId: staffId ? new Types.ObjectId(staffId) : null,
      type,
      quantity: -quantity, // negative because stock is being reduced
      previousStock: prevStock,
      newStock,
      reason: reason.trim(),
      notes: notes?.trim() || '',
      timestamp: new Date(),
    })

    return NextResponse.json({
      success: true,
      movement: {
        _id: movement._id,
        type,
        productName: product.productName,
        quantity,
        previousStock: prevStock,
        newStock,
        reason,
      },
    }, { status: 201 })

  } catch (error) {
    console.error('[inventory/movements] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to record movement' },
      { status: 500 }
    )
  }
}
