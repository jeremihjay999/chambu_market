// GET /api/products/duplicates/count
// Returns the number of duplicate groups (by canonical dedup key) in the
// active product catalog for the authenticated tenant. Used by the inventory
// page to conditionally show the "N Duplicates Found" badge.
//
// A duplicate group is two or more non-merged products that share:
//   userId + productName (case-insensitive) + brand + model + variant
//
// Response: { count: number }  — count is the number of groups, not documents.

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

    // Count groups where more than one active (non-merged) product shares the
    // same lower-cased name + brand + model + variant under the same owner.
    const groups = await models.Product.aggregate([
      { $match: { userId: ownerId, mergedInto: null } },
      {
        $group: {
          _id: {
            productName: { $toLower: { $ifNull: ['$productName', ''] } },
            brand:        { $ifNull: ['$brand',   ''] },
            model:        { $ifNull: ['$model',   ''] },
            variant:      { $ifNull: ['$variant', ''] },
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $count: 'total' },
    ])

    const count = groups[0]?.total ?? 0
    return NextResponse.json({ count })
  } catch (error) {
    console.error('[products/duplicates/count] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch duplicate count' }, { status: 500 })
  }
}
