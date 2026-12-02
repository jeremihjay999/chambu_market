import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../auth/route'
import {
  generatePaymentRequest,
  getTenantOwnerEmail,
  nextBillingDate,
} from '@/lib/billing/subscription-engine'

// GET /api/admin/billing/subscriptions — list all subscriptions with tenant + package info
export async function GET(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { BillingSubscription, Tenant, BillingPackage } = await getAdminModels()
    const url = new URL(request.url)
    const tenantId = url.searchParams.get('tenantId')
    const status = url.searchParams.get('status')

    const query: Record<string, unknown> = {}
    if (tenantId) query.tenantId = tenantId
    if (status) query.status = status

    const subs = await BillingSubscription.find(query).sort({ createdAt: -1 }).lean() as any[]

    // Enrich with tenant and package names
    const tenantIds = [...new Set(subs.map(s => String(s.tenantId)))]
    const packageIds = [...new Set(subs.map(s => String(s.packageId)))]

    const [tenants, packages] = await Promise.all([
      Tenant.find({ _id: { $in: tenantIds } }).select('shopName subdomain').lean(),
      BillingPackage.find({ _id: { $in: packageIds } }).select('name billingType').lean(),
    ])

    const tenantMap = Object.fromEntries((tenants as any[]).map(t => [String(t._id), t]))
    const packageMap = Object.fromEntries((packages as any[]).map(p => [String(p._id), p]))

    const enriched = subs.map(s => ({
      ...s,
      tenant: tenantMap[String(s.tenantId)] || null,
      package: packageMap[String(s.packageId)] || null,
    }))

    return NextResponse.json({ subscriptions: enriched })
  } catch (err) {
    console.error('[admin/billing/subscriptions GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/admin/billing/subscriptions — create a subscription for a tenant
export async function POST(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { tenantId, packageId, firstPaymentDate, notes, sendEmail } = body

    if (!tenantId || !packageId || !firstPaymentDate) {
      return NextResponse.json({ error: 'tenantId, packageId and firstPaymentDate are required' }, { status: 400 })
    }

    const { BillingPackage, BillingSubscription, Tenant } = await getAdminModels()

    const [pkg, tenant] = await Promise.all([
      BillingPackage.findById(packageId).lean() as any,
      Tenant.findById(tenantId).lean() as any,
    ])
    if (!pkg) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
    if (!pkg.isActive) return NextResponse.json({ error: 'Package is inactive' }, { status: 400 })
    if (!tenant) return NextResponse.json({ error: 'Tenant not found' }, { status: 404 })

    const firstDate = new Date(firstPaymentDate)
    if (isNaN(firstDate.getTime())) {
      return NextResponse.json({ error: 'Invalid firstPaymentDate' }, { status: 400 })
    }

    const billingDay = firstDate.getUTCDate()

    // For monthly: nextPaymentDate = firstPaymentDate (until first payment is made)
    const nextPaymentDate = pkg.billingType === 'monthly' ? firstDate : null

    const sub = await BillingSubscription.create({
      tenantId,
      packageId,
      billingType: pkg.billingType,
      amountKes: pkg.amountKes,
      billingDay: pkg.billingType === 'monthly' ? billingDay : null,
      firstPaymentDate: firstDate,
      nextPaymentDate,
      status: 'pending',
      notes: notes || '',
    })

    // Immediately generate the first payment request
    const tenantEmail = sendEmail ? await getTenantOwnerEmail(tenantId) : null
    const { paymentRequest } = await generatePaymentRequest({
      subscriptionId: String(sub._id),
      sendEmail: !!(sendEmail && tenantEmail),
      tenantEmail: tenantEmail || undefined,
    })

    const appUrl = process.env.NEXT_PUBLIC_APP_URL
      || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`
    const paymentLink = `${appUrl}/pay/${paymentRequest.payToken}`

    return NextResponse.json({ subscription: sub, paymentRequest, paymentLink }, { status: 201 })
  } catch (err) {
    console.error('[admin/billing/subscriptions POST]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
