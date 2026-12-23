// ─── PATCH /api/sales/[id]/exchanges/[exchangeId]/approve ─────────────────────
// Approve or reject a pending exchange request.
// On approval: loops over returnedItems[] (EXCHANGE_IN) and newItems[] (EXCHANGE_OUT),
// updates stock + ledger for every line, then handles customer credit/debit.
// Falls back to legacy singular fields for old exchange records.

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; exchangeId: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Only owners can approve
    if (payload.type !== 'user') {
      return NextResponse.json({ error: 'Only owners can approve exchanges' }, { status: 403 })
    }

    const { models } = await getTenantDB(request)
    const ownerId = payload.userId
    const branchContext = await getBranchContext(request)

    const { id, exchangeId } = await params
    const data = await request.json()
    const { status } = data

    if (!['approved', 'rejected'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    const saleId = new Types.ObjectId(id)
    const sale = await models.Sale.findOne({ _id: saleId, userId: ownerId })
    if (!sale) return NextResponse.json({ error: 'Sale not found' }, { status: 404 })

    // ── Branch resolution ──────────────────────────────────────────────────
    // Exchange stock movements belong to the branch where the SALE was
    // recorded. The approver's ambient branch context is only a fallback for
    // legacy sales that carry no branchId.
    const effectiveBranch = sale.branchId?.toString() || branchContext

    // Exchange stock movements are branch-scoped — the sale's branch is required.
    if (!effectiveBranch) {
      return NextResponse.json({
        error: 'This sale has no branch recorded — process the exchange via a manual stock adjustment instead.',
      }, { status: 400 })
    }

    const exchangeIndex = sale.exchanges.findIndex((e: any) => e._id.toString() === exchangeId)
    if (exchangeIndex === -1) return NextResponse.json({ error: 'Exchange not found' }, { status: 404 })

    const ex = sale.exchanges[exchangeIndex]
    if (ex.status !== 'pending') {
      return NextResponse.json({ error: 'Exchange already processed' }, { status: 400 })
    }

    // Stamp approval metadata — kept in memory for reference during the
    // approval block below; actual persistence happens via findByIdAndUpdate
    // at the end so we never call sale.save() and never trigger full-document
    // validation on legacy subdocuments.
    const approvalMeta = {
      status,
      approvedBy: new Types.ObjectId(ownerId),
      approvedAt: new Date(),
    }

    if (status === 'approved') {
      // ── Helpers ────────────────────────────────────────────────────────────

      async function applyStockIn(
        productObjId: Types.ObjectId,
        quantity: number,
        productName: string
      ) {
        const product = await models.Product.findOne({ _id: productObjId, userId: ownerId })
        if (!product) {
          console.warn(`[exchange/approve] EXCHANGE_IN: product not found ${productObjId}`)
          return
        }

        let prevStock = 0
        let newStock = 0

        // Branch-scoped: increment additively and capture true snapshots
        const inv = await models.ProductInventory.findOneAndUpdate(
          { userId: ownerId, branchId: effectiveBranch, productId: productObjId },
          { $inc: { stock: quantity }, $set: { lastUpdated: new Date() } },
          { upsert: true, new: true }
        )
        prevStock = (inv?.stock ?? quantity) - quantity
        newStock = inv?.stock ?? quantity

        await (models as any).StockLedger.create({
          userId: ownerId,
          branchId: new Types.ObjectId(effectiveBranch),
          productId: productObjId,
          saleId,
          staffId: ex.processedBy || null,
          type: 'EXCHANGE_IN',
          quantity,
          previousStock: prevStock,
          newStock,
          orderNumber: sale.orderNumber,
          reason: ex.reason,
          notes: `Approved exchange: ${ex.notes || ''}`.trim(),
          timestamp: new Date(),
        })
      }

      async function applyStockOut(
        productObjId: Types.ObjectId,
        quantity: number,
        productName: string
      ) {
        const product = await models.Product.findOne({ _id: productObjId, userId: ownerId })
        if (!product) {
          console.warn(`[exchange/approve] EXCHANGE_OUT: product not found ${productObjId}`)
          return
        }

        let prevStock = 0
        let newStock = 0

        // Conditional atomic decrement — only succeeds when the branch holds
        // enough stock, preventing both lost updates and negative balances.
        const inv = await models.ProductInventory.findOneAndUpdate(
          {
            userId: ownerId,
            branchId: effectiveBranch,
            productId: productObjId,
            stock: { $gte: quantity },
          },
          { $inc: { stock: -quantity }, $set: { lastUpdated: new Date() } },
          { new: true }
        )
        if (inv) {
          prevStock = inv.stock + quantity
          newStock = inv.stock
        } else {
          // Insufficient branch stock — floor at zero rather than go negative
          const current = await models.ProductInventory.findOne({
            userId: ownerId,
            branchId: effectiveBranch,
            productId: productObjId,
          })
          prevStock = current?.stock ?? 0
          newStock = Math.max(0, prevStock - quantity)
          await models.ProductInventory.updateOne(
            { userId: ownerId, branchId: effectiveBranch, productId: productObjId },
            { stock: newStock, lastUpdated: new Date() }
          )
        }

        await (models as any).StockLedger.create({
          userId: ownerId,
          branchId: new Types.ObjectId(effectiveBranch),
          productId: productObjId,
          saleId,
          staffId: ex.processedBy || null,
          type: 'EXCHANGE_OUT',
          quantity: -quantity,
          previousStock: prevStock,
          newStock,
          orderNumber: sale.orderNumber,
          reason: ex.reason,
          notes: `Approved exchange: ${ex.notes || ''}`.trim(),
          timestamp: new Date(),
        })
      }

      // ── Process returned items (stock IN) ─────────────────────────────────
      // New format: returnedItems[] array
      // Legacy fallback: singular returnedProductId / quantityReturned
      const returnedItems: Array<{ productId: Types.ObjectId; productName: string; quantity: number }> =
        ex.returnedItems && ex.returnedItems.length > 0
          ? ex.returnedItems.map((ri: any) => ({
              productId: ri.productId,
              productName: ri.productName,
              quantity: ri.quantity,
            }))
          : ex.returnedProductId
          ? [{ productId: ex.returnedProductId, productName: ex.returnedProductName, quantity: ex.quantityReturned }]
          : []

      for (const ri of returnedItems) {
        await applyStockIn(ri.productId, ri.quantity, ri.productName)
      }

      // ── Process new items (stock OUT) ─────────────────────────────────────
      // New format: newItems[] array
      // Legacy fallback: singular newProductId / quantityReceived
      const newItems: Array<{ productId: Types.ObjectId; productName: string; quantity: number }> =
        ex.newItems && ex.newItems.length > 0
          ? ex.newItems.map((ni: any) => ({
              productId: ni.productId,
              productName: ni.productName,
              quantity: ni.quantity,
            }))
          : ex.newProductId
          ? [{ productId: ex.newProductId, productName: ex.newProductName, quantity: ex.quantityReceived }]
          : []

      for (const ni of newItems) {
        await applyStockOut(ni.productId, ni.quantity, ni.productName)
      }

      // ── Customer ledger for net price difference ──────────────────────────
      const priceDifference = ex.priceDifference

      // Build human-readable product name summaries for the ledger note
      const returnedSummary = returnedItems.map(r => r.productName).join(', ')
      const newSummary = newItems.map(n => n.productName).join(', ')

      if (priceDifference !== 0) {
        // Resolve the customer: prefer the exchange's own customerId (set at submission
        // for credit exchanges on previously walk-in sales), fall back to the sale's customer.
        const effectiveCustomerId = ex.customerId || sale.customerId
        const customer = effectiveCustomerId ? await models.Customer.findById(effectiveCustomerId) : null

        if (customer) {
          if (priceDifference > 0) {
            // Customer owes extra — check whether credit was used
            // Support both new exchangePayments[] array and legacy flat paymentMethod
            const hasCreditPayment =
              (ex.exchangePayments && ex.exchangePayments.some((p: any) => p.method === 'credit')) ||
              ex.paymentMethod === 'credit'

            if (hasCreditPayment) {
              // Compute debt = priceDifference - all cash collected
              // (credit entries have amount=0 so they don't reduce the debt)
              const cashCollected = (ex.exchangePayments || [])
                .filter((p: any) => p.method !== 'credit')
                .reduce((s: number, p: any) => s + (p.amount || 0), 0)
              const debtToPost = Math.max(0, Math.round((priceDifference - cashCollected) * 100) / 100)

              if (debtToPost > 0) {
                customer.creditBalance = (customer.creditBalance || 0) + debtToPost
                customer.ledger.push({
                  date: new Date(),
                  type: 'purchase',
                  amount: debtToPost,
                  balance: customer.creditBalance,
                  saleId,
                  note: `Exchange surcharge: [${returnedSummary}] → [${newSummary}]`,
                  collectedBy:      new Types.ObjectId(payload.userId),
                  collectedByType: payload.type === 'staff' ? 'staff' : 'user',
                  branchId:         sale.branchId || undefined,
                })
                await customer.save()
              }
            }
            // For cash/card/etc methods the cashier collected at the counter — no ledger entry needed.
          } else {
            // Customer gets credit back (they returned a more expensive item)
            const creditBack = Math.abs(priceDifference)
            customer.creditBalance = (customer.creditBalance || 0) - creditBack
            customer.ledger.push({
              date: new Date(),
              type: 'payment',
              amount: -creditBack,
              balance: customer.creditBalance,
              saleId,
              note: `Exchange credit: [${returnedSummary}] → [${newSummary}]`,
              collectedBy:      new Types.ObjectId(payload.userId),
              collectedByType: payload.type === 'staff' ? 'staff' : 'user',
              branchId:         sale.branchId || undefined,
            })
            await customer.save()
          }
        }
      }

      // ── Reconcile sale financials ─────────────────────────────────────────
      // The sale document must reflect the final economic reality after the
      // exchange: updated total, updated payments, correct debt and status.

      // Sum of priceDifferences across all approved exchanges (including this one).
      const approvedExchanges = sale.exchanges.filter((e: any) =>
        e._id.toString() === exchangeId ? true : e.status === 'approved'
      )
      const newTotalExchanged = approvedExchanges.reduce(
        (sum: number, e: any) => sum + (e.priceDifference || 0), 0
      )

      // 1. Recompute sale.total — sum of original total plus ALL approved exchange
      //    price differences (including this one being approved right now).
      //    newTotalExchanged already includes this exchange's priceDifference.
      const reconciledTotal = Math.round(((sale.total || 0) + newTotalExchanged - (sale.totalExchanged || 0)) * 100) / 100

      // 2. Collect cash payments from this exchange (non-credit entries) to push
      //    into sale.payments so they appear in Total Paid on the customer page.
      const exchangeCashPayments = (ex.exchangePayments || [])
        .filter((p: any) => p.method !== 'credit')
        .map((p: any) => ({
          method:           p.method === 'mpesa_stk' || p.method === 'mpesa_manual' ? 'mobile_money' : p.method,
          amount:           p.amount,
          bankProviderId:   p.bankProviderId   || null,
          bankProviderName: p.bankProviderName || '',
          customMethodId:   p.customMethodId   || null,
          customMethodName: p.customMethodName || '',
          mpesaCode:        p.mpesaCode        || '',
          mpesaPhone:       p.mpesaPhone       || '',
          timestamp:        new Date(),
        }))

      // 3. Recompute debt and paymentStatus.
      //    Total paid = original payments + exchange cash payments just added.
      const originalPaid = (sale.payments || []).reduce((s: number, p: any) => s + (p.amount || 0), 0)
      const exchangeCashCollected = exchangeCashPayments.reduce((s: number, p: any) => s + (p.amount || 0), 0)
      const totalPaidAfterExchange = Math.round((originalPaid + exchangeCashCollected) * 100) / 100
      const newDebt = Math.max(0, Math.round((reconciledTotal - totalPaidAfterExchange) * 100) / 100)
      const newPaymentStatus: 'paid' | 'partial' | 'unpaid' =
        newDebt <= 0 ? 'paid' : totalPaidAfterExchange > 0 ? 'partial' : 'unpaid'

      // ── Update sale totals and status ─────────────────────────────────────
      const saleUpdate: any = {
        $set: {
          [`exchanges.${exchangeIndex}.status`]:     status,
          [`exchanges.${exchangeIndex}.approvedBy`]: new Types.ObjectId(ownerId),
          [`exchanges.${exchangeIndex}.approvedAt`]: new Date(),
          totalExchanged:  newTotalExchanged,
          total:           reconciledTotal,
          debt:            newDebt,
          paymentStatus:   newPaymentStatus,
          amountPaid:      totalPaidAfterExchange,
          status:          'exchanged',
        },
      }

      // Push cash payments from the exchange into sale.payments
      if (exchangeCashPayments.length > 0) {
        saleUpdate.$push = { payments: { $each: exchangeCashPayments } }
      }

      await models.Sale.findByIdAndUpdate(saleId, saleUpdate, { runValidators: false })
    } else {
      // Rejection: only update the exchange status fields
      await models.Sale.findByIdAndUpdate(
        saleId,
        {
          $set: {
            [`exchanges.${exchangeIndex}.status`]: status,
            [`exchanges.${exchangeIndex}.approvedBy`]: new Types.ObjectId(ownerId),
            [`exchanges.${exchangeIndex}.approvedAt`]: new Date(),
          },
        },
        { runValidators: false }
      )
    }

    // Re-fetch the updated exchange entry to return in the response
    const updatedSale = await models.Sale.findById(saleId).lean() as any
    const updatedExchange = updatedSale?.exchanges?.[exchangeIndex]

    return NextResponse.json({
      success: true,
      message: `Exchange ${status}`,
      exchangeEntry: updatedExchange,
    })
  } catch (error) {
    console.error('[exchanges/approve] PATCH error:', error)
    return NextResponse.json({ error: 'Failed to process exchange approval' }, { status: 500 })
  }
}
