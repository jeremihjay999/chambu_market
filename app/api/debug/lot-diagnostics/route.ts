// ─── /api/debug/lot-diagnostics ───────────────────────────────────────────────
// Diagnose and repair ProductBatch (lot) records for a lot-tracked product.
//
// USE CASES
//   • A lot-tracked product has stock but shows "No lots" in Stock Count
//   • A lot was auto-created with a meaningless label (e.g. "Lot 1 — 29/11/2026")
//   • A lot was created under the wrong branch
//
// ── READ (GET) ────────────────────────────────────────────────────────────────
//   GET /api/debug/lot-diagnostics?search=wire
//     → finds all lot-tracked products whose name contains "wire",
//       returns all their batches across EVERY branch
//
//   GET /api/debug/lot-diagnostics?productId=<id>
//     → same but for one specific product
//
// Response includes:
//   • product details (trackLots, lotUnit, lotContainerName, lotSize)
//   • all ProductBatch documents across all branches, with branch name + code
//   • ProductInventory stock per branch
//   • diagnosis: whether batch totals match inventory stock per branch
//
// ── PATCH (rename label) ──────────────────────────────────────────────────────
//   PATCH /api/debug/lot-diagnostics
//   Body: { batchId: "<id>", lotLabel: "Roll 1" }
//     → renames the lotLabel on a single ProductBatch document
//
// ── POST (move batch to correct branch) ───────────────────────────────────────
//   POST /api/debug/lot-diagnostics
//   Body: { batchId: "<id>", targetBranchId: "<branchId>", dryRun?: true }
//     → moves the batch to targetBranchId by updating its branchId.
//       If dryRun is true (default), only previews the change.
//       Add "dryRun": false to actually apply it.
//
// ─────────────────────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import mongoose from 'mongoose'

function compositeName(p: any): string {
  return [p.brand, p.variant, p.model, p.productName].filter(Boolean).join(' › ')
}

// ── GET ───────────────────────────────────────────────────────────────────────

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId =
      payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const { searchParams } = new URL(request.url)
    const productIdParam = searchParams.get('productId')?.trim()
    const searchTerm     = searchParams.get('search')?.trim()

    if (!productIdParam && !searchTerm) {
      return NextResponse.json(
        { error: 'Provide ?productId=<id> or ?search=<name>' },
        { status: 400 }
      )
    }

    // ── Resolve branch map ──────────────────────────────────────────────────
    const branches = await models.Branch.find({ userId: ownerId }).lean() as any[]
    const branchMap = new Map<string, string>()
    branches.forEach((b: any) =>
      branchMap.set(String(b._id), `${b.name}${b.code ? ` (${b.code})` : ''}`)
    )
    const branchLabel = (id: any) => branchMap.get(String(id)) || String(id)

    // ── Find target products ────────────────────────────────────────────────
    let products: any[]
    if (productIdParam) {
      const p = await models.Product.findOne({
        _id:    new mongoose.Types.ObjectId(productIdParam),
        userId: ownerId,
      }).lean()
      if (!p) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      products = [p]
    } else {
      // name search — only lot-tracked products
      const all = await models.Product.find({ userId: ownerId, trackLots: true }).lean() as any[]
      const terms = searchTerm!.toLowerCase().split(/\s+/).filter(Boolean)
      products = all.filter((p: any) =>
        terms.every(t => compositeName(p).toLowerCase().includes(t))
      )
      if (products.length === 0) {
        return NextResponse.json(
          { error: `No lot-tracked products found matching "${searchTerm}"` },
          { status: 404 }
        )
      }
    }

    // ── Build report per product ───────────────────────────────────────────
    const report = await Promise.all(
      products.map(async (product: any) => {
        const productObjId = new mongoose.Types.ObjectId(String(product._id))

        // All batches across all branches (no branchId filter)
        const batches = await (models as any).ProductBatch.find({
          userId:    ownerId,
          productId: productObjId,
        })
          .sort({ receivedDate: 1 })
          .lean() as any[]

        // ProductInventory across all branches
        const inventories = await models.ProductInventory.find({
          userId:    ownerId,
          productId: productObjId,
        }).lean() as any[]

        // Group batches by branch
        const batchesByBranch = new Map<string, any[]>()
        for (const b of batches) {
          const bid = String(b.branchId)
          if (!batchesByBranch.has(bid)) batchesByBranch.set(bid, [])
          batchesByBranch.get(bid)!.push(b)
        }

        // Build per-branch summary
        const branchSummaries = branches
          .filter(b => {
            const bid = String(b._id)
            return batchesByBranch.has(bid) ||
              inventories.some((inv: any) => String(inv.branchId) === bid)
          })
          .map(b => {
            const bid         = String(b._id)
            const batchList   = batchesByBranch.get(bid) || []
            const inventory   = inventories.find((inv: any) => String(inv.branchId) === bid)
            const activeBatches   = batchList.filter((bt: any) => bt.status === 'active')
            const batchTotal      = activeBatches.reduce((s: number, bt: any) => s + (bt.quantity || 0), 0)
            const inventoryStock  = inventory?.stock ?? 0
            const stockMatchesBatches = batchList.length === 0 || batchTotal === inventoryStock

            return {
              branchId:    bid,
              branch:      branchLabel(bid),
              inventoryStock,
              totalBatches: batchList.length,
              activeBatches: activeBatches.length,
              batchTotal,
              stockMatchesBatches,
              diagnosis: batchList.length === 0
                ? inventoryStock > 0
                  ? '⚠ Stock exists but NO lots — this is why Stock Count shows "No lots"'
                  : 'No lots and no stock — nothing to investigate'
                : !stockMatchesBatches
                  ? `⚠ Lot total (${batchTotal}) ≠ inventory stock (${inventoryStock}) — mismatch`
                  : '✓ Lot total matches inventory stock',
              batches: batchList.map((bt: any) => ({
                _id:             String(bt._id),
                lotId:           bt.lotId,
                lotLabel:        bt.lotLabel || '(empty)',
                quantity:        bt.quantity,
                initialQuantity: bt.initialQuantity,
                status:          bt.status,
                receivedDate:    bt.receivedDate,
                notes:           bt.notes || '',
                labelLooksAuto:  /^Lot \d+ — \d{1,2}\/\d{1,2}\/\d{4}$/.test(bt.lotLabel || ''),
              })),
            }
          })

        return {
          product: {
            _id:              String(product._id),
            name:             compositeName(product),
            trackLots:        product.trackLots,
            lotUnit:          product.lotUnit || 'pieces',
            lotContainerName: product.lotContainerName || '(not set)',
            lotSize:          product.lotSize ?? 1,
            legacyStock:      product.stock,
          },
          totalBatchesAcrossAllBranches: batches.length,
          branchSummaries,
          instructions: {
            renameLabel: 'PATCH /api/debug/lot-diagnostics  { "batchId": "<_id>", "lotLabel": "Roll 1" }',
            moveBranch:  'POST  /api/debug/lot-diagnostics  { "batchId": "<_id>", "targetBranchId": "<id>", "dryRun": false }',
          },
        }
      })
    )

    return NextResponse.json({
      meta: {
        ownerId:      String(ownerId),
        productsFound: report.length,
        searchTerm:   searchTerm || null,
        productId:    productIdParam || null,
      },
      results: report,
    })
  } catch (error: any) {
    console.error('[debug/lot-diagnostics] GET error:', error)
    return NextResponse.json(
      { error: 'Failed to run lot diagnostics', details: String(error?.message || error) },
      { status: 500 }
    )
  }
}

// ── PATCH — rename a lot label ────────────────────────────────────────────────

export async function PATCH(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId =
      payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const body = await request.json()
    const { batchId, lotLabel } = body as { batchId: string; lotLabel: string }

    if (!batchId || !lotLabel?.trim()) {
      return NextResponse.json(
        { error: 'batchId and lotLabel are required' },
        { status: 400 }
      )
    }

    const batch = await (models as any).ProductBatch.findOne({
      _id:    new mongoose.Types.ObjectId(batchId),
      userId: ownerId,
    })
    if (!batch) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
    }

    const previousLabel = batch.lotLabel
    batch.lotLabel  = lotLabel.trim()
    batch.updatedAt = new Date()
    await batch.save()

    return NextResponse.json({
      success: true,
      batchId,
      lotId:         batch.lotId,
      previousLabel,
      newLabel:      batch.lotLabel,
      message: `Renamed "${previousLabel}" → "${batch.lotLabel}"`,
    })
  } catch (error: any) {
    console.error('[debug/lot-diagnostics] PATCH error:', error)
    return NextResponse.json(
      { error: 'Failed to rename lot label', details: String(error?.message || error) },
      { status: 500 }
    )
  }
}

// ── POST — move a batch to a different branch ─────────────────────────────────

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId =
      payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const body = await request.json()
    const { batchId, targetBranchId, dryRun = true } = body as {
      batchId:        string
      targetBranchId: string
      dryRun?:        boolean
    }

    if (!batchId || !targetBranchId) {
      return NextResponse.json(
        { error: 'batchId and targetBranchId are required' },
        { status: 400 }
      )
    }

    const batch = await (models as any).ProductBatch.findOne({
      _id:    new mongoose.Types.ObjectId(batchId),
      userId: ownerId,
    })
    if (!batch) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
    }

    const targetBranch = await models.Branch.findOne({
      _id:    new mongoose.Types.ObjectId(targetBranchId),
      userId: ownerId,
    })
    if (!targetBranch) {
      return NextResponse.json({ error: 'Target branch not found' }, { status: 404 })
    }

    const sourceBranch = await models.Branch.findById(batch.branchId).lean() as any
    const sourceName   = sourceBranch ? sourceBranch.name : String(batch.branchId)
    const targetName   = (targetBranch as any).name

    if (String(batch.branchId) === targetBranchId) {
      return NextResponse.json({
        message: 'Batch is already on the target branch — nothing to do.',
        batchId,
        branchId: targetBranchId,
      })
    }

    const preview = {
      batchId,
      lotId:        batch.lotId,
      lotLabel:     batch.lotLabel,
      quantity:     batch.quantity,
      fromBranch:   sourceName,
      toBranch:     targetName,
      fromBranchId: String(batch.branchId),
      toBranchId:   targetBranchId,
      dryRun,
    }

    if (dryRun) {
      return NextResponse.json({
        ...preview,
        message: `DRY RUN — no changes made. POST with "dryRun": false to apply.`,
      })
    }

    // Apply: move batch + update both branches' ProductInventory totals
    const previousBranchId = batch.branchId
    batch.branchId  = new mongoose.Types.ObjectId(targetBranchId)
    batch.updatedAt = new Date()
    await batch.save()

    // Recompute source branch inventory from remaining active batches
    const sourceActiveBatches = await (models as any).ProductBatch.find({
      userId:    ownerId,
      productId: batch.productId,
      branchId:  previousBranchId,
      status:    'active',
    }).lean() as any[]
    const sourceNewStock = sourceActiveBatches.reduce((s: number, b: any) => s + (b.quantity || 0), 0)

    await models.ProductInventory.findOneAndUpdate(
      { userId: ownerId, branchId: previousBranchId, productId: batch.productId },
      { stock: sourceNewStock, lastUpdated: new Date() },
      { upsert: true }
    )

    // Recompute target branch inventory from active batches (including the one just moved)
    const targetActiveBatches = await (models as any).ProductBatch.find({
      userId:    ownerId,
      productId: batch.productId,
      branchId:  new mongoose.Types.ObjectId(targetBranchId),
      status:    'active',
    }).lean() as any[]
    const targetNewStock = targetActiveBatches.reduce((s: number, b: any) => s + (b.quantity || 0), 0)

    await models.ProductInventory.findOneAndUpdate(
      { userId: ownerId, branchId: targetBranchId, productId: batch.productId },
      { stock: targetNewStock, lastUpdated: new Date() },
      { upsert: true }
    )

    // Update the legacy Product.stock field to the target branch total
    // (single-branch scenario — only do this if there's one branch; multi-branch
    //  users should rely on ProductInventory)
    const allBranches = await models.Branch.countDocuments({ userId: ownerId })
    if (allBranches === 1) {
      await models.Product.findByIdAndUpdate(batch.productId, {
        stock:     targetNewStock,
        updatedAt: new Date(),
      })
    }

    return NextResponse.json({
      success: true,
      ...preview,
      sourceNewStock,
      targetNewStock,
      message: `Moved batch "${batch.lotLabel || batch.lotId}" from "${sourceName}" to "${targetName}". Source stock recomputed to ${sourceNewStock}, target to ${targetNewStock}.`,
    })
  } catch (error: any) {
    console.error('[debug/lot-diagnostics] POST error:', error)
    return NextResponse.json(
      { error: 'Failed to move batch', details: String(error?.message || error) },
      { status: 500 }
    )
  }
}
