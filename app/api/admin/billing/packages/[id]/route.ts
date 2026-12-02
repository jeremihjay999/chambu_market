import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../../auth/route'

type Ctx = { params: Promise<{ id: string }> }

// PUT /api/admin/billing/packages/[id] — update a package
export async function PUT(request: NextRequest, { params }: Ctx) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id } = await params
    const body = await request.json()
    const allowed = ['name', 'description', 'amountKes', 'billingType', 'isActive']
    const update: Record<string, unknown> = { updatedAt: new Date() }
    for (const key of allowed) {
      if (key in body) update[key] = body[key]
    }
    const { BillingPackage } = await getAdminModels()
    const pkg = await BillingPackage.findByIdAndUpdate(id, update, { new: true }).lean()
    if (!pkg) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
    return NextResponse.json({ package: pkg })
  } catch (err) {
    console.error('[admin/billing/packages PUT]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE /api/admin/billing/packages/[id] — deactivate (soft delete)
export async function DELETE(request: NextRequest, { params }: Ctx) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id } = await params
    const { BillingPackage, BillingSubscription } = await getAdminModels()
    // Check if any active subscriptions reference this package
    const activeCount = await BillingSubscription.countDocuments({ packageId: id, status: { $in: ['active', 'pending', 'overdue'] } })
    if (activeCount > 0) {
      return NextResponse.json({ error: `Cannot delete — ${activeCount} active subscription(s) use this package. Deactivate it instead.` }, { status: 409 })
    }
    const pkg = await BillingPackage.findByIdAndUpdate(id, { isActive: false, updatedAt: new Date() }, { new: true }).lean()
    if (!pkg) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/billing/packages DELETE]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
