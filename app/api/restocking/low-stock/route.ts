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

    const { searchParams } = new URL(request.url)
    const modules = searchParams.get('modules')?.split(',') || ['retail']

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)
    const showBuyingPrice = canSeeBuyingPrice(payload)

    const allItems: any[] = []

    // Retail module — called in-process, no HTTP round-trip
    if (modules.includes('retail')) {
      const retailItems = await getRetailLowStock(models, ownerId, branchContext)
      allItems.push(
        ...(showBuyingPrice
          ? retailItems
          : retailItems.map(({ buyingPrice, ...rest }) => rest))
      )
    }

    // TODO: Add bar module
    // if (modules.includes('bar')) { ... }

    // TODO: Add pharmacy module
    // if (modules.includes('pharmacy')) { ... }

    const critical = allItems.filter(item => {
      const deficit = (item.lowStockThreshold || 0) - (item.currentStock || 0)
      return deficit > (item.lowStockThreshold || 0) * 0.5
    }).length

    return NextResponse.json({
      items: allItems,
      stats: {
        total: allItems.length,
        critical,
        low: allItems.length - critical,
        estimatedCost: allItems.reduce((sum, item) => {
          const deficit = Math.max(0, (item.lowStockThreshold || 0) - (item.currentStock || 0))
          return sum + deficit * (item.buyingPrice || 0)
        }, 0),
      },
    })
  } catch (error: any) {
    console.error('Restocking low stock error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch low stock items', details: error.message },
      { status: 500 }
    )
  }
}
