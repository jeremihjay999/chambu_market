import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models, conn } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { searchParams } = new URL(request.url)

    // includeLedger defaults to FALSE — the embedded ledger can be hundreds of
    // subdocuments per customer. Callers that only need the profile (name, phone,
    // balances) skip the name-resolution queries entirely and get a fast response.
    // Pass ?includeLedger=true to get the full ledger with collectedByName resolved.
    const includeLedger = searchParams.get('includeLedger') === 'true'

    const projection = includeLedger ? undefined : { ledger: 0 }
    const customer = await models.Customer.findOne(
      { _id: id, userId: ownerId },
      projection
    ).lean() as any
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })

    // If ledger was excluded, return immediately — no name-resolution needed
    if (!includeLedger) {
      return NextResponse.json({ customer: { ...customer, ledger: [] } })
    }

    // Resolve collectedBy names for every ledger entry so the client
    // can display "james kanyua" instead of a raw ObjectId
    const ledger: any[] = customer.ledger || []
    const collectedByIds = [...new Set(
      ledger.filter(e => e.collectedBy).map(e => e.collectedBy.toString())
    )]

    const nameMap = new Map<string, string>()
    if (collectedByIds.length > 0) {
      const oids = collectedByIds.map(i => new Types.ObjectId(i))
      const [staffDocs, userDocs] = await Promise.all([
        conn.db.collection('staff').find({ _id: { $in: oids } })
          .project({ _id: 1, name: 1, firstName: 1, lastName: 1 }).toArray(),
        conn.db.collection('users').find({ _id: { $in: oids } })
          .project({ _id: 1, firstName: 1, lastName: 1, shopName: 1, email: 1 }).toArray(),
      ])
      for (const s of staffDocs as any[]) {
        const name = [s.firstName, s.lastName].filter(Boolean).join(' ') || s.name || s._id.toString()
        nameMap.set(s._id.toString(), name)
      }
      for (const u of userDocs as any[]) {
        const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.shopName || u.email || u._id.toString()
        nameMap.set(u._id.toString(), name)
      }
    }

    // Stamp collectedByName onto each ledger entry
    const enrichedLedger = ledger.map(e => ({
      ...e,
      collectedByName: e.collectedBy ? (nameMap.get(e.collectedBy.toString()) || null) : null,
    }))

    return NextResponse.json({ customer: { ...customer, ledger: enrichedLedger } })
  } catch (error) {
    console.error('[customers/id] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch customer' }, { status: 500 })
  }
}

// Record a credit payment — supports two modes:
//
// MODE A — Allocation (new, preferred):
//   Pass `allocations: [{ saleId, amount }, ...]`.
//   Each allocation reduces that sale's `debt` and updates `paymentStatus`.
//   Sum of allocations must equal sum(payments) exactly (±1 cent tolerance).
//
//   `payments` array (new multi-method):
//     Array<{ method, amount, mpesaCode?, mpesaPhone?, bankProviderId?,
//             bankProviderName?, customMethodId?, customMethodName? }>
//   Produces one ledger entry per payment instrument so the dashboard
//   cash-by-method breakdown is accurate.
//
//   Backward compat: flat `amount`/`paymentMethod` still accepted and is
//   normalised into a single-element payments array internally.
//
//   Optional: `depositAllocations: [{ depositId, amount, saleId }]`
//   Draws from customer's existing deposit balance to cover order debt.
//   Each entry creates a deposit_use ledger entry and decrements the Deposit doc.
//
//   Optional: `excess: number`
//   Any overpayment above total order debt. Creates a new Deposit document
//   and increments customer.depositBalance. Uses the last payment method.
//
// MODE B — Pool (legacy, backward compat):
//   No `allocations` field. Behaves exactly as before: reduces
//   `customer.creditBalance` by `amount` with a single unattributed ledger entry.
//
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models, conn } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    const body = await request.json()
    const {
      // ── New multi-method array (preferred) ───────────────────────────────
      payments: paymentsRaw,  // Array<{ method, amount, mpesaCode?, ... }>

      // ── Legacy flat fields (backward compat, normalised into payments[]) ─
      amount,
      note,
      paymentMethod,
      mpesaCode,
      mpesaPhone,
      bankProviderId,
      bankProviderName,
      customMethodId,
      customMethodName,

      // ── Allocation fields ────────────────────────────────────────────────
      allocations,          // Array<{ saleId, amount }> | undefined
      depositAllocations,   // Array<{ depositId, amount, saleId }> | undefined
      excess,               // number | undefined — overpayment → store credit
    } = body

    // ── Normalise payments into a unified array ─────────────────────────────
    // If the caller sent the new `payments[]` array, use it directly.
    // Otherwise build a single-element array from the legacy flat fields so
    // the rest of the handler only needs to deal with one format.
    let payments: Array<{
      method: string
      amount: number
      mpesaCode?: string
      mpesaPhone?: string
      bankProviderId?: string
      bankProviderName?: string
      customMethodId?: string
      customMethodName?: string
    }>

    if (paymentsRaw && Array.isArray(paymentsRaw) && paymentsRaw.length > 0) {
      payments = paymentsRaw
    } else if (parseFloat(amount) > 0 && paymentMethod) {
      payments = [{
        method: paymentMethod,
        amount: parseFloat(amount),
        mpesaCode: mpesaCode || undefined,
        mpesaPhone: mpesaPhone || undefined,
        bankProviderId: bankProviderId || undefined,
        bankProviderName: bankProviderName || undefined,
        customMethodId: customMethodId || undefined,
        customMethodName: customMethodName || undefined,
      }]
    } else {
      payments = []
    }

    const totalPaymentsAmount = Math.round(payments.reduce((s, p) => s + (p.amount || 0), 0) * 100) / 100

    console.log('[customers/pay] POST — customerId:', id,
      '| totalPayments:', totalPaymentsAmount,
      '| paymentMethods:', payments.map(p => p.method).join('+') || 'none',
      '| allocations:', allocations?.length ?? 0,
      '| depositAllocations:', depositAllocations?.length ?? 0,
      '| excess:', excess ?? 0)

    // ── Basic validation ────────────────────────────────────────────────────
    const hasDepositAllocs = depositAllocations && Array.isArray(depositAllocations) && depositAllocations.length > 0
    const hasExcess = typeof excess === 'number' && excess > 0.005

    // Must have either real payments or deposit allocations
    if (totalPaymentsAmount <= 0 && !hasDepositAllocs) {
      console.warn('[customers/pay] 400 No payment amount and no deposit allocations')
      return NextResponse.json({ error: 'Invalid amount' }, { status: 400 })
    }

    // Validate each payment entry
    for (const p of payments) {
      if (!p.method) {
        console.warn('[customers/pay] 400 Payment entry missing method —', JSON.stringify(p))
        return NextResponse.json({ error: 'Each payment entry must have a method' }, { status: 400 })
      }
      if (typeof p.amount !== 'number' || p.amount <= 0) {
        console.warn('[customers/pay] 400 Payment entry invalid amount —', JSON.stringify(p))
        return NextResponse.json({ error: 'Each payment entry must have a positive amount' }, { status: 400 })
      }
    }

    const customer = await models.Customer.findOne({ _id: id, userId: ownerId })
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })

    // ── Build a method suffix string for the base note (used in Mode B) ─────
    const methodSuffix = payments.length === 1
      ? (() => {
          const p = payments[0]
          if (p.method === 'mobile_money' && p.mpesaCode) return ` (M-Pesa: ${p.mpesaCode})`
          if (p.method === 'bank' && p.bankProviderName) return ` (${p.bankProviderName})`
          if (p.method === 'custom' && p.customMethodName) return ` (${p.customMethodName})`
          if (p.method === 'cash') return ' (Cash)'
          if (p.method === 'card') return ' (Card)'
          return ''
        })()
      : payments.map(p => {
          if (p.method === 'cash') return 'Cash'
          if (p.method === 'mobile_money') return p.mpesaCode ? `M-Pesa: ${p.mpesaCode}` : 'M-Pesa'
          if (p.method === 'card') return 'Card'
          if (p.method === 'bank') return p.bankProviderName || 'Bank'
          if (p.method === 'custom') return p.customMethodName || 'Custom'
          return p.method
        }).map((s, i) => ` (${s}: KES ${payments[i].amount.toLocaleString()})`).join('')

    const baseNote = (note || 'Credit payment') + methodSuffix

    // ══════════════════════════════════════════════════════════════════════
    // MODE A — Allocation-aware
    // ══════════════════════════════════════════════════════════════════════
    if (allocations && Array.isArray(allocations) && allocations.length > 0) {

      // Validate cash allocation structure
      for (const alloc of allocations) {
        if (!alloc.saleId || typeof alloc.amount !== 'number' || alloc.amount <= 0) {
          console.warn('[customers/pay] 400 Bad cash allocation — alloc:', JSON.stringify(alloc))
          return NextResponse.json(
            { error: 'Each allocation must have a valid saleId and a positive amount' },
            { status: 400 }
          )
        }
      }

      // Deposit allocation validation — structure only. Order attribution is
      // derived server-side (FIFO across unsettled orders), so any client
      // supplied saleId on a deposit allocation is informational only and is
      // deliberately NOT validated against the sale map here.
      if (hasDepositAllocs) {
        for (const da of depositAllocations) {
          if (!da.depositId || typeof da.amount !== 'number' || da.amount <= 0) {
            console.warn('[customers/pay] 400 Bad deposit allocation — da:', JSON.stringify(da))
            return NextResponse.json(
              { error: 'Each deposit allocation must have a valid depositId and a positive amount' },
              { status: 400 }
            )
          }
        }
      }

      // Sum check: payments + deposit allocations must equal order allocations
      // Skip when there are no real payments (deposit-only flow) since there
      // is nothing incoming to reconcile against the allocation totals.
      const cashAllocTotal    = allocations.reduce((s: number, a: any) => s + a.amount, 0)
      const depositAllocTotal = hasDepositAllocs
        ? depositAllocations.reduce((s: number, a: any) => s + a.amount, 0) : 0

      if (totalPaymentsAmount > 0) {
        if (Math.abs(cashAllocTotal - totalPaymentsAmount) > 0.01 && !hasExcess) {
          console.warn('[customers/pay] 400 Payment/allocation mismatch —',
            { cashAllocTotal, totalPaymentsAmount, allocations: JSON.stringify(allocations) })
          return NextResponse.json(
            { error: `Allocation total (${cashAllocTotal}) must equal amount received (${totalPaymentsAmount})` },
            { status: 400 }
          )
        }
      }

      // Collect all saleIds (from both cash and deposit allocations)
      const allSaleIds = [
        ...allocations.map((a: any) => a.saleId),
        ...(hasDepositAllocs ? depositAllocations.filter((a: any) => a.saleId).map((a: any) => a.saleId) : []),
      ]
      const uniqueSaleIds = [...new Set(allSaleIds)]

      // Load all referenced sales
      const sales = await models.Sale.find({
        _id: { $in: uniqueSaleIds.map((s: string) => new Types.ObjectId(s)) },
        customerId: new Types.ObjectId(id),
        voidedAt: null,
      })
      const saleMap = new Map(sales.map((s: any) => [s._id.toString(), s]))

      // Validate cash allocations against sale debt
      for (const alloc of allocations) {
        const sale = saleMap.get(alloc.saleId)
        if (!sale) {
          console.warn('[customers/pay] 400 Sale not found — saleId:', alloc.saleId)
          return NextResponse.json({ error: `Sale ${alloc.saleId} not found` }, { status: 400 })
        }
        if (sale.paymentStatus === 'paid') {
          console.warn('[customers/pay] 400 Sale already paid — order:', sale.orderNumber)
          return NextResponse.json({ error: `Sale ${sale.orderNumber} is already fully paid` }, { status: 400 })
        }
        const currentDebt = sale.debt ?? sale.total
        if (alloc.amount > currentDebt + 0.01) {
          console.warn('[customers/pay] 400 Allocation exceeds debt —', { order: sale.orderNumber, allocAmt: alloc.amount, currentDebt })
          return NextResponse.json(
            { error: `Allocation for ${sale.orderNumber} (${alloc.amount}) exceeds its remaining balance (${currentDebt})` },
            { status: 400 }
          )
        }
      }

      // Deposit-allocation order attribution is derived server-side in the
      // write phase (FIFO across unsettled orders) — nothing further to
      // validate here beyond deposit structure above.

      // ── All validations passed — write ──────────────────────────────────

      const entryDate = new Date()
      const collectedBy = new Types.ObjectId(payload.userId)
      const collectedByType = payload.type === 'staff' ? 'staff' : 'user'
      const branchObjId = branchContext ? new Types.ObjectId(branchContext) : undefined

      // ── Update sale debts ─────────────────────────────────────────────────
      // Apply typed rows against REAL incoming money only, capped per row at
      // the order's remaining debt. Rows beyond the cash budget (possible in
      // deposit-only submissions where the sum check is skipped) do NOT
      // settle orders as cash — store-credit draws settle them separately
      // below, so this cap prevents double-settling the same orders.
      let appliedCashTotal = 0
      let cashBudget = Math.round(totalPaymentsAmount * 100) / 100
      for (const alloc of allocations) {
        const sale = saleMap.get(alloc.saleId)!
        const currentDebt = sale.debt ?? sale.total
        const apply = Math.round(Math.min(alloc.amount, cashBudget, currentDebt) * 100) / 100
        if (apply <= 0.005) continue
        cashBudget = Math.round((cashBudget - apply) * 100) / 100
        const newDebt = Math.max(0, Math.round((currentDebt - apply) * 100) / 100)
        sale.debt = newDebt
        sale.paymentStatus = newDebt <= 0 ? 'paid' : 'partial'
        await sale.save()
        appliedCashTotal = Math.round((appliedCashTotal + apply) * 100) / 100
      }

      // ── Push one ledger entry per payment method ──────────────────────────
      // Each entry records what physically came in. The order-level attribution
      // lives on the Sale documents (via debt/paymentStatus above).
      let runningBalance = customer.creditBalance
      for (const p of payments) {
        runningBalance = Math.round((runningBalance - p.amount) * 100) / 100

        const methodSuffixSingle = (() => {
          if (p.method === 'mobile_money' && p.mpesaCode) return ` (M-Pesa: ${p.mpesaCode})`
          if (p.method === 'bank' && p.bankProviderName) return ` (${p.bankProviderName})`
          if (p.method === 'custom' && p.customMethodName) return ` (${p.customMethodName})`
          if (p.method === 'cash') return ' (Cash)'
          if (p.method === 'card') return ' (Card)'
          return ''
        })()

        const orderRefs = allocations
          .map((a: any) => saleMap.get(a.saleId)?.orderNumber)
          .filter(Boolean)
          .join(', ')

        customer.ledger.push({
          date: entryDate,
          type: 'payment',
          amount: -p.amount,
          balance: runningBalance,
          note: (note || 'Credit payment') + methodSuffixSingle + (orderRefs ? ` → ${orderRefs}` : ''),
          // Order attribution: record EVERY settled order via saleIds.
          // saleId is populated only for single-order payments so ledger
          // displays stay truthful; multi-order payments rely on saleIds.
          saleIds: allocations.map((a: any) => new Types.ObjectId(a.saleId)),
          saleId: allocations.length === 1
            ? new Types.ObjectId(allocations[0].saleId)
            : undefined,
          collectedBy,
          collectedByType,
          branchId: branchObjId,
          paymentMethod: p.method,
          mpesaCode: p.mpesaCode || undefined,
          mpesaPhone: p.mpesaPhone || undefined,
          bankProviderId: p.bankProviderId ? new Types.ObjectId(p.bankProviderId) : undefined,
          bankProviderName: p.bankProviderName || undefined,
          customMethodId: p.customMethodId ? new Types.ObjectId(p.customMethodId) : undefined,
          customMethodName: p.customMethodName || undefined,
        })
      }

      // Cash-applied tally (appliedCashTotal) is computed in the budgeted
      // sale-debt loop above. The balance decrement is deferred until after
      // deposit processing so debt falls only by APPLIED amounts.

      // ── Process deposit allocations ───────────────────────────────────────
      // Store-credit draws are attributed to orders SERVER-SIDE. The client
      // sends only { depositId, amount }; which orders get settled is decided
      // here — FIFO (oldest unsettled first), every draw capped at each
      // order's remaining debt. This replaces the client-side "first
      // unsettled order" heuristic that cleared only the first order while
      // the customer balance dropped by the whole amount.
      let depositAppliedTotal = 0
      if (hasDepositAllocs) {
        // Remaining debt per sale AFTER the cash allocation loop above.
        const remainingDebt = new Map<string, number>()
        for (const sale of saleMap.values()) {
          remainingDebt.set(sale._id.toString(), sale.debt ?? sale.total ?? 0)
        }
        // Oldest unsettled orders first
        const unsettledSales = [...saleMap.values()]
          .filter(s => (remainingDebt.get(s._id.toString()) || 0) > 0.005)
          .sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

        const totalRemainingDebt = Math.round(
          unsettledSales.reduce((s: number, sale: any) => s + (remainingDebt.get(sale._id.toString()) || 0), 0) * 100
        ) / 100
        const requestedDrawTotal = Math.round(
          depositAllocations.reduce((s: number, a: any) => s + (a.amount || 0), 0) * 100
        ) / 100
        // Never draw more store credit than there is order debt to settle —
        // anything beyond stays on the deposit untouched.
        let drawBudget = Math.max(0, Math.min(requestedDrawTotal, totalRemainingDebt))

        // Aggregated per-sale reductions (applied to Sale docs after draws)
        const saleApplied = new Map<string, number>()
        let runningDepositBalance = customer.depositBalance || 0

        for (const da of depositAllocations) {
          const deposit = await models.Deposit.findOne({
            _id: new Types.ObjectId(da.depositId),
            userId: ownerId,
            status: { $in: ['active', 'partial'] },
          })
          if (!deposit) {
            console.warn('[customers/pay] 400 Deposit not found or not active — depositId:', da.depositId)
            return NextResponse.json({ error: `Deposit ${da.depositId} not found or not active` }, { status: 400 })
          }
          if (da.amount > deposit.balance + 0.01) {
            console.warn('[customers/pay] 400 Deposit insufficient —', { receipt: deposit.receiptNo, balance: deposit.balance, requested: da.amount })
            return NextResponse.json(
              { error: `Deposit ${deposit.receiptNo} balance (${deposit.balance}) insufficient for ${da.amount}` },
              { status: 400 }
            )
          }

          const draw = Math.min(da.amount, deposit.balance, drawBudget)
          if (draw <= 0.005) continue
          drawBudget = Math.round((drawBudget - draw) * 100) / 100

          deposit.balance = Math.max(0, Math.round((deposit.balance - draw) * 100) / 100)
          deposit.status = deposit.balance <= 0 ? 'used' : 'partial'
          deposit.consumptions = deposit.consumptions || []

          // Spread this draw across unsettled orders FIFO, capped per order
          let toApply = draw
          while (toApply > 0.005 && unsettledSales.length > 0) {
            const sale = unsettledSales[0]
            const saleKey = sale._id.toString()
            const saleDebt = remainingDebt.get(saleKey) || 0
            if (saleDebt <= 0.005) { unsettledSales.shift(); continue }

            const slice = Math.round(Math.min(toApply, saleDebt) * 100) / 100
            remainingDebt.set(saleKey, Math.round((saleDebt - slice) * 100) / 100)
            saleApplied.set(saleKey, Math.round(((saleApplied.get(saleKey) || 0) + slice) * 100) / 100)

            // Consumption audit entry per order slice (schema fields:
            // saleId / amount / date / cashierId / cashierModel / note)
            deposit.consumptions.push({
              saleId: sale._id,
              amount: slice,
              date: entryDate,
              cashierId: collectedBy,
              cashierModel: payload.type === 'staff' ? 'Staff' : 'User',
              note: `Applied to order ${sale.orderNumber}`,
            })

            // One deposit_use ledger entry per order slice — running balance
            // tracks the DEPOSIT balance (not creditBalance), and attribution
            // names the exact order settled.
            runningDepositBalance = Math.round((runningDepositBalance - slice) * 100) / 100
            customer.ledger.push({
              date: entryDate,
              type: 'deposit_use',
              amount: -slice,
              balance: runningDepositBalance,
              saleId: sale._id,
              saleIds: [sale._id],
              depositId: deposit._id,
              note: `Store credit used → ${sale.orderNumber} (${deposit.receiptNo})`,
              collectedBy,
              collectedByType,
              branchId: branchObjId,
            })

            toApply = Math.round((toApply - slice) * 100) / 100
            if ((remainingDebt.get(saleKey) || 0) <= 0.005) unsettledSales.shift()
          }

          await deposit.save()
          customer.depositBalance = Math.max(0, runningDepositBalance)
          depositAppliedTotal = Math.round((depositAppliedTotal + draw) * 100) / 100
        }

        // Apply aggregated per-sale reductions to the Sale documents
        for (const [saleKey, appliedAmt] of saleApplied.entries()) {
          const sale = saleMap.get(saleKey)
          if (!sale) continue
          const newDebt = Math.max(0, Math.round(((sale.debt ?? sale.total) - appliedAmt) * 100) / 100)
          sale.debt = newDebt
          sale.paymentStatus = newDebt <= 0 ? 'paid' : 'partial'
          await sale.save()
        }
      }

      // ── Unified debt reduction ────────────────────────────────────────────
      // Debt falls ONLY by what was actually applied to orders: typed cash
      // allocations plus store-credit draws that settled order debt. Payment
      // surplus beyond the typed rows becomes store credit below and must
      // not also reduce debt (the old code double-counted that surplus).
      const debtReduction = Math.round((appliedCashTotal + depositAppliedTotal) * 100) / 100
      customer.creditBalance = Math.max(0, Math.round((customer.creditBalance - debtReduction) * 100) / 100)

      // Server-derived surplus guards legacy clients that omit `excess`:
      // anything received beyond the typed rows becomes store credit exactly
      // once.
      const paymentSurplus = Math.round((totalPaymentsAmount - appliedCashTotal) * 100) / 100
      const effectiveExcess = Math.max(
        hasExcess ? excess : 0,
        paymentSurplus > 0 ? paymentSurplus : 0
      )
      const hasEffectiveExcess = effectiveExcess > 0.005

      // ── Process excess → store credit ─────────────────────────────────────
      if (hasEffectiveExcess) {
        // Use the last payment method for the deposit record
        const lastPayment = payments[payments.length - 1]
        const excessMethod = lastPayment?.method || 'cash'
        const excessBankProviderId = lastPayment?.bankProviderId || null
        const excessBankProviderName = lastPayment?.bankProviderName || ''
        const excessCustomMethodId = lastPayment?.customMethodId || null
        const excessCustomMethodName = lastPayment?.customMethodName || ''
        const excessMpesaCode = lastPayment?.mpesaCode || ''
        const excessMpesaPhone = lastPayment?.mpesaPhone || ''

        // Generate receipt number
        const year = new Date().getFullYear()
        const count = await models.Deposit.countDocuments({
          userId: ownerId,
          receiptNo: { $regex: `^DEP-${year}-` },
        })
        const receiptNo = `DEP-${year}-${String(count + 1).padStart(4, '0')}`

        const newDeposit = new models.Deposit({
          userId: ownerId,
          branchId: branchObjId || null,
          receiptNo,
          customerId: new Types.ObjectId(id),
          customerName: customer.name,
          customerPhone: customer.phone || '',
          amount: effectiveExcess,
          balance: effectiveExcess,
          status: 'active',
          method: excessMethod,
          bankProviderId: excessBankProviderId ? new Types.ObjectId(excessBankProviderId) : null,
          bankProviderName: excessBankProviderName,
          customMethodId: excessCustomMethodId ? new Types.ObjectId(excessCustomMethodId) : null,
          customMethodName: excessCustomMethodName,
          mpesaCode: excessMpesaCode,
          mpesaPhone: excessMpesaPhone,
          paymentReference: '',
          consumptions: [],
          refunds: [],
          note: `Overpayment from credit settlement`,
          createdBy: collectedBy,
          createdByModel: payload.type === 'staff' ? 'Staff' : 'User',
        })
        await newDeposit.save()

        customer.depositBalance = Math.round(((customer.depositBalance || 0) + effectiveExcess) * 100) / 100
        customer.ledger.push({
          date: entryDate,
          type: 'deposit',
          amount: effectiveExcess,
          balance: customer.depositBalance,
          depositId: newDeposit._id,
          note: `Store credit from overpayment (${baseNote})`,
          paymentMethod: excessMethod,
          collectedBy,
          collectedByType,
          branchId: branchObjId,
        })
      }

      await customer.save()

      return NextResponse.json({
        customer,
        paid: totalPaymentsAmount,
        allocations: allocations.length,
        depositAllocations: hasDepositAllocs ? depositAllocations.length : 0,
        depositApplied: depositAppliedTotal,
        appliedToOrders: Math.round((appliedCashTotal + depositAppliedTotal) * 100) / 100,
        excess: hasEffectiveExcess ? effectiveExcess : 0,
        mode: 'allocated',
      })
    }

    // ══════════════════════════════════════════════════════════════════════
    // MODE B — Legacy pool payment (no allocations)
    // ══════════════════════════════════════════════════════════════════════
    const payment = Math.min(totalPaymentsAmount, customer.creditBalance)
    customer.creditBalance = Math.round((customer.creditBalance - payment) * 100) / 100

    // One ledger entry per payment method even in legacy mode
    const entryDateB = new Date()
    let runningBalB = customer.creditBalance + payment // start before deduction, step down
    for (const p of payments) {
      const share = Math.min(p.amount, runningBalB)
      runningBalB = Math.round((runningBalB - share) * 100) / 100
      customer.ledger.push({
        date: entryDateB,
        type: 'payment',
        amount: -share,
        balance: runningBalB,
        note: baseNote,
        collectedBy: new Types.ObjectId(payload.userId),
        collectedByType: payload.type === 'staff' ? 'staff' : 'user',
        branchId: branchContext ? new Types.ObjectId(branchContext) : undefined,
        paymentMethod: p.method,
        mpesaCode: p.mpesaCode || undefined,
        mpesaPhone: p.mpesaPhone || undefined,
        bankProviderId: p.bankProviderId ? new Types.ObjectId(p.bankProviderId) : undefined,
        bankProviderName: p.bankProviderName || undefined,
        customMethodId: p.customMethodId ? new Types.ObjectId(p.customMethodId) : undefined,
        customMethodName: p.customMethodName || undefined,
      })
    }
    await customer.save()

    return NextResponse.json({ customer, paid: payment, mode: 'pool' })

  } catch (error) {
    console.error('[customers/pay] POST error:', error)
    return NextResponse.json({ error: 'Failed to process payment' }, { status: 500 })
  }
}
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { id } = await params
    const data = await request.json()

    // Whitelist editable profile fields. Balances (creditBalance,
    // depositBalance) and the ledger array must only change through the
    // sales / payment / deposit flows so every change stays branch-attributed.
    const editable: Record<string, any> = {}
    for (const key of ['name', 'phone', 'email', 'idNumber', 'creditLimit']) {
      if (data[key] !== undefined) editable[key] = data[key]
    }

    const customer = await models.Customer.findOneAndUpdate(
      { _id: id, userId: ownerId },
      { $set: editable },
      { new: true }
    )
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    return NextResponse.json({ customer })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update customer' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { id } = await params
    const data = await request.json()

    // Same whitelist as PUT — balances and ledger are not client-editable.
    const editable: Record<string, any> = {}
    for (const key of ['name', 'phone', 'email', 'idNumber', 'creditLimit']) {
      if (data[key] !== undefined) editable[key] = data[key]
    }

    const customer = await models.Customer.findOneAndUpdate(
      { _id: id, userId: ownerId },
      { $set: editable },
      { new: true }
    )
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    return NextResponse.json({ customer })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update customer' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { id } = await params
    const customer = await models.Customer.findOneAndDelete({ _id: id, userId: ownerId })
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to delete customer' }, { status: 500 })
  }
}
