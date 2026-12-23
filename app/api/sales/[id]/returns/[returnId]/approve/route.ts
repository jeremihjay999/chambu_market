// ─── PATCH /api/sales/[id]/returns/[returnId]/approve ─────────────────────────
// Approve or reject a pending return request
// On approval: processes stock changes and updates sale status

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; returnId: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    
    // Only owners can approve
    if (payload.type !== 'user') {
      return NextResponse.json({ error: 'Only owners can approve returns' }, { status: 403 })
    }

    const { models } = await getTenantDB(request)
    const ownerId = payload.userId
    const branchContext = await getBranchContext(request)

    const { id, returnId } = await params
    const data = await request.json()
    const { status } = data

    // Validate status
    if (!['approved', 'rejected'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    const saleId = new Types.ObjectId(id)
    
    // Get sale
    const sale = await models.Sale.findOne({
      _id: saleId,
      userId: ownerId,
    })

    if (!sale) {
      return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
    }

    // ── Branch resolution ──────────────────────────────────────────────────
    // Stock must be restored to the branch where the SALE was recorded, not
    // wherever the approver happens to be browsing. Fall back to the ambient
    // branch context only for legacy sales that carry no branchId.
    const effectiveBranch = sale.branchId?.toString() || branchContext

    // Find the return entry
    const returnIndex = sale.returns.findIndex((r: any) => r._id.toString() === returnId)
    if (returnIndex === -1) {
      return NextResponse.json({ error: 'Return not found' }, { status: 404 })
    }

    const returnEntry = sale.returns[returnIndex]

    // Check if already processed
    if (returnEntry.status !== 'pending') {
      return NextResponse.json({ error: 'Return already processed' }, { status: 400 })
    }

    // Update return status
    sale.returns[returnIndex].status = status
    sale.returns[returnIndex].approvedBy = new Types.ObjectId(ownerId)
    sale.returns[returnIndex].approvedAt = new Date()

    // If approved, process stock changes
    if (status === 'approved') {
      const productObjId = returnEntry.productId

      // Stock restoration is branch-scoped: the sale's branch is required.
      if (!effectiveBranch) {
        return NextResponse.json({
          error: 'This sale has no branch recorded — restore stock via a manual stock count instead.',
        }, { status: 400 })
      }

      // Get current product stock
      const product = await models.Product.findOne({
        _id: productObjId,
        userId: ownerId,
      })

      if (product) {
        let previousStock = 0
        let newStock = 0
        let movementType = ''

        // Branch-scoped balance: read ProductInventory.stock for the SALE's
        // branch — the authoritative per-branch figure the POS trades on.
        const invBefore = await models.ProductInventory.findOne({
          userId: ownerId,
          branchId: effectiveBranch,
          productId: productObjId,
        })
        const branchPrevStock = invBefore?.stock ?? 0

        if (returnEntry.condition === 'resellable') {
          // Return to inventory — restore to the sale's branch additively
          movementType = 'RETURN'

          previousStock = branchPrevStock
          newStock = branchPrevStock + returnEntry.quantity

          await models.ProductInventory.findOneAndUpdate(
            {
              userId: ownerId,
              branchId: effectiveBranch,
              productId: productObjId,
            },
            {
              $inc: { stock: returnEntry.quantity },
              $set: { lastUpdated: new Date() },
              $setOnInsert: {
                userId: ownerId,
                branchId: effectiveBranch,
                productId: productObjId,
                reserved: 0,
              },
            },
            { upsert: true }
          )

          // ── Lot tracking: reverse the specific ProductBatch ─────────────
          // returnEntry.batchId is set at return-request time from the original
          // sale line item.  Use it directly — more reliable than scanning
          // sale.items when the same product appears on multiple lot lines.
          const batchIdToReverse = returnEntry.batchId

          if (batchIdToReverse) {
            try {
              const batch = await (models as any).ProductBatch.findOne({
                _id: batchIdToReverse,
                userId: ownerId,
              })

              if (batch) {
                batch.quantity  = batch.quantity + returnEntry.quantity
                // Revive a depleted batch when stock is returned to it
                if (batch.status === 'depleted' && batch.quantity > 0) {
                  batch.status = 'active'
                }
                batch.updatedAt = new Date()
                await batch.save()
              }
            } catch (batchErr) {
              // Non-fatal: aggregate stock was already corrected above
              console.error('[returns/approve] ProductBatch reversal failed:', batchErr)
            }
          }
        } else if (returnEntry.condition === 'damaged') {
          // Do not restock - record as damage. Balance unchanged.
          previousStock = branchPrevStock
          newStock = branchPrevStock
          movementType = 'DAMAGE'
        }

        // Create stock ledger entry — branch-scoped snapshots
        await (models as any).StockLedger.create({
          userId: ownerId,
          branchId: new Types.ObjectId(effectiveBranch),
          productId: productObjId,
          saleId: saleId,
          staffId: returnEntry.returnedBy || null,
          type: movementType,
          quantity: returnEntry.condition === 'resellable' ? returnEntry.quantity : -returnEntry.quantity,
          previousStock,
          newStock,
          orderNumber: sale.orderNumber,
          reason: returnEntry.reason,
          notes: `Approved return: ${returnEntry.notes || ''}`,
          timestamp: new Date(),
        })
      }

      // ── Deposit-funded return: credit the deposit portion back ─────────────
      // Returning goods that were paid via a customer prepayment must restore
      // the customer's store credit — NOT pay cash (which would bypass the
      // deposit-refund approval gate). We credit depositBalance and reopen the
      // original deposit(s) proportionally. The non-deposit portion keeps the
      // existing return behaviour (refund recorded on the sale, settled by the
      // business as usual). This block only runs when the sale was partly/fully
      // funded by deposits, so non-deposit sales are unaffected.
      if (status === 'approved' && sale.payments && Array.isArray(sale.payments) && sale.customerId) {
        const depositPayments = sale.payments.filter(
          (p: any) => p.method === 'deposit' && p.depositId
        )
        if (depositPayments.length > 0 && (sale.total || 0) > 0) {
          const totalDepositPaid = depositPayments.reduce((s: number, p: any) => s + (p.amount || 0), 0)
          const depositFraction = totalDepositPaid / sale.total
          const refundToDeposit = (returnEntry.refundAmount || 0) * depositFraction

          if (refundToDeposit > 0.0001) {
            const customer = await models.Customer.findById(sale.customerId)
            if (customer) {
              customer.depositBalance = (customer.depositBalance || 0) + refundToDeposit
              customer.ledger.push({
                date: new Date(),
                type: 'deposit_return',
                amount: refundToDeposit, // positive = prepayment credited back
                balance: customer.depositBalance,
                saleId: sale._id,
                depositId: depositPayments[0].depositId, // primary deposit reference
                note: `Return ${sale.orderNumber} — deposit credited back (deposit-funded portion)`,
                collectedBy: new Types.ObjectId(ownerId),
                collectedByType: payload.type === 'staff' ? 'staff' : 'user',
                branchId: sale.branchId || undefined,
              } as any)
              await customer.save()

              // Reopen the deposit doc(s) so the credited amount is drawable again.
              // Distribute the credit proportionally to how each deposit funded
              // the sale. Skip deposits already refunded/voided (the customer was
              // made whole via the refund) — the aggregate depositBalance above
              // already reflects the credit in that case.
              for (const dp of depositPayments) {
                const deposit = await models.Deposit.findById(dp.depositId)
                if (!deposit) continue
                if (deposit.status === 'refunded' || deposit.status === 'void') continue

                const portion = totalDepositPaid > 0 ? (dp.amount / totalDepositPaid) * refundToDeposit : 0
                if (portion <= 0) continue

                deposit.balance = (deposit.balance || 0) + portion
                // Reopen a fully-drawn deposit now that it has balance again
                if (deposit.status === 'used' && deposit.balance > 0) {
                  deposit.status = 'partial'
                }
                // Append a compensating (negative) consumption entry so the
                // deposit's history shows the reversal cleanly.
                deposit.consumptions.push({
                  saleId: sale._id,
                  orderNumber: sale.orderNumber,
                  amount: -portion, // negative = credit back (reverses the draw)
                  date: new Date(),
                  cashierId: new Types.ObjectId(ownerId),
                  cashierModel: payload.type === 'staff' ? 'Staff' : 'User',
                  note: `Return credit from ${sale.orderNumber}`,
                } as any)
                await deposit.save()
              }
            }
          }
        }
      }

      // Update sale totals and status
      const approvedReturns = sale.returns.filter((r: any) => r.status === 'approved')
      const totalReturnedValue = approvedReturns.reduce((sum: number, r: any) => sum + (r.refundAmount || 0), 0)
      
      const totalOriginalQuantity = sale.items.reduce((sum: number, item: any) => sum + item.quantity, 0)
      const totalReturnedQuantity = approvedReturns.reduce((sum: number, r: any) => sum + r.quantity, 0)
      const isFullyReturned = totalReturnedQuantity >= totalOriginalQuantity

      sale.totalReturned = totalReturnedValue
      sale.isPartiallyReturned = !isFullyReturned && totalReturnedQuantity > 0
      sale.isFullyReturned = isFullyReturned
      sale.status = isFullyReturned ? 'refunded' : (totalReturnedQuantity > 0 ? 'partially_refunded' : sale.status)
    }

    await sale.save()

    return NextResponse.json({
      success: true,
      message: `Return ${status}`,
      returnEntry: sale.returns[returnIndex],
    })
  } catch (error) {
    console.error('[returns/approve] PATCH error:', error)
    return NextResponse.json({ error: 'Failed to process return approval' }, { status: 500 })
  }
}
