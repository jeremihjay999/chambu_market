import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { canSeeBuyingPrice } from '@/lib/buying-price'
import { NextRequest, NextResponse } from 'next/server'
import { normalisePermissions } from '@/lib/modules'
import { Types } from 'mongoose'
import { processLedgerEntries, mergeByPayment } from '@/lib/dashboard-ledger'

// ── helper: cap a payment amount at its actual revenue share (strips cash change) ──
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

// ── helper: compute byPayment from a list of sales ────────────────────────────
function computeByPayment(sales: any[]): Record<string, number> {
  const acc: Record<string, number> = {}
  for (const s of sales) {
    if (s.payments && Array.isArray(s.payments) && s.payments.length > 0) {
      for (const p of s.payments) {
        const name = p.customMethodName || p.method || 'cash'
        if (name.toLowerCase() === 'credit') continue
        // 'deposit' is an internal transfer drawing a customer prepayment, NOT
        // new cash today (the cash was received on the deposit day). Skip it from
        // the per-method cash breakdown so it isn't mistaken for a collection.
        if (name.toLowerCase() === 'deposit') continue
        acc[name] = (acc[name] || 0) + cappedPaymentAmount(p, s.payments, s.total)
      }
    } else {
      const m = s.paymentMethod || 'cash'
      if (m.toLowerCase() === 'credit') continue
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
    const isStaff = payload.type === 'staff'
    const ownerId = isStaff && payload.adminId ? payload.adminId : payload.userId
    const ownerObjId = new Types.ObjectId(ownerId)
    const perms = isStaff ? normalisePermissions(payload.permissions || {}) : null

    const branchContext = await getBranchContext(request)
    const branchObjId = branchContext ? new Types.ObjectId(branchContext) : null

    const canSeeReports   = !isStaff || perms?.['pos.reports'] === true
    const canSeeInventory = !isStaff || perms?.['pos.inventory'] === true

    const { searchParams } = new URL(request.url)
    const days = parseInt(searchParams.get('days') || '30')

    const now = new Date()
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0)
    const todayEnd   = new Date(now); todayEnd.setHours(23, 59, 59, 999)
    const periodStart = new Date(now); periodStart.setDate(now.getDate() - days)
    const last7Start  = new Date(now); last7Start.setDate(now.getDate() - 7)

    const tenantId = payload.mongoUri || payload.userId

    // ── Base match filters ────────────────────────────────────────────────────
    const baseSaleMatch: any = { userId: ownerObjId, voidedAt: null }
    if (branchObjId) baseSaleMatch.branchId = branchObjId
    if (isStaff) baseSaleMatch.staffId = new Types.ObjectId(payload.userId)

    const todaySaleMatch = { ...baseSaleMatch, createdAt: { $gte: todayStart, $lte: todayEnd } }
    const periodSaleMatch = { ...baseSaleMatch, createdAt: { $gte: periodStart } }
    const last7SaleMatch  = { ...baseSaleMatch, createdAt: { $gte: last7Start } }

    // ── Date ranges for stock financials ─────────────────────────────────────
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)

    // ── Parallelise all independent DB calls ──────────────────────────────────
    const [
      todaySales,
      todayHospitalitySales,
      todayCustomers,
      // owner-only below
      periodSalesRaw,
      allTimeSalesAgg,
      allTimeHospAgg,
      periodHospSales,
      last7HospSales,
      products,
      staffCount,
      customers,
      rentalAgg,
      todayKitchenOrders,
      recentKitchenOrders,
      recentRetailOrders,
      recentHospOrders,
      stockMonthlyPaid,
      stockAllUnpaid,
      stockAllPrepaid,
    ] = await Promise.all([
      // Today's retail sales (light — only fields needed)
      models.Sale.find(todaySaleMatch)
        .select('total discount debt source payments paymentMethod createdAt')
        .lean(),

      // Today's hospitality
      models.HospitalityOrder ? models.HospitalityOrder.find({
        tenantId,
        createdAt: { $gte: todayStart, $lte: todayEnd },
        status: 'completed',
        ...(isStaff ? { servedBy: payload.userId } : {}),
      }).select('total discount payments paymentMethod createdAt').lean() : Promise.resolve([]),

      // Today's credit payments AND customer deposits received from customer ledger.
      // $elemMatch narrows to customers that have at least one ledger entry matching
      // all conditions — MongoDB can use the ledger subdocument indexes to skip
      // customers with no qualifying entries before loading their ledger arrays.
      models.Customer.find({
        userId: ownerObjId,
        ledger: { $elemMatch: {
          date: { $gte: todayStart, $lte: todayEnd },
          type: { $in: ['payment', 'deposit', 'deposit_refund'] },
          ...(branchObjId ? { branchId: branchObjId } : {}),
        }},
      }).select('name ledger').lean(),

      // Period sales (for charts + payment methods) — populate only for top products
      canSeeReports ? models.Sale.find(periodSaleMatch)
        .select('total discount debt source payments paymentMethod items costOfGoodsSold createdAt')
        .populate('items.productId', 'productName')
        .lean() : Promise.resolve([]),

      // All-time aggregate: count + sum via $group — NO full document fetch
      canSeeReports ? models.Sale.aggregate([
        { $match: branchObjId ? { userId: ownerObjId, branchId: branchObjId, voidedAt: null } : { userId: ownerObjId, voidedAt: null } },
        { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: '$total' }, discount: { $sum: { $ifNull: ['$discount', 0] } } } },
      ]) : Promise.resolve([]),

      // All-time hospitality aggregate
      canSeeReports && models.HospitalityOrder ? models.HospitalityOrder.aggregate([
        { $match: { tenantId, status: 'completed' } },
        { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: '$total' } } },
      ]) : Promise.resolve([]),

      // Period hospitality sales
      canSeeReports && models.HospitalityOrder ? models.HospitalityOrder.find({
        tenantId, status: 'completed', createdAt: { $gte: periodStart },
      }).select('total discount debt payments paymentMethod items createdAt').lean() : Promise.resolve([]),

      // Last-7-days hospitality (for chart)
      canSeeReports && models.HospitalityOrder ? models.HospitalityOrder.find({
        tenantId, status: 'completed', createdAt: { $gte: last7Start },
      }).select('total createdAt').lean() : Promise.resolve([]),

      // Product stock stats — aggregated directly from ProductInventory joined
      // to the product catalog. Returns one row per product with summed stock
      // across all branches (or just the selected branch), plus the catalog
      // price/threshold fields needed for value and low-stock calculations.
      // This replaces a full Product.find + a separate invAggOwner pipeline.
      canSeeReports ? models.ProductInventory.aggregate([
        { $match: branchObjId
            ? { userId: ownerObjId, branchId: branchObjId }
            : { userId: ownerObjId } },
        { $group: { _id: '$productId', stock: { $sum: '$stock' } } },
        { $lookup: {
            from: 'products',
            localField: '_id',
            foreignField: '_id',
            as: 'prod',
          } },
        // Drop inventory rows where the product no longer exists in the catalog
        // or has been soft-archived via a merge.
        { $unwind: { path: '$prod', preserveNullAndEmptyArrays: false } },
        { $match: { 'prod.mergedInto': null } },
        { $project: {
            _id: 1,
            stock: 1,
            sellingPrice: '$prod.sellingPrice',
            buyingPrice:  '$prod.buyingPrice',
            lowStockThreshold: '$prod.lowStockThreshold',
          } },
      ]) : Promise.resolve([]),

      // Staff count
      branchObjId
        ? models.Staff.countDocuments({ userId: ownerObjId, branchId: branchObjId, active: true })
        : models.Staff.countDocuments({ userId: ownerObjId, active: true }),

      // Credit payments + customer deposits for period.
      // $elemMatch ensures MongoDB uses the ledger subdocument indexes to skip
      // customers with no entries in the period before loading their ledger arrays.
      canSeeReports ? models.Customer.find({
        userId: ownerObjId,
        ledger: { $elemMatch: {
          date: { $gte: periodStart },
          type: { $in: ['payment', 'deposit', 'deposit_refund'] },
          ...(branchObjId ? { branchId: branchObjId } : {}),
        }},
      }).select('ledger').lean() : Promise.resolve([]),

      // Rental aggregate — count + revenue, no full fetch
      canSeeReports ? models.RentalBooking.aggregate([
        { $match: branchObjId ? { userId: ownerObjId, branchId: branchObjId } : { userId: ownerObjId } },
        { $group: {
          _id: '$status',
          count: { $sum: 1 },
          revenue: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$totalAmount', 0] } },
        }},
      ]) : Promise.resolve([]),

      // Today's kitchen orders
      models.KitchenOrder.find({
        userId: ownerObjId,
        createdAt: { $gte: todayStart, $lte: todayEnd },
        ...(branchObjId ? { branchId: branchObjId } : {}),
      }).select('status tableNumber waiterName orderNumber createdAt preparingAt readyAt').lean(),

      // Recent kitchen orders (last 5)
      models.KitchenOrder.find({
        userId: ownerObjId,
        ...(branchObjId ? { branchId: branchObjId } : {}),
      }).sort({ createdAt: -1 }).limit(5)
        .select('status tableNumber waiterName orderNumber createdAt').lean(),

      // Recent retail orders (last 10)
      models.Sale.find({ userId: ownerObjId, voidedAt: null, ...(branchObjId ? { branchId: branchObjId } : {}) })
        .sort({ createdAt: -1 }).limit(10)
        .select('total createdAt source orderNumber staffId')
        .populate('staffId', 'name firstName lastName').lean(),

      // Recent hospitality orders (last 10)
      models.HospitalityOrder ? models.HospitalityOrder.find({ tenantId, status: 'completed' })
        .sort({ createdAt: -1 }).limit(10)
        .select('total createdAt orderNumber').lean() : Promise.resolve([]),

      // Branch inventories slot removed — product stats are now computed
      // entirely from the `products` aggregation above (ProductInventory joined
      // to products), which handles both branch and owner scope in one pass.

      // ── Stock financials — run in parallel with the rest ─────────────────
      // These three were previously a sequential block after Promise.all resolved.
      // Moving them here saves one full serial round-trip on every owner dashboard load.
      canSeeReports && !isStaff ? (models as any).StockReceipt.aggregate([
        { $match: { ...(branchObjId ? { userId: ownerObjId, branchId: branchObjId } : { userId: ownerObjId }),
            paymentStatus: 'paid', paidAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$totalCost' } } },
      ]) : Promise.resolve([]),

      canSeeReports && !isStaff ? (models as any).StockReceipt.aggregate([
        { $match: { ...(branchObjId ? { userId: ownerObjId, branchId: branchObjId } : { userId: ownerObjId }),
            paymentStatus: 'unpaid' } },
        { $group: { _id: null, total: { $sum: '$totalCost' } } },
      ]) : Promise.resolve([]),

      canSeeReports && !isStaff ? (models as any).StockReceipt.aggregate([
        { $match: { ...(branchObjId ? { userId: ownerObjId, branchId: branchObjId } : { userId: ownerObjId }),
            paymentStatus: 'prepaid' } },
        { $group: { _id: null, total: { $sum: '$totalCost' } } },
      ]) : Promise.resolve([]),
    ])

    // ── Stock financial data (owner view only) ───────────────────────────────
    // Values were computed in the main Promise.all above — no extra round-trip.
    let stockFinancials = {
      investedThisMonth: 0,
      totalOwedToSuppliers: 0,
      totalAdvancesOut: 0,
      netSupplierPosition: 0,
    }
    if (canSeeReports && !isStaff) {
      const invested = (stockMonthlyPaid as any[])[0]?.total || 0
      const owed     = (stockAllUnpaid  as any[])[0]?.total || 0
      const advances = (stockAllPrepaid as any[])[0]?.total || 0
      stockFinancials = {
        investedThisMonth:    invested,
        totalOwedToSuppliers: owed,
        totalAdvancesOut:     advances,
        netSupplierPosition:  owed - advances,
      }
    }

    // ── Today's credit collected + deposits received ─────────────────────────────
    // Use the shared processLedgerEntries helper so today's byPayment matches
    // the breakdown route exactly — same query, same logic, same keys.
    const staffScopeIdForToday = isStaff ? payload.userId : null
    const {
      creditCollectedTotal: creditCollected,
      byPaymentFromLedger:  todayByPaymentFromLedger,
      depositsReceivedTotal,
    } = processLedgerEntries(todayCustomers as any[], todayStart, todayEnd, staffScopeIdForToday, branchContext)

    // ── Today stats ───────────────────────────────────────────────────────────
    const todayAll     = [...(todaySales as any[]), ...(todayHospitalitySales as any[])]
    const salesRevenue = todayAll.reduce((s: number, x: any) => s + x.total, 0)

    const todayStats = {
      totalOrders:  todayAll.length,
      totalRevenue: salesRevenue + creditCollected,
      bySource: {
        pos:         (todaySales as any[]).filter((s: any) => !s.source || s.source === 'pos').reduce((s: number, x: any) => s + x.total, 0),
        kds:         (todaySales as any[]).filter((s: any) => s.source === 'kds').reduce((s: number, x: any) => s + x.total, 0),
        rental:      (todaySales as any[]).filter((s: any) => s.source === 'rental').reduce((s: number, x: any) => s + x.total, 0),
        hospitality: (todayHospitalitySales as any[]).reduce((s: number, x: any) => s + x.total, 0),
      },
      // mergeByPayment adds deposit receipt cash inflows to the sales cash totals
      // under the same raw method key — no case-mismatch, no overwrite.
      byPayment:    mergeByPayment(computeByPayment(todayAll), todayByPaymentFromLedger),
      creditIssued: (todaySales as any[]).reduce((s: number, x: any) => s + (x.debt || 0), 0),
      creditCollected,
      depositsReceivedTotal,
    }

    // ── Staff-only minimal response ───────────────────────────────────────────
    if (isStaff && !canSeeReports) {
      const [staffRecentOrders, staffRecentHosp] = await Promise.all([
        models.Sale.find({ userId: ownerObjId, staffId: new Types.ObjectId(payload.userId), voidedAt: null, ...(branchObjId ? { branchId: branchObjId } : {}) })
          .sort({ createdAt: -1 }).limit(10).select('total createdAt source').lean(),
        models.HospitalityOrder ? models.HospitalityOrder.find({ tenantId, servedBy: payload.userId })
          .sort({ createdAt: -1 }).limit(10).select('total createdAt orderNumber').lean() : Promise.resolve([]),
      ])

      const combinedOrders = [
        ...(staffRecentOrders as any[]).map((o: any) => ({ ...o, source: 'retail', orderNum: o._id.toString().slice(-6).toUpperCase() })),
        ...(staffRecentHosp as any[]).map((o: any) => ({ ...o, source: 'hospitality', orderNum: o.orderNumber })),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 10)

      let staffProducts = null
      if (canSeeInventory) {
        const [total, lowStockItems] = await Promise.all([
          branchObjId
            ? models.ProductInventory.countDocuments({ userId: ownerObjId, branchId: branchObjId })
            : models.Product.countDocuments({ userId: ownerObjId }),
          branchObjId
            ? models.ProductInventory.countDocuments({ userId: ownerObjId, branchId: branchObjId, stock: { $lt: 10 } })
            : models.ProductInventory.countDocuments({ userId: ownerObjId, stock: { $lt: 10 } }),
        ])
        staffProducts = { total, lowStockItems, stockValue: 0, totalStock: 0, outOfStockItems: 0 }
      }

      return NextResponse.json({ stats: { isStaffView: true, todayStats, recentOrders: combinedOrders, products: staffProducts } })
    }

    // ── All-time totals from aggregation (no full fetch) ──────────────────────
    const retailAgg = (allTimeSalesAgg as any[])[0] || { count: 0, revenue: 0, discount: 0 }
    const hospAgg   = (allTimeHospAgg as any[])[0]  || { count: 0, revenue: 0 }
    const totalSales   = retailAgg.count + hospAgg.count
    const totalRevenue = retailAgg.revenue + hospAgg.revenue
    const totalDiscount = retailAgg.discount
    const averageSaleValue = totalSales > 0 ? totalRevenue / totalSales : 0

    // ── Period revenue by source ──────────────────────────────────────────────
    const revenueBySource = {
      pos:         (periodSalesRaw as any[]).filter((s: any) => !s.source || s.source === 'pos').reduce((s: number, x: any) => s + x.total, 0),
      kds:         (periodSalesRaw as any[]).filter((s: any) => s.source === 'kds').reduce((s: number, x: any) => s + x.total, 0),
      rental:      (periodSalesRaw as any[]).filter((s: any) => s.source === 'rental').reduce((s: number, x: any) => s + x.total, 0),
      hospitality: (periodHospSales as any[]).reduce((s: number, x: any) => s + x.total, 0),
    }

    // ── Product stats ─────────────────────────────────────────────────────────
    // `products` is now the result of a ProductInventory aggregate that already
    // has stock summed per product and catalog fields joined. Each row:
    //   { _id, stock, sellingPrice, buyingPrice, lowStockThreshold }
    let productStats: any
    {
      const rows = products as any[]
      let totalStock = 0, stockValue = 0, stockValueAtCost = 0, lowStockCount = 0, outOfStockCount = 0
      for (const row of rows) {
        const stock = row.stock || 0
        totalStock     += stock
        stockValue      += stock * (row.sellingPrice || 0)
        stockValueAtCost += stock * (row.buyingPrice  || 0)
        if (stock < (row.lowStockThreshold || 10)) lowStockCount++
        if (stock === 0) outOfStockCount++
      }
      productStats = {
        total: rows.length,
        totalStock,
        stockValue,
        stockValueAtCost,
        estimatedProfit: stockValue - stockValueAtCost,
        lowStockItems:   lowStockCount,
        outOfStockItems: outOfStockCount,
      }
    }

    // ── Strip cost fields if caller lacks pos.buying-price ───────────────────
    const showCost = canSeeBuyingPrice(payload)
    if (!showCost && productStats) {
      const { stockValueAtCost, estimatedProfit, ...safeStats } = productStats
      productStats = safeStats
    }

    // ── Sales by day chart (last 7 days) ──────────────────────────────────────
    const salesByDay: Record<string, { date: string; sales: number; revenue: number }> = {}
    // Retail last-7: filter from periodSalesRaw (avoid extra query if days >= 7)
    const last7SalesRetail = days >= 7
      ? (periodSalesRaw as any[]).filter((s: any) => new Date(s.createdAt) >= last7Start)
      : await models.Sale.find(last7SaleMatch).select('total createdAt').lean()

    for (const sale of [...last7SalesRetail, ...(last7HospSales as any[])]) {
      const date = new Date(sale.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      if (!salesByDay[date]) salesByDay[date] = { date, sales: 0, revenue: 0 }
      salesByDay[date].sales += 1
      salesByDay[date].revenue += sale.total
    }

    // ── Top products ──────────────────────────────────────────────────────────
    const productSales: Record<string, { name: string; quantity: number; revenue: number }> = {}
    for (const sale of periodSalesRaw as any[]) {
      for (const item of sale.items || []) {
        const name = item.productId?.productName || 'Unknown'
        if (!productSales[name]) productSales[name] = { name, quantity: 0, revenue: 0 }
        productSales[name].quantity += item.quantity
        productSales[name].revenue += item.price * item.quantity
      }
    }
    for (const sale of periodHospSales as any[]) {
      for (const item of sale.items || []) {
        const name = item.name || 'Unknown'
        if (!productSales[name]) productSales[name] = { name, quantity: 0, revenue: 0 }
        productSales[name].quantity += item.quantity
        productSales[name].revenue += item.totalPrice
      }
    }

    // ── Payment methods + credit for period ───────────────────────────────────
    const paymentMethods: Record<string, { method: string; count: number; total: number }> = {}
    let creditIssued = 0
    for (const sale of [...(periodSalesRaw as any[]), ...(periodHospSales as any[])]) {
      if (sale.debt && sale.debt > 0) creditIssued += sale.debt
      const byPayment = computeByPayment([sale])
      for (const [method, amount] of Object.entries(byPayment)) {
        if (!paymentMethods[method]) paymentMethods[method] = { method, count: 0, total: 0 }
        paymentMethods[method].count += 1
        paymentMethods[method].total += amount as number
      }
    }

    // Use shared helper for period customer ledger — credit settlements + deposit receipts
    const periodStaffScopeId = isStaff ? payload.userId : null
    const {
      creditCollectedTotal: periodCreditCollected,
      byPaymentFromLedger:  periodByPaymentFromLedger,
    } = processLedgerEntries(customers as any[], periodStart, new Date(), periodStaffScopeId, branchContext)

    // Merge period deposit inflows into the paymentMethods chart
    for (const [method, amount] of Object.entries(periodByPaymentFromLedger)) {
      if (!paymentMethods[method]) paymentMethods[method] = { method, count: 0, total: 0 }
      paymentMethods[method].total += amount
    }

    // ── COGS + gross profit for period (retail sales only — hosp has no COGS) ─
    const periodCOGS = (periodSalesRaw as any[]).reduce(
      (sum: number, s: any) => sum + (s.costOfGoodsSold || 0), 0
    )
    const periodRevenue = (periodSalesRaw as any[]).reduce((s: number, x: any) => s + x.total, 0)
      + (periodHospSales as any[]).reduce((s: number, x: any) => s + x.total, 0)
    const grossProfit   = periodRevenue - periodCOGS
    const grossMarginPct = periodRevenue > 0
      ? Math.round((grossProfit / periodRevenue) * 100)
      : 0

    // ── Recent orders ─────────────────────────────────────────────────────────
    const recentOrders = [
      ...(recentRetailOrders as any[]).map((o: any) => ({ ...o, source: 'retail', orderNum: o._id.toString().slice(-6).toUpperCase() })),
      ...(recentHospOrders as any[]).map((o: any) => ({ ...o, source: 'hospitality', orderNum: o.orderNumber })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 10)

    // ── Rental stats from aggregation ─────────────────────────────────────────
    const rentalByStatus = Object.fromEntries((rentalAgg as any[]).map((r: any) => [r._id, r]))
    const rentalStats = {
      totalBookings: (rentalAgg as any[]).reduce((s: number, r: any) => s + r.count, 0),
      activeRentals: ((rentalByStatus['active']?.count || 0) + (rentalByStatus['overdue']?.count || 0)),
      completedRentals: rentalByStatus['completed']?.count || 0,
      rentalRevenue: (rentalAgg as any[]).reduce((s: number, r: any) => s + r.revenue, 0),
    }

    // ── KDS stats ─────────────────────────────────────────────────────────────
    const completedKds = (todayKitchenOrders as any[]).filter((o: any) => o.status === 'collected')
    const prepTimes = completedKds
      .filter((o: any) => o.preparingAt && o.readyAt)
      .map((o: any) => (new Date(o.readyAt).getTime() - new Date(o.preparingAt).getTime()) / 60000)

    return NextResponse.json({
      stats: {
        isStaffView: false,
        totalSales, totalRevenue, totalDiscount, averageSaleValue, revenueBySource,
        creditIssued,
        creditCollected: periodCreditCollected,
        recentPeriod: {
          days,
          totalSales: (periodSalesRaw as any[]).length + (periodHospSales as any[]).length,
          revenue: periodRevenue,
          discount: (periodSalesRaw as any[]).reduce((s: number, x: any) => s + (x.discount || 0), 0) + (periodHospSales as any[]).reduce((s: number, x: any) => s + (x.discount || 0), 0),
          costOfGoodsSold: periodCOGS,
          grossProfit,
          grossMarginPct,
        },
        products: productStats,
        staffCount,
        charts: {
          salesByDay: Object.values(salesByDay),
          topProducts: Object.values(productSales).sort((a, b) => b.revenue - a.revenue).slice(0, 5),
          paymentMethods: Object.values(paymentMethods),
        },
        recentOrders,
        todayStats,
        rentalStats,
        stockFinancials,
        kdsStats: {
          todayTotal: (todayKitchenOrders as any[]).length,
          todayCompleted: completedKds.length,
          todayActive: (todayKitchenOrders as any[]).filter((o: any) => o.status !== 'collected').length,
          tablesServed: new Set((todayKitchenOrders as any[]).map((o: any) => o.tableNumber)).size,
          avgPrepMins: prepTimes.length ? Math.round(prepTimes.reduce((a: number, b: number) => a + b, 0) / prepTimes.length) : 0,
          recentKitchenOrders: (recentKitchenOrders as any[]).map((o: any) => ({ ...o, id: o._id.toString() })),
        },
      },
    })
  } catch (error) {
    console.error('[Dashboard Stats] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch dashboard statistics' }, { status: 500 })
  }
}
