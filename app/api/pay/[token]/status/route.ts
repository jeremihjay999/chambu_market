import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyTransaction } from '@/lib/billing/paystack'
import { confirmPayment, getTenantOwnerEmail } from '@/lib/billing/subscription-engine'

type Ctx = { params: Promise<{ token: string }> }

// GET /api/pay/[token]/status?ref=[paystackReference]
// Public polling endpoint. Called by the payment page every few seconds
// to check whether the transaction has completed.
//
// On first confirmed success, this route also calls confirmPayment() to
// update the subscription and clear the access overlay — a belt-and-suspenders
// approach alongside the webhook. Idempotent: confirmPayment skips if already paid.
export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const { token } = await params
    const url = new URL(request.url)
    const reference = url.searchParams.get('ref')

    if (!reference) return NextResponse.json({ error: 'ref is required' }, { status: 400 })

    const { PaymentRequest, PaymentTransaction } = await getAdminModels()

    // First check our own DB — avoids unnecessary Paystack API calls
    const payReq = await PaymentRequest.findOne({ payToken: token }).lean() as any
    if (!payReq) return NextResponse.json({ error: 'Payment link not found' }, { status: 404 })

    // If the request is already marked paid, return success immediately
    if (payReq.status === 'paid') {
      return NextResponse.json({ status: 'success', message: 'Payment confirmed.' })
    }

    // Find the transaction record for this reference
    const tx = await PaymentTransaction.findOne({ paystackReference: reference }).lean() as any
    if (!tx) return NextResponse.json({ status: 'not_found', message: 'Transaction not found.' }, { status: 404 })

    // If we've already marked this transaction as success or failed, return early
    if (tx.status === 'success') {
      return NextResponse.json({ status: 'success', message: 'Payment confirmed.' })
    }
    if (tx.status === 'failed') {
      return NextResponse.json({ status: 'failed', message: 'Payment failed. Please try again.' })
    }

    // Poll Paystack for the current transaction status
    const paystackResult = await verifyTransaction(reference)

    if (!paystackResult.status) {
      return NextResponse.json({ status: 'pending', message: 'Waiting for payment confirmation...' })
    }

    const txStatus = paystackResult.data?.status

    if (txStatus === 'success') {
      // Server-side verification passed — confirm the payment
      const paidAt = paystackResult.data.paid_at
        ? new Date(paystackResult.data.paid_at)
        : new Date()

      // Update transaction record
      await PaymentTransaction.findByIdAndUpdate(tx._id, {
        status:          'success',
        paidAt,
        gatewayResponse: paystackResult.data,
        updatedAt:       new Date(),
      })

      // Confirm the payment (advance subscription, clear overlay) — idempotent
      const ownerEmail = await getTenantOwnerEmail(String(payReq.tenantId)).catch(() => null)
      await confirmPayment({
        paymentRequestId:  String(payReq._id),
        paystackReference: reference,
        paidAt,
        tenantEmail:       ownerEmail || undefined,
      })

      return NextResponse.json({ status: 'success', message: 'Payment confirmed. Thank you!' })
    }

    if (txStatus === 'failed' || txStatus === 'abandoned') {
      await PaymentTransaction.findByIdAndUpdate(tx._id, {
        status:          'failed',
        gatewayResponse: paystackResult.data,
        updatedAt:       new Date(),
      })
      return NextResponse.json({ status: 'failed', message: 'Payment failed. Please try again.' })
    }

    // Still pending (pay_offline, pending)
    return NextResponse.json({ status: 'pending', message: 'Waiting for payment confirmation...' })

  } catch (err) {
    console.error('[api/pay/status GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
