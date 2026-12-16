/**
 * GET /api/reports/multi-branch
 *
 * Returns a financial summary for every branch the caller can see, plus
 * combined totals across all those branches.
 *
 * Access:
 *   - Owner (payload.type === 'user')     → all active branches
 *   - Branch manager (isBranchManager)    → branches in accessibleBranchIds
 *   - Regular staff                       → 403
 *
 * Query params:
 *   date        YYYY-MM-DD  — daily view (default: today)
 *   startDate   YYYY-MM-DD  — period start  ┐ use both for
 *   endDate     YYYY-MM-DD  — period end    ┘ custom range
 *
 * When startDate+endDate are supplied, `date` is ignored and isPeriod=true,
 * which suppresses pending-expenses in each branch summary.
 */

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'
import { computeBranchSummary, BranchSummary } from '@/lib/reports/branch-summary'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const isOwner        = payload.type === 'user'
    const isBranchMgr    = !!(payload as any).isBranchManager
    const isStaff        = payload.type === 'staff'

    // Regular staff (not a branch manager) cannot access cross-branch reports
    if (isStaff && !isBranchMgr) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const { models, conn } = await getTenantDB(request)
    const ownerId = isStaff && (payload as any).adminId ? (payload as any).adminId : payload.userId

    // ── Date range resolution ─────────────────────────────────────────────────
    const url        = new URL(request.url)
    const dateParam  = url.searchParams.get('date')
    const startParam = url.searchParams.get('startDate')
    const endParam   = url.searchParams.get('endDate')

    const isPeriod = !!(startParam && endParam)

    let start: Date
    let end: Date

    if (isPeriod) {
      start = new Date(startParam!)
      end   = new Date(endParam!)
    } else {
      const reportDate = dateParam ? new Date(dateParam) : new Date()
      start = new Date(reportDate)
      end   = new Date(reportDate)
    }

    start.setHours(0, 0, 0, 0)
    end.setHours(23, 59, 59, 999)

    // ── Determine which branches this caller can see ───────────────────────────
    let branchIds: string[]

    if (isOwner) {
      // Owner sees all active branches, ordered by name
      const branches = await models.Branch.find({ userId: ownerId, status: 'active' })
        .select('_id')
        .sort({ name: 1 })
        .lean() as any[]
      branchIds = branches.map((b: any) => b._id.toString())
    } else {
      // Branch manager — union of primary branch + managerOfBranches
      const primaryBranchId = (payload as any).branchId as string | undefined
      const managerOf       = ((payload as any).managerOfBranches || []) as string[]

      const idSet = new Set<string>()
      if (primaryBranchId) idSet.add(primaryBranchId.toString())
      for (const bid of managerOf) idSet.add(bid.toString())

      // Filter to active branches only
      const activeBranches = await models.Branch.find({
        userId: ownerId,
        _id:    { $in: Array.from(idSet).map(id => new Types.ObjectId(id)) },
        status: 'active',
      }).select('_id').sort({ name: 1 }).lean() as any[]

      branchIds = activeBranches.map((b: any) => b._id.toString())
    }

    if (branchIds.length === 0) {
      return NextResponse.json({ branches: [], combined: null })
    }

    // ── Run each branch summary in parallel ───────────────────────────────────
    const summaries: BranchSummary[] = await Promise.all(
      branchIds.map(bid =>
        computeBranchSummary(models, conn, ownerId, bid, start, end, isPeriod)
      )
    )

    // ── Combined totals ───────────────────────────────────────────────────────
    // Union of all payment method names across branches
    const allMethods = Array.from(
      new Set(summaries.flatMap(s => s.methods))
    ).sort()

    const combinedTotalsByMethod: Record<string, number> = {}
    const combinedExpensesByMethod: Record<string, number> = {}
    const combinedStockOutByMethod: Record<string, number> = {}
    const combinedDepositRefundsByMethod: Record<string, number> = {}
    const combinedNetByMethod: Record<string, number> = {}

    for (const method of allMethods) {
      combinedTotalsByMethod[method]          = 0
      combinedExpensesByMethod[method]        = 0
      combinedStockOutByMethod[method]        = 0
      combinedDepositRefundsByMethod[method]  = 0
      combinedNetByMethod[method]             = 0
    }

    let combinedGrandTotal       = 0
    let combinedTotalExpenses    = 0
    let combinedTotalStockCashOut= 0
    let combinedNetCash          = 0
    let combinedTotalSales       = 0
    let combinedTotalSalesAmount = 0
    let combinedCreditIssued     = 0
    let combinedCreditCollected  = 0
    let combinedPendingCount     = 0
    let combinedPendingTotal     = 0

    for (const s of summaries) {
      combinedGrandTotal        += s.grandTotal
      combinedTotalExpenses     += s.totalExpenses
      combinedTotalStockCashOut += s.totalStockCashOut
      combinedNetCash           += s.netCash
      combinedTotalSales        += s.totalSales
      combinedTotalSalesAmount  += s.totalSalesAmount
      combinedCreditIssued      += s.creditIssued
      combinedCreditCollected   += s.creditCollected
      combinedPendingCount      += s.pendingExpensesCount
      combinedPendingTotal      += s.pendingExpensesTotal

      for (const method of allMethods) {
        combinedTotalsByMethod[method]         += s.totalsByMethod[method]         || 0
        combinedExpensesByMethod[method]       += s.expensesByMethod[method]       || 0
        combinedStockOutByMethod[method]       += s.stockOutByMethod[method]       || 0
        combinedDepositRefundsByMethod[method] += s.depositRefundsByMethod[method] || 0
        combinedNetByMethod[method]            += s.netByMethod[method]            || 0
      }
    }

    // Build a combined employee breakdown: one row per unique (staffId, employeeName)
    // across all branches, summing amounts where the same person worked multiple branches.
    const combinedEmpMap = new Map<string, { employeeName: string; methods: Record<string, number>; total: number }>()
    for (const s of summaries) {
      for (const row of s.employeeBreakdown) {
        if (!combinedEmpMap.has(row.staffId)) {
          combinedEmpMap.set(row.staffId, {
            employeeName: row.employeeName,
            methods:      Object.fromEntries(allMethods.map(m => [m, 0])),
            total:        0,
          })
        }
        const existing = combinedEmpMap.get(row.staffId)!
        for (const method of allMethods) {
          existing.methods[method] = (existing.methods[method] || 0) + (row.methods[method] || 0)
        }
        existing.total += row.total
      }
    }
    const combinedEmployeeBreakdown = Array.from(combinedEmpMap.entries()).map(([staffId, data]) => ({
      staffId,
      ...data,
    })).sort((a, b) => {
      if (a.staffId === 'owner') return -1
      if (b.staffId === 'owner') return 1
      return a.employeeName.localeCompare(b.employeeName)
    })

    const combined = {
      methods:            allMethods,
      employeeBreakdown:  combinedEmployeeBreakdown,
      totalsByMethod:     combinedTotalsByMethod,
      grandTotal:         combinedGrandTotal,
      totalExpenses:      combinedTotalExpenses,
      expensesByMethod:   combinedExpensesByMethod,
      totalStockCashOut:  combinedTotalStockCashOut,
      stockOutByMethod:   combinedStockOutByMethod,
      depositRefundsByMethod: combinedDepositRefundsByMethod,
      netByMethod:        combinedNetByMethod,
      netCash:            combinedNetCash,
      totalSales:         combinedTotalSales,
      totalSalesAmount:   combinedTotalSalesAmount,
      grandTotalCollected: combinedGrandTotal,
      creditIssued:       combinedCreditIssued,
      creditCollected:    combinedCreditCollected,
      pendingExpensesCount: combinedPendingCount,
      pendingExpensesTotal: combinedPendingTotal,
    }

    return NextResponse.json({
      isPeriod,
      start:    start.toISOString(),
      end:      end.toISOString(),
      branches: summaries,
      combined,
    })
  } catch (error) {
    console.error('[multi-branch] GET error:', error)
    return NextResponse.json({ error: 'Failed to generate multi-branch report' }, { status: 500 })
  }
}
