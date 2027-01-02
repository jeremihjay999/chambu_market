// ─── GET /api/inventory/stock-ledger ─────────────────────────────────────────
// Returns the immutable stock movement history for Retail products.
//
// Query params:
//   type            — filter by movement type (STOCK_IN, SALE, etc.)
//   productId       — filter to a specific product
//   supplierId      — filter by supplier
//   startDate       — filter from date (ISO string)
//   endDate         — filter to date (ISO string)
//   search          — search product name
//   limit           — legacy page size for the stock-movements table (default 100)
//
// Cursor pagination (used by Product History to page through any volume):
//   pageSize        — entries per page (default 200)
//   beforeTimestamp — ISO timestamp; return entries older than this
//   beforeId        — _id string tiebreaker for the cursor (same timestamp)
//
// When pageSize / beforeTimestamp are present the response also includes:
//   hasMore: boolean
//   nextCursor: { timestamp: string; id: string } | null

import { NextRequest, NextResponse } from 'next/server'
import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { canSeeBuyingPrice } from '@/lib/buying-price'
import mongoose from 'mongoose'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)
    const { searchParams } = new URL(request.url)

    // ── Parameters ────────────────────────────────────────────────────────────
    const type            = searchParams.get('type')
    const productId       = searchParams.get('productId')
    const supplierId      = searchParams.get('supplierId')
    const startDate       = searchParams.get('startDate')
    const endDate         = searchParams.get('endDate')
    const search          = searchParams.get('search')

    // Cursor-pagination params (Product History)
    const pageSizeParam       = searchParams.get('pageSize')
    const beforeTimestamp     = searchParams.get('beforeTimestamp')
    const beforeId            = searchParams.get('beforeId')

    // Legacy limit param (stock-movements table) — still honoured when pageSize absent
    const legacyLimit = parseInt(searchParams.get('limit') || '100')
    const useCursor   = !!pageSizeParam
    const pageSize    = useCursor ? Math.max(1, parseInt(pageSizeParam!)) : legacyLimit

    // ── Base query ────────────────────────────────────────────────────────────
    const query: any = { userId: ownerId }

    // Branch scoping — getBranchContext already handles all user/staff/manager cases
    if (branchContext) {
      query.branchId = branchContext
    }

    if (type)       query.type       = type
    if (productId)  query.productId  = productId
    if (supplierId) query.supplierId = supplierId

    // Date range filter (applies to explicit startDate/endDate, not the cursor)
    if (startDate || endDate) {
      query.timestamp = {}
      if (startDate) query.timestamp.$gte = new Date(startDate)
      if (endDate)   query.timestamp.$lte = new Date(endDate)
    }

    // Product name search — resolve to IDs first
    if (search) {
      const products = await models.Product.find({
        userId: ownerId,
        productName: { $regex: search, $options: 'i' }
      }).select('_id').lean()
      const productIds = products.map((p: any) => p._id)
      if (productIds.length > 0) {
        query.productId = { $in: productIds }
      } else {
        // No matching products — return empty immediately
        return NextResponse.json(
          useCursor
            ? { ledger: [], hasMore: false, nextCursor: null }
            : { ledger: [] }
        )
      }
    }

    // ── Cursor: narrow the window ─────────────────────────────────────────────
    // We sort by { timestamp: -1, _id: -1 } (newest-first from DB).
    // "Before" means older-than, so: timestamp < beforeTimestamp
    //   OR (timestamp === beforeTimestamp AND _id < beforeId).
    // This keeps the query fully covered by the existing compound index.
    if (useCursor && beforeTimestamp) {
      const ts = new Date(beforeTimestamp)
      const cursorClause: any[] = [{ timestamp: { $lt: ts } }]
      if (beforeId) {
        cursorClause.push({
          timestamp: ts,
          _id: { $lt: new mongoose.Types.ObjectId(beforeId) },
        })
      }
      // Merge with any existing timestamp range from startDate/endDate
      const existingTsFilter = query.timestamp
      if (existingTsFilter) {
        // Combine: must satisfy both the original range AND the cursor
        query.$and = [
          { timestamp: existingTsFilter },
          { $or: cursorClause },
        ]
        delete query.timestamp
      } else {
        query.$or = cursorClause
      }
    }

    // ── Check model availability ──────────────────────────────────────────────
    if (!(models as any).StockLedger) {
      console.error('[stock-ledger] StockLedger model not found!')
      return NextResponse.json({ error: 'StockLedger model not found' }, { status: 500 })
    }

    // ── Fetch pageSize + 1 to detect hasMore ─────────────────────────────────
    const fetchSize = pageSize + 1
    const ledgerRaw = await (models as any).StockLedger
      .find(query)
      .sort({ timestamp: -1, _id: -1 })
      .limit(fetchSize)
      .populate('productId', 'productName brand model variant')
      .populate('supplierId', 'name')
      .populate('staffId', 'name firstName lastName')
      .populate('branchId', 'name code')
      .lean()

    const hasMore = ledgerRaw.length === fetchSize
    const ledger  = hasMore ? ledgerRaw.slice(0, pageSize) : ledgerRaw

    // Build the cursor from the last returned entry
    let nextCursor: { timestamp: string; id: string } | null = null
    if (hasMore && ledger.length > 0) {
      const last = ledger[ledger.length - 1] as any
      nextCursor = {
        timestamp: new Date(last.timestamp).toISOString(),
        id: last._id.toString(),
      }
    }

    console.log(
      `[stock-ledger] ${ledger.length} records` +
      (useCursor ? ` (page, hasMore=${hasMore})` : '')
    )

    // ── Sale-price join (Product History "Sold at" support) ───────────────────
    // When the request targets a single product, also fetch that product's sale
    // lines so SALE rows can display the unit price actually charged, plus a
    // min/typical/max summary against the card's list price (and cost, only for
    // callers holding the buying-price permission).
    let saleJoin: any = undefined
    if (productId && (!type || type === 'SALE')) {
      try {
        const productObjId = new mongoose.Types.ObjectId(productId)

        const saleQuery: any = {
          userId: ownerId,
          'items.productId': productObjId,
          status: { $ne: 'held' },
          voidedAt: null,
        }
        if (branchContext) saleQuery.branchId = branchContext
        if (startDate || endDate) {
          saleQuery.createdAt = {}
          if (startDate) saleQuery.createdAt.$gte = new Date(startDate)
          if (endDate)   saleQuery.createdAt.$lte = new Date(endDate)
        }

        const sales = await models.Sale.find(saleQuery)
          .select('orderNumber saleType createdAt items.productId items.quantity items.price items.soldInBoxes items.boxSize')
          .limit(2000)
          .lean() as any[]

        const byOrder: Record<string, Array<{ unitPrice: number; saleType?: string }>> = {}
        const unitPrices: number[] = []
        for (const sale of sales) {
          const lines: Array<{ unitPrice: number; saleType?: string }> = []
          for (const item of (sale.items || [])) {
            if (String(item.productId) !== String(productObjId)) continue
            // Box-mode lines: stored price is per container — normalise to the
            // per-base-unit price so "Sold at" always reads per piece/metre.
            const unitPrice = (item.soldInBoxes && item.boxSize && item.boxSize > 1)
              ? (item.price || 0) / item.boxSize
              : (item.price || 0)
            lines.push({ unitPrice, saleType: sale.saleType })
            if (unitPrice > 0) unitPrices.push(unitPrice)
          }
          if (lines.length && sale.orderNumber) byOrder[sale.orderNumber] = lines
        }

        unitPrices.sort((a: number, b: number) => a - b)
        const stats = unitPrices.length
          ? {
              count: unitPrices.length,
              min: unitPrices[0],
              median: unitPrices.length % 2
                ? unitPrices[Math.floor(unitPrices.length / 2)]
                : (unitPrices[unitPrices.length / 2 - 1] + unitPrices[unitPrices.length / 2]) / 2,
              max: unitPrices[unitPrices.length - 1],
            }
          : null

        const productDoc = await models.Product.findById(productObjId)
          .select('sellingPrice buyingPrice wholeSale lotUnit')
          .lean() as any
        const product = productDoc
          ? {
              sellingPrice: productDoc.sellingPrice ?? null,
              wholeSale:    productDoc.wholeSale ?? null,
              lotUnit:      productDoc.lotUnit || '',
              // Cost is exposed only to callers with the buying-price permission.
              buyingPrice:  canSeeBuyingPrice(payload) ? (productDoc.buyingPrice ?? null) : null,
            }
          : null

        saleJoin = { byOrder, stats, product }
      } catch (joinError) {
        // Non-fatal — the ledger timeline still renders without prices.
        console.error('[stock-ledger] sale-price join failed:', joinError)
      }
    }

    return NextResponse.json(
      useCursor
        ? { ledger, hasMore, nextCursor, ...(saleJoin ? { saleJoin } : {}) }
        : { ledger, ...(saleJoin ? { saleJoin } : {}) }
    )
  } catch (error) {
    console.error('[inventory/stock-ledger] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch stock ledger', details: String(error) }, { status: 500 })
  }
}
