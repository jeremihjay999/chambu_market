// GET /api/products/branch-inventory?ids=id1,id2,...
// Returns all ProductInventory records for the given product IDs scoped to
// the authenticated tenant. Used by MergeAndCountDialog to show current
// per-branch stock for each product being merged.
//
// Response: { inventory: { branchId, branchName, productId, stock }[] }

import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = new Types.ObjectId(
      payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    )

    const { searchParams } = new URL(request.url)
    const idsParam = searchParams.get('ids') ?? ''
    const rawIds = idsParam.split(',').filter(Boolean)

    if (rawIds.length === 0) {
      return NextResponse.json({ inventory: [] })
    }
    if (rawIds.length > 10) {
      return NextResponse.json({ error: 'Maximum 10 IDs per request' }, { status: 400 })
    }

    let productObjIds: Types.ObjectId[]
    try {
      productObjIds = rawIds.map(id => new Types.ObjectId(id.trim()))
    } catch {
      return NextResponse.json({ error: 'Invalid product ID format' }, { status: 400 })
    }

    // Fetch all ProductInventory records for these products under this tenant
    const records = await models.ProductInventory.find({
      userId:    ownerId,
      productId: { $in: productObjIds },
    }).lean() as any[]

    // Enrich with branch names
    const branchIds = [...new Set(records.map(r => r.branchId?.toString()).filter(Boolean))]
      .map(id => new Types.ObjectId(id!))

    const branches = await models.Branch.find({
      _id: { $in: branchIds },
      userId: ownerId,
    }).select('_id name').lean() as any[]

    const branchNameMap = new Map(branches.map(b => [b._id.toString(), b.name]))

    const inventory = records.map(r => ({
      branchId:   r.branchId?.toString(),
      branchName: branchNameMap.get(r.branchId?.toString()) ?? 'Unknown branch',
      productId:  r.productId?.toString(),
      stock:      r.stock ?? 0,
      reserved:   r.reserved ?? 0,
    }))

    return NextResponse.json({ inventory })
  } catch (error) {
    console.error('[products/branch-inventory] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch branch inventory' }, { status: 500 })
  }
}
