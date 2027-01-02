/**
 * POST /api/customers/[id]/adjust
 *
 * Owner-only ledger adjustment — corrects a customer's credit or deposit
 * balance without going through the sales or deposit flows.
 *
 * Body:
 *   track:     'credit' | 'deposit'  — which balance to adjust
 *   amount:    number                — signed delta (positive = increase balance,
 *                                      negative = decrease balance)
 *   reason:    string (required)     — mandatory audit note
 *   depositId: string (optional)     — required when track = 'deposit' and an
 *                                      active deposit document should be corrected
 *                                      in sync with the customer balance
 *
 * What it does:
 *   credit track:
 *     - Adds `amount` to customer.creditBalance (positive = more debt,
 *       negative = less debt / write-off)
 *     - Pushes one ledger entry of type 'adjustment'
 *
 *   deposit track without depositId:
 *     - Adds `amount` to customer.depositBalance
 *     - Pushes one ledger entry of type 'adjustment' (deposit-flavoured note)
 *     - WARNING: the deposit document is NOT touched — use this only for
 *       balance-only corrections where no specific deposit document applies
 *
 *   deposit track with depositId:
 *     - Finds the referenced Deposit document
 *     - Adjusts both deposit.balance and customer.depositBalance by `amount`
 *     - Pushes one ledger entry of type 'adjustment'
 *     - If the adjusted deposit.balance reaches 0, sets deposit.status = 'used'
 *     - deposit.balance is floored at 0 (cannot go negative)
 *
 * Excluded from reports:
 *   The 'adjustment' type is not in the $in filter of either the EOD report
 *   or dashboard stats — these entries never appear in cash totals.
 */

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Owner-only
    if (payload.type !== 'user') {
      return NextResponse.json(
        { error: 'Only the account owner can post ledger adjustments' },
        { status: 403 }
      )
    }

    const { id } = await params
    if (!Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid customer id' }, { status: 400 })
    }

    const { models } = await getTenantDB(request)
    const ownerId = payload.userId
    const branchContext = await getBranchContext(request)

    const body = await request.json()
    const { track, amount: rawAmount, reason, depositId } = body

    // ── Validate inputs ──────────────────────────────────────────────────────
    if (!track || !['credit', 'deposit'].includes(track)) {
      return NextResponse.json(
        { error: 'track must be "credit" or "deposit"' },
        { status: 400 }
      )
    }

    const amount = typeof rawAmount === 'number' ? rawAmount : parseFloat(rawAmount)
    if (!Number.isFinite(amount) || amount === 0) {
      return NextResponse.json(
        { error: 'amount must be a non-zero number' },
        { status: 400 }
      )
    }

    if (!reason || !String(reason).trim()) {
      return NextResponse.json(
        { error: 'reason is required' },
        { status: 400 }
      )
    }

    const roundedAmount = Math.round(amount * 100) / 100

    // ── Load customer ────────────────────────────────────────────────────────
    const customer = await models.Customer.findOne({ _id: id, userId: ownerId })
    if (!customer) {
      return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    }

    const branchObjId = branchContext
      ? new Types.ObjectId(branchContext)
      : undefined

    const ownerObjId = new Types.ObjectId(payload.userId)

    // ── Credit track ─────────────────────────────────────────────────────────
    if (track === 'credit') {
      const before = customer.creditBalance ?? 0
      customer.creditBalance = Math.round((before + roundedAmount) * 100) / 100

      customer.ledger.push({
        date:            new Date(),
        type:            'adjustment',
        adjustTrack:     'credit',
        amount:          roundedAmount,
        balance:         customer.creditBalance,
        note:            String(reason).trim(),
        collectedBy:     ownerObjId,
        collectedByType: 'user',
        branchId:        branchObjId,
      })

      await customer.save()

      return NextResponse.json({
        ok:             true,
        track:          'credit',
        delta:          roundedAmount,
        balanceBefore:  before,
        balanceAfter:   customer.creditBalance,
      })
    }

    // ── Deposit track ─────────────────────────────────────────────────────────
    // With a specific deposit document
    if (depositId) {
      if (!Types.ObjectId.isValid(depositId)) {
        return NextResponse.json({ error: 'Invalid depositId' }, { status: 400 })
      }

      const deposit = await models.Deposit.findOne({
        _id:    new Types.ObjectId(depositId),
        userId: ownerId,
      })
      if (!deposit) {
        return NextResponse.json({ error: 'Deposit not found' }, { status: 404 })
      }
      if (deposit.customerId.toString() !== id) {
        return NextResponse.json(
          { error: 'Deposit does not belong to this customer' },
          { status: 400 }
        )
      }

      const depositBefore  = deposit.balance ?? 0
      const customerBefore = customer.depositBalance ?? 0

      // Floor deposit.balance at 0 — it cannot go negative
      const newDepositBalance = Math.max(
        0,
        Math.round((depositBefore + roundedAmount) * 100) / 100
      )
      // Apply only the actually-achievable delta (may be less than requested
      // if the deposit would have gone below 0)
      const actualDelta = Math.round((newDepositBalance - depositBefore) * 100) / 100

      deposit.balance = newDepositBalance
      if (newDepositBalance === 0) {
        deposit.status = 'used'
      } else if (newDepositBalance < (deposit.amount ?? 0)) {
        deposit.status = 'partial'
      } else {
        deposit.status = 'active'
      }
      await deposit.save()

      const newCustomerDepositBalance = Math.max(
        0,
        Math.round((customerBefore + actualDelta) * 100) / 100
      )
      customer.depositBalance = newCustomerDepositBalance

      customer.ledger.push({
        date:            new Date(),
        type:            'adjustment',
        adjustTrack:     'deposit',
        amount:          actualDelta,
        balance:         newCustomerDepositBalance,
        note:            String(reason).trim(),
        depositId:       deposit._id,
        collectedBy:     ownerObjId,
        collectedByType: 'user',
        branchId:        branchObjId,
      })

      await customer.save()

      return NextResponse.json({
        ok:             true,
        track:          'deposit',
        delta:          actualDelta,
        depositBefore,
        depositAfter:   newDepositBalance,
        balanceBefore:  customerBefore,
        balanceAfter:   newCustomerDepositBalance,
      })
    }

    // Deposit track without a specific deposit document
    const customerBefore = customer.depositBalance ?? 0
    customer.depositBalance = Math.max(
      0,
      Math.round((customerBefore + roundedAmount) * 100) / 100
    )
    const actualDelta = Math.round(
      (customer.depositBalance - customerBefore) * 100
    ) / 100

    customer.ledger.push({
      date:            new Date(),
      type:            'adjustment',
      adjustTrack:     'deposit',
      amount:          actualDelta,
      balance:         customer.depositBalance,
      note:            String(reason).trim(),
      collectedBy:     ownerObjId,
      collectedByType: 'user',
      branchId:        branchObjId,
    })

    await customer.save()

    return NextResponse.json({
      ok:             true,
      track:          'deposit',
      delta:          actualDelta,
      balanceBefore:  customerBefore,
      balanceAfter:   customer.depositBalance,
    })

  } catch (error) {
    console.error('[customers/adjust] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Adjustment failed' },
      { status: 500 }
    )
  }
}
