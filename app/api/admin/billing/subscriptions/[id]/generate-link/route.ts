import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminSession } from '../../../../auth/route'
import {
  generatePaymentRequest,
  getTenantOwnerEmail,
} from '@/lib/billing/subscription-engine'

type Ctx = { params: Promise<{ id: string }> }

// POST /api/admin/billing/subscriptions/[id]/generate-link
// Manually generate (or return existing) payment request + public link.
export async function POST(request: NextRequest, { params }: Ctx) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id } = await params
    const body = await request.json().catch(() => ({}))
    const sendEmail = body?.sendEmail === true

    const tenantEmail = sendEmail ? await getTenantOwnerEmail(id).catch(() => null) : null

    // Note: getTenantOwnerEmail expects a tenantId, but here we have a subscriptionId.
    // Resolve tenantId from the subscription first.
    const { getAdminModels } = await import('@/lib/admin-models')
    const { BillingSubscription } = await getAdminModels()
    const sub = await BillingSubscription.findById(id).lean() as any
    if (!sub) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 })

    const ownerEmail = sendEmail
      ? await getTenantOwnerEmail(String(sub.tenantId)).catch(() => null)
      : null

    const { paymentRequest, isNew } = await generatePaymentRequest({
      subscriptionId: id,
      sendEmail: !!(sendEmail && ownerEmail),
      tenantEmail: ownerEmail || undefined,
    })

    const appUrl = process.env.NEXT_PUBLIC_APP_URL
      || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`
    const paymentLink = `${appUrl}/pay/${paymentRequest.payToken}`

    return NextResponse.json({ paymentRequest, paymentLink, isNew })
  } catch (err: any) {
    console.error('[admin/billing/generate-link POST]', err)
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 })
  }
}
