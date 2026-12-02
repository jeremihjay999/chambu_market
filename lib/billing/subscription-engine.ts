/**
 * Subscription engine — shared business logic for the Chambu POS billing system.
 *
 * This module handles:
 * - Generating payment requests (with idempotency)
 * - Advancing billing dates after successful payment
 * - Enforcing / clearing access restrictions on the Tenant document
 * - Computing the next billing date for monthly subscriptions
 *
 * It is called from:
 * - /api/webhooks/paystack   (on charge.success)
 * - /api/cron/billing        (daily job)
 * - /api/admin/billing/subscriptions (manual link generation)
 */

import crypto from 'crypto'
import { getAdminModels } from '@/lib/admin-models'
import { sendPaymentRequestEmail, sendPaymentConfirmationEmail } from './email'
import type mongoose from 'mongoose'

// ─── Date helpers ─────────────────────────────────────────────────────────────

/**
 * Given a base date and a billing day (1-28), return the next billing date
 * that falls on that day of the month, at or after `fromDate`.
 *
 * Example: billingDay=5, fromDate=2026-12-06 → 2027-01-05
 *          billingDay=5, fromDate=2026-12-05 → 2026-12-05 (same day counts)
 */
export function nextBillingDate(billingDay: number, fromDate: Date): Date {
  const d = new Date(fromDate)
  d.setUTCHours(0, 0, 0, 0)

  // Try this month first
  const thisMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), billingDay))
  if (thisMonth >= d) return thisMonth

  // Otherwise next month
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, billingDay))
}

/**
 * Advance a billing date by exactly one month, keeping the same billing day.
 * e.g. 2026-12-05 → 2027-01-05
 */
export function advanceOneMonth(date: Date, billingDay: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, billingDay))
}

/** Format a date as "YYYY-MM" billing period string. */
export function toBillingPeriod(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${y}-${m}`
}

/** Format a date as human-readable "5 December 2026". */
export function formatDate(date: Date): string {
  return date.toLocaleDateString('en-KE', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi',
  })
}

/** Format a billing period "2026-12" as "December 2026". */
export function formatBillingPeriod(period: string): string {
  const [y, m] = period.split('-')
  const d = new Date(parseInt(y), parseInt(m) - 1, 1)
  return d.toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' })
}

// ─── Payment request generation ───────────────────────────────────────────────

interface GeneratePaymentRequestResult {
  paymentRequest: any
  isNew: boolean    // false if one already existed for this period
}

/**
 * Generate (or return the existing) payment request for a subscription.
 *
 * For monthly: keyed on billingPeriod string — idempotent, will not create
 *              a duplicate for the same period.
 * For one-time: creates one request; calling again returns the existing one.
 *
 * Optionally sends a payment request email.
 */
export async function generatePaymentRequest(opts: {
  subscriptionId: string
  sendEmail?: boolean
  tenantEmail?: string   // owner email for sending notification
}): Promise<GeneratePaymentRequestResult> {
  const { BillingSubscription, PaymentRequest, Tenant } = await getAdminModels()

  const sub = await BillingSubscription.findById(opts.subscriptionId).lean() as any
  if (!sub) throw new Error(`Subscription not found: ${opts.subscriptionId}`)
  if (sub.status === 'cancelled' || sub.status === 'completed') {
    throw new Error(`Subscription is ${sub.status} — cannot generate payment request`)
  }

  const billingPeriod = sub.billingType === 'monthly'
    ? toBillingPeriod(sub.nextPaymentDate ?? sub.firstPaymentDate)
    : null

  // Idempotency check: return existing open request if one exists for this period
  const existingQuery: Record<string, unknown> = {
    subscriptionId: sub._id,
    status: { $in: ['pending', 'paid'] },
  }
  if (billingPeriod) existingQuery.billingPeriod = billingPeriod

  const existing = await PaymentRequest.findOne(existingQuery).lean() as any
  if (existing) {
    return { paymentRequest: existing, isNew: false }
  }

  const dueDate = sub.billingType === 'monthly'
    ? (sub.nextPaymentDate ?? sub.firstPaymentDate)
    : sub.firstPaymentDate

  const payToken = crypto.randomBytes(18).toString('base64url')

  const appUrl = process.env.NEXT_PUBLIC_APP_URL
    || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

  const paymentLink = `${appUrl}/pay/${payToken}`

  const tenant = await Tenant.findById(sub.tenantId).select('shopName paymentNotification').lean() as any
  const shopName = tenant?.shopName || 'your business'

  const { BillingPackage } = await getAdminModels()
  const pkg = await BillingPackage.findById(sub.packageId).select('name').lean() as any
  const packageName = pkg?.name || 'Chambu POS'

  const description = billingPeriod
    ? `${packageName} — ${formatBillingPeriod(billingPeriod)}`
    : packageName

  const paymentRequest = await PaymentRequest.create({
    subscriptionId: sub._id,
    tenantId: sub.tenantId,
    amountKes: sub.amountKes,
    description,
    billingPeriod,
    dueDate,
    payToken,
    status: 'pending',
  })

  // Update tenant's paymentNotification so the overlay can link to this request
  await Tenant.findByIdAndUpdate(sub.tenantId, {
    'paymentNotification.paymentUrl': paymentLink,
  })

  // Send email if requested and recipient is known
  if (opts.sendEmail && opts.tenantEmail) {
    await sendPaymentRequestEmail({
      to: opts.tenantEmail,
      shopName,
      amountKes: sub.amountKes,
      dueDate: formatDate(dueDate),
      billingPeriod: billingPeriod ? formatBillingPeriod(billingPeriod) : null,
      description,
      paymentLink,
    })

    await PaymentRequest.findByIdAndUpdate(paymentRequest._id, {
      reminderSentAt: new Date(),
    })
  }

  return { paymentRequest, isNew: true }
}

// ─── Payment confirmation (called after Paystack verifies success) ────────────

/**
 * Mark a payment request as paid and advance the subscription.
 *
 * This is the single point of truth for recording a successful payment.
 * Idempotent: if the request is already marked paid, returns early.
 *
 * Steps:
 * 1. Mark payment_request as paid.
 * 2. Update billing_subscription (status, lastPaidDate, nextPaymentDate).
 * 3. Clear paymentNotification overlay on the Tenant.
 * 4. Send confirmation email.
 */
export async function confirmPayment(opts: {
  paymentRequestId: string
  paystackReference: string
  paidAt: Date
  tenantEmail?: string
}): Promise<void> {
  const { PaymentRequest, BillingSubscription, Tenant } = await getAdminModels()

  const req = await PaymentRequest.findById(opts.paymentRequestId).lean() as any
  if (!req) throw new Error(`PaymentRequest not found: ${opts.paymentRequestId}`)
  if (req.status === 'paid') {
    console.log(`[billing] PaymentRequest ${opts.paymentRequestId} already paid — skipping`)
    return
  }

  const now = opts.paidAt || new Date()

  // Mark request paid
  await PaymentRequest.findByIdAndUpdate(opts.paymentRequestId, {
    status: 'paid',
    paidAt: now,
    updatedAt: new Date(),
  })

  // Load subscription
  const sub = await BillingSubscription.findById(req.subscriptionId).lean() as any
  if (!sub) return

  // Advance subscription
  let nextPaymentDate: Date | null = null
  let newStatus = 'active'

  if (sub.billingType === 'monthly') {
    const billingDay = sub.billingDay || new Date(sub.firstPaymentDate).getUTCDate()
    nextPaymentDate = advanceOneMonth(now, billingDay)
  } else {
    // one-time — mark completed
    newStatus = 'completed'
  }

  await BillingSubscription.findByIdAndUpdate(sub._id, {
    status: newStatus,
    lastPaidDate: now,
    nextPaymentDate,
    updatedAt: new Date(),
  })

  // Clear the payment restriction overlay on the tenant
  await Tenant.findByIdAndUpdate(sub.tenantId, {
    'paymentNotification.enabled': false,
    'paymentNotification.daysOverdue': 0,
    // Keep paymentUrl in case admin wants to reference it; just disable the overlay
  })

  // Send confirmation email
  if (opts.tenantEmail) {
    const tenant = await Tenant.findById(sub.tenantId).select('shopName').lean() as any
    const shopName = tenant?.shopName || 'your business'

    await sendPaymentConfirmationEmail({
      to: opts.tenantEmail,
      shopName,
      amountKes: req.amountKes,
      billingPeriod: req.billingPeriod ? formatBillingPeriod(req.billingPeriod) : null,
      transactionRef: opts.paystackReference,
      paidAt: formatDate(now),
      nextDueDate: nextPaymentDate ? formatDate(nextPaymentDate) : undefined,
    })
  }

  console.log(
    `[billing] Payment confirmed — request ${opts.paymentRequestId}, ref ${opts.paystackReference}`,
    nextPaymentDate ? `, next due ${nextPaymentDate.toISOString()}` : ' (one-time, completed)'
  )
}

// ─── Overdue enforcement ──────────────────────────────────────────────────────

/**
 * Mark a subscription as overdue and enable the payment overlay on the tenant.
 * Called by the daily cron when nextPaymentDate has passed without payment.
 */
export async function markOverdue(subscriptionId: string): Promise<void> {
  const { BillingSubscription, PaymentRequest, Tenant } = await getAdminModels()

  const sub = await BillingSubscription.findById(subscriptionId).lean() as any
  if (!sub) return

  // Find the most recent pending payment request for this subscription
  const req = await PaymentRequest.findOne({
    subscriptionId: sub._id,
    status: 'pending',
  }).sort({ createdAt: -1 }).lean() as any

  const appUrl = process.env.NEXT_PUBLIC_APP_URL
    || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

  const paymentUrl = req
    ? `${appUrl}/pay/${req.payToken}`
    : ''

  const daysOverdue = sub.nextPaymentDate
    ? Math.floor((Date.now() - new Date(sub.nextPaymentDate).getTime()) / 86_400_000)
    : 0

  await BillingSubscription.findByIdAndUpdate(subscriptionId, {
    status: 'overdue',
    updatedAt: new Date(),
  })

  await Tenant.findByIdAndUpdate(sub.tenantId, {
    'paymentNotification.enabled': true,
    'paymentNotification.paymentUrl': paymentUrl,
    'paymentNotification.daysOverdue': Math.max(0, daysOverdue),
  })

  console.log(`[billing] Subscription ${subscriptionId} marked overdue (${daysOverdue} days)`)
}

// ─── Tenant owner email lookup ────────────────────────────────────────────────

/**
 * Look up the owner email for a tenant from the user_email_index.
 * Returns the first active 'user' type entry for that tenant.
 */
export async function getTenantOwnerEmail(tenantId: string): Promise<string | null> {
  const { UserEmailIndex } = await getAdminModels()
  const entry = await UserEmailIndex.findOne({
    tenantId,
    userType: 'user',
    isActive: true,
  }).select('email').lean() as any
  return entry?.email || null
}
