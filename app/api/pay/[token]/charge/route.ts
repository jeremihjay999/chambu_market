import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import {
  initiateCharge,
  initializeTransaction,
  generateReference,
  normaliseKenyanPhone,
} from '@/lib/billing/paystack'

type Ctx = { params: Promise<{ token: string }> }

// POST /api/pay/[token]/charge
// Public, unauthenticated. Initiates a Paystack transaction.
// The amount is always read from the server — never from the request body.
//
// Request body:
//   channel: 'mpesa' | 'mpesa_offline' | 'card'
//   phone:   string (required for mpesa channels, in format 07XX or +254XX)
//   email:   string (required for card; used as Paystack customer identifier)
//
// Response:
//   For mpesa:         { status, reference, displayText }
//   For mpesa_offline: { status, reference, accountNumber, accountReference, displayText }
//   For card:          { status, reference, accessCode }  (Paystack Inline uses access_code)
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { token } = await params
    const body = await request.json().catch(() => ({}))
    const { channel, phone, email } = body

    if (!channel || !['mpesa', 'mpesa_offline', 'card'].includes(channel)) {
      return NextResponse.json({ error: 'channel must be mpesa, mpesa_offline, or card' }, { status: 400 })
    }
    if ((channel === 'mpesa') && !phone) {
      return NextResponse.json({ error: 'phone is required for M-PESA payments' }, { status: 400 })
    }
    if (channel === 'card' && !email) {
      return NextResponse.json({ error: 'email is required for card payments' }, { status: 400 })
    }

    const { PaymentRequest } = await getAdminModels()
    const req = await PaymentRequest.findOne({ payToken: token }).lean() as any
    if (!req) return NextResponse.json({ error: 'Payment link not found' }, { status: 404 })

    if (req.status === 'paid') {
      return NextResponse.json({ error: 'This payment has already been settled.' }, { status: 409 })
    }
    if (req.status === 'expired' || req.status === 'cancelled') {
      return NextResponse.json({ error: 'This payment link is no longer active.' }, { status: 410 })
    }

    // Amount is always taken from the server record — never from the request
    const amountKes = req.amountKes
    const reference = generateReference()

    // Use a generic Paystack email if none provided (M-PESA doesn't require a real one)
    const paystackEmail = email || `pay-${token.slice(0, 8)}@chambudigital.co.ke`

    const metadata = {
      payToken:          token,
      paymentRequestId:  String(req._id),
      tenantId:          String(req.tenantId),
      subscriptionId:    String(req.subscriptionId),
      custom_fields: [
        { display_name: 'Payment Request', variable_name: 'payment_request_id', value: String(req._id) },
        { display_name: 'Description',     variable_name: 'description',         value: req.description },
      ],
    }

    // Record the transaction attempt before calling Paystack (so we can track
    // initiated transactions even if Paystack is slow to respond)
    const { PaymentTransaction } = await getAdminModels()
    const txRecord = await PaymentTransaction.create({
      paymentRequestId:  req._id,
      subscriptionId:    req.subscriptionId,
      tenantId:          req.tenantId,
      paystackReference: reference,
      channel,
      amountKes,
      status:            'initiated',
      phone:             phone ? normaliseKenyanPhone(phone) : '',
      email:             paystackEmail,
    })

    // ── Card: use Initialize Transaction (returns access_code for Paystack Inline)
    if (channel === 'card') {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
        || `https://${process.env.NEXT_PUBLIC_APP_DOMAIN || 'pos.chambudigital.co.ke'}`

      const result = await initializeTransaction({
        email: paystackEmail,
        amountKes,
        reference,
        callbackUrl: `${appUrl}/pay/${token}?ref=${reference}`,
        metadata,
      })

      if (!result.status) {
        await PaymentTransaction.findByIdAndUpdate(txRecord._id, { status: 'failed', updatedAt: new Date() })
        return NextResponse.json({ error: 'Failed to initialize card payment' }, { status: 502 })
      }

      await PaymentTransaction.findByIdAndUpdate(txRecord._id, { status: 'pending', updatedAt: new Date() })

      return NextResponse.json({
        status:    'pending',
        channel:   'card',
        reference: result.data.reference,
        accessCode: result.data.access_code,
      })
    }

    // ── M-PESA STK Push
    if (channel === 'mpesa') {
      // Normalise the phone before sending to Paystack.
      // The UI stores only the local 9-digit part (e.g. "722000000"),
      // so prepend 254 to form the full international number.
      const normalisedPhone = normaliseKenyanPhone(phone)

      const result = await initiateCharge({
        channel: 'mpesa',
        email: paystackEmail,
        amountKes,
        reference,
        phone: normalisedPhone,
        metadata,
      })

      if (!result.status) {
        await PaymentTransaction.findByIdAndUpdate(txRecord._id, { status: 'failed', updatedAt: new Date() })
        return NextResponse.json({ error: result.message || 'Failed to initiate M-PESA payment' }, { status: 502 })
      }

      await PaymentTransaction.findByIdAndUpdate(txRecord._id, {
        status: 'pending',
        updatedAt: new Date(),
        gatewayResponse: result.data,
      })

      return NextResponse.json({
        status:      result.data.status,     // 'pay_offline' for M-PESA STK
        reference:   result.data.reference,
        displayText: result.data.display_text || 'Check your phone for the M-PESA prompt and enter your PIN.',
      })
    }

    // ── M-PESA Offline (Paybill)
    if (channel === 'mpesa_offline') {
      const result = await initiateCharge({
        channel: 'mpesa_offline',
        email: paystackEmail,
        amountKes,
        reference,
        metadata,
      })

      if (!result.status) {
        await PaymentTransaction.findByIdAndUpdate(txRecord._id, { status: 'failed', updatedAt: new Date() })
        return NextResponse.json({ error: result.message || 'Failed to generate Paybill reference' }, { status: 502 })
      }

      await PaymentTransaction.findByIdAndUpdate(txRecord._id, {
        status: 'pending',
        updatedAt: new Date(),
        gatewayResponse: result.data,
      })

      return NextResponse.json({
        status:           result.data.status,
        reference:        result.data.reference,
        accountNumber:    result.data.account_number,
        accountReference: result.data.account_reference,
        displayText:      result.data.display_text || 'Pay to the Paybill number shown and use the account reference provided.',
      })
    }

  } catch (err: any) {
    console.error('[api/pay/charge POST]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
