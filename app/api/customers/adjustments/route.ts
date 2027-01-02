/**
 * GET /api/customers/adjustments
 *
 * Global, owner-only audit log of every manual ledger adjustment posted
 * across the tenant. Reads customer ledger entries of type 'adjustment'
 * (stamped by POST /api/customers/[id]/adjust) and flattens them into one
 * chronological list with customer, track, amount, reason, poster and branch.
 *
 * Query params:
 *   page     number (default 1)
 *   limit    number (default 50, max 200)
 *   branchId ObjectId — restrict to adjustments stamped at a branch
 *
 * Response: { adjustments, total, page, pages }
 *   Each adjustment: { _id, customerId, customerName, date, track, amount,
 *                      balanceAfter, reason, depositId, branchName, postedBy }
 */

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Owner-only — adjustments are owner actions; so is their audit trail.
    if (payload.type !== 'user') {
      return NextResponse.json(
        { error: 'Only the account owner can view the adjustment log' },
        { status: 403 }
      )
    }

    const { models, conn } = await getTenantDB(request)
    const ownerId = payload.userId

    const ownerObjId = Types.ObjectId.isValid(ownerId)
      ? new Types.ObjectId(ownerId)
      : ownerId

    const { searchParams } = new URL(request.url)
    const page       = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit      = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const branchParam = searchParams.get('branchId')
    const branchFilter = branchParam && Types.ObjectId.isValid(branchParam)
      ? branchParam
      : null

    // ── Fetch every customer with at least one adjustment entry ────────────
    // $elemMatch + the { userId, 'ledger.type': 1 } index keeps this a narrow
    // scan: only customers holding adjustment entries are loaded.
    const customers = await models.Customer.find({
      userId: ownerObjId,
      ledger: { $elemMatch: { type: 'adjustment' } },
    }).select('name ledger').lean() as any[]

    // ── Flatten + filter + sort ─────────────────────────────────────────────
    let adjustments: any[] = []
    for (const customer of customers) {
      for (const entry of customer.ledger || []) {
        if (entry.type !== 'adjustment') continue
        if (branchFilter && entry.branchId?.toString() !== branchFilter) continue
        adjustments.push({
          _id:           entry._id?.toString() || `${customer._id}-${entry.date}`,
          customerId:    customer._id.toString(),
          customerName:  customer.name,
          date:          entry.date,
          // adjustTrack is stamped by the adjust endpoint; depositId presence
          // is the fallback for entries posted before the field existed.
          track:         entry.adjustTrack || (entry.depositId ? 'deposit' : 'credit'),
          amount:        entry.amount ?? 0,
          balanceAfter:  entry.balance ?? null,
          reason:        entry.note || '',
          depositId:     entry.depositId?.toString() || null,
          branchId:      entry.branchId?.toString() || null,
          postedById:    entry.collectedBy?.toString() || null,
          postedByType:  entry.collectedByType || null,
        })
      }
    }

    adjustments.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    )

    const total = adjustments.length
    const offset = (page - 1) * limit
    const paged = adjustments.slice(offset, offset + limit)

    // ── Resolve branch + poster display names ──────────────────────────────
    const branchIds = [...new Set(paged.map(a => a.branchId).filter(Boolean))] as string[]
    const posterIds = [...new Set(paged.map(a => a.postedById).filter(Boolean))] as string[]

    const branchNameMap = new Map<string, string>()
    if (branchIds.length > 0) {
      const branches = await models.Branch.find({
        _id: { $in: branchIds.map(bid => new Types.ObjectId(bid)) },
      }).select('_id name').lean() as any[]
      for (const b of branches) branchNameMap.set(b._id.toString(), b.name)
    }

    const posterNameMap = new Map<string, string>()
    if (posterIds.length > 0) {
      const oids = posterIds.map(pid => new Types.ObjectId(pid))
      const [staffDocs, userDocs] = await Promise.all([
        conn.db.collection('staff')
          .find({ _id: { $in: oids } })
          .project({ _id: 1, name: 1, firstName: 1, lastName: 1 }).toArray(),
        conn.db.collection('users')
          .find({ _id: { $in: oids } })
          .project({ _id: 1, firstName: 1, lastName: 1, shopName: 1 }).toArray(),
      ])
      for (const s of staffDocs as any[]) {
        const name = [s.firstName, s.lastName].filter(Boolean).join(' ') || s.name || 'Staff'
        posterNameMap.set(s._id.toString(), name)
      }
      for (const u of userDocs as any[]) {
        const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.shopName || 'Owner'
        posterNameMap.set(u._id.toString(), name)
      }
    }

    const shaped = paged.map(a => ({
      ...a,
      branchName: a.branchId ? (branchNameMap.get(a.branchId) || 'Unknown branch') : null,
      postedBy:   a.postedById ? (posterNameMap.get(a.postedById) || 'Unknown') : null,
    }))

    return NextResponse.json({
      adjustments: shaped,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    })
  } catch (error) {
    console.error('[customers/adjustments] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch adjustments' }, { status: 500 })
  }
}
