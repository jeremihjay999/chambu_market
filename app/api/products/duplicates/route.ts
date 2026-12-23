// GET /api/products/duplicates
// Returns full duplicate groups (not just the count) for the authenticated
// tenant: every set of two or more active (non-merged) products sharing the
// canonical dedup key — userId + productName (ci) + brand + model + variant.
//
// Used by the inventory page's "N Duplicates Found" badge click to immediately
// open Merge & Count on the first unresolved group.
//
// Response: {
//   count:  number,                          // number of groups
//   groups: [{ key, products: [{ _id, productName, brand, model, variant,
//              category, buyingPrice, sellingPrice, barcode, createdAt }] }]
// }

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

    const rows = await models.Product.aggregate([
      { $match: { userId: ownerId, mergedInto: null } },
      { $sort: { createdAt: 1 } },
      {
        $group: {
          _id: {
            productName: { $toLower: { $ifNull: ['$productName', ''] } },
            brand:        { $ifNull: ['$brand',   ''] },
            model:        { $ifNull: ['$model',   ''] },
            variant:      { $ifNull: ['$variant', ''] },
          },
          count:    { $sum: 1 },
          products: {
            $push: {
              _id:          '$_id',
              productName:  '$productName',
              brand:        '$brand',
              model:        '$model',
              variant:      '$variant',
              category:     '$category',
              buyingPrice:  '$buyingPrice',
              sellingPrice: '$sellingPrice',
              barcode:      '$barcode',
              createdAt:    '$createdAt',
            },
          },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
    ])

    const groups = rows.map((r: any) => ({
      key:      `${r._id.productName}|${r._id.brand}|${r._id.model}|${r._id.variant}`,
      products: r.products.map((p: any) => ({
        _id:          p._id?.toString(),
        productName:  p.productName ?? '',
        brand:        p.brand ?? '',
        model:        p.model ?? '',
        variant:      p.variant ?? '',
        category:     p.category ?? '',
        buyingPrice:   p.buyingPrice ?? 0,
        sellingPrice: p.sellingPrice ?? 0,
        barcode:      p.barcode ?? '',
        createdAt:    p.createdAt,
      })),
    }))

    return NextResponse.json({ count: groups.length, groups })
  } catch (error) {
    console.error('[products/duplicates] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch duplicate groups' }, { status: 500 })
  }
}
