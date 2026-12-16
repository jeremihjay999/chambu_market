import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { canSeeBuyingPrice } from '@/lib/buying-price'
import { getRetailLowStock } from '@/lib/restocking/retail-low-stock'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    const items = await getRetailLowStock(models, ownerId, branchContext)

    return NextResponse.json({
      items: canSeeBuyingPrice(payload) ? items : items.map(({ buyingPrice, ...rest }) => rest),
    })
  } catch (error: any) {
    console.error('Retail low stock error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch retail low stock items', details: error.message },
      { status: 500 }
    )
  }
}
