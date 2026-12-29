import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getPermittedBranchIdsFromPayload } from '@/lib/staff-branch-permissions'
import { activeOnlyQuery } from '@/lib/branch-validation'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

// Ledger entry types that move customer DEBT (creditBalance).
// amount: purchase = debt added, payment = debt collected (negative),
// adjustment = manual correction either way.
const DEBT_LEDGER_TYPES = ['purchase', 'payment', 'adjustment']
// Ledger entry types that move customer DEPOSITS (depositBalance).
// amount: deposit/deposit_return = prepayment gained, deposit_use /
// deposit_refund = prepayment consumed or returned (negative).
const DEPOSIT_LEDGER_TYPES = ['deposit', 'deposit_use', 'deposit_refund', 'deposit_return']

/**
 * Aggregation expression: sum of amounts of ledger entries of the given types
 * recorded at one of the branchScope ids. Yields the balance attributable to
 * those branches (branch debt for DEBT types, branch-held deposit for the
 * DEPOSIT types).
 */
function branchLedgerSumExpr(branchScope: Types.ObjectId[], types: string[]) {
  return {
    $sum: {
      $map: {
        input: {
          $filter: {
            input: { $ifNull: ['$ledger', []] },
            as: 'e',
            cond: {
              $and: [
                { $in: ['$$e.type', types] },
                branchScope.length === 1
                  ? { $eq: ['$$e.branchId', branchScope[0]] }
                  : { $in: ['$$e.branchId', branchScope] },
              ],
            },
          },
        },
        as: 'd',
        in: { $ifNull: ['$$d.amount', 0] },
      },
    },
  }
}

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const { searchParams } = new URL(request.url)
    const search       = searchParams.get('search') || ''
    const withDebt     = searchParams.get('withDebt') === 'true'
    const page         = Math.max(1, parseInt(searchParams.get('page')  || '1'))
    const limit        = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    // Pass ?all=true to skip pagination (e.g. export, invoice, WhatsApp flow).
    // Pass ?includeLedger=true to include the embedded ledger array (expensive —
    // only use when you genuinely need ledger data, e.g. the row-expand flow).
    const all          = searchParams.get('all') === 'true'
    const includeLedger = searchParams.get('includeLedger') === 'true'
    // Branch filter — permission-checked below. Debt/deposit figures in the
    // response are branch-attributed (from ledger entries recorded at the
    // branch) whenever a branch scope is active.
    const branchParam  = searchParams.get('branchId')

    // ── Permission scope ─────────────────────────────────────────────────────
    // null  → owner: unrestricted within the tenant
    // []    → staff with no permitted branch: no branch-scoped data at all
    // [ids] → staff: primary branch + managed branches only
    const permitted = getPermittedBranchIdsFromPayload(payload)

    let branchScope: Types.ObjectId[] | null = null

    if (branchParam) {
      if (!Types.ObjectId.isValid(branchParam)) {
        return NextResponse.json({ error: 'Invalid branch id' }, { status: 400 })
      }
      // Staff requesting a branch outside their permitted set → hard 403.
      if (permitted !== null && !permitted.some(id => id === branchParam)) {
        return NextResponse.json({ error: 'Branch access denied' }, { status: 403 })
      }
      // Ownership + active check within the tenant (defense in depth — applies
      // to owners and staff alike).
      const branch = await models.Branch.findOne(
        activeOnlyQuery({ _id: new Types.ObjectId(branchParam), userId: ownerId })
      )
      if (!branch) {
        return NextResponse.json({ error: 'Branch not found' }, { status: 404 })
      }
      branchScope = [new Types.ObjectId(branchParam)]
    } else if (permitted !== null) {
      // No explicit branch requested: "All Permitted Branches" — restrict to the
      // staff member's permitted branches, never the whole tenant.
      branchScope = permitted
        .filter(id => Types.ObjectId.isValid(id))
        .map(id => new Types.ObjectId(id))
    }

    // ── Owner scoping ────────────────────────────────────────────────────────
    // Cast the tenant owner id to ObjectId BEFORE building the query: mongoose
    // casts strings in find()/countDocuments(), but aggregation $match stages
    // do NOT cast — an uncast string userId silently matched zero documents
    // and emptied every branch-scoped response.
    const ownerObjId = Types.ObjectId.isValid(ownerId)
      ? new Types.ObjectId(ownerId)
      : ownerId

    const query: any = { userId: ownerObjId }
    if (search) query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { phone: { $regex: search, $options: 'i' } },
    ]

    if (branchScope) {
      // A customer is in scope for a branch if ANY of these is true:
      //   1. homeBranchId matches — customer was registered at this branch
      //      (covers newly created customers with no ledger activity yet)
      //   2. homeBranchId is null — customer was created by the owner and is
      //      visible to all branches
      //   3. ledger.branchId matches — customer has had a transaction here
      //
      // Conditions 1 and 3 use $in so the same expression covers both
      // single-branch staff and multi-branch managers without branching logic.
      const branchFilter =
        branchScope.length === 1
          ? {
              $or: [
                { homeBranchId: branchScope[0] },
                { homeBranchId: null },
                { 'ledger.branchId': branchScope[0] },
              ],
            }
          : {
              $or: [
                { homeBranchId: { $in: branchScope } },
                { homeBranchId: null },
                { 'ledger.branchId': { $in: branchScope } },
              ],
            }

      // Merge with an existing search $or via $and so neither gets clobbered.
      if (query.$or) {
        query.$and = [{ $or: query.$or }, branchFilter]
        delete query.$or
      } else {
        Object.assign(query, branchFilter)
      }
    }

    // ── Branch-scoped path: aggregation with per-customer branch figures ─────
    // branchDebt   = debt taken at the branch minus debt collected at the branch
    // branchDeposits = prepayment received, used and refunded at the branch
    if (branchScope) {
      const baseStages: any[] = [{ $match: query }]
      const addBranchFigures = {
        $addFields: {
          // Clamp branch-attributed sums to the customer's global balances:
          // ledger history can predate branch stamping, so a branch must never
          // report more outstanding debt (or held deposit) than the customer
          // actually has globally.
          branchDebt: {
            $max: [
              { $min: [
                branchLedgerSumExpr(branchScope, DEBT_LEDGER_TYPES),
                { $max: ['$creditBalance', 0] },
              ] },
              0,
            ],
          },
          branchDeposits: {
            $max: [
              { $min: [
                branchLedgerSumExpr(branchScope, DEPOSIT_LEDGER_TYPES),
                { $max: ['$depositBalance', 0] },
              ] },
              0,
            ],
          },
        },
      }
      const debtMatch = withDebt ? [{ $match: { branchDebt: { $gt: 0 } } }] : []

      const summaryPromise = models.Customer.aggregate([
        ...baseStages,
        addBranchFigures,
        ...debtMatch,
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            debtTotal: { $sum: { $cond: [{ $gt: ['$branchDebt', 0] }, '$branchDebt', 0] } },
            depositTotal: { $sum: { $cond: [{ $gt: ['$branchDeposits', 0] }, '$branchDeposits', 0] } },
            debtors: { $sum: { $cond: [{ $gt: ['$branchDebt', 0] }, 1, 0] } },
          },
        },
      ]).exec() as Promise<any[]>

      const listStages: any[] = [
        ...baseStages,
        addBranchFigures,
        ...debtMatch,
        { $sort: { name: 1 } },
      ]
      if (!all) {
        listStages.push({ $skip: (page - 1) * limit }, { $limit: limit })
      }
      // Always exclude the ledger array unless explicitly requested.
      if (!includeLedger) listStages.push({ $project: { ledger: 0 } })

      const [summaryRows, customers] = await Promise.all([
        summaryPromise,
        models.Customer.aggregate(listStages).exec() as Promise<any[]>,
      ])

      const s = summaryRows[0] || { total: 0, debtTotal: 0, depositTotal: 0, debtors: 0 }
      const total = all ? customers.length : s.total

      return NextResponse.json({
        customers,
        total,
        page: all ? 1 : page,
        limit: all ? total : limit,
        pages: all ? 1 : Math.ceil(total / limit),
        summary: {
          debtTotal: s.debtTotal ?? 0,
          depositTotal: s.depositTotal ?? 0,
          debtors: s.debtors ?? 0,
        },
        branchScoped: true,
      })
    }

    // ── Unscoped path (owner default / legacy behaviour) ─────────────────────
    if (withDebt) query.creditBalance = { $gt: 0 }

    // Always exclude the ledger array unless the caller explicitly needs it.
    // The ledger can be hundreds of subdocuments per customer — projecting it
    // away cuts response size dramatically for the list view.
    const projection = includeLedger ? {} : { ledger: 0 }

    const summaryPromise = models.Customer.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          debtTotal: { $sum: '$creditBalance' },
          depositTotal: { $sum: '$depositBalance' },
          debtors: { $sum: { $cond: [{ $gt: ['$creditBalance', 0] }, 1, 0] } },
        },
      },
    ]).exec() as Promise<any[]>

    if (all) {
      const [summaryRows, customers] = await Promise.all([
        summaryPromise,
        models.Customer.find(query, projection).sort({ name: 1 }).lean(),
      ])
      const s = summaryRows[0] || { debtTotal: 0, depositTotal: 0, debtors: 0 }
      return NextResponse.json({
        customers,
        total: customers.length,
        page: 1,
        pages: 1,
        summary: {
          debtTotal: s.debtTotal ?? 0,
          depositTotal: s.depositTotal ?? 0,
          debtors: s.debtors ?? 0,
        },
        branchScoped: false,
      })
    }

    const [summaryRows, customers, total] = await Promise.all([
      summaryPromise,
      models.Customer.find(query, projection)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      models.Customer.countDocuments(query),
    ])
    const s = summaryRows[0] || { debtTotal: 0, depositTotal: 0, debtors: 0 }

    return NextResponse.json({
      customers,
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
      summary: {
        debtTotal: s.debtTotal ?? 0,
        depositTotal: s.depositTotal ?? 0,
        debtors: s.debtors ?? 0,
      },
      branchScoped: false,
    })
  } catch (error) {
    console.error('[customers] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch customers' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { name, phone, email, idNumber, creditLimit } = await request.json()

    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

    // Staff-created customers are stamped with the staff member's branch so they
    // remain visible to that branch even before any ledger activity exists.
    // Owner-created customers get null, which means visible to ALL branches.
    const homeBranchId =
      payload.type === 'staff' && payload.branchId
        ? new Types.ObjectId(payload.branchId)
        : null

    const customer = new models.Customer({ 
      userId: ownerId, 
      name, 
      phone, 
      email, 
      idNumber: idNumber || '',
      creditLimit: creditLimit || 0,
      homeBranchId,
    })
    await customer.save()
    return NextResponse.json({ customer }, { status: 201 })
  } catch (error) {
    console.error('[customers] POST error:', error)
    return NextResponse.json({ error: 'Failed to create customer' }, { status: 500 })
  }
}
