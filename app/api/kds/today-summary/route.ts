import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { normalisePermissions } from '@/lib/modules'

// GET /api/kds/today-summary
//
// Kitchen Display metrics for today — the new home for the dashboard's former
// "Kitchen Display — Today" section. Two today-bounded KitchenOrder queries
// only (today's orders + the 5 most recent), branch-scoped like every other
// dashboard read. Gated by the canonical kds.orders feature permission.
export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const isStaff = payload.type === 'staff'
    if (isStaff) {
      const perms = normalisePermissions(payload.permissions || {})
      if (perms['kds.orders'] !== true) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      }
    }

    const { models } = await getTenantDB(request)
    const ownerId = isStaff && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    const now = new Date()
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0)
    const todayEnd   = new Date(now); todayEnd.setHours(23, 59, 59, 999)

    const [todayOrders, recentOrders] = await Promise.all([
      models.KitchenOrder.find({
        userId: ownerId,
        createdAt: { $gte: todayStart, $lte: todayEnd },
        ...(branchContext ? { branchId: branchContext } : {}),
      }).select('status tableNumber waiterName orderNumber createdAt preparingAt readyAt').lean(),

      models.KitchenOrder.find({
        userId: ownerId,
        ...(branchContext ? { branchId: branchContext } : {}),
      }).sort({ createdAt: -1 }).limit(5)
        .select('status tableNumber waiterName orderNumber createdAt').lean(),
    ])

    const completed = (todayOrders as any[]).filter((o: any) => o.status === 'collected')
    const prepTimes = completed
      .filter((o: any) => o.preparingAt && o.readyAt)
      .map((o: any) => (new Date(o.readyAt).getTime() - new Date(o.preparingAt).getTime()) / 60000)

    return NextResponse.json({
      kds: {
        todayTotal:     (todayOrders as any[]).length,
        todayCompleted: completed.length,
        todayActive:    (todayOrders as any[]).filter((o: any) => o.status !== 'collected').length,
        tablesServed:   new Set((todayOrders as any[]).map((o: any) => o.tableNumber)).size,
        avgPrepMins: prepTimes.length
          ? Math.round(prepTimes.reduce((a: number, b: number) => a + b, 0) / prepTimes.length)
          : 0,
        recentKitchenOrders: (recentOrders as any[]).map((o: any) => ({ ...o, id: o._id.toString() })),
      },
    })
  } catch (error) {
    console.error('[kds/today-summary] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch kitchen summary' }, { status: 500 })
  }
}
