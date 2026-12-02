import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'

type Ctx = { params: Promise<{ token: string }> }

// GET /api/pay/[token]
// Public, unauthenticated. Returns the payment request details for the public
// payment page. Never exposes internal IDs, tenant data, or other customers.
export async function GET(_request: NextRequest, { params }: Ctx) {
  try {
    const { token } = await params
    if (!token) return NextResponse.json({ error: 'Invalid link' }, { status: 400 })

    const { PaymentRequest, BillingSubscription, Tenant } = await getAdminModels()

    const req = await PaymentRequest.findOne({ payToken: token }).lean() as any
    if (!req) return NextResponse.json({ error: 'Payment link not found' }, { status: 404 })

    // Determine display status
    if (req.status === 'expired') {
      return NextResponse.json({ status: 'expired', message: 'This payment link has expired.' }, { status: 410 })
    }
    if (req.status === 'cancelled') {
      return NextResponse.json({ status: 'cancelled', message: 'This payment request has been cancelled.' }, { status: 410 })
    }

    // Load tenant name — only expose shopName, never mongoUri or internal IDs
    const { BillingPackage } = await getAdminModels()
    const tenant = await Tenant.findById(req.tenantId).select('shopName').lean() as any
    const sub    = await BillingSubscription.findById(req.subscriptionId).select('billingType packageId').lean() as any
    const pkg    = sub?.packageId ? await BillingPackage.findById(sub.packageId).select('name').lean() as any : null

    // Format billing period for display
    let periodDisplay: string | null = null
    if (req.billingPeriod) {
      const [y, m] = req.billingPeriod.split('-')
      const d = new Date(parseInt(y), parseInt(m) - 1, 1)
      periodDisplay = d.toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' })
    }

    const dueDate = new Date(req.dueDate).toLocaleDateString('en-KE', {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi',
    })

    return NextResponse.json({
      status:        req.status,
      shopName:      tenant?.shopName || 'Chambu POS Customer',
      amountKes:     req.amountKes,
      packageName:   pkg?.name || null,
      billingPeriod: periodDisplay,
      dueDate,
      paidAt:        req.paidAt || null,
      billingType:   sub?.billingType || 'one_time',
    })
  } catch (err) {
    console.error('[api/pay GET]', err)
    return NextResponse.json({ error: 'Failed to load payment request' }, { status: 500 })
  }
}
