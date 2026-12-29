/**
 * GET /api/dashboard/today-summary
 *
 * Lightweight replacement for the today-scoped slice of /api/dashboard/stats.
 * Only runs three today-bounded queries:
 *   1. Sale.find(today) — projected, branch-scoped
 *   2. HospitalityOrder.find(today) — projected
 *   3. Customer.find({ ledger.$elemMatch(today) }) — credit settlements + deposits
 *
 * Returns the same todayStats shape the old stats route produced so the
 * dashboard TODAY'S SUMMARY strip can consume it without changes.
 *
 * Cache-Control: private, max-age=60 — per-user, 60-second freshness window.
 * This keeps CPU cost near-zero for owners who reload the tab frequently while
 * still giving cashiers numbers that update within a minute of a sale.
 */

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { normalisePermissions } from '@/lib/modules'
import { Types } from 'mongoose'
import { processLedgerEntries, mergeByPayment } from '@/lib/dashboard-ledger'

// ── payment capping helper (identical to stats route) ─────────────────────────
function cappedPaymentAmount(payment: any, allPayments: any[], saleTotal: number): number {
  const methodName = payment.customMethodName || payment.method || 'cash'
  const otherTotal = allPayments
    .filter((op: any) => {
      const opName = op.customMethodName || op.method || 'cash'
      return opName !== methodName && opName.toLowerCase() !== 'credit'
    })
    .reduce((s: number, op: any) => s + (op.amount || 0), 0)
  return Math.min(payment.amount || 0, Math.max(0, saleTotal - otherTotal))
}

function computeByPayment(sales: any[]): Record<string, number> {
  const acc: Record<string, number> = {}
  for (const s of sales) {
    if (s.payments && Array.isArray(s.payments) && s.payments.length > 0) {
      for (const p of s.payments) {
        const name = p.customMethodName || p.method || 'cash'
        if (name.toLowerCase() === 'credit')  continue
        if (name.toLowerCase() === 'deposit') continue
        acc[name] = (acc[name] || 0) + cappedPaymentAmount(p, s.payments, s.total)
      }
    } else {
      const m = s.paymentMethod || 'cash'
      if (m.toLowerCase() === 'credit')  continue
      if (m.toLowerCase() === 'deposit') continue
      acc[m] = (acc[m] || 0) + s.total
    }
  }
  return acc
}

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const isStaff    = payload.type === 'staff'
    const ownerId    = isStaff && payload.adminId ? payload.adminId : payload.userId
    const ownerObjId = new Types.ObjectId(ownerId)

    const branchContext = await getBranchContext(request)
    const branchObjId   = branchContext ? new Types.ObjectId(branchContext) : null

    const tenantId = payload.mongoUri || payload.userId

    const now      = new Date()
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0)
    const todayEnd   = new Date(now); todayEnd.setHours(23, 59, 59, 999)

    // Base sale match — voided sales excluded, branch-scoped, staff-scoped
    const baseSaleMatch: any = { userId: ownerObjId, voidedAt: null }
    if (branchObjId) baseSaleMatch.branchId = branchObjId
    if (isStaff)     baseSaleMatch.staffId = new Types.ObjectId(payload.userId)

    const todaySaleMatch = { ...baseSaleMatch, createdAt: { $gte: todayStart, $lte: todayEnd } }

    // ── Three parallel queries — that's it ───────────────────────────────────
    const [todaySales, todayHosp, todayCustomers] = await Promise.all([
      models.Sale.find(todaySaleMatch)
        .select('total discount debt source payments paymentMethod createdAt')
        .lean(),

      models.HospitalityOrder
        ? models.HospitalityOrder.find({
            tenantId,
            createdAt: { $gte: todayStart, $lte: todayEnd },
            status: 'completed',
            ...(isStaff ? { servedBy: payload.userId } : {}),
          }).select('total discount payments paymentMethod createdAt').lean()
        : Promise.resolve([]),

      models.Customer.find({
        userId: ownerObjId,
        ledger: { $elemMatch: {
          date:   { $gte: todayStart, $lte: todayEnd },
          type:   { $in: ['payment', 'deposit', 'deposit_refund'] },
          ...(branchObjId ? { branchId: branchObjId } : {}),
        } },
      }).select('name ledger').lean(),
    ])

    // ── Ledger processing ────────────────────────────────────────────────────
    const staffScopeId = isStaff ? payload.userId : null
    const {
      creditCollectedTotal: creditCollected,
      byPaymentFromLedger:  todayByPaymentFromLedger,
      depositsReceivedTotal,
    } = processLedgerEntries(
      todayCustomers as any[],
      todayStart,
      todayEnd,
      staffScopeId,
      branchContext,
    )

    // ── Totals ───────────────────────────────────────────────────────────────
    const todayAll     = [...(todaySales as any[]), ...(todayHosp as any[])]
    const salesRevenue = todayAll.reduce((s: number, x: any) => s + x.total, 0)

    const todayStats = {
      totalOrders:  todayAll.length,
      totalRevenue: salesRevenue + creditCollected,
      bySource: {
        pos:         (todaySales as any[]).filter((s: any) => !s.source || s.source === 'pos').reduce((s: number, x: any) => s + x.total, 0),
        bar:         (todaySales as any[]).filter((s: any) => s.source === 'bar').reduce((s: number, x: any) => s + x.total, 0),
        kds:         (todaySales as any[]).filter((s: any) => s.source === 'kds').reduce((s: number, x: any) => s + x.total, 0),
        rental:      (todaySales as any[]).filter((s: any) => s.source === 'rental').reduce((s: number, x: any) => s + x.total, 0),
        hospitality: (todayHosp as any[]).reduce((s: number, x: any) => s + x.total, 0),
      },
      byPayment:          mergeByPayment(computeByPayment(todayAll), todayByPaymentFromLedger),
      creditIssued:       (todaySales as any[]).reduce((s: number, x: any) => s + (x.debt || 0), 0),
      creditCollected,
      depositsReceivedTotal,
    }

    // 60-second private cache — reduces repeat hits from the launcher page
    // while keeping numbers no more than a minute stale.
    return NextResponse.json(
      { todayStats },
      { headers: { 'Cache-Control': 'private, max-age=60' } },
    )
  } catch (error) {
    console.error('[today-summary] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch today summary' }, { status: 500 })
  }
}
