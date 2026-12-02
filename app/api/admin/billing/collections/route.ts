import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../auth/route'

// GET /api/admin/billing/collections
// Returns all payment requests enriched with tenant, subscription, and
// latest transaction info. Supports filtering by status and tenantId.
export async function GET(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const url = new URL(request.url)
    const status   = url.searchParams.get('status')   // pending | paid | expired | cancelled
    const tenantId = url.searchParams.get('tenantId')
    const limit    = Math.min(parseInt(url.searchParams.get('limit') || '100', 10), 500)
    const skip     = parseInt(url.searchParams.get('skip') || '0', 10)

    const { PaymentRequest, PaymentTransaction, BillingSubscription, Tenant } = await getAdminModels()

    const query: Record<string, unknown> = {}
    if (status)   query.status   = status
    if (tenantId) query.tenantId = tenantId

    const [requests, total] = await Promise.all([
      PaymentRequest.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      PaymentRequest.countDocuments(query),
    ])

    if ((requests as any[]).length === 0) {
      return NextResponse.json({ collections: [], total })
    }

    // Gather IDs for batch lookups
    const requestIds  = (requests as any[]).map(r => r._id)
    const tenantIds   = [...new Set((requests as any[]).map(r => String(r.tenantId)))]
    const subIds      = [...new Set((requests as any[]).map(r => String(r.subscriptionId)))]

    const [transactions, tenants, subscriptions] = await Promise.all([
      // Latest successful transaction per request; fall back to latest of any status
      PaymentTransaction.find({ paymentRequestId: { $in: requestIds } })
        .sort({ createdAt: -1 }).lean(),
      Tenant.find({ _id: { $in: tenantIds } }).select('shopName subdomain').lean(),
      BillingSubscription.find({ _id: { $in: subIds } }).select('billingType packageId').lean(),
    ])

    // Index by paymentRequestId — keep the most recent success, else most recent overall
    const txByRequest: Record<string, any> = {}
    for (const tx of transactions as any[]) {
      const key = String(tx.paymentRequestId)
      if (!txByRequest[key]) {
        txByRequest[key] = tx
      } else if (tx.status === 'success' && txByRequest[key].status !== 'success') {
        txByRequest[key] = tx
      }
    }

    const tenantMap = Object.fromEntries((tenants as any[]).map(t => [String(t._id), t]))
    const subMap    = Object.fromEntries((subscriptions as any[]).map(s => [String(s._id), s]))

    const appUrl = process.env.NEXT_PUBLIC_APP_URL
      || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

    const collections = (requests as any[]).map(r => ({
      _id:            r._id,
      tenantId:       r.tenantId,
      tenant:         tenantMap[String(r.tenantId)] || null,
      subscription:   subMap[String(r.subscriptionId)] || null,
      amountKes:      r.amountKes,
      description:    r.description,
      billingPeriod:  r.billingPeriod,
      dueDate:        r.dueDate,
      status:         r.status,
      paidAt:         r.paidAt,
      paymentLink:    `${appUrl}/pay/${r.payToken}`,
      payToken:       r.payToken,
      createdAt:      r.createdAt,
      // Latest transaction details for display
      latestTx: txByRequest[String(r._id)] ? {
        paystackReference: txByRequest[String(r._id)].paystackReference,
        channel:           txByRequest[String(r._id)].channel,
        status:            txByRequest[String(r._id)].status,
        paidAt:            txByRequest[String(r._id)].paidAt,
        phone:             txByRequest[String(r._id)].phone,
      } : null,
    }))

    return NextResponse.json({ collections, total })
  } catch (err) {
    console.error('[admin/billing/collections GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
