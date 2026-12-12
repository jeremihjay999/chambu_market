// ─── POST /api/sales/[id]/exchange ────────────────────────────────────────────
// Process item exchange: customer returns one or more items + gets one or more
// new ones back (possibly with a net price difference).
// Stock changes happen on approval, not here — this only records a pending entry.

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

// ── Input shapes ──────────────────────────────────────────────────────────────

interface ReturnedItemInput {
  productId: string
  productName: string
  quantity: number
  price: number        // original sale price per unit
}

interface NewItemInput {
  productId: string
  productName: string
  quantity: number
  price: number          // catalog selling price
  overridePrice?: number | null  // cashier-set price; replaces catalog price when provided
  discount?: number              // per-item discount in KSh (applied after override/catalog price)
}

interface ExchangePaymentInput {
  method: string           // cash | card | mobile_money | bank | credit | custom
  amount: number
  bankProviderId?: string
  bankProviderName?: string
  customMethodId?: string
  customMethodName?: string
  mpesaCode?: string
  mpesaPhone?: string
}

interface ExchangeRequest {
  returnedItems: ReturnedItemInput[]
  newItems: NewItemInput[]

  reason: string
  notes?: string

  // Customer attribution — required when any payment method is 'credit'
  customerId?: string | null

  // Full split-payment array — preferred over the flat legacy fields
  payments?: ExchangePaymentInput[]

  // Legacy flat fields — still accepted so old clients / existing tests keep working
  paymentMethod?: string
  bankProviderId?: string
  bankProviderName?: string
  customMethodId?: string
  customMethodName?: string
  mpesaCode?: string
  mpesaPhone?: string
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const staffId = payload.type === 'staff' ? payload.userId : null

    const { id } = await params

    let body: ExchangeRequest
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const {
      returnedItems,
      newItems,
      reason,
      notes,
      customerId,
      payments,
      paymentMethod,
      bankProviderId,
      bankProviderName,
      customMethodId,
      customMethodName,
      mpesaCode,
      mpesaPhone,
    } = body

    // ── Top-level validation ───────────────────────────────────────────────────
    if (!returnedItems || returnedItems.length === 0) {
      return NextResponse.json({ error: 'At least one item to return is required' }, { status: 400 })
    }
    if (!newItems || newItems.length === 0) {
      return NextResponse.json({ error: 'At least one new item is required' }, { status: 400 })
    }
    if (!reason?.trim()) {
      // Reason is optional — default to empty string if not provided
    }

    // ── Load sale ─────────────────────────────────────────────────────────────
    const saleId = new Types.ObjectId(id)
    const sale = await models.Sale.findOne({ _id: saleId, userId: ownerId })
    if (!sale) return NextResponse.json({ error: 'Sale not found' }, { status: 404 })

    // Branch where this sale was recorded — stock checks must use it, not the
    // requester's ambient branch context (legacy sales fall back to ambient).
    const effectiveBranch = sale.branchId?.toString() || branchContext

    // ── Validate returned items ───────────────────────────────────────────────
    // Each returned item must:
    //   1. Have a valid productId and quantity > 0
    //   2. Exist in this tenant's product catalogue (so the product reference is legit)
    //   3. Appear on the original sale (so the customer actually bought it)
    //   4. Not exceed the quantity originally purchased on that sale line

    const validatedReturnedItems: Array<{
      productId: Types.ObjectId
      productName: string
      quantity: number
      price: number
    }> = []

    for (const ri of returnedItems) {
      if (!ri.productId || ri.quantity <= 0) {
        return NextResponse.json(
          { error: `Invalid returned item: ${ri.productName || ri.productId}` },
          { status: 400 }
        )
      }

      const productObjId = new Types.ObjectId(ri.productId)

      // Must exist in product catalogue
      const product = await models.Product.findOne({ _id: productObjId, userId: ownerId })
      if (!product) {
        return NextResponse.json(
          { error: `Returned product not found: ${ri.productName}` },
          { status: 404 }
        )
      }

      // Must appear on the original sale
      const saleLine = sale.items.find(
        (item: any) => item.productId?.toString() === ri.productId
      )
      if (!saleLine) {
        return NextResponse.json(
          { error: `${ri.productName} was not on this sale` },
          { status: 400 }
        )
      }

      // Cannot return more than was sold
      if (ri.quantity > saleLine.quantity) {
        return NextResponse.json(
          {
            error: `Cannot return ${ri.quantity} × ${ri.productName} — only ${saleLine.quantity} was sold`,
          },
          { status: 400 }
        )
      }

      validatedReturnedItems.push({
        productId: productObjId,
        productName: ri.productName,
        quantity: ri.quantity,
        price: ri.price,
      })
    }

    // Resolve branch context once — used for branch-aware stock checks below.
    const branchContext = await getBranchContext(request)

    // ── Validate new items ────────────────────────────────────────────────────
    // Each new item must:
    //   1. Have a valid productId and quantity > 0
    //   2. Exist in this tenant's catalogue
    //   3. Have sufficient stock
    //   4. Have a non-negative discount (if supplied)
    //   5. Have a positive overridePrice (if supplied)

    const validatedNewItems: Array<{
      productId: Types.ObjectId
      productName: string
      quantity: number
      price: number
      overridePrice: number | null
      discount: number
      effectivePrice: number
    }> = []

    for (const ni of newItems) {
      if (!ni.productId || ni.quantity <= 0) {
        return NextResponse.json(
          { error: `Invalid new item: ${ni.productName || ni.productId}` },
          { status: 400 }
        )
      }

      const productObjId = new Types.ObjectId(ni.productId)

      const product = await models.Product.findOne({ _id: productObjId, userId: ownerId })
      if (!product) {
        return NextResponse.json(
          { error: `New product not found: ${ni.productName}` },
          { status: 404 }
        )
      }

      // Use branch-level inventory when available — that is the number the UI
      // displays, so the validation must check the same source. Scoped to the
      // SALE's branch so availability is judged where the goods will be handed
      // out at approval time. Without a resolvable branch, fall back to the
      // tenant-wide availability across all branch records.
      let currentStock: number
      if (effectiveBranch) {
        const inv = await models.ProductInventory.findOne({
          userId: ownerId,
          branchId: effectiveBranch,
          productId: productObjId,
        }).lean() as any
        currentStock = inv?.stock ?? 0
      } else {
        const availabilityAgg = await models.ProductInventory.aggregate([
          { $match: { userId: ownerId, productId: productObjId } },
          { $group: { _id: '$productId', total: { $sum: '$stock' } } },
        ])
        currentStock = availabilityAgg[0]?.total ?? 0
      }

      if (currentStock < ni.quantity) {
        return NextResponse.json(
          { error: `Insufficient stock for ${ni.productName}. Available: ${currentStock}` },
          { status: 400 }
        )
      }

      const overridePrice = ni.overridePrice != null ? Number(ni.overridePrice) : null
      const discount = Number(ni.discount ?? 0)

      if (overridePrice !== null && overridePrice < 0) {
        return NextResponse.json(
          { error: `Override price for ${ni.productName} cannot be negative` },
          { status: 400 }
        )
      }
      if (discount < 0) {
        return NextResponse.json(
          { error: `Discount for ${ni.productName} cannot be negative` },
          { status: 400 }
        )
      }

      // effectivePrice = (overridePrice ?? catalogPrice) - discount, floored at 0
      const basePrice = overridePrice !== null ? overridePrice : Number(ni.price)
      const effectivePrice = Math.max(0, basePrice - discount)

      validatedNewItems.push({
        productId: productObjId,
        productName: ni.productName,
        quantity: ni.quantity,
        price: Number(ni.price),
        overridePrice,
        discount,
        effectivePrice,
      })
    }

    // ── Compute net price difference ──────────────────────────────────────────
    // positive → customer pays extra
    // negative → customer receives credit / refund
    const totalReturnedValue = validatedReturnedItems.reduce(
      (sum, ri) => sum + ri.quantity * ri.price, 0
    )
    const totalNewValue = validatedNewItems.reduce(
      (sum, ni) => sum + ni.quantity * ni.effectivePrice, 0
    )
    const priceDifference = Math.round((totalNewValue - totalReturnedValue) * 100) / 100

    // ── Validate and normalise payment entries (only relevant when customer pays extra) ──
    // The client sends a `payments` array.  For backward compat we also accept
    // the old flat fields and coerce them into a single-entry array.
    type ValidatedPayment = {
      method: string
      amount: number
      bankProviderId: string | null
      bankProviderName: string
      customMethodId: string | null
      customMethodName: string
      mpesaCode: string
      mpesaPhone: string
    }

    let validatedPayments: ValidatedPayment[] = []

    if (priceDifference > 0) {
      // Prefer the new payments array; fall back to legacy flat fields
      const rawPayments: ExchangePaymentInput[] =
        payments && payments.length > 0
          ? payments
          : paymentMethod
          ? [{ method: paymentMethod, amount: priceDifference, bankProviderId, bankProviderName, customMethodId, customMethodName, mpesaCode, mpesaPhone }]
          : []

      if (rawPayments.length === 0) {
        return NextResponse.json(
          { error: 'At least one payment entry is required when the customer pays extra' },
          { status: 400 }
        )
      }

      for (const p of rawPayments) {
        if (!p.method || typeof p.amount !== 'number' || p.amount < 0) {
          return NextResponse.json(
            { error: `Each payment entry must have a method and a non-negative amount` },
            { status: 400 }
          )
        }
        // Non-credit entries must have a positive amount (cash/card/etc actually collected)
        if (p.method !== 'credit' && p.amount <= 0) {
          return NextResponse.json(
            { error: `${p.method} payment requires an amount greater than zero` },
            { status: 400 }
          )
        }
        // Credit entries must be 0 — no cash changes hands; debt is derived from the price difference
        if (p.method === 'credit' && p.amount !== 0) {
          return NextResponse.json(
            { error: 'Credit payment amount must be 0 — the full remaining balance is posted to the customer account' },
            { status: 400 }
          )
        }
        if (p.method === 'bank' && !p.bankProviderName && !p.bankProviderId) {
          return NextResponse.json({ error: 'Bank payment is missing a provider' }, { status: 400 })
        }
        if (p.method === 'custom' && !p.customMethodName && !p.customMethodId) {
          return NextResponse.json({ error: 'Custom payment is missing a method name' }, { status: 400 })
        }
        validatedPayments.push({
          method:           p.method,
          amount:           Number(p.amount),
          bankProviderId:   p.bankProviderId   ? new Types.ObjectId(p.bankProviderId) as any   : null,
          bankProviderName: p.bankProviderName || '',
          customMethodId:   p.customMethodId   ? new Types.ObjectId(p.customMethodId) as any   : null,
          customMethodName: p.customMethodName || '',
          mpesaCode:        p.mpesaCode        || '',
          mpesaPhone:       p.mpesaPhone       || '',
        })
      }

      const totalAmountPaid = validatedPayments.reduce((s, p) => s + p.amount, 0)
      const hasCredit = validatedPayments.some(p => p.method === 'credit')
      // When credit is in the mix, the shortfall goes on account — that's valid.
      // Only block if no credit entry and cash collected is still short.
      if (!hasCredit && totalAmountPaid < priceDifference - 0.01) {
        return NextResponse.json(
          {
            error: `Total amount paid (KES ${totalAmountPaid.toLocaleString()}) is less than the price difference (KES ${priceDifference.toLocaleString()})`,
          },
          { status: 400 }
        )
      }
    }

    const totalAmountPaid  = validatedPayments.reduce((s, p) => s + p.amount, 0)
    const changeGiven      = priceDifference > 0 ? Math.max(0, totalAmountPaid - priceDifference) : 0

    // Legacy flat fields — derived from the first payment entry for backward compat
    const legacyPayment = validatedPayments[0] ?? null

    // ── Credit payment: validate customer and write ledger ────────────────────
    // Credit means the shop hands out goods without full payment — the shortfall
    // is posted to the customer's creditBalance as a debt, exactly as the main
    // sales route does for underpaid sales.
    const creditPayments = validatedPayments.filter(p => p.method === 'credit')
    // The credit entry's amount = cash paid now against that credit (often 0).
    // The actual debt = priceDifference minus all cash/card/etc collected (including any partial cash on the credit entry).
    const totalCashCollected = validatedPayments.reduce((s, p) => s + p.amount, 0)
    const creditAmount = Math.max(0, Math.round((priceDifference - totalCashCollected) * 100) / 100)

    let resolvedCustomerId: Types.ObjectId | null = null
    let resolvedCustomerName = ''
    if (creditAmount > 0) {
      // Resolve customerId: prefer what the client sent; fall back to the sale's own customerId
      const rawCustomerId = customerId || sale.customerId?.toString() || null
      if (!rawCustomerId) {
        return NextResponse.json(
          { error: 'Credit payment requires a registered customer. Assign a customer to this sale first.' },
          { status: 400 }
        )
      }
      resolvedCustomerId = new Types.ObjectId(rawCustomerId)

      // Validate the customer exists in this tenant — but do NOT write to the ledger yet.
      // The ledger write happens at approval time, not on submission, so pending exchanges
      // don't create premature debt entries that would double-post on approval.
      const customer = await models.Customer.findOne({ _id: resolvedCustomerId, userId: ownerId })
      if (!customer) {
        return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
      }
      resolvedCustomerName = customer.name || ''
    }

    // ── Build and persist the exchange entry (status: pending) ────────────────
    const exchangeEntry: any = {
      // Multi-item arrays (primary data)
      returnedItems: validatedReturnedItems,
      newItems: validatedNewItems,

      // Legacy singular fields — populated from the first item so old display
      // code that reads these fields still renders something meaningful.
      returnedProductId:   validatedReturnedItems[0].productId,
      returnedProductName: validatedReturnedItems[0].productName,
      quantityReturned:    validatedReturnedItems[0].quantity,
      returnedPrice:       validatedReturnedItems[0].price,
      newProductId:        validatedNewItems[0].productId,
      newProductName:      validatedNewItems[0].productName,
      quantityReceived:    validatedNewItems[0].quantity,
      newPrice:            validatedNewItems[0].effectivePrice,

      priceDifference,
      reason: reason?.trim() || '',
      notes: notes?.trim() || '',
      processedBy: staffId ? new Types.ObjectId(staffId) : null,
      processedAt: new Date(),
      status: 'pending',

      // Customer attribution for credit payments
      customerId:   resolvedCustomerId,
      creditAmount,

      // ── New: full split-payment array ───────────────────────────────────────
      exchangePayments: validatedPayments,
      amountPaid:       totalAmountPaid,
      changeGiven,

      // ── Legacy flat fields (derived from first payment entry) ───────────────
      paymentMethod:    legacyPayment?.method    || '',
      bankProviderId:   legacyPayment?.bankProviderId   || null,
      bankProviderName: legacyPayment?.bankProviderName || '',
      customMethodId:   legacyPayment?.customMethodId   || null,
      customMethodName: legacyPayment?.customMethodName || '',
      mpesaCode:        legacyPayment?.mpesaCode        || '',
      mpesaPhone:       legacyPayment?.mpesaPhone       || '',
    }

    await models.Sale.findByIdAndUpdate(saleId, { $push: { exchanges: exchangeEntry } })

    // Assign customer to the sale if one was resolved (credit payment) and the
    // sale doesn't already have one. Use $set only when customerId is currently
    // null/missing — avoids overwriting an existing customer on retries.
    if (resolvedCustomerId) {
      await models.Sale.findByIdAndUpdate(
        { _id: saleId, $or: [{ customerId: null }, { customerId: { $exists: false } }] },
        { $set: { customerId: resolvedCustomerId, customerName: resolvedCustomerName } }
      )
    }

    return NextResponse.json({
      success: true,
      saleNumber: sale.orderNumber,
      message: 'Exchange request submitted — awaiting approval',
      exchange: {
        returnedItems: validatedReturnedItems.map(ri => ({
          productName: ri.productName,
          quantity: ri.quantity,
          price: ri.price,
        })),
        newItems: validatedNewItems.map(ni => ({
          productName: ni.productName,
          quantity: ni.quantity,
          catalogPrice: ni.price,
          overridePrice: ni.overridePrice,
          discount: ni.discount,
          effectivePrice: ni.effectivePrice,
        })),
        totalReturnedValue,
        totalNewValue,
        priceDifference,
        amountPaid: totalAmountPaid,
        changeGiven,
        creditAmount,
        customerId: resolvedCustomerId?.toString() || null,
        payments: validatedPayments.map(p => ({
          method:           p.method,
          amount:           p.amount,
          bankProviderName: p.bankProviderName,
          customMethodName: p.customMethodName,
          mpesaCode:        p.mpesaCode,
          mpesaPhone:       p.mpesaPhone,
        })),
        status: 'pending',
      },
    }, { status: 200 })

  } catch (error) {
    console.error('[sales/[id]/exchange] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to process exchange' },
      { status: 500 }
    )
  }
}
