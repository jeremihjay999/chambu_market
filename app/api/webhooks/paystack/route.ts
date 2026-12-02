import { NextRequest, NextResponse } from 'next/server'
import { verifyWebhookSignature } from '@/lib/billing/paystack'
import { confirmPayment, getTenantOwnerEmail } from '@/lib/billing/subscription-engine'
import { getAdminModels } from '@/lib/admin-models'

// POST /api/webhooks/paystack
//
// Receives Paystack webhook events. This is the primary payment confirmation
// mechanism — faster and more reliable than client-side polling.
//
// Security:
// - Signature verified before any processing (supports both header formats)
// - Idempotent: duplicate events for the same reference are safely ignored
// - Returns 200 immediately after verification; processing is synchronous
//   but fast (DB lookup + update only — no long-running work)
//
// Register this URL in your Paystack dashboard under:
//   Developers → API → Webhook URL
export async function POST(request: NextRequest) {
  // Read raw body — MUST happen before any JSON parsing to preserve signature
  const rawBody = Buffer.from(await request.arrayBuffer())

  const paystackSig  = request.headers.get('paystack-signature')
  const xPaystackSig = request.headers.get('x-paystack-signature')

  // Verify signature
  const valid = verifyWebhookSignature(rawBody, paystackSig, xPaystackSig)
  if (!valid) {
    console.warn('[webhook/paystack] Invalid signature — rejecting event')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let event: { event: string; data: Record<string, any> }
  try {
    event = JSON.parse(rawBody.toString('utf8'))
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Acknowledge immediately — Paystack expects 200 within 30 seconds
  // All processing below is fast (no slow I/O beyond DB calls)

  const eventType = event.event
  console.log(`[webhook/paystack] Received event: ${eventType}`)

  try {
    if (eventType === 'charge.success') {
      await handleChargeSuccess(event.data)
    }
    // Other events (charge.failed, etc.) can be added here as needed
  } catch (err) {
    // Log but still return 200 — prevents Paystack from retrying indefinitely
    // for non-critical errors. For genuine processing errors, we have the
    // polling endpoint as a fallback.
    console.error('[webhook/paystack] Error processing event:', err)
  }

  return NextResponse.json({ received: true }, { status: 200 })
}

async function handleChargeSuccess(data: Record<string, any>) {
  const reference = data?.reference
  if (!reference) {
    console.warn('[webhook/paystack] charge.success missing reference')
    return
  }

  const { PaymentTransaction, PaymentRequest } = await getAdminModels()

  // ── Idempotency check: if this reference is already success, skip ──────────
  const existing = await PaymentTransaction.findOne({ paystackReference: reference }).lean() as any
  if (existing?.status === 'success') {
    console.log(`[webhook/paystack] Reference ${reference} already processed — skipping`)
    return
  }

  // Extract metadata Paystack echoes back (set at charge initiation)
  const meta = data?.metadata || {}
  const paymentRequestId = meta.paymentRequestId || meta.payment_request_id
  const tenantId         = meta.tenantId

  if (!paymentRequestId) {
    // This charge wasn't from our billing system — could be a POS payment
    console.log(`[webhook/paystack] No paymentRequestId in metadata for ref ${reference} — skipping`)
    return
  }

  // Verify the payment request exists and belongs to the stated tenant (security check)
  const payReq = await PaymentRequest.findById(paymentRequestId).lean() as any
  if (!payReq) {
    console.warn(`[webhook/paystack] PaymentRequest ${paymentRequestId} not found`)
    return
  }
  if (tenantId && String(payReq.tenantId) !== String(tenantId)) {
    console.warn(`[webhook/paystack] tenantId mismatch for request ${paymentRequestId} — rejecting`)
    return
  }

  const paidAt = data.paid_at ? new Date(data.paid_at) : new Date()

  // Create or update the transaction record
  if (existing) {
    await PaymentTransaction.findByIdAndUpdate(existing._id, {
      status:          'success',
      paidAt,
      channel:         data.channel || existing.channel,
      gatewayResponse: data,
      updatedAt:       new Date(),
    })
  } else {
    await PaymentTransaction.create({
      paymentRequestId: payReq._id,
      subscriptionId:   payReq.subscriptionId,
      tenantId:         payReq.tenantId,
      paystackReference: reference,
      channel:          data.channel || '',
      amountKes:        Math.round((data.amount || 0) / 100),
      status:           'success',
      paidAt,
      gatewayResponse:  data,
      email:            data.customer?.email || '',
      phone:            data.customer?.phone || '',
    })
  }

  // Confirm the payment — advances subscription, clears overlay
  const ownerEmail = await getTenantOwnerEmail(String(payReq.tenantId)).catch(() => null)
  await confirmPayment({
    paymentRequestId:  String(payReq._id),
    paystackReference: reference,
    paidAt,
    tenantEmail:       ownerEmail || undefined,
  })

  console.log(`[webhook/paystack] ✓ Payment confirmed for request ${paymentRequestId}, ref ${reference}`)
}
