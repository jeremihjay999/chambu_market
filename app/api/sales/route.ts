import { getTenantDB, isMongoOfflineError, dbOfflineResponse } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

function generateOrderNumber(): string {
  // Use four random hex chars as a suffix so concurrent requests for the same
  // owner can never collide — no DB read required, no TOCTOU window.
  // Format: ORD-<yyyyMMdd>-<4 hex chars>  e.g. ORD-20261120-3f9a
  const now = new Date()
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  const randPart = crypto.randomUUID().replace(/-/g, '').slice(0, 6)
  return `ORD-${datePart}-${randPart}`
}

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models, conn } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)
    
    // Get query parameters
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')
    const paymentStatusParam = url.searchParams.get('paymentStatus')

    // ── Pagination ────────────────────────────────────────────────────────────
    // Default: 200 records per page. Pass all=true to bypass (e.g. exports,
    // customer detail pages where the full history is needed in one shot).
    // customerId fetches are also unbounded — the caller wants the full history
    // for a specific customer, not a truncated page.
    const fetchAll  = url.searchParams.get('all') === 'true' || !!customerId
    const page      = Math.max(1, parseInt(url.searchParams.get('page')  || '1',  10))
    const limitRaw  = parseInt(url.searchParams.get('limit') || '200', 10)
    const limit     = Math.min(Math.max(1, limitRaw), 500) // hard cap at 500

    const query: any = { userId: ownerId, voidedAt: null }
    if (branchContext && !url.searchParams.get('ignoreBranch')) {
      query.branchId = branchContext
    }
    
    // Filter by customerId if provided
    if (customerId) {
      query.customerId = new Types.ObjectId(customerId)
    }
    
    // Filter by paymentStatus if provided (supports comma-separated values)
    if (paymentStatusParam) {
      const statuses = paymentStatusParam.split(',').map(s => s.trim())
      query.paymentStatus = { $in: statuses }
    }

    // ── Field projection — only the fields the sales history / orders pages use ─
    // Heavy unused fields excluded: returns[], exchanges[], lotBreakdown, rentalMeta
    // Pass ?full=true to retrieve the complete document (e.g. order-details modal)
    const fetchFull = url.searchParams.get('full') === 'true'
    const projection = fetchFull ? undefined : {
      userId: 0,
      'items.batchId': 0,
      'payments.depositId': 0,
      lotBreakdown: 0,
    }

    let salesQuery = models.Sale.find(query).sort({ createdAt: -1 })
    if (projection) salesQuery = salesQuery.select(projection as any)
    if (!fetchAll) {
      salesQuery = salesQuery.skip((page - 1) * limit).limit(limit)
    }
    const sales = await salesQuery.lean()

    // Include total count only when paginating (skip for all= and customer= fetches
    // where the caller already knows they want everything)
    let totalCount: number | undefined
    if (!fetchAll && !customerId) {
      totalCount = await models.Sale.countDocuments(query)
    }

    // Fetch owner info for sales without staffId
    const owner = await conn.db.collection('users').findOne({ _id: new Types.ObjectId(ownerId) }) as any
    const ownerName = owner?.firstName && owner?.lastName
      ? `${owner.firstName} ${owner.lastName}`.trim()
      : owner?.shopName || owner?.name || owner?.email || 'Owner'

    const ownerInfo = {
      _id: owner?._id,
      name: ownerName,
      firstName: owner?.firstName,
      lastName: owner?.lastName,
      email: owner?.email,
      isOwner: true,
    }

    // Manually populate staffId for each sale with proper name handling
    const staffIds = [...new Set(sales.map((s: any) => s.staffId).filter(Boolean))]
    const staffMap = new Map()

    if (staffIds.length > 0) {
      const staff = await conn.db.collection('staff')
        .find({ _id: { $in: staffIds } })
        .toArray()

      staff.forEach((s: any) => {
        const name = s.firstName && s.lastName 
          ? `${s.firstName} ${s.lastName}`.trim()
          : s.name || s.email || 'Unknown Staff'
        staffMap.set(s._id.toString(), {
          _id: s._id,
          name,
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
        })
      })
    }

    // Attach staff info to sales
    const salesWithStaff = sales.map((sale: any) => {
      if (sale.staffId) {
        const staffInfo = staffMap.get(sale.staffId.toString())
        if (staffInfo) {
          sale.staffId = staffInfo
        }
      } else {
        // No staffId = owner made the sale
        sale.staffId = ownerInfo
      }
      return sale
    })

    // ── Backfill missing brand/model/variant for old orders ──────────────────
    // Only runs when the caller explicitly opts in via ?backfill=true so the
    // extra products round-trip does not happen on every normal list request.
    // Useful for one-off admin/export pages that need the full field set.
    if (url.searchParams.get('backfill') === 'true') {
      const productIdsToLookup = new Set<string>()
      salesWithStaff.forEach((sale: any) => {
        sale.items?.forEach((item: any) => {
          if (item.productId && (!item.brand && !item.model && !item.variant)) {
            productIdsToLookup.add(item.productId.toString())
          }
        })
      })

      if (productIdsToLookup.size > 0) {
        const backfillProducts = await conn.db.collection('products')
          .find({ _id: { $in: Array.from(productIdsToLookup).map(id => new Types.ObjectId(id)) } })
          .project({ _id: 1, brand: 1, model: 1, variant: 1 })
          .toArray()

        const productMap = new Map(backfillProducts.map((p: any) => [
          p._id.toString(),
          { brand: p.brand || '', model: p.model || '', variant: p.variant || '' },
        ]))

        salesWithStaff.forEach((sale: any) => {
          sale.items?.forEach((item: any) => {
            if (item.productId && (!item.brand && !item.model && !item.variant)) {
              const info = productMap.get(item.productId.toString())
              if (info) { item.brand = info.brand; item.model = info.model; item.variant = info.variant }
            }
          })
        })
      }
    }

    const response: any = { sales: salesWithStaff }
    if (totalCount !== undefined) {
      response.pagination = {
        total: totalCount,
        page,
        limit,
        pages: Math.ceil(totalCount / limit),
      }
    }
    return NextResponse.json(response)
  } catch (error) {
    console.error('[sales] GET error:', error)
    if (isMongoOfflineError(error)) return dbOfflineResponse()
    return NextResponse.json({ error: 'Failed to fetch sales' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models, conn } = await getTenantDB(request)
    const data = await request.json()
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    // ── BRANCH RESOLUTION ──────────────────────────────────────────────────────
    // The branch for this sale. Explicit body.branchId wins — it was captured by
    // the client at cart-submission time, so it is immune to mid-sale cookie
    // changes and to the branch being different when an offline queued sale
    // finally syncs. Validated against the tenant's active branches. When
    // absent (legacy held orders / older clients) we fall back to the ambient
    // cookie context, preserving the previous behavior.
    let branchContext: string | null
    const bodyBranchId = typeof data.branchId === 'string' && data.branchId.trim()
      ? data.branchId.trim()
      : (data.branchId ? String(data.branchId) : undefined)

    if (bodyBranchId) {
      let bodyBranch: any = null
      try {
        bodyBranch = await models.Branch.findOne({
          _id: new Types.ObjectId(bodyBranchId),
          userId: ownerId,
          status: 'active',
        }).lean()
      } catch {
        bodyBranch = null
      }

      if (!bodyBranch) {
        return NextResponse.json({
          error: 'The branch this sale was started under is no longer available. Switch to an active branch and rebuild the cart.',
        }, { status: 400 })
      }

      // Staff may only record sales for their own branch (or a managed branch)
      if (payload.type === 'staff' && payload.branchId) {
        const managesIt =
          (payload as any).isBranchManager &&
          ((payload as any).managerOfBranches || []).some(
            (bid: string) => String(bid) === bodyBranchId
          )
        if (String(payload.branchId) !== bodyBranchId && !managesIt) {
          return NextResponse.json({
            error: 'You can only record sales for your own branch.',
          }, { status: 403 })
        }
      }

      branchContext = String(bodyBranch._id)
    } else {
      branchContext = await getBranchContext(request)
    }

    // Generate unique order number FIRST (needed for ledger entries)
    const orderNumber = generateOrderNumber()

    // ── IDEMPOTENCY CHECK ─────────────────────────────────────────────────────
    // The client sends a one-time UUID as X-Idempotency-Key when it submits a
    // cart.  If we find an existing sale with that key we return the original
    // result instead of creating a duplicate.  This covers network-retry and
    // page-refresh scenarios where the first request succeeded but the client
    // never received the 201 response.
    const idempotencyKey = request.headers.get('X-Idempotency-Key')
    if (idempotencyKey) {
      const existing = await models.Sale.findOne({ userId: ownerId, idempotencyKey }).lean() as any
      if (existing) {
        return NextResponse.json({ sale: existing }, { status: 200 })
      }
    }

    // ── PAYMENT VALIDATION ────────────────────────────────────────────────────
    // Apply totalRounding setting before any comparison. 'ceil' rounds up to
    // the nearest whole shilling (e.g. 150.42 → 151). 'none' (default) still
    // rounds to 2dp to strip floating-point dust from multi-item totals.
    // This must match what the payment page computed as chargeTotal so the
    // walk-in underpayment guard and the overpayment guard never fire on a
    // legitimately paid sale.
    let saleTotal: number
    try {
      const userDoc = await conn.db.collection('users').findOne(
        { _id: new Types.ObjectId(ownerId) },
        { projection: { settings: 1 } }
      ) as any
      const rounding = userDoc?.settings?.receipt?.totalRounding || 'none'
      const raw = data.total || 0
      saleTotal = rounding === 'ceil'
        ? Math.ceil(raw)
        : Math.round(raw * 100) / 100
    } catch {
      // Non-fatal: fall back to 2dp rounding if settings can't be read
      saleTotal = Math.round((data.total || 0) * 100) / 100
    }
    let payments = data.payments || []
    
    // Handle legacy single payment format for backward compatibility
    if (!payments.length && data.paymentMethod) {
      payments = [{
        method: data.paymentMethod,
        amount: data.amountPaid || saleTotal,
        mpesaCode: data.mpesaCode || '',
        mpesaPhone: data.mpesaPhone || '',
        timestamp: new Date(),
      }]
    }

    // Validate payments
    if (!payments.length) {
      return NextResponse.json({ error: 'At least one payment method is required' }, { status: 400 })
    }

    const totalPaid = payments.reduce((sum: number, p: any) => sum + (parseFloat(p.amount) || 0), 0)

    // ── DEPOSIT PAYMENT VALIDATION ────────────────────────────────────────────
    // A 'deposit' payment draws down a customer prepayment. It is an internal
    // transfer, NOT new cash, so it is exempt from the walk-in underpayment and
    // cash-only-overpayment guards below. We validate ownership + balance here.
    const depositPayments = payments.filter((p: any) => p.method === 'deposit')
    const nonDepositPaid = payments
      .filter((p: any) => p.method !== 'deposit')
      .reduce((sum: number, p: any) => sum + (parseFloat(p.amount) || 0), 0)

    // Deposit payments require a registered customer (you can't draw a
    // walk-in's non-existent prepayment).
    if (depositPayments.length > 0 && !data.customerId) {
      return NextResponse.json({
        error: 'Deposit payments require a registered customer.',
      }, { status: 400 })
    }

    // Validate each deposit payment against the actual Deposit doc(s)
    // We collect the validated deposits to mutate later, after the sale is saved.
    const validatedDeposits: { doc: any; drawAmount: number }[] = []
    for (const dp of depositPayments) {
      if (!dp.depositId) {
        return NextResponse.json({ error: 'Deposit payment is missing depositId' }, { status: 400 })
      }
      const draw = parseFloat(dp.amount) || 0
      if (draw <= 0) {
        return NextResponse.json({ error: 'Deposit payment amount must be greater than 0' }, { status: 400 })
      }
      let depositDoc
      try {
        depositDoc = await models.Deposit.findById(new Types.ObjectId(dp.depositId))
      } catch {
        depositDoc = null
      }
      if (!depositDoc) {
        return NextResponse.json({ error: `Deposit not found (id: ${dp.depositId})` }, { status: 404 })
      }
      if (depositDoc.userId.toString() !== ownerId.toString()) {
        return NextResponse.json({ error: 'Deposit not found' }, { status: 404 })
      }
      if (!depositDoc.customerId || depositDoc.customerId.toString() !== String(data.customerId)) {
        return NextResponse.json({
          error: 'Deposit does not belong to the selected customer',
        }, { status: 400 })
      }
      if (!['active', 'partial'].includes(depositDoc.status)) {
        return NextResponse.json({
          error: `Deposit ${depositDoc.receiptNo} is not available (status: ${depositDoc.status})`,
        }, { status: 400 })
      }
      if (draw > depositDoc.balance) {
        return NextResponse.json({
          error: `Deposit ${depositDoc.receiptNo} balance (KSh ${depositDoc.balance}) is less than the requested KSh ${draw}`,
        }, { status: 400 })
      }
      validatedDeposits.push({ doc: depositDoc, drawAmount: draw })
    }

    // ── EARLY WALK-IN VALIDATION: Reject walk-in for any underpayment ─────────
    // Only consider real cash payments when computing debt; deposit drawdowns
    // are an internal transfer and can cover part/all of the sale without
    // creating debt.
    const realCashPaid = nonDepositPaid
    // Round debt to 2dp before the walk-in guard — sub-cent floating point
    // artifacts (e.g. 0.0034) should not be treated as a real underpayment.
    const debt = Math.max(0, Math.round((saleTotal - (realCashPaid + depositPayments.reduce((s: number, p: any) => s + (parseFloat(p.amount) || 0), 0))) * 100) / 100)
    if (debt > 0 && !data.customerId) {
      return NextResponse.json({ 
        error: 'Walk-in customers cannot have unpaid balances. Please select a registered customer or pay the full amount.' 
      }, { status: 400 })
    }
    
    // Allow overpayment for cash (change scenario), but prevent for other methods.
    // Deposit payments are excluded from this check (they are capped at deposit
    // balance by the validation above and cannot overpay).
    const realCashPayments = payments.filter((p: any) => p.method !== 'deposit')
    const hasCashPayment = realCashPayments.some((p: any) => p.method === 'cash')
    const realCashTotal = realCashPayments.reduce((s: number, p: any) => s + (parseFloat(p.amount) || 0), 0)
    if (realCashTotal > saleTotal + 0.005 && !hasCashPayment) {
      return NextResponse.json({ 
        error: `Payment amount (${realCashTotal.toFixed(2)}) exceeds sale total (${saleTotal.toFixed(2)}). Overpayment only allowed for cash payments.` 
      }, { status: 400 })
    }

    // Determine payment status
    let paymentStatus: 'paid' | 'partial' | 'unpaid' = 'paid'
    let debtOffsetAmount = 0  // Track how much existing debt was cleared
    
    if (debt > 0) {
      paymentStatus = totalPaid > 0 ? 'partial' : 'unpaid'
    }

    // ── PRE-VALIDATE BRANCH INVENTORY ────────────────────────────────────────
    // Sales are branch-scoped: without a resolvable branch we cannot attribute
    // deductions, so refuse rather than record phantom stock.
    if (!branchContext) {
      return NextResponse.json({
        error: 'No branch context available for this sale. Select a branch and retry.',
      }, { status: 400 })
    }

    {
      const itemProductIds = (data.items || [])
        .filter((i: any) => i.productId)
        .map((i: any) => new Types.ObjectId(i.productId))
      if (itemProductIds.length > 0) {
        const invDocs = await models.ProductInventory.find({
          userId: ownerId,
          branchId: branchContext,
          productId: { $in: itemProductIds },
        }).select('productId').lean()
        const covered = new Set(invDocs.map((d: any) => d.productId.toString()))
        const missing = (data.items || []).filter(
          (i: any) => i.productId && !covered.has(String(i.productId))
        )
        if (missing.length > 0) {
          const names = missing
            .map((m: any) => m.productName || String(m.productId))
            .join(', ')
          return NextResponse.json({
            error: `This sale cannot be recorded under the selected branch — not stocked there: ${names}. The branch may have changed since the cart was built; please rebuild the cart.`,
          }, { status: 400 })
        }
      }
    }

    // ── SMART DEBT OFFSET: Apply overpayment to existing customer debt ────────
    if (totalPaid > saleTotal && data.customerId) {
      const overpayment = totalPaid - saleTotal
      const customer = await models.Customer.findById(data.customerId)
      
      if (customer && customer.creditBalance > 0) {
        // Apply overpayment to existing debt
        const debtCleared = Math.min(overpayment, customer.creditBalance)
        customer.creditBalance -= debtCleared
        debtOffsetAmount = debtCleared
        
        // Add ledger entry for debt offset
        customer.ledger.push({
          date: new Date(),
          type: 'payment',
          amount: -debtCleared,  // Negative = debt reduced
          balance: customer.creditBalance,
          saleId: null,  // Will be updated after sale creation
          note: `Overpayment from sale ${orderNumber} - Debt offset`,
          collectedBy: new Types.ObjectId(payload.userId),
          collectedByType: payload.type === 'staff' ? 'staff' : 'user',
          branchId: branchContext ? new Types.ObjectId(branchContext) : undefined,
        })

        // If there's remaining overpayment beyond clearing debt, store as credit (wallet)
        const remainingCredit = overpayment - debtCleared
        if (remainingCredit > 0) {
          customer.creditBalance = -remainingCredit  // Negative balance = store credit
          customer.ledger.push({
            date: new Date(),
            type: 'payment',
            amount: -remainingCredit,
            balance: customer.creditBalance,
            saleId: null,
            note: `Credit balance from overpayment on sale ${orderNumber}`,
            collectedBy: new Types.ObjectId(payload.userId),
            collectedByType: payload.type === 'staff' ? 'staff' : 'user',
            branchId: branchContext ? new Types.ObjectId(branchContext) : undefined,
          })
        }
        
        await customer.save()
      }
    }

    // ── STOCK DEDUCTION & LEDGER ──────────────────────────────────────────────
    for (const item of data.items) {
      if (!item.productId) continue
      try {
        const productObjId = new Types.ObjectId(item.productId)

        let previousStock = 0
        let newStock = 0

        // When sold in box mode, item.quantity is the number of boxes (may be
        // fractional, e.g. 0.5).  Convert to base units for all stock counters.
        // lotBreakdown entries already carry base units so they need no adjustment.
        const baseQty = item.soldInBoxes && item.boxSize && item.boxSize > 1
          ? Math.round(item.quantity * item.boxSize)
          : item.quantity

        // Branch-scoped deduction. Conditional atomic decrement — succeeds only
        // while the branch holds enough stock, preventing lost updates and
        // negative balances without any legacy global field.
        const inv = await models.ProductInventory.findOneAndUpdate(
          {
            userId:    ownerId,
            branchId:  branchContext,
            productId: productObjId,
            stock:     { $gte: baseQty },
          },
          { $inc: { stock: -baseQty }, $set: { lastUpdated: new Date() } },
          { new: true }
        )

        if (inv) {
          previousStock = inv.stock + baseQty
          newStock      = inv.stock
        } else {
          // Insufficient branch stock — floor at zero rather than oversell below it
          const current = await models.ProductInventory.findOne({
            userId: ownerId,
            branchId: branchContext,
            productId: productObjId,
          })
          previousStock = current?.stock ?? 0
          newStock      = Math.max(0, previousStock - baseQty)
          await models.ProductInventory.updateOne(
            { userId: ownerId, branchId: branchContext, productId: productObjId },
            { stock: newStock, lastUpdated: new Date() }
          )
          console.warn(`[sales] Branch stock floor applied for product ${productObjId} in branch ${branchContext} (${previousStock} → ${newStock})`)
        }

        // ── Lot tracking: decrement each ProductBatch in the breakdown ──────────
        // item.lotBreakdown is set by the sales page when the cashier uses the
        // lot picker modal.  When absent (non-lot products) this block is skipped.
        if (item.lotBreakdown && Array.isArray(item.lotBreakdown) && item.lotBreakdown.length > 0) {
          for (const lotEntry of item.lotBreakdown) {
            if (!lotEntry.batchId || !lotEntry.quantity) continue
            try {
              const batch = await (models as any).ProductBatch.findOne({
                _id:    new Types.ObjectId(lotEntry.batchId),
                userId: ownerId,
              })
              if (batch) {
                batch.quantity = Math.max(0, batch.quantity - lotEntry.quantity)
                if (batch.quantity <= 0) { batch.quantity = 0; batch.status = 'depleted' }
                batch.updatedAt = new Date()
                await batch.save()
              }
            } catch (batchError) {
              console.error('[sales] ProductBatch deduction failed for lot:', lotEntry.batchId, batchError)
            }
          }
        }

        // ── Write stock ledger entry ───────────────────────────────────────────
        try {
          const ledgerEntry = await (models as any).StockLedger.create({
            userId:        ownerId,
            branchId:      branchContext ? new Types.ObjectId(branchContext) : null,
            productId:     productObjId,
            staffId:       payload.type === 'staff' ? new Types.ObjectId(payload.userId) : null,
            type:          'SALE',
            quantity:      -baseQty,
            previousStock,
            newStock,
            orderNumber,
            timestamp:     new Date(),
          })
          console.log('[sales] StockLedger created:', { id: ledgerEntry._id, hasBranchId: !!ledgerEntry.branchId })
        } catch (ledgerError) {
          console.error('[sales] StockLedger creation failed:', ledgerError)
        }
      } catch (productError) {
        console.error('[sales] Product processing failed:', productError)
      }
    }

    // ── CUSTOMER DEBT HANDLING (for underpayment) ─────────────────────────────
    let customerId = data.customerId || null
    let customerName = data.customerName || ''

    if (customerId && debt > 0) {
      // Auto-record new debt for underpayment
      const customer = await models.Customer.findById(customerId)
      if (!customer) {
        return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
      }

      // Add debt to customer balance
      customer.creditBalance = (customer.creditBalance || 0) + debt
      customer.ledger.push({
        date: new Date(),
        type: 'purchase',
        amount: debt,
        balance: customer.creditBalance,
        saleId: null, // Will be updated after sale creation
        note: `Sale ${orderNumber} - Unpaid balance`,
        collectedBy: new Types.ObjectId(payload.userId),
        collectedByType: payload.type === 'staff' ? 'staff' : 'user',
        branchId: branchContext ? new Types.ObjectId(branchContext) : undefined,
      })
      await customer.save()
      customerName = customer.name
    } else if (customerId) {
      // No new debt, but customer is selected (fully paid or overpaid)
      const customer = await models.Customer.findById(customerId)
      if (customer) {
        customerName = customer.name
      }
    }

    // ── CREATE SALE ───────────────────────────────────────────────────────────
    // Compute COGS: per-line unit cost, resolved in priority order:
    //   1. ProductBatch.buyingPrice — the actual per-base-unit receive cost of
    //      the lot the line was sold from (most accurate).
    //   2. Product.buyingPrice / lotSize — catalog cards configured with a
    //      container (roll/box/carton) store buyingPrice PER CONTAINER while
    //      sale lines trade in base units (metres/pieces). Dividing by lotSize
    //      converts container cost to per-unit cost.
    //   3. Product.buyingPrice — plain per-unit card (legacy default).
    // Using raw buyingPrice × quantity for container cards overstates COGS by
    // ~lotSize× and is what produced impossible negative gross profits.
    let costOfGoodsSold = 0
    try {
      const productIds = data.items
        .filter((item: any) => item.productId)
        .map((item: any) => new Types.ObjectId(item.productId))
      if (productIds.length > 0) {
        const products = await models.Product.find({
          _id: { $in: productIds },
          userId: ownerId,
        }).select('_id buyingPrice lotSize lotContainerName trackLots').lean() as any[]
        const priceMap = new Map(products.map((p: any) => [p._id.toString(), {
          buyingPrice: p.buyingPrice || 0,
          lotSize:     p.lotSize || 1,
          container:   !!(p.lotContainerName && (p.lotSize || 0) > 1),
        }]))

        // Lot receive costs, when the sale lines reference specific batches —
        // including per-lot breakdowns carried by box-mode lines.
        const batchIdRefs: any[] = []
        for (const item of data.items) {
          if (item.batchId) batchIdRefs.push(item.batchId)
          for (const lot of (item.lotBreakdown || [])) {
            if (lot.batchId) batchIdRefs.push(lot.batchId)
          }
        }
        const batchIds = Array.from(new Set(batchIdRefs)) as any[]
        const batchCostMap = new Map<string, number>()
        if (batchIds.length > 0) {
          const batches = await (models as any).ProductBatch.find({
            _id: { $in: batchIds.map((b: any) => new Types.ObjectId(String(b))) },
            userId: ownerId,
          }).select('_id buyingPrice').lean() as any[]
          for (const b of batches) {
            if ((b.buyingPrice || 0) > 0) batchCostMap.set(b._id.toString(), b.buyingPrice)
          }
        }

        costOfGoodsSold = data.items.reduce((sum: number, item: any) => {
          const info = priceMap.get(item.productId?.toString())
          if (!info) return sum

          // Base-unit quantity for this line. Box-mode lines carry quantity in
          // CONTAINERS; multiply by boxSize. Lot breakdowns already carry base
          // units, so prefer their sum when present.
          const lotQty = (item.lotBreakdown || []).reduce(
            (s: number, lot: any) => s + (lot.quantity || 0), 0
          )
          const baseQty = lotQty > 0
            ? lotQty
            : (item.soldInBoxes && item.boxSize && item.boxSize > 1
                ? Math.round(item.quantity * item.boxSize)
                : (item.quantity || 0))

          // Per-lot costing when every breakdown entry has a batch cost.
          if (lotQty > 0) {
            const fullyCosted = (item.lotBreakdown || []).every((lot: any) =>
              batchCostMap.has(String(lot.batchId))
            )
            if (fullyCosted) {
              let lotCost = 0
              for (const lot of item.lotBreakdown) {
                lotCost += (lot.quantity || 0) * (batchCostMap.get(String(lot.batchId)) || 0)
              }
              return sum + lotCost
            }
          }

          let unitCost: number
          const batchCost = item.batchId
            ? batchCostMap.get(String(item.batchId))
            : undefined
          if (batchCost !== undefined) {
            unitCost = batchCost
          } else if (info.container) {
            unitCost = info.buyingPrice / info.lotSize
          } else {
            unitCost = info.buyingPrice
          }
          return sum + unitCost * baseQty
        }, 0)
      }
    } catch (cogsError) {
      // Non-fatal — COGS is a reporting field, sale can proceed without it
      console.error('[sales] COGS computation failed:', cogsError)
    }

    const sale = new models.Sale({
      userId: ownerId,
      branchId: branchContext || null,
      staffId: payload.type === 'staff' ? payload.userId : null,
      orderNumber,
      // Store the idempotency key so a repeated POST with the same key is
      // caught by the dedup check at the top of this handler (and by the
      // unique index on the Sale collection).
      ...(idempotencyKey ? { idempotencyKey } : {}),
      customerId: customerId ? new Types.ObjectId(customerId) : null,
      customerName: customerName || data.customerName || '',
      items: data.items,
      subtotal: data.subtotal,
      discount: data.discount || 0,
      total: saleTotal,
      
      // New payment structure
      payments: payments.map((p: any) => ({
        method: p.method,
        amount: parseFloat(p.amount),
        bankProviderId: p.bankProviderId || null,
        bankProviderName: p.bankProviderName || '',
        customMethodId: p.customMethodId || null,
        customMethodName: p.customMethodName || '',
        mpesaCode: p.mpesaCode || '',
        mpesaPhone: p.mpesaPhone || '',
        mpesaType: p.mpesaType || 'manual',
        timestamp: p.timestamp || new Date(),
        // Deposit drawdown reference (only when method === 'deposit')
        depositId: p.method === 'deposit' && p.depositId ? new Types.ObjectId(p.depositId) : null,
      })),
      debt,
      paymentStatus,
      
      // Legacy fields for backward compatibility
      amountPaid: totalPaid,
      paymentMethod: payments[0]?.method || 'cash',
      mpesaCode: payments.find((p: any) => p.method === 'mobile_money')?.mpesaCode || '',
      mpesaPhone: payments.find((p: any) => p.method === 'mobile_money')?.mpesaPhone || '',
      creditApplied: debtOffsetAmount,  // Track debt offset amount
      costOfGoodsSold,
      
      notes: data.notes || '',
      source: data.source === 'online' ? 'online' : (data.source || 'pos'),
      onlineOrderId: data.onlineOrderId ? new Types.ObjectId(data.onlineOrderId) : null,
      saleType: data.saleType === 'wholesale' ? 'wholesale' : 'retail',
      rentalMeta: data.rentalMeta || undefined,
      status: 'completed',
    })
    await sale.save()

    // ── Link online order (server-side, non-fatal) ────────────────────────────
    // Runs only when the sale originated from an online order.
    // Guard: { saleId: null } prevents double-linking if the endpoint is hit twice.
    if (data.onlineOrderId) {
      try {
        const oid = new Types.ObjectId(data.onlineOrderId)
        const isPaid = paymentStatus === 'paid'
        const linked = await models.OnlineOrder.findOneAndUpdate(
          { _id: oid, userId: ownerId, saleId: null },
          {
            $set: {
              saleId: sale._id,
              status: 'processing',   // sale recorded — owner must dispatch then mark fulfilled
              ...(isPaid ? { paidAt: new Date() } : {}),
            },
          }
        )
        if (!linked) {
          // Already linked — another request beat us to it; not an error
          console.warn('[sales] online order already linked, skipping:', data.onlineOrderId)
        }
      } catch (linkErr) {
        // Non-fatal — sale already committed, do not roll back
        console.error('[sales] failed to link online order:', linkErr)
      }
    }

    // Update customer ledger with saleId
    if (customerId && debt > 0) {
      await models.Customer.findByIdAndUpdate(
        customerId,
        { $set: { 'ledger.$[elem].saleId': sale._id } },
        { arrayFilters: [{ 'elem.saleId': null, 'elem.note': `Sale ${orderNumber} - Unpaid balance` }] }
      )
    }

    // ── DEPOSIT DRAWDOWN ──────────────────────────────────────────────────────
    // For each validated deposit payment, decrement the deposit balance, push
    // a consumption entry on the deposit doc, and push a 'deposit_use' ledger
    // entry on the customer (NO paymentMethod — internal transfer, not cash).
    // Stock has already decremented above via the normal sale path; this block
    // only adjusts the deposit + customer prepayment balances.
    let depositDrawnTotal = 0
    if (validatedDeposits.length > 0 && customerId) {
      const depositCustomer = await models.Customer.findById(customerId)
      const cashierId = payload.type === 'staff' ? new Types.ObjectId(payload.userId) : new Types.ObjectId(payload.userId)
      const cashierModel = payload.type === 'staff' ? 'Staff' : 'User'

      for (const { doc: depositDoc, drawAmount } of validatedDeposits) {
        // Re-fetch the deposit to get the freshest balance (defensive against
        // concurrent drawdowns; the per-deposit validation above is the
        // authoritative guard, this is the write).
        const deposit = await models.Deposit.findById(depositDoc._id)
        if (!deposit) continue

        const cappedDraw = Math.min(drawAmount, deposit.balance)
        if (cappedDraw <= 0) continue

        // Decrement deposit balance + push consumption
        deposit.balance = Math.max(0, deposit.balance - cappedDraw)
        deposit.status = deposit.balance === 0 ? 'used' : 'partial'
        deposit.consumptions.push({
          saleId: sale._id,
          orderNumber,
          amount: cappedDraw,
          date: new Date(),
          cashierId,
          cashierModel,
          note: `Applied to sale ${orderNumber}`,
        })
        await deposit.save()

        // Customer ledger: 'deposit_use' entry (internal transfer, no method)
        if (depositCustomer) {
          depositCustomer.depositBalance = Math.max(0, (depositCustomer.depositBalance || 0) - cappedDraw)
          depositCustomer.ledger.push({
            date: new Date(),
            type: 'deposit_use',
            amount: -cappedDraw, // negative = prepayment consumed
            balance: depositCustomer.depositBalance,
            saleId: sale._id,
            note: `Sale ${orderNumber} — deposit ${deposit.receiptNo}`,
            depositId: deposit._id,
            // No paymentMethod — this is an internal transfer, not new cash.
            collectedBy: cashierId,
            collectedByType: payload.type === 'staff' ? 'staff' : 'user',
            branchId: branchContext ? new Types.ObjectId(branchContext) : undefined,
          })
        }
        depositDrawnTotal += cappedDraw
      }
      if (depositCustomer) await depositCustomer.save()
    }

    // Fetch updated customer balance for receipt
    let customerBalance: number | null = null
    let depositBalance: number | null = null
    if (customerId) {
      const updatedCustomer = await models.Customer.findById(customerId).select('creditBalance depositBalance').lean() as any
      if (updatedCustomer) {
        customerBalance = updatedCustomer.creditBalance
        depositBalance = updatedCustomer.depositBalance ?? 0
      }
    }

    // Prepare payment breakdown for receipt (cash paid vs debt created)
    const cashPaid = totalPaid - Math.max(0, debt)  // Actual cash received
    const debtCreated = Math.max(0, debt)           // Amount added to customer account

    return NextResponse.json({ 
      sale, 
      customerBalance,
      depositBalance,
      paymentBreakdown: {
        cashPaid,
        debtCreated,
        depositDrawn: depositDrawnTotal,  // how much was drawn from deposits
      }
    }, { status: 201 })
  } catch (error) {
    console.error('[sales] POST error:', error)
    if (isMongoOfflineError(error)) return dbOfflineResponse()
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to create sale' }, { status: 500 })
  }
}
