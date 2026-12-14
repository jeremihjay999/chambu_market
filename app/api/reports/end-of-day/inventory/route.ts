// ─── GET /api/reports/end-of-day/inventory ────────────────────────────────────
// Returns every StockLedger movement for the requested day, scoped to the
// current branch. Loaded separately from the main end-of-day report so the
// financial summary renders immediately while the inventory section loads in
// the background (can be large on busy days).
//
// Response shape:
// {
//   movements: [{
//     _id, timestamp, type, productId, productName, descriptor,
//     quantity, previousStock, newStock,
//     reference, orderNumber, reason, notes,
//     supplierName, unitCost,
//   }],
//   summary: {
//     totalUnitsIn, totalUnitsOut,
//     unitsReceived, unitsSold, unitsAdjusted,
//     unitsTransferredIn, unitsTransferredOut,
//     unitsDamaged, unitsReturned, unitsExchangeIn, unitsExchangeOut,
//     productsAffected,
//   }
// }

import { NextRequest, NextResponse } from 'next/server'
import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    if (!branchContext) {
      return NextResponse.json({ error: 'Branch context required' }, { status: 400 })
    }

    // ── Date window ───────────────────────────────────────────────────────────
    const { searchParams } = new URL(request.url)
    const dateParam = searchParams.get('date')
    const reportDate = dateParam ? new Date(dateParam) : new Date()

    const startOfDay = new Date(reportDate)
    startOfDay.setHours(0, 0, 0, 0)
    const endOfDay = new Date(reportDate)
    endOfDay.setHours(23, 59, 59, 999)

    // ── Fetch ledger rows ─────────────────────────────────────────────────────
    const ledgerRows = await (models as any).StockLedger
      .find({
        userId:    ownerId,
        branchId:  branchContext,
        timestamp: { $gte: startOfDay, $lte: endOfDay },
      })
      .sort({ timestamp: 1, _id: 1 })
      .populate('productId', 'productName brand model variant category')
      .populate('supplierId', 'name')
      .lean()

    // ── Shape each row ────────────────────────────────────────────────────────
    const movements = ledgerRows.map((r: any) => {
      const p = r.productId as any
      const productName = p?.productName || 'Unknown Product'
      const descriptor  = [p?.brand, p?.model, p?.variant].filter(Boolean).join(' › ')

      return {
        _id:           r._id.toString(),
        timestamp:     r.timestamp,
        type:          r.type,
        productId:     p?._id?.toString() || r.productId?.toString(),
        productName,
        descriptor,          // brand › model › variant  (empty string if none)
        category:      p?.category || '',
        quantity:      r.quantity,       // signed: positive = in, negative = out
        previousStock: r.previousStock,
        newStock:      r.newStock,
        reference:     r.reference  || '',
        orderNumber:   r.orderNumber || '',
        reason:        r.reason     || '',
        notes:         r.notes      || '',
        supplierName:  r.supplierName || (r.supplierId as any)?.name || '',
        unitCost:      r.unitCost ?? null,
        lotLabel:      r.lotLabel   || '',
      }
    })

    // ── Summary totals ────────────────────────────────────────────────────────
    const byType = (type: string) =>
      movements.filter((m: any) => m.type === type)

    const sumQty = (rows: any[]) =>
      rows.reduce((s: number, m: any) => s + Math.abs(m.quantity), 0)

    const unitsReceived      = sumQty(byType('STOCK_IN'))
    const unitsSold          = sumQty(byType('SALE'))
    const unitsReturned      = sumQty(byType('RETURN'))
    const unitsAdjusted      = byType('ADJUSTMENT').reduce((s: number, m: any) => s + m.quantity, 0)
    const unitsTransferredIn = sumQty(byType('TRANSFER_IN'))
    const unitsTransferredOut = sumQty(byType('TRANSFER_OUT'))
    const unitsDamaged       = sumQty([...byType('DAMAGE'), ...byType('WASTAGE'), ...byType('EXPIRED'), ...byType('LOSS')])
    const unitsExchangeIn    = sumQty(byType('EXCHANGE_IN'))
    const unitsExchangeOut   = sumQty(byType('EXCHANGE_OUT'))
    const unitsImported      = sumQty([...byType('IMPORT'), ...byType('MANUAL')])

    const totalUnitsIn  = unitsReceived + unitsReturned + unitsTransferredIn + unitsExchangeIn + unitsImported + Math.max(0, unitsAdjusted)
    const totalUnitsOut = unitsSold + unitsTransferredOut + unitsDamaged + unitsExchangeOut + Math.abs(Math.min(0, unitsAdjusted))

    const productsAffected = new Set(movements.map((m: any) => m.productId)).size

    return NextResponse.json({
      movements,
      summary: {
        totalUnitsIn,
        totalUnitsOut,
        unitsReceived,
        unitsSold,
        unitsReturned,
        unitsAdjusted,
        unitsTransferredIn,
        unitsTransferredOut,
        unitsDamaged,
        unitsExchangeIn,
        unitsExchangeOut,
        unitsImported,
        productsAffected,
        movementCount: movements.length,
      },
    })
  } catch (error) {
    console.error('[end-of-day/inventory] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch inventory movements' }, { status: 500 })
  }
}
