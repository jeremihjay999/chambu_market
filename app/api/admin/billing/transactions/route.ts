import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../auth/route'

// GET /api/admin/billing/transactions
// Full transaction history with optional filtering.
export async function GET(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const url      = new URL(request.url)
    const tenantId = url.searchParams.get('tenantId')
    const status   = url.searchParams.get('status')    // success | failed | pending | initiated
    const limit    = Math.min(parseInt(url.searchParams.get('limit') || '100', 10), 500)
    const skip     = parseInt(url.searchParams.get('skip') || '0', 10)

    const { PaymentTransaction, Tenant, PaymentRequest } = await getAdminModels()

    const query: Record<string, unknown> = {}
    if (tenantId) query.tenantId = tenantId
    if (status)   query.status   = status

    const [transactions, total] = await Promise.all([
      PaymentTransaction.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      PaymentTransaction.countDocuments(query),
    ])

    if ((transactions as any[]).length === 0) {
      return NextResponse.json({ transactions: [], total })
    }

    const tenantIds   = [...new Set((transactions as any[]).map(t => String(t.tenantId)))]
    const requestIds  = [...new Set((transactions as any[]).map(t => String(t.paymentRequestId)))]

    const [tenants, requests] = await Promise.all([
      Tenant.find({ _id: { $in: tenantIds } }).select('shopName subdomain').lean(),
      PaymentRequest.find({ _id: { $in: requestIds } }).select('billingPeriod description amountKes dueDate').lean(),
    ])

    const tenantMap  = Object.fromEntries((tenants as any[]).map(t => [String(t._id), t]))
    const requestMap = Object.fromEntries((requests as any[]).map(r => [String(r._id), r]))

    const enriched = (transactions as any[]).map(tx => ({
      ...tx,
      tenant:         tenantMap[String(tx.tenantId)] || null,
      paymentRequest: requestMap[String(tx.paymentRequestId)] || null,
    }))

    return NextResponse.json({ transactions: enriched, total })
  } catch (err) {
    console.error('[admin/billing/transactions GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
