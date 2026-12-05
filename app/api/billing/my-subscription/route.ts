import { NextRequest, NextResponse } from 'next/server'
import { getAuthPayload } from '@/lib/jwt'
import { getAdminModels } from '@/lib/admin-models'

// GET /api/billing/my-subscription
// Authenticated POS owner route. Returns the most recent pending payment
// request for this tenant, or null if none exists.
// Staff cannot access this — returns 403.
export async function GET(_request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { Tenant, BillingSubscription, PaymentRequest, BillingPackage } = await getAdminModels()

    // Resolve tenant from mongoUri in JWT
    const tenant = await Tenant.findOne({ mongoUri: payload.mongoUri }).select('_id shopName').lean() as any
    if (!tenant) return NextResponse.json({ pending: null })

    // Find most recent pending payment request for this tenant
    const req = await PaymentRequest.findOne({
      tenantId: tenant._id,
      status: 'pending',
    }).sort({ createdAt: -1 }).lean() as any

    if (!req) return NextResponse.json({ pending: null })

    // Load subscription + package for display
    const sub = await BillingSubscription.findById(req.subscriptionId)
      .select('packageId billingType')
      .lean() as any
    const pkg = sub?.packageId
      ? await BillingPackage.findById(sub.packageId).select('name').lean() as any
      : null

    const appUrl = process.env.NEXT_PUBLIC_APP_URL
      || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

    // Format due date
    const dueDate = new Date(req.dueDate).toLocaleDateString('en-KE', {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi',
    })

    // Format billing period
    let billingPeriod: string | null = null
    if (req.billingPeriod) {
      const [y, m] = req.billingPeriod.split('-')
      const d = new Date(parseInt(y), parseInt(m) - 1, 1)
      billingPeriod = d.toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' })
    }

    return NextResponse.json({
      pending: {
        amountKes:     req.amountKes,
        packageName:   pkg?.name || null,
        billingPeriod,
        dueDate,
        paymentLink:   `${appUrl}/pay/${req.payToken}`,
      },
    })
  } catch (err) {
    console.error('[api/billing/my-subscription]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
