// POST /api/products/:id/merge
// ─────────────────────────────────────────────────────────────────────────────
// Merges one or more duplicate products (losers) into a winner product.
//
// What it does in one atomic-ish sequence:
//   1. Validates winner exists and belongs to this tenant.
//   2. Validates all loser IDs exist and belong to this tenant.
//   3. Applies any catalog field patches to the winner (price, barcode, etc.)
//   4. For each branch count supplied: upserts ProductInventory.stock to the
//      physically-counted value and writes an ADJUSTMENT StockLedger entry so
//      the reconciliation history is clean.
//   5. Soft-archives each loser by setting mergedInto = winner._id.
//      Losers stay in the DB so historical sale.items[].productId populate
//      references and COGS figures remain intact.
//
// Body shape:
//   {
//     loserIds:      string[]                    // 1–4 product IDs to archive
//     catalogPatches?: Record<string, any>       // fields to update on winner
//     branchCounts:  { branchId: string; count: number }[]  // physical counts
//   }
//
// Permission: same as product edit — requires pos.buying-price (owner or
// permitted staff) so the buyer sees cost figures in the dialog.

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { canSeeBuyingPrice, buyingPriceForbidden } from '@/lib/buying-price'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canSeeBuyingPrice(payload)) return buyingPriceForbidden()

    const { conn, models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const staffId = payload.type === 'staff' ? payload.userId : null
    const { id: winnerId } = await params

    const body = await request.json()
    const { loserIds = [], catalogPatches = {}, branchCounts = [] } = body as {
      loserIds?:       string[]
      catalogPatches?: Record<string, any>
      branchCounts:  { branchId: string; count: number }[]
    }

    // ── Validate inputs ───────────────────────────────────────────────────────
    // loserIds may be empty — the route then acts as a catalog patch + stock
    // count reconciliation on the winner alone (used by the creation-time
    // duplicate flow where the duplicate entry was never inserted).
    if (loserIds && !Array.isArray(loserIds)) {
      return NextResponse.json({ error: 'loserIds must be an array' }, { status: 400 })
    }
    if (loserIds.length > 4) {
      return NextResponse.json({ error: 'Cannot merge more than 4 products at once' }, { status: 400 })
    }
    if (loserIds.includes(winnerId)) {
      return NextResponse.json({ error: 'Winner cannot also be a loser' }, { status: 400 })
    }

    // ── Load winner ───────────────────────────────────────────────────────────
    let winnerObjId: Types.ObjectId
    try { winnerObjId = new Types.ObjectId(winnerId) } catch {
      return NextResponse.json({ error: 'Invalid winner ID' }, { status: 400 })
    }

    const winner = await models.Product.findOne({ _id: winnerObjId, userId: ownerId, mergedInto: null })
    if (!winner) {
      return NextResponse.json({ error: 'Winner product not found or already merged' }, { status: 404 })
    }

    // ── Load losers ───────────────────────────────────────────────────────────
    let loserObjIds: Types.ObjectId[]
    try { loserObjIds = loserIds.map(id => new Types.ObjectId(id)) } catch {
      return NextResponse.json({ error: 'One or more invalid loser IDs' }, { status: 400 })
    }

    const losers = await models.Product.find({
      _id: { $in: loserObjIds },
      userId: ownerId,
      mergedInto: null,
    }).lean() as any[]

    if (losers.length !== loserIds.length) {
      return NextResponse.json({
        error: 'One or more loser products not found, already merged, or belong to another tenant',
      }, { status: 404 })
    }

    // ── 1. Apply catalog patches to winner ────────────────────────────────────
    // Strip fields that must never be patched via this route.
    const forbidden = ['_id', 'userId', 'mergedInto', 'createdAt', 'stock']
    const safePatches: Record<string, any> = {}
    for (const [k, v] of Object.entries(catalogPatches)) {
      if (!forbidden.includes(k)) safePatches[k] = v
    }

    if (Object.keys(safePatches).length > 0) {
      safePatches.updatedAt = new Date()
      await models.Product.findByIdAndUpdate(winnerObjId, { $set: safePatches })
    }

    // ── 2. Upsert ProductInventory counts + write ADJUSTMENT ledger rows ───────
    for (const bc of branchCounts) {
      if (bc.count === undefined || bc.count === null) continue

      let branchObjId: Types.ObjectId
      try { branchObjId = new Types.ObjectId(bc.branchId) } catch { continue }

      const physicalCount = Math.max(0, Math.floor(Number(bc.count)))

      // Find (or build a placeholder for) the existing inventory record
      const existing = await models.ProductInventory.findOne({
        userId:    ownerId,
        branchId:  branchObjId,
        productId: winnerObjId,
      })

      const previousStock = existing?.stock ?? 0

      // Upsert the inventory record to the physically counted value
      await models.ProductInventory.findOneAndUpdate(
        { userId: ownerId, branchId: branchObjId, productId: winnerObjId },
        {
          $set:         { stock: physicalCount, lastUpdated: new Date() },
          $setOnInsert: { userId: ownerId, branchId: branchObjId, productId: winnerObjId, reserved: 0, createdAt: new Date() },
        },
        { upsert: true }
      )

      // Write an ADJUSTMENT ledger row so the reconciliation history shows the
      // merge-triggered stock count as the new baseline.
      if (previousStock !== physicalCount) {
        await (models as any).StockLedger.create({
          userId:        ownerId,
          branchId:      branchObjId,
          productId:     winnerObjId,
          staffId:       staffId ? new Types.ObjectId(staffId) : null,
          type:          'ADJUSTMENT',
          quantity:      physicalCount - previousStock,
          previousStock,
          newStock:      physicalCount,
          reason:        'Merge & Count — physical stock reconciliation',
          notes:         `Merged ${loserIds.length} duplicate product(s) into this record`,
          timestamp:     new Date(),
        })
      }
    }

    // ── 3. Soft-archive losers ────────────────────────────────────────────────
    // Set mergedInto on each loser so it is excluded from all user-facing
    // queries but remains in the DB for historical sale populate references.
    await models.Product.updateMany(
      { _id: { $in: loserObjIds }, userId: ownerId },
      { $set: { mergedInto: winnerObjId, updatedAt: new Date() } }
    )

    // Also soft-archive ProductInventory records for the losers — they are no
    // longer meaningful since stock has been reconciled on the winner.
    // We do NOT delete them so the orphan diagnostic can confirm they were
    // processed deliberately. They will be excluded from all stock queries
    // because those queries join through Product and filter mergedInto: null.
    // No action needed here — the ProductInventory filter is on the Product
    // join, not on ProductInventory directly.

    // ── 4. Return updated winner ──────────────────────────────────────────────
    const updatedWinner = await models.Product.findById(winnerObjId).lean()

    return NextResponse.json({
      success: true,
      merged: loserIds.length,
      winner: updatedWinner,
      branchCountsApplied: branchCounts.length,
    }, { status: 200 })

  } catch (error: any) {
    console.error('[products/merge] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to merge products' },
      { status: 500 }
    )
  }
}
