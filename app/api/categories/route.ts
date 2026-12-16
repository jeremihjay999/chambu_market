import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const includeCount = new URL(request.url).searchParams.get('includeCount') === 'true'

    const categories = await models.Category.find({ userId: ownerId }).sort({ name: 1 }).lean()

    if (includeCount) {
      // Single aggregation instead of one countDocuments + one save per category.
      // Groups all products by category name and returns [{_id: name, count: n}].
      const counts: { _id: string; count: number }[] = await models.Product.aggregate([
        { $match: { userId: ownerId } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ])
      const countMap = new Map(counts.map(c => [c._id, c.count]))
      return NextResponse.json({
        categories: categories.map(cat => ({
          ...cat,
          productCount: countMap.get((cat as any).name) ?? 0,
        })),
      })
    }

    return NextResponse.json({ categories })
  } catch (error) {
    console.error('[categories] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch categories' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const data = await request.json()
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const existing = await models.Category.findOne({ userId: ownerId, name: data.name })
    if (existing) return NextResponse.json({ error: 'Category already exists' }, { status: 400 })

    const category = new models.Category({ ...data, userId: ownerId })
    await category.save()
    return NextResponse.json(category, { status: 201 })
  } catch (error) {
    console.error('[categories] POST error:', error)
    return NextResponse.json({ error: 'Failed to create category' }, { status: 500 })
  }
}
