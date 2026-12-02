'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useParams, useSearchParams } from 'next/navigation'

// ─── Types ────────────────────────────────────────────────────────────────────

type PaymentRequestData = {
  status: 'pending' | 'paid' | 'expired' | 'cancelled'
  shopName: string
  amountKes: number
  description: string
  billingPeriod: string | null
  dueDate: string
  paidAt: string | null
  billingType: string
  message?: string
}

type ChargeState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'stk_sent'; reference: string; displayText: string }
  | { phase: 'paybill'; reference: string; accountNumber: string; accountReference: string | number; displayText: string }
  | { phase: 'card_pending'; reference: string }
  | { phase: 'polling'; reference: string }
  | { phase: 'success' }
  | { phase: 'failed'; message: string }

type Channel = 'mpesa' | 'mpesa_offline' | 'card'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatKes(amount: number): string {
  return amount.toLocaleString('en-KE', { minimumFractionDigits: 0 })
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    pending:   { label: 'Payment Due',  cls: 'bg-amber-100 text-amber-800 border-amber-200' },
    paid:      { label: 'Paid',         cls: 'bg-green-100 text-green-800 border-green-200' },
    expired:   { label: 'Expired',      cls: 'bg-gray-100  text-gray-600  border-gray-200'  },
    cancelled: { label: 'Cancelled',    cls: 'bg-gray-100  text-gray-600  border-gray-200'  },
  }
  const { label, cls } = map[status] || map.pending
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${cls}`}>
      {label}
    </span>
  )
}

function Spinner() {
  return (
    <svg className="animate-spin h-5 w-5 text-current" viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  )
}

function SuccessScreen({ shopName }: { shopName: string }) {
  return (
    <div className="text-center py-8 space-y-4">
      <div className="mx-auto w-16 h-16 rounded-full bg-green-100 flex items-center justify-center">
        <svg className="w-8 h-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <div>
        <h2 className="text-xl font-semibold text-gray-900">Payment Confirmed</h2>
        <p className="text-sm text-gray-500 mt-1">Thank you, {shopName}. Your subscription is now active.</p>
      </div>
    </div>
  )
}

function AlreadyPaidScreen({ data }: { data: PaymentRequestData }) {
  return (
    <div className="text-center py-8 space-y-4">
      <div className="mx-auto w-16 h-16 rounded-full bg-green-100 flex items-center justify-center">
        <svg className="w-8 h-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <div>
        <h2 className="text-xl font-semibold text-gray-900">Already Paid</h2>
        <p className="text-sm text-gray-500 mt-1">
          This payment request has already been settled.
          {data.paidAt && (
            <> Paid on {new Date(data.paidAt).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' })}.</>
          )}
        </p>
      </div>
    </div>
  )
}

function TerminalScreen({ title, message, icon }: { title: string; message: string; icon: 'x' | 'clock' }) {
  return (
    <div className="text-center py-8 space-y-4">
      <div className={`mx-auto w-16 h-16 rounded-full flex items-center justify-center ${icon === 'x' ? 'bg-red-100' : 'bg-gray-100'}`}>
        {icon === 'x' ? (
          <svg className="w-8 h-8 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        ) : (
          <svg className="w-8 h-8 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        )}
      </div>
      <div>
        <h2 className="text-xl font-semibold text-gray-900">{title}</h2>
        <p className="text-sm text-gray-500 mt-1">{message}</p>
      </div>
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function PaymentPage() {
  const params       = useParams()
  const searchParams = useSearchParams()
  const token        = params?.token as string

  const [data,     setData]     = useState<PaymentRequestData | null>(null)
  const [loading,  setLoading]  = useState(true)
  const [error,    setError]    = useState<string | null>(null)
  const [channel,  setChannel]  = useState<Channel>('mpesa')
  const [phone,    setPhone]    = useState('')
  const [email,    setEmail]    = useState('')
  const [charge,   setCharge]   = useState<ChargeState>({ phase: 'idle' })

  const pollTimer  = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollCount  = useRef(0)
  const MAX_POLLS  = 36  // 36 × 5s = 3 minutes

  // ── Load payment request ────────────────────────────────────────────────────
  useEffect(() => {
    if (!token) return
    fetch(`/api/pay/${token}`)
      .then(r => r.json())
      .then(d => {
        if (d.error) { setError(d.message || d.error); return }
        setData(d)
      })
      .catch(() => setError('Failed to load payment details. Please try refreshing.'))
      .finally(() => setLoading(false))
  }, [token])

  // ── Handle card callback redirect ──────────────────────────────────────────
  // Paystack Inline redirects back with ?ref=... after the user completes the
  // card form. We auto-start polling when this param is present.
  useEffect(() => {
    const ref = searchParams?.get('ref')
    if (ref && data?.status === 'pending') {
      setCharge({ phase: 'polling', reference: ref })
    }
  }, [searchParams, data])

  // ── Polling ─────────────────────────────────────────────────────────────────
  const pollStatus = useCallback((reference: string) => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
    if (pollCount.current >= MAX_POLLS) {
      setCharge({ phase: 'failed', message: 'Payment confirmation timed out. If you completed the payment, please contact support.' })
      return
    }
    pollCount.current++

    pollTimer.current = setTimeout(async () => {
      try {
        const res  = await fetch(`/api/pay/${token}/status?ref=${reference}`)
        const json = await res.json()

        if (json.status === 'success') {
          setCharge({ phase: 'success' })
          setData(prev => prev ? { ...prev, status: 'paid' } : prev)
          return
        }
        if (json.status === 'failed') {
          setCharge({ phase: 'failed', message: json.message || 'Payment failed. Please try again.' })
          return
        }
        // Still pending — keep polling
        pollStatus(reference)
      } catch {
        pollStatus(reference)
      }
    }, 5000)
  }, [token])

  useEffect(() => {
    if (charge.phase === 'stk_sent' || charge.phase === 'polling') {
      pollCount.current = 0
      pollStatus((charge as any).reference)
    }
    return () => { if (pollTimer.current) clearTimeout(pollTimer.current) }
  }, [charge.phase, pollStatus])

  // ── Initiate charge ─────────────────────────────────────────────────────────
  async function handlePay() {
    if (!data) return
    setCharge({ phase: 'loading' })

    try {
      const body: Record<string, string> = { channel }
      if (channel === 'mpesa')   body.phone = phone
      if (channel === 'card')    body.email = email

      const res  = await fetch(`/api/pay/${token}/charge`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      })
      const json = await res.json()

      if (!res.ok) {
        setCharge({ phase: 'failed', message: json.error || 'Failed to initiate payment.' })
        return
      }

      if (channel === 'mpesa') {
        // pay_offline is Paystack's status for a pending STK push — the push
        // has been sent to the customer's phone, they just need to enter their PIN.
        setCharge({
          phase:       'stk_sent',
          reference:   json.reference,
          displayText: json.displayText || 'Check your phone for the M-PESA prompt.',
        })
      } else if (channel === 'mpesa_offline') {
        setCharge({
          phase:            'paybill',
          reference:        json.reference,
          accountNumber:    json.accountNumber,
          accountReference: json.accountReference,
          displayText:      json.displayText || '',
        })
      } else if (channel === 'card') {
        // Load Paystack Inline and open the popup
        setCharge({ phase: 'card_pending', reference: json.reference })
        openPaystackInline(json.accessCode, json.reference)
      }
    } catch (err) {
      setCharge({ phase: 'failed', message: 'Network error. Please check your connection and try again.' })
    }
  }

  // ── Paystack Inline (card) ──────────────────────────────────────────────────
  function openPaystackInline(accessCode: string, reference: string) {
    const script = document.createElement('script')
    script.src   = 'https://js.paystack.co/v1/inline.js'
    script.onload = () => {
      const handler = (window as any).PaystackPop?.setup({
        key:          process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '',
        access_code:  accessCode,
        ref:          reference,
        onSuccess: () => {
          setCharge({ phase: 'polling', reference })
        },
        onCancel: () => {
          setCharge({ phase: 'idle' })
        },
      })
      handler?.openIframe()
    }
    document.head.appendChild(script)
  }

  // ─── Validation ──────────────────────────────────────────────────────────────
  function isFormValid(): boolean {
    if (channel === 'mpesa') {
      // phone state holds only the 9-digit local part (no prefix, no leading 0)
      return phone.length === 9
    }
    if (channel === 'card') {
      return email.includes('@')
    }
    return true  // mpesa_offline needs no input
  }

  // ─── Render ───────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-3 text-gray-500">
          <Spinner />
          <span className="text-sm">Loading payment details…</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div className="max-w-sm w-full bg-white rounded-xl shadow-sm border border-gray-200 p-8 text-center">
          <div className="mx-auto w-14 h-14 rounded-full bg-red-100 flex items-center justify-center mb-4">
            <svg className="w-7 h-7 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-gray-900 mb-1">Link Not Found</h2>
          <p className="text-sm text-gray-500">{error}</p>
        </div>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <div className="max-w-md w-full">

        {/* Card */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">

          {/* Header strip */}
          <div className="bg-blue-700 px-6 py-5">
            <p className="text-blue-200 text-xs font-medium uppercase tracking-wider mb-1">Chambu POS</p>
            <h1 className="text-white text-lg font-semibold leading-snug">{data.shopName}</h1>
          </div>

          {/* Body */}
          <div className="px-6 py-6 space-y-5">

            {/* Amount + status */}
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-gray-400 uppercase tracking-wider mb-1">Amount Due</p>
                <p className="text-3xl font-bold text-gray-900">
                  KES {formatKes(data.amountKes)}
                </p>
              </div>
              <StatusBadge status={data.status} />
            </div>

            {/* Details */}
            <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1.5 text-sm">
              {data.billingPeriod && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Period</span>
                  <span className="text-gray-800 font-medium">{data.billingPeriod}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-gray-500">Due</span>
                <span className="text-gray-800 font-medium">{data.dueDate}</span>
              </div>
              {data.description && (
                <div className="flex justify-between">
                  <span className="text-gray-500">For</span>
                  <span className="text-gray-800 font-medium text-right max-w-[180px] leading-tight">{data.description}</span>
                </div>
              )}
            </div>

            {/* ── Terminal states ───────────────────────────────────────────── */}
            {data.status === 'paid' && charge.phase !== 'success' && (
              <AlreadyPaidScreen data={data} />
            )}
            {data.status === 'expired' && (
              <TerminalScreen title="Link Expired" message="This payment link is no longer valid. Please contact support to generate a new one." icon="clock" />
            )}
            {data.status === 'cancelled' && (
              <TerminalScreen title="Cancelled" message="This payment request has been cancelled." icon="x" />
            )}

            {/* ── Success ───────────────────────────────────────────────────── */}
            {charge.phase === 'success' && <SuccessScreen shopName={data.shopName} />}

            {/* ── Payment form (only when pending and no active charge) ──────── */}
            {data.status === 'pending' && charge.phase === 'idle' && (
              <div className="space-y-4">
                {/* Channel selector */}
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Pay with</p>
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      { id: 'mpesa',         label: 'M-PESA',   sub: 'STK Push'    },
                      { id: 'mpesa_offline', label: 'M-PESA',   sub: 'Paybill'     },
                      { id: 'card',          label: 'Card',     sub: 'Visa / MC'   },
                    ] as const).map(c => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setChannel(c.id)}
                        className={`flex flex-col items-center justify-center rounded-xl border-2 py-3 px-2 text-center transition-colors ${
                          channel === c.id
                            ? 'border-blue-600 bg-blue-50'
                            : 'border-gray-200 hover:border-gray-300 bg-white'
                        }`}
                      >
                        <span className={`text-sm font-semibold ${channel === c.id ? 'text-blue-700' : 'text-gray-800'}`}>
                          {c.label}
                        </span>
                        <span className={`text-[11px] mt-0.5 ${channel === c.id ? 'text-blue-500' : 'text-gray-400'}`}>
                          {c.sub}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Channel-specific inputs */}
                {channel === 'mpesa' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">M-PESA Phone Number</label>
                    <div className="flex">
                      <span className="inline-flex items-center px-3 rounded-l-lg border border-r-0 border-gray-300 bg-gray-50 text-gray-500 text-sm">
                        +254
                      </span>
                      <input
                        type="tel"
                        value={phone}
                        onChange={e => {
                          // Store only the local part — digits only, no leading 0 or country code
                          let raw = e.target.value.replace(/\D/g, '')
                          // Strip leading country code if pasted in full
                          if (raw.startsWith('254')) raw = raw.slice(3)
                          // Strip leading 0 (e.g. 0722... → 722...)
                          if (raw.startsWith('0')) raw = raw.slice(1)
                          setPhone(raw.slice(0, 9))
                        }}
                        placeholder="7XX XXX XXX"
                        maxLength={9}
                        className="flex-1 border border-gray-300 rounded-r-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                    </div>
                    <p className="text-xs text-gray-400 mt-1.5">
                      You'll receive an STK push on this number. Enter your M-PESA PIN to confirm.
                    </p>
                  </div>
                )}

                {channel === 'mpesa_offline' && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                    <p className="text-sm font-medium text-amber-800 mb-1">Paybill Payment</p>
                    <p className="text-xs text-amber-700 leading-relaxed">
                      Click <strong>Generate Paybill</strong> to get a unique account number.
                      Pay using M-PESA Paybill at your convenience.
                      Your subscription will be activated once the payment clears.
                    </p>
                  </div>
                )}

                {channel === 'card' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">Your Email Address</label>
                    <input
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    />
                    <p className="text-xs text-gray-400 mt-1.5">
                      A secure card payment form will open. We never store your card details.
                    </p>
                  </div>
                )}

                {/* Pay button */}
                <button
                  type="button"
                  onClick={handlePay}
                  disabled={!isFormValid()}
                  className="w-full bg-blue-700 hover:bg-blue-800 disabled:bg-gray-300 disabled:cursor-not-allowed text-white font-semibold py-3.5 rounded-xl transition-colors text-sm"
                >
                  {channel === 'mpesa'         && `Pay KES ${formatKes(data.amountKes)} via M-PESA`}
                  {channel === 'mpesa_offline'  && 'Generate Paybill Reference'}
                  {channel === 'card'           && `Pay KES ${formatKes(data.amountKes)} with Card`}
                </button>
              </div>
            )}

            {/* ── Loading state ─────────────────────────────────────────────── */}
            {charge.phase === 'loading' && (
              <div className="flex flex-col items-center gap-3 py-6">
                <Spinner />
                <p className="text-sm text-gray-500">Initiating payment…</p>
              </div>
            )}

            {/* ── STK push sent ─────────────────────────────────────────────── */}
            {charge.phase === 'stk_sent' && (
              <div className="space-y-4">
                <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-4 text-center space-y-2">
                  <div className="flex justify-center"><Spinner /></div>
                  <p className="text-sm font-medium text-blue-800">M-PESA prompt sent</p>
                  <p className="text-xs text-blue-600">{charge.displayText}</p>
                </div>
                <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1 text-xs text-gray-500">
                  <p><span className="font-medium text-gray-700">What to do:</span></p>
                  <ol className="list-decimal list-inside space-y-0.5 text-gray-600">
                    <li>Check your phone for the M-PESA prompt</li>
                    <li>Enter your M-PESA PIN</li>
                    <li>This page will update automatically</li>
                  </ol>
                </div>
                <button
                  type="button"
                  onClick={() => setCharge({ phase: 'idle' })}
                  className="w-full text-sm text-gray-500 hover:text-gray-700 py-2 border border-gray-200 rounded-xl hover:border-gray-300 transition-colors"
                >
                  Didn't receive a prompt? Try again
                </button>
              </div>
            )}

            {/* ── Paybill instructions ──────────────────────────────────────── */}
            {charge.phase === 'paybill' && (
              <div className="space-y-3">
                <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-4 space-y-3">
                  <p className="text-sm font-semibold text-green-800">Pay via M-PESA Paybill</p>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-white rounded-lg p-3 border border-green-100">
                      <p className="text-xs text-gray-500 mb-1">Paybill Number</p>
                      <p className="text-lg font-bold text-gray-900">{charge.accountNumber}</p>
                    </div>
                    <div className="bg-white rounded-lg p-3 border border-green-100">
                      <p className="text-xs text-gray-500 mb-1">Account Number</p>
                      <p className="text-lg font-bold text-gray-900">{charge.accountReference}</p>
                    </div>
                  </div>
                  <div className="bg-green-100 rounded-lg p-3">
                    <p className="text-xs font-semibold text-green-800 mb-1">Amount to send</p>
                    <p className="text-xl font-bold text-green-900">KES {formatKes(data.amountKes)}</p>
                    <p className="text-xs text-green-700 mt-0.5">Sending a different amount will cause the transaction to fail automatically.</p>
                  </div>
                </div>
                <div className="bg-gray-50 rounded-xl px-4 py-3 text-xs text-gray-600 space-y-1">
                  <p className="font-medium text-gray-700">M-PESA steps:</p>
                  <ol className="list-decimal list-inside space-y-0.5">
                    <li>Go to M-PESA → Lipa na M-PESA → Pay Bill</li>
                    <li>Enter Business No: <strong>{charge.accountNumber}</strong></li>
                    <li>Enter Account No: <strong>{charge.accountReference}</strong></li>
                    <li>Enter Amount: <strong>KES {formatKes(data.amountKes)}</strong></li>
                    <li>Enter your PIN and confirm</li>
                  </ol>
                </div>
                <div className="flex items-center gap-2 text-xs text-gray-400">
                  <Spinner />
                  <span>Waiting for payment confirmation…</span>
                </div>
              </div>
            )}

            {/* ── Card pending (Paystack Inline open) ──────────────────────── */}
            {charge.phase === 'card_pending' && (
              <div className="flex flex-col items-center gap-3 py-6">
                <Spinner />
                <p className="text-sm text-gray-500">Complete the card form in the popup…</p>
                <button
                  type="button"
                  onClick={() => setCharge({ phase: 'idle' })}
                  className="text-xs text-gray-400 hover:text-gray-600"
                >
                  Cancel
                </button>
              </div>
            )}

            {/* ── Generic polling ───────────────────────────────────────────── */}
            {charge.phase === 'polling' && (
              <div className="flex flex-col items-center gap-3 py-6">
                <Spinner />
                <p className="text-sm text-gray-500">Verifying payment…</p>
              </div>
            )}

            {/* ── Failed ───────────────────────────────────────────────────── */}
            {charge.phase === 'failed' && (
              <div className="space-y-3">
                <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-4 text-center">
                  <p className="text-sm font-medium text-red-800">Payment Failed</p>
                  <p className="text-xs text-red-600 mt-1">{charge.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setCharge({ phase: 'idle' })}
                  className="w-full border border-gray-300 hover:border-gray-400 text-gray-700 font-medium py-3 rounded-xl text-sm transition-colors"
                >
                  Try Again
                </button>
              </div>
            )}

          </div>
        </div>

        {/* Footer */}
        <p className="text-center text-xs text-gray-400 mt-5">
          Payments processed securely by{' '}
          <span className="font-medium text-gray-500">Paystack</span>
          {' · '}
          <a href="mailto:support@chambudigital.co.ke" className="hover:text-gray-600 transition-colors">
            Need help?
          </a>
        </p>

      </div>
    </div>
  )
}
