// ─── /api/inventory/stock-count ───────────────────────────────────────────────
// Physical inventory count and automatic adjustments.
// Compares system stock vs physical count and creates ADJUSTMENT movements.
//
// For lot-tracked products (trackLots===true), the request body can include a
// per-batch breakdown under each count item.  The route updates each
// ProductBatch individually, then recomputes ProductInventory.stock as the sum
// of all active batch quantities.  Non-lot products behave exactly as before.
//
// Request body shape:
// {
//   counts: [
//     {
//       productId: string,
//       systemStock: number,
//       physicalStock: number,          // used for non-lot products
//       batches?: [                     // supplied only for trackLots products
//         { batchId: string, physicalQuantity: number }
//       ]
//     }
//   ],
//   reason?: string,
//   notes?: string
// }

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

interface BatchCount {
  batchId: string
  physicalQuantity: number
}

interface CountItem {
  productId: string
  systemStock: number
  physicalStock: number
  batches?: BatchCount[]
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId       = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const staffId       = payload.type === 'staff' ? payload.userId : null

    const body = await request.json()
    const { counts, reason, notes, branchId } = body

    if (!branchId) {
      return NextResponse.json({ error: 'branchId is required' }, { status: 400 })
    }

    if (payload.type === 'staff' && payload.branchId && payload.branchId !== branchId) {
      return NextResponse.json({ error: 'You can only count stock in your assigned branch' }, { status: 403 })
    }

    if (payload.type === 'staff' && payload.isBranchManager && payload.managerOfBranches) {
      const allowed = payload.managerOfBranches.some(
        (bid: string) => bid === branchId || bid.toString() === branchId
      )
      if (!allowed) {
        return NextResponse.json({ error: 'You do not manage this branch' }, { status: 403 })
      }
    }

    const branch = await models.Branch.findOne({ _id: branchId, userId: ownerId, status: 'active' })
    if (!branch) {
      return NextResponse.json({ error: 'Branch not found or inactive' }, { status: 404 })
    }

    if (!counts || counts.length === 0) {
      return NextResponse.json(
        { error: 'At least one product count is required' },
        { status: 400 }
      )
    }

    // ── Pre-fetch all products and inventories in two parallel queries ────────
    // Eliminates one Product lookup + one ProductInventory lookup per item in
    // the loop below (was an N+1 for every product in the count sheet).
    const countProductIds = (counts as CountItem[]).map(c => new Types.ObjectId(c.productId))
    const [allCountProducts, allCountInventories] = await Promise.all([
      models.Product.find({ _id: { $in: countProductIds }, userId: ownerId }).lean(),
      models.ProductInventory.find({ userId: ownerId, branchId, productId: { $in: countProductIds } }).lean(),
    ])
    const productMap   = new Map(allCountProducts.map((p: any) => [p._id.toString(), p]))
    const inventoryMap = new Map(allCountInventories.map((i: any) => [i.productId.toString(), i]))

    const adjustments: any[]    = []
    const batchAdjustments: any[] = []
    const staleCountWarnings: any[] = []
    let totalDifference = 0

    for (const count of counts as CountItem[]) {
      const productObjId = new Types.ObjectId(count.productId)

      const product = productMap.get(count.productId) as any
      if (!product) continue

      // ── A. LOT-TRACKED PRODUCT ─────────────────────────────────────────────
      if (product.trackLots && count.batches && count.batches.length > 0) {

        for (const bc of count.batches) {
          const batch = await (models as any).ProductBatch.findOne({
            _id:    new Types.ObjectId(bc.batchId),
            userId: ownerId,
          })
          if (!batch) continue

          const prevQty  = batch.quantity
          const newQty   = bc.physicalQuantity
          const batchDiff = newQty - prevQty

          if (batchDiff === 0) continue

          totalDifference += Math.abs(batchDiff)

          // Update the batch
          batch.quantity  = newQty
          batch.status    = newQty <= 0 ? 'depleted' : 'active'
          batch.updatedAt = new Date()
          await batch.save()

          // Write a ledger entry per batch so history is traceable
          await (models as any).StockLedger.create({
            userId:        ownerId,
            branchId:      new Types.ObjectId(branchId),
            productId:     productObjId,
            staffId:       staffId ? new Types.ObjectId(staffId) : null,
            batchId:       batch._id,
            lotLabel:      batch.lotLabel || batch.lotId,
            type:          'ADJUSTMENT',
            quantity:      batchDiff,
            previousStock: prevQty,
            newStock:      newQty,
            reason:        reason || 'Stock count adjustment',
            notes:         notes  || '',
            timestamp:     new Date(),
          })

          batchAdjustments.push({
            batchId:   bc.batchId,
            lotLabel:  batch.lotLabel || batch.lotId,
            productId: count.productId,
            productName: product.productName,
            previousQuantity: prevQty,
            newQuantity:      newQty,
            difference:       batchDiff,
          })
        }

        // Recompute the aggregate stock from all active batches for this product
        const activeBatches = await (models as any).ProductBatch.find({
          userId:    ownerId,
          productId: productObjId,
          status:    'active',
          ...(branchId ? { branchId: new Types.ObjectId(branchId) } : {}),
        }).lean()

        const recomputedStock = activeBatches.reduce(
          (sum: number, b: any) => sum + (b.quantity || 0), 0
        )

        // Capture the pre-count branch balance for the product-level anchor row
        const invBefore = inventoryMap.get(count.productId) as any
        const prevBranchStock = invBefore?.stock ?? 0
        const lotDelta = recomputedStock - prevBranchStock

        // Update branch inventory with the recomputed total (upsert-safe)
        await models.ProductInventory.findOneAndUpdate(
          { userId: ownerId, branchId, productId: productObjId },
          { stock: recomputedStock, lastUpdated: new Date() },
          { upsert: true }
        )
        // Product-level ADJUSTMENT anchor row — the count balance future
        // reconciliation replays anchor on. Written after the per-batch rows
        // so it is the LAST "Stock count adjustment" entry for this product.
        if (lotDelta !== 0 || prevBranchStock !== recomputedStock) {
          await (models as any).StockLedger.create({
            userId:        ownerId,
            branchId:      new Types.ObjectId(branchId),
            productId:     productObjId,
            staffId:       staffId ? new Types.ObjectId(staffId) : null,
            type:          'ADJUSTMENT',
            quantity:      lotDelta,
            previousStock: prevBranchStock,
            newStock:      recomputedStock,
            reason:        reason || 'Stock count adjustment',
            notes:         notes || '',
            timestamp:     new Date(),
          })
        }

        adjustments.push({
          productId:   count.productId,
          productName: product.productName,
          trackLots:   true,
          recomputedStock,
          batchesAdjusted: batchAdjustments.filter(
            (ba: any) => ba.productId === count.productId
          ).length,
        })

        continue  // skip the non-lot block below
      }

      // ── B. STANDARD (non-lot) PRODUCT ──────────────────────────────────────
      // Use the pre-fetched inventory map — eliminates one DB query per product.
      const inventory = inventoryMap.get(count.productId) as any

      const serverStock = inventory?.stock ?? 0
      const staleCount = typeof count.systemStock === 'number' && count.systemStock !== serverStock
      if (staleCount) {
        staleCountWarnings.push({
          productId: count.productId,
          productName: product.productName,
          clientSystemStock: count.systemStock,
          liveBranchStock: serverStock,
          note: 'Count sheet was opened before submission — adjustment computed against live branch stock',
        })
      }

      const difference = count.physicalStock - serverStock
      if (difference === 0) continue

      totalDifference += Math.abs(difference)

      if (inventory) {
          inventory.stock      = count.physicalStock
          inventory.lastUpdated = new Date()
          await inventory.save()
        } else {
          await models.ProductInventory.create({
            userId:      ownerId,
            branchId,
            productId:   productObjId,
            stock:       count.physicalStock,
            lastUpdated: new Date(),
          })
        }
      await (models as any).StockLedger.create({
        userId:        ownerId,
        branchId:      new Types.ObjectId(branchId),
        productId:     productObjId,
        staffId:       staffId ? new Types.ObjectId(staffId) : null,
        type:          'ADJUSTMENT',
        quantity:      difference,
        previousStock: serverStock,
        newStock:      count.physicalStock,
        reason:        reason || 'Stock count adjustment',
        notes:         notes  || '',
        timestamp:     new Date(),
      })

      adjustments.push({
        productId:   count.productId,
        productName: product.productName,
        trackLots:   false,
        systemStock:   serverStock,
        physicalStock: count.physicalStock,
        difference,
      })
    }

    if (adjustments.length === 0 && batchAdjustments.length === 0) {
      return NextResponse.json({
        success: true,
        message:     'All counts match system stock. No adjustments needed.',
        adjustments: [],
      })
    }

    return NextResponse.json({
      success: true,
      message: `Stock count complete. ${adjustments.length} product(s) adjusted, ${batchAdjustments.length} lot(s) updated.`,
      adjustmentCount:      adjustments.length,
      batchAdjustmentCount: batchAdjustments.length,
      totalDifference,
      adjustments,
      batchAdjustments,
      staleCountWarnings: staleCountWarnings.length > 0 ? staleCountWarnings : undefined,
    }, { status: 201 })

  } catch (error) {
    console.error('[inventory/stock-count] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to process stock count' },
      { status: 500 }
    )
  }
}
