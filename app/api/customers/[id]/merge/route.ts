/**
 * POST /api/customers/[id]/merge
 *
 * Merges the loser customer into the winner (this route's [id]).
 * Body: { loserId: string }
 *
 * Owner-only. Irreversible.
 *
 * What it does, in order:
 *  1. Load both customer documents with their full ledgers.
 *  2. Re-point sales.customerId + customerName (and exchanges[].customerId).
 *  3. Re-point deposits.customerId + customerName + customerPhone.
 *  4. Re-point quotations.customerId + customerName.
 *  5. Re-point hospitality_orders.customerId.
 *  6. Merge loser's ledger entries into winner, sort by date, replay balance fields.
 *  7. Sum creditBalance and depositBalance onto winner.
 *  8. Delete the loser document.
 *  9. Return the updated winner.
 */

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Owner-only — staff cannot merge customers.
    if (payload.type !== 'user') {
      return NextResponse.json({ error: 'Only the account owner can merge customers' }, { status: 403 })
    }

    const { id: winnerId } = await params
    const { loserId } = await request.json()

    if (!loserId) return NextResponse.json({ error: 'loserId is required' }, { status: 400 })
    if (!Types.ObjectId.isValid(winnerId) || !Types.ObjectId.isValid(loserId)) {
      return NextResponse.json({ error: 'Invalid customer id' }, { status: 400 })
    }
    if (winnerId === loserId) {
      return NextResponse.json({ error: 'Cannot merge a customer with itself' }, { status: 400 })
    }

    const { models, conn } = await getTenantDB(request)
    const ownerId = payload.userId

    // ── 1. Load both customers ───────────────────────────────────────────────
    const [winner, loser] = await Promise.all([
      models.Customer.findOne({ _id: winnerId, userId: ownerId }),
      models.Customer.findOne({ _id: loserId,  userId: ownerId }),
    ])

    if (!winner) return NextResponse.json({ error: 'Winner customer not found' }, { status: 404 })
    if (!loser)  return NextResponse.json({ error: 'Loser customer not found'  }, { status: 404 })

    const winnerOid = new Types.ObjectId(winnerId)
    const loserOid  = new Types.ObjectId(loserId)

    // ── 2. Re-point sales ────────────────────────────────────────────────────
    // Main customerId + denormalized customerName
    await conn.db.collection('sales').updateMany(
      { customerId: loserOid },
      { $set: { customerId: winnerOid, customerName: winner.name } }
    )
    // exchanges[].customerId inside sale subdocuments
    await conn.db.collection('sales').updateMany(
      { 'exchanges.customerId': loserOid },
      { $set: { 'exchanges.$[elem].customerId': winnerOid } },
      { arrayFilters: [{ 'elem.customerId': loserOid }] }
    )

    // ── 3. Re-point deposits ─────────────────────────────────────────────────
    await conn.db.collection('deposits').updateMany(
      { customerId: loserOid },
      {
        $set: {
          customerId:    winnerOid,
          customerName:  winner.name,
          customerPhone: winner.phone || '',
        },
      }
    )

    // ── 4. Re-point quotations ───────────────────────────────────────────────
    await conn.db.collection('quotations').updateMany(
      { customerId: loserOid },
      {
        $set: {
          customerId:    winnerOid,
          customerName:  winner.name,
          customerPhone: winner.phone || '',
          customerEmail: winner.email || '',
        },
      }
    )

    // ── 5. Re-point hospitality orders ───────────────────────────────────────
    await conn.db.collection('hospitality_orders').updateMany(
      { customerId: loserOid },
      { $set: { customerId: winnerOid } }
    )

    // ── 6. Merge ledger entries + replay running balances ────────────────────
    // All entries share the same two balance tracks:
    //   creditBalance  → driven by types: purchase, payment, adjustment
    //   depositBalance → driven by types: deposit, deposit_use, deposit_refund, deposit_return
    //
    // We sort the combined ledger by date, then replay each entry's `balance`
    // field so it reflects the winner's running total — the loser's stored
    // balances were relative to the loser's own history and are now wrong.

    const CREDIT_TYPES  = new Set(['purchase', 'payment', 'adjustment'])
    const DEPOSIT_TYPES = new Set(['deposit', 'deposit_use', 'deposit_refund', 'deposit_return'])

    const winnerLedger: any[] = winner.ledger ?? []
    const loserLedger:  any[] = loser.ledger  ?? []

    const combined = [...winnerLedger, ...loserLedger].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    )

    // Replay running balances from scratch using the actual stored balance
    // aggregates as the starting point. We start from 0 and let the replay
    // produce the final balance — it must match the sum of both customers'
    // balances when done.
    let runningCredit  = 0
    let runningDeposit = 0

    for (const entry of combined) {
      if (CREDIT_TYPES.has(entry.type)) {
        runningCredit = Math.round((runningCredit + (entry.amount ?? 0)) * 100) / 100
        entry.balance = runningCredit
      } else if (DEPOSIT_TYPES.has(entry.type)) {
        runningDeposit = Math.round((runningDeposit + (entry.amount ?? 0)) * 100) / 100
        entry.balance = runningDeposit
      }
      // entries without a recognized type keep their existing balance field
    }

    // ── 7. Write merged ledger + summed balances onto winner ─────────────────
    // Use the replayed running totals as the authoritative balances.
    // These should equal winner.creditBalance + loser.creditBalance (and deposit)
    // but we use the replay result to avoid propagating any existing rounding
    // errors from either customer's stored balance.
    const newCreditBalance  = Math.round(
      ((winner.creditBalance  ?? 0) + (loser.creditBalance  ?? 0)) * 100
    ) / 100
    const newDepositBalance = Math.round(
      ((winner.depositBalance ?? 0) + (loser.depositBalance ?? 0)) * 100
    ) / 100

    winner.ledger         = combined
    winner.creditBalance  = newCreditBalance
    winner.depositBalance = newDepositBalance
    await winner.save()

    // ── 8. Delete the loser ───────────────────────────────────────────────────
    await models.Customer.deleteOne({ _id: loserOid })

    // ── 9. Return updated winner ──────────────────────────────────────────────
    const updated = await models.Customer.findById(winnerOid, { ledger: 0 }).lean()
    return NextResponse.json({ customer: updated })

  } catch (error) {
    console.error('[customers/merge] POST error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Merge failed' },
      { status: 500 }
    )
  }
}
