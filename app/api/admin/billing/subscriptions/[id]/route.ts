import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../../auth/route'

type Ctx = { params: Promise<{ id: string }> }

// GET /api/admin/billing/subscriptions/[id] — get one subscription with payment requests
export async function GET(request: NextRequest, { params }: Ctx) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id } = await params
    const { BillingSubscription, PaymentRequest, BillingPackage, Tenant, PaymentTransaction } = await getAdminModels()

    const sub = await BillingSubscription.findById(id).lean() as any
    if (!sub) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 })

    const [pkg, tenant, requests] = await Promise.all([
      BillingPackage.findById(sub.packageId).lean(),
      Tenant.findById(sub.tenantId).select('shopName subdomain').lean(),
      PaymentRequest.find({ subscriptionId: id }).sort({ createdAt: -1 }).lean(),
    ])

    // Attach transactions to each request
    const requestIds = (requests as any[]).map(r => r._id)
    const transactions = await PaymentTransaction.find({
      paymentRequestId: { $in: requestIds },
    }).sort({ createdAt: -1 }).lean()

    const txByRequest = (transactions as any[]).reduce((acc, tx) => {
      const key = String(tx.paymentRequestId)
      if (!acc[key]) acc[key] = []
      acc[key].push(tx)
      return acc
    }, {} as Record<string, any[]>)

    const appUrl = process.env.NEXT_PUBLIC_APP_URL
      || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

    const enrichedRequests = (requests as any[]).map(r => ({
      ...r,
      paymentLink: `${appUrl}/pay/${r.payToken}`,
      transactions: txByRequest[String(r._id)] || [],
    }))

    return NextResponse.json({
      subscription: { ...sub, package: pkg, tenant },
      paymentRequests: enrichedRequests,
    })
  } catch (err) {
    console.error('[admin/billing/subscriptions/[id] GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PUT /api/admin/billing/subscriptions/[id] — update subscription fields
export async function PUT(request: NextRequest, { params }: Ctx) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id } = await params
    const body = await request.json()
    const allowed = ['amountKes', 'nextPaymentDate', 'status', 'notes']
    const update: Record<string, unknown> = { updatedAt: new Date() }
    for (const key of allowed) {
      if (key in body) {
        update[key] = key === 'nextPaymentDate' && body[key] ? new Date(body[key]) : body[key]
      }
    }
    const { BillingSubscription } = await getAdminModels()
    const sub = await BillingSubscription.findByIdAndUpdate(id, update, { new: true }).lean()
    if (!sub) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 })
    return NextResponse.json({ subscription: sub })
  } catch (err) {
    console.error('[admin/billing/subscriptions/[id] PUT]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
