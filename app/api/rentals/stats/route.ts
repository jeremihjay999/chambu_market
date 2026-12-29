import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { NextRequest, NextResponse } from 'next/server'
import { normalisePermissions } from '@/lib/modules'

// GET /api/rentals/stats
//
// Rentals module metrics — the new home for the metrics previously shown in the
// dashboard's "Rental Services" section. Runs two cheap status-grouped
// aggregations (no document fetches):
//   - RentalBooking (module-wide bookings/revenue — dashboard parity)
//   - Rental        (the docs backing the /dashboard/rentals page itself)
//
// Branch-scoped exactly like the dashboard stats route was: staff resolve to
// their JWT branch, owners to header/cookie/default branch.
export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const isStaff = payload.type === 'staff'
    if (isStaff) {
      const perms = normalisePermissions(payload.permissions || {})
      if (perms['rentals.manage'] !== true && perms['rentals.bookings'] !== true) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      }
    }

    const { models } = await getTenantDB(request)
    const ownerId = isStaff && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    const bookingMatch: any = { userId: ownerId }
    if (branchContext) bookingMatch.branchId = branchContext

    const [bookingAgg, rentalDocAgg] = await Promise.all([
      models.RentalBooking.aggregate([
        { $match: bookingMatch },
        { $group: {
          _id: '$status',
          count: { $sum: 1 },
          revenue: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$totalAmount', 0] } },
        } },
      ]),
      // Rental documents carry no branch scope (see GET /api/rentals) — count
      // them owner-wide so the chips always match the page's own list.
      models.Rental.aggregate([
        { $match: { userId: ownerId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ])

    const bookingsByStatus = Object.fromEntries((bookingAgg as any[]).map((r: any) => [r._id, r]))
    const docsByStatus     = Object.fromEntries((rentalDocAgg as any[]).map((r: any) => [r._id, r.count]))

    return NextResponse.json({
      stats: {
        // Dashboard-parity metrics (RentalBooking aggregate)
        totalBookings:    (bookingAgg as any[]).reduce((s: number, r: any) => s + r.count, 0),
        activeRentals:    (bookingsByStatus['active']?.count || 0) + (bookingsByStatus['overdue']?.count || 0),
        completedRentals: bookingsByStatus['completed']?.count || 0,
        rentalRevenue:    (bookingAgg as any[]).reduce((s: number, r: any) => s + r.revenue, 0),
        // Page-local metrics (Rental documents)
        openRentals:      (docsByStatus['active'] || 0) + (docsByStatus['overdue'] || 0),
        returnedRentals:  docsByStatus['returned'] || 0,
      },
    })
  } catch (error) {
    console.error('[rentals/stats] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch rental stats' }, { status: 500 })
  }
}
