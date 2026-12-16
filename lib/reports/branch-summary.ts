/**
 * lib/reports/branch-summary.ts
 *
 * Core computation for a single branch's daily/period financial summary.
 * Used by:
 *   - GET /api/reports/multi-branch   (all-branches overview page)
 *
 * The logic mirrors app/api/reports/end-of-day/route.ts exactly — same
 * cappedPaymentAmount, same ledger processing, same expense/stock bucketing.
 * Changes to EOD accounting logic should be reflected here too.
 */

import { Types } from 'mongoose'

// ── Helpers (duplicated from EOD route so this module is self-contained) ─────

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

function resolveMethodName(payment: any): string {
  if (payment.method === 'cash') return 'Cash'
  if (payment.method === 'mobile_money') return 'M-Pesa'
  if (payment.method === 'bank' && payment.bankProviderName) return payment.bankProviderName
  if (payment.method === 'custom' && payment.customMethodName) return payment.customMethodName
  return payment.method || 'Other'
}

function resolveLedgerMethodName(entry: any): string {
  if (entry.paymentMethod === 'cash') return 'Cash'
  if (entry.paymentMethod === 'mobile_money') return 'M-Pesa'
  if (entry.paymentMethod === 'bank' && entry.bankProviderName) return entry.bankProviderName
  if (entry.paymentMethod === 'custom' && entry.customMethodName) return entry.customMethodName
  if (entry.paymentMethod) return entry.paymentMethod
  return 'Cash'
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface EmployeeRow {
  staffId: string
  employeeName: string
  methods: Record<string, number>
  total: number
}

export interface BranchSummary {
  branchId: string
  branchName: string
  branchCode: string

  // ── Payment methods table ──────────────────────────────────────────────────
  methods: string[]                      // sorted union of all payment method names
  employeeBreakdown: EmployeeRow[]       // one row per staff member (owner first)
  totalsByMethod: Record<string, number> // column totals
  grandTotal: number                     // sum of totalsByMethod

  // ── Deductions ────────────────────────────────────────────────────────────
  totalExpenses: number
  expensesByMethod: Record<string, number>
  totalStockCashOut: number
  stockOutByMethod: Record<string, number>
  depositRefundsByMethod: Record<string, number>
  netByMethod: Record<string, number>
  netCash: number

  // ── Headlines ─────────────────────────────────────────────────────────────
  totalSales: number
  totalSalesAmount: number
  totalCollected: number
  creditIssued: number
  creditCollected: number

  // ── Pending (daily view only — caller passes pendingExpenses) ─────────────
  pendingExpensesCount: number
  pendingExpensesTotal: number
}

// ── Main function ─────────────────────────────────────────────────────────────

/**
 * Compute one branch's financial summary for the given date range.
 *
 * @param models     Tenant Mongoose models
 * @param conn       Raw Mongoose connection (for users + staff collections)
 * @param ownerId    Owner user ID string
 * @param branchId   Branch ID string to summarise
 * @param start      Start of period (inclusive, time zeroed)
 * @param end        End of period (inclusive, 23:59:59)
 * @param isPeriod   If true, suppresses pending-expenses fetch (period view)
 */
export async function computeBranchSummary(
  models: any,
  conn: any,
  ownerId: string,
  branchId: string,
  start: Date,
  end: Date,
  isPeriod = false,
): Promise<BranchSummary> {
  const ownerObjId  = new Types.ObjectId(ownerId)
  const branchObjId = new Types.ObjectId(branchId)

  // ── Branch metadata ───────────────────────────────────────────────────────
  const branch = await models.Branch.findById(branchObjId).select('name code').lean() as any
  const branchName = branch?.name ?? 'Unknown Branch'
  const branchCode = branch?.code ?? ''

  // ── 1. Sales ──────────────────────────────────────────────────────────────
  const sales = await models.Sale.find({
    userId:    ownerObjId,
    branchId:  branchObjId,
    createdAt: { $gte: start, $lte: end },
    status:    { $ne: 'held' },
    voidedAt:  null,
  })
    .select('staffId customerName total debt amountPaid paymentStatus payments paymentMethod costOfGoodsSold createdAt')
    .lean() as any[]

  // ── 2. Build paymentsByEmployee from sales ────────────────────────────────
  const paymentsByEmployee = new Map<string, Map<string, number>>()
  const allPaymentMethods  = new Set<string>()
  const staffIds           = new Set<string>()

  for (const sale of sales) {
    const sid = sale.staffId ? sale.staffId.toString() : 'owner'
    staffIds.add(sid)
    if (!paymentsByEmployee.has(sid)) paymentsByEmployee.set(sid, new Map())
    const empMap = paymentsByEmployee.get(sid)!

    if (sale.payments && Array.isArray(sale.payments)) {
      for (const p of sale.payments) {
        const m = (p.method || '').toLowerCase()
        if (m === 'credit' || m === 'deposit') continue
        const name    = resolveMethodName(p)
        const capped  = cappedPaymentAmount(p, sale.payments, sale.total)
        allPaymentMethods.add(name)
        empMap.set(name, (empMap.get(name) || 0) + capped)
      }
    } else if (sale.paymentMethod) {
      const m = sale.paymentMethod.toLowerCase()
      if (m === 'credit' || m === 'deposit') continue
      const name = m === 'cash' ? 'Cash' : m === 'mobile_money' ? 'M-Pesa' : sale.paymentMethod
      allPaymentMethods.add(name)
      empMap.set(name, (empMap.get(name) || 0) + (sale.total || 0))
    }
  }

  // ── 3. Customer ledger — credit collections + deposits ────────────────────
  let creditCollected = 0
  const ledgerCustomers = await models.Customer.find({
    userId: ownerObjId,
    ledger: { $elemMatch: {
      date:     { $gte: start, $lte: end },
      type:     { $in: ['payment', 'deposit', 'deposit_refund'] },
      branchId: branchObjId,
    }},
  }).select('ledger').lean() as any[]

  const depositRefundsByMethod = new Map<string, number>()

  for (const customer of ledgerCustomers) {
    for (const entry of customer.ledger) {
      const d = new Date(entry.date)
      if (d < start || d > end) continue
      if (entry.branchId?.toString() !== branchId) continue

      if (entry.type === 'payment' && entry.amount < 0) {
        const amount     = Math.abs(entry.amount)
        const collectorId = entry.collectedBy?.toString() || 'owner'
        const methodName  = resolveLedgerMethodName(entry)
        creditCollected  += amount
        staffIds.add(collectorId)
        if (!paymentsByEmployee.has(collectorId)) paymentsByEmployee.set(collectorId, new Map())
        const empMap = paymentsByEmployee.get(collectorId)!
        allPaymentMethods.add(methodName)
        empMap.set(methodName, (empMap.get(methodName) || 0) + amount)

      } else if (entry.type === 'deposit' && entry.amount > 0) {
        const collectorId = entry.collectedBy?.toString() || 'owner'
        const methodName  = resolveLedgerMethodName(entry)
        staffIds.add(collectorId)
        if (!paymentsByEmployee.has(collectorId)) paymentsByEmployee.set(collectorId, new Map())
        const empMap = paymentsByEmployee.get(collectorId)!
        allPaymentMethods.add(methodName)
        empMap.set(methodName, (empMap.get(methodName) || 0) + entry.amount)

      } else if (entry.type === 'deposit_refund' && entry.amount < 0) {
        const methodName   = resolveLedgerMethodName(entry)
        const refundAmount = Math.abs(entry.amount)
        depositRefundsByMethod.set(methodName, (depositRefundsByMethod.get(methodName) || 0) + refundAmount)
      }
    }
  }

  // ── 4. Resolve staff names ────────────────────────────────────────────────
  const staffIdsArray = Array.from(staffIds).filter(id => id !== 'owner')
  const staffMap      = new Map<string, string>()

  if (staffIdsArray.length > 0) {
    const staffDocs = await conn.db.collection('staff')
      .find({ _id: { $in: staffIdsArray.map((id: string) => new Types.ObjectId(id)) } })
      .project({ firstName: 1, lastName: 1, name: 1, email: 1 })
      .toArray()
    for (const s of staffDocs) {
      const name = s.firstName && s.lastName
        ? `${s.firstName} ${s.lastName}`.trim()
        : s.name || s.email || 'Staff'
      staffMap.set(s._id.toString(), name)
    }
  }

  const ownerDoc  = await conn.db.collection('users').findOne(
    { _id: ownerObjId },
    { projection: { firstName: 1, lastName: 1, shopName: 1, name: 1, email: 1 } }
  ) as any
  const ownerName = ownerDoc?.firstName && ownerDoc?.lastName
    ? `${ownerDoc.firstName} ${ownerDoc.lastName}`.trim()
    : ownerDoc?.shopName || ownerDoc?.name || ownerDoc?.email || 'Owner'
  staffMap.set('owner', ownerName)

  // ── 5. Build employee breakdown table ─────────────────────────────────────
  const methodsArray     = Array.from(allPaymentMethods).sort()
  const totalsByMethod   = new Map<string, number>()
  const employeeBreakdown: EmployeeRow[] = []

  for (const [sid, empPayments] of paymentsByEmployee.entries()) {
    const row: EmployeeRow = {
      staffId:      sid,
      employeeName: staffMap.get(sid) || 'Unknown',
      methods:      {},
      total:        0,
    }
    for (const method of methodsArray) {
      const amount = empPayments.get(method) || 0
      row.methods[method] = amount
      row.total          += amount
      totalsByMethod.set(method, (totalsByMethod.get(method) || 0) + amount)
    }
    employeeBreakdown.push(row)
  }

  employeeBreakdown.sort((a, b) => {
    if (a.employeeName === ownerName) return -1
    if (b.employeeName === ownerName) return 1
    return a.employeeName.localeCompare(b.employeeName)
  })

  const grandTotal = Array.from(totalsByMethod.values()).reduce((s, v) => s + v, 0)

  // ── 6. Expenses ───────────────────────────────────────────────────────────
  const expQuery: any = {
    userId:   ownerObjId,
    branchId: branchObjId,
    status:   isPeriod ? 'approved' : { $in: ['approved', 'pending'] },
  }
  if (isPeriod) {
    expQuery.paymentDate = { $gte: start, $lte: end }
  }
  const allExpenses = await models.Expense.find(expQuery).select('status amount paymentDate paymentMethod bankProviderName customMethodName').lean() as any[]

  const approvedExpenses = isPeriod
    ? allExpenses
    : allExpenses.filter((e: any) =>
        e.status === 'approved' &&
        e.paymentDate &&
        new Date(e.paymentDate) >= start &&
        new Date(e.paymentDate) <= end
      )
  const pendingExpenses = isPeriod ? [] : allExpenses.filter((e: any) => e.status === 'pending')

  const totalExpenses = approvedExpenses.reduce((s: number, e: any) => s + (e.amount || 0), 0)
  const expensesByMethod = new Map<string, number>()
  for (const e of approvedExpenses) {
    const method = e.paymentMethod === 'cash' ? 'Cash'
      : e.paymentMethod === 'mobile_money' ? 'M-Pesa'
      : (e.paymentMethod === 'bank' && e.bankProviderName) ? e.bankProviderName
      : (e.paymentMethod === 'custom' && e.customMethodName) ? e.customMethodName
      : (e.paymentMethod || 'N/A')
    expensesByMethod.set(method, (expensesByMethod.get(method) || 0) + (e.amount || 0))
  }

  // ── 7. Stock cash out ─────────────────────────────────────────────────────
  const stockReceiptsToday = await (models as any).StockReceipt.find({
    userId:   ownerObjId,
    branchId: branchObjId,
    $or: [
      { paymentStatus: 'paid', date:   { $gte: start, $lte: end }, 'items.0': { $exists: true } },
      { paymentStatus: 'paid', paidAt: { $gte: start, $lte: end }, 'items.0': { $exists: true } },
      { paymentStatus: 'prepaid', paidAt: { $gte: start, $lte: end } },
    ],
  }).select('paymentStatus paymentMethod bankProviderName customMethodName totalCost date paidAt').lean() as any[]

  const totalStockCashOut = stockReceiptsToday.reduce((s: number, r: any) => s + (r.totalCost || 0), 0)
  const stockOutByMethod  = new Map<string, number>()
  for (const r of stockReceiptsToday) {
    const method = r.paymentMethod === 'cash' ? 'Cash'
      : r.paymentMethod === 'mobile_money' ? 'M-Pesa'
      : (r.paymentMethod === 'bank' && r.bankProviderName) ? r.bankProviderName
      : (r.paymentMethod === 'custom' && r.customMethodName) ? r.customMethodName
      : (r.paymentMethod || 'Cash')
    stockOutByMethod.set(method, (stockOutByMethod.get(method) || 0) + (r.totalCost || 0))
  }

  // ── 8. Net by method ──────────────────────────────────────────────────────
  const allOutflowMethods = new Set([
    ...Array.from(totalsByMethod.keys()),
    ...Array.from(expensesByMethod.keys()),
    ...Array.from(stockOutByMethod.keys()),
    ...Array.from(depositRefundsByMethod.keys()),
  ])
  const netByMethod: Record<string, number> = {}
  for (const method of allOutflowMethods) {
    netByMethod[method] =
      (totalsByMethod.get(method)       || 0)
      - (expensesByMethod.get(method)   || 0)
      - (stockOutByMethod.get(method)   || 0)
      - (depositRefundsByMethod.get(method) || 0)
  }

  const netCash = grandTotal - totalExpenses - totalStockCashOut
    - Array.from(depositRefundsByMethod.values()).reduce((s, v) => s + v, 0)

  // ── Headlines ─────────────────────────────────────────────────────────────
  const totalSales       = sales.length
  const totalSalesAmount = sales.reduce((s: number, sale: any) => s + (sale.total || 0), 0)
  const totalCollected   = grandTotal
  const creditIssued     = sales
    .filter((s: any) => s.paymentStatus !== 'paid')
    .reduce((acc: number, s: any) => acc + (s.debt || 0), 0)

  return {
    branchId,
    branchName,
    branchCode,
    methods:            methodsArray,
    employeeBreakdown,
    totalsByMethod:     Object.fromEntries(totalsByMethod),
    grandTotal,
    totalExpenses,
    expensesByMethod:   Object.fromEntries(expensesByMethod),
    totalStockCashOut,
    stockOutByMethod:   Object.fromEntries(stockOutByMethod),
    depositRefundsByMethod: Object.fromEntries(depositRefundsByMethod),
    netByMethod,
    netCash,
    totalSales,
    totalSalesAmount,
    totalCollected,
    creditIssued,
    creditCollected,
    pendingExpensesCount: pendingExpenses.length,
    pendingExpensesTotal: pendingExpenses.reduce((s: number, e: any) => s + (e.amount || 0), 0),
  }
}
