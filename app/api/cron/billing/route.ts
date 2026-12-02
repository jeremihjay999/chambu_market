import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import {
  generatePaymentRequest,
  markOverdue,
  getTenantOwnerEmail,
  toBillingPeriod,
  formatDate,
} from '@/lib/billing/subscription-engine'

// GET /api/cron/billing
//
// Daily billing job. Called once per day by Vercel Cron (configured in vercel.json).
// Also callable manually by an authenticated admin for testing.
//
// This job is fully idempotent — running it twice produces no duplicates.
//
// Steps performed:
// 1. Active monthly subscriptions due within the next 7 days:
//    → Generate a payment request if none exists for the upcoming period
//    → Send reminder email if one hasn't been sent yet
//
// 2. Active/pending subscriptions where nextPaymentDate has passed without payment:
//    → Mark overdue, enable the access restriction overlay
//
// 3. Subscriptions marked overdue where a paid request now exists:
//    → Restore to active (edge-case catch — normally handled by webhook/status poll)

const DAYS_AHEAD = 7   // generate requests this many days before due date
const OVERDUE_GRACE_HOURS = 0  // hours after dueDate before marking overdue (0 = same day)

export async function GET(request: NextRequest) {
  // Verify this is called by Vercel Cron or an authenticated admin
  const authHeader = request.headers.get('authorization')
  const cronSecret = process.env.CRON_SECRET

  // Allow Vercel Cron (Bearer token) or admin session cookie
  const isVercelCron = cronSecret && authHeader === `Bearer ${cronSecret}`
  const isLocalDev   = process.env.NODE_ENV === 'development' && !cronSecret

  if (!isVercelCron && !isLocalDev) {
    // Allow admin session as fallback for manual runs
    const { verifyAdminSession } = await import('@/app/api/admin/auth/route')
    const isAdmin = await verifyAdminSession(request)
    if (!isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  const startTime = Date.now()
  const results = {
    requestsGenerated: 0,
    emailsSent:        0,
    markedOverdue:     0,
    restoredActive:    0,
    errors:            [] as string[],
  }

  try {
    const { BillingSubscription, PaymentRequest } = await getAdminModels()

    const now        = new Date()
    const windowEnd  = new Date(now.getTime() + DAYS_AHEAD * 86_400_000)
    const overdueAt  = new Date(now.getTime() - OVERDUE_GRACE_HOURS * 3_600_000)

    // ── Step 1: Generate upcoming payment requests ────────────────────────────
    // Find monthly subscriptions that are active/pending and have a due date
    // within the next DAYS_AHEAD days.
    const upcomingSubs = await BillingSubscription.find({
      billingType:     'monthly',
      status:          { $in: ['active', 'pending'] },
      nextPaymentDate: { $lte: windowEnd, $gt: now },
    }).lean() as any[]

    for (const sub of upcomingSubs) {
      try {
        const billingPeriod = toBillingPeriod(sub.nextPaymentDate)

        // Check if a request already exists for this period (idempotency)
        const exists = await PaymentRequest.findOne({
          subscriptionId: sub._id,
          billingPeriod,
          status: { $in: ['pending', 'paid'] },
        }).lean()

        if (exists) continue  // already has a request — nothing to do

        // No request yet — generate one
        const ownerEmail = await getTenantOwnerEmail(String(sub.tenantId)).catch(() => null)
        const { paymentRequest, isNew } = await generatePaymentRequest({
          subscriptionId: String(sub._id),
          sendEmail:      !!ownerEmail,
          tenantEmail:    ownerEmail || undefined,
        })

        if (isNew) {
          results.requestsGenerated++
          if (ownerEmail) results.emailsSent++
        }
      } catch (err: any) {
        results.errors.push(`generateRequest(${sub._id}): ${err.message}`)
        console.error(`[cron/billing] Error generating request for sub ${sub._id}:`, err)
      }
    }

    // ── Step 2: Send reminders for existing pending requests (not yet emailed) ─
    // Covers requests that were generated previously but reminder was not sent.
    const pendingRequests = await PaymentRequest.find({
      status:          'pending',
      reminderSentAt:  null,
      dueDate:         { $lte: windowEnd },
    }).lean() as any[]

    for (const req of pendingRequests) {
      try {
        const ownerEmail = await getTenantOwnerEmail(String(req.tenantId)).catch(() => null)
        if (!ownerEmail) continue

        const { generatePaymentRequest: genReq } = await import('@/lib/billing/subscription-engine')
        // Re-use generatePaymentRequest which handles the email send + reminderSentAt update
        // but since request exists, it returns isNew: false without re-creating.
        // Send email directly here instead:
        const { sendPaymentRequestEmail } = await import('@/lib/billing/email')
        const { Tenant } = await getAdminModels()
        const tenant = await Tenant.findById(req.tenantId).select('shopName').lean() as any

        const appUrl = process.env.NEXT_PUBLIC_APP_URL
          || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

        let periodDisplay: string | null = null
        if (req.billingPeriod) {
          const [y, m] = req.billingPeriod.split('-')
          const d = new Date(parseInt(y), parseInt(m) - 1, 1)
          periodDisplay = d.toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' })
        }

        const sent = await sendPaymentRequestEmail({
          to:            ownerEmail,
          shopName:      tenant?.shopName || 'Chambu POS Customer',
          amountKes:     req.amountKes,
          dueDate:       formatDate(new Date(req.dueDate)),
          billingPeriod: periodDisplay,
          description:   req.description,
          paymentLink:   `${appUrl}/pay/${req.payToken}`,
        })

        if (sent) {
          await PaymentRequest.findByIdAndUpdate(req._id, { reminderSentAt: new Date() })
          results.emailsSent++
        }
      } catch (err: any) {
        results.errors.push(`reminder(${req._id}): ${err.message}`)
        console.error(`[cron/billing] Error sending reminder for req ${req._id}:`, err)
      }
    }

    // ── Step 3: Mark overdue ──────────────────────────────────────────────────
    // Subscriptions where nextPaymentDate has passed and no paid request exists.
    const overdueCandidate = await BillingSubscription.find({
      billingType:     'monthly',
      status:          { $in: ['active', 'pending'] },
      nextPaymentDate: { $lte: overdueAt },
    }).lean() as any[]

    for (const sub of overdueCandidate) {
      try {
        const billingPeriod = toBillingPeriod(sub.nextPaymentDate)
        const paidRequest = await PaymentRequest.findOne({
          subscriptionId: sub._id,
          billingPeriod,
          status: 'paid',
        }).lean()

        if (paidRequest) continue  // paid on time — do not mark overdue

        await markOverdue(String(sub._id))
        results.markedOverdue++
      } catch (err: any) {
        results.errors.push(`markOverdue(${sub._id}): ${err.message}`)
        console.error(`[cron/billing] Error marking overdue for sub ${sub._id}:`, err)
      }
    }

    // ── Step 4: Restore accidentally-overdue subscriptions ───────────────────
    // Edge case: payment was confirmed after the daily job ran. The webhook/
    // status-poll handler clears the overlay, but the subscription may still
    // show 'overdue'. Find any that have a paid request and restore them.
    const overdueWithPaid = await BillingSubscription.find({
      status: 'overdue',
    }).lean() as any[]

    for (const sub of overdueWithPaid) {
      try {
        const paidRequest = await PaymentRequest.findOne({
          subscriptionId: sub._id,
          status: 'paid',
        }).sort({ paidAt: -1 }).lean() as any

        if (!paidRequest) continue

        // Subscription has a paid request but is still showing overdue — fix it.
        const { Tenant } = await getAdminModels()
        await BillingSubscription.findByIdAndUpdate(sub._id, {
          status:    'active',
          updatedAt: new Date(),
        })
        await Tenant.findByIdAndUpdate(sub.tenantId, {
          'paymentNotification.enabled':    false,
          'paymentNotification.daysOverdue': 0,
        })
        results.restoredActive++
      } catch (err: any) {
        results.errors.push(`restore(${sub._id}): ${err.message}`)
      }
    }

    const duration = Date.now() - startTime
    console.log(`[cron/billing] Completed in ${duration}ms:`, results)

    return NextResponse.json({
      ok: true,
      duration,
      ...results,
    })

  } catch (err: any) {
    console.error('[cron/billing] Fatal error:', err)
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 })
  }
}
