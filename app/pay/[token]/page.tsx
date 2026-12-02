'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useParams, useSearchParams } from 'next/navigation'

// ─── Types ────────────────────────────────────────────────────────────────────

type PaymentRequestData = {
  status: 'pending' | 'paid' | 'expired' | 'cancelled'
  shopName: string
  amountKes: number
  packageName: string | null
  billingPeriod: string | null
  dueDate: string
  paidAt: string | null
}

type ChargeState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'waiting'; reference: string }
  | { phase: 'polling'; reference: string }
  | { phase: 'card_pending'; reference: string }
  | { phase: 'success' }
  | { phase: 'failed'; message: string }

type Channel = 'mpesa' | 'card'

function fmt(n: number) {
  return n.toLocaleString('en-KE', { minimumFractionDigits: 0 })
}

function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg style={{ width: size, height: size }} className="animate-spin" viewBox="0 0 24 24" fill="none">
      <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-80" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  )
}

// ─── Shell ────────────────────────────────────────────────────────────────────
// All states are wrapped in the same card so the layout never jumps.

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          {children}
        </div>
        <p className="text-xs text-gray-300 text-center mt-4">Secured by Paystack</p>
      </div>
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function PaymentPage() {
  const params       = useParams()
  const searchParams = useSearchParams()
  const token        = params?.token as string

  const [data,    setData]    = useState<PaymentRequestData | null>(null)
  const [loading, setLoading] = useState(true)
  const [channel, setChannel] = useState<Channel>('mpesa')
  const [phone,   setPhone]   = useState('')
  const [email,   setEmail]   = useState('')
  const [charge,  setCharge]  = useState<ChargeState>({ phase: 'idle' })

  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollCount = useRef(0)
  const MAX_POLLS = 90

  useEffect(() => {
    if (!token) return
    fetch(`/api/pay/${token}`)
      .then(r => r.json())
      .then(d => { if (!d.error) setData(d) })
      .finally(() => setLoading(false))
  }, [token])

  useEffect(() => {
    const ref = searchParams?.get('ref')
    if (ref && data?.status === 'pending') setCharge({ phase: 'polling', reference: ref })
  }, [searchParams, data])

  const pollStatus = useCallback((reference: string) => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
    if (pollCount.current >= MAX_POLLS) {
      setCharge({ phase: 'failed', message: 'Timed out. If you paid, contact support.' })
      return
    }
    const interval = pollCount.current < 20 ? 2000 : 4000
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
          setCharge({ phase: 'failed', message: 'Payment failed. Please try again.' })
          return
        }
        pollStatus(reference)
      } catch { pollStatus(reference) }
    }, interval)
  }, [token])

  useEffect(() => {
    if (charge.phase === 'waiting' || charge.phase === 'polling') {
      pollCount.current = 0
      pollStatus((charge as any).reference)
    }
    return () => { if (pollTimer.current) clearTimeout(pollTimer.current) }
  }, [charge.phase, pollStatus])

  async function handlePay() {
    if (!data) return
    setCharge({ phase: 'loading' })
    try {
      const body: Record<string, string> = { channel }
      if (channel === 'mpesa') body.phone = phone
      if (channel === 'card')  body.email = email
      if (channel === 'card')  body.email = email
      const res  = await fetch(`/api/pay/${token}/charge`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const json = await res.json()
      if (!res.ok) { setCharge({ phase: 'failed', message: json.error || 'Failed to initiate payment.' }); return }
      if (channel === 'mpesa') {
        setCharge({ phase: 'waiting', reference: json.reference })
      } else {
        setCharge({ phase: 'card_pending', reference: json.reference })
        openPaystackInline(json.accessCode, json.reference)
      }
    } catch { setCharge({ phase: 'failed', message: 'Network error. Please try again.' }) }
  }

  function openPaystackInline(accessCode: string, reference: string) {
    const script  = document.createElement('script')
    script.src    = 'https://js.paystack.co/v1/inline.js'
    script.onload = () => {
      const handler = (window as any).PaystackPop?.setup({
        key: process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || '',
        access_code: accessCode, ref: reference,
        onSuccess: () => setCharge({ phase: 'polling', reference }),
        onCancel:  () => setCharge({ phase: 'idle' }),
      })
      handler?.openIframe()
    }
    document.head.appendChild(script)
  }

  function canPay() {
    if (channel === 'mpesa') return phone.length === 9
    if (channel === 'card')  return email.includes('@')
    return false
  }

  // ─── Loading ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <Shell>
        <div className="px-6 py-12 flex justify-center">
          <Spinner size={20} />
        </div>
      </Shell>
    )
  }

  // ─── Not found ────────────────────────────────────────────────────────────────

  if (!data) {
    return (
      <Shell>
        <div className="px-6 py-10">
          <p className="text-sm font-medium text-gray-900">Link not found</p>
          <p className="text-xs text-gray-400 mt-1">This payment link is invalid or has expired.</p>
        </div>
      </Shell>
    )
  }

  // ─── Already paid ─────────────────────────────────────────────────────────────

  if (data.status === 'paid' && charge.phase !== 'success') {
    return (
      <Shell>
        <div className="px-6 py-8 border-b border-gray-100">
          <p className="text-xs text-gray-400 uppercase tracking-widest mb-1">Chambu POS</p>
          <p className="font-semibold text-gray-900">{data.shopName}</p>
        </div>
        <div className="px-6 py-8">
          <p className="text-3xl font-bold text-gray-900">KES {fmt(data.amountKes)}</p>
          {data.billingPeriod && <p className="text-sm text-gray-400 mt-1">{data.billingPeriod}</p>}
          <div className="flex items-center gap-1.5 text-green-600 mt-5">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
            <span className="text-sm font-medium">Paid</span>
            {data.paidAt && (
              <span className="text-xs text-gray-400 ml-1">
                · {new Date(data.paidAt).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })}
              </span>
            )}
          </div>
        </div>
      </Shell>
    )
  }

  // ─── Expired / cancelled ──────────────────────────────────────────────────────

  if (data.status === 'expired' || data.status === 'cancelled') {
    return (
      <Shell>
        <div className="px-6 py-10">
          <p className="text-sm font-medium text-gray-900">
            {data.status === 'expired' ? 'Link expired' : 'Request cancelled'}
          </p>
          <p className="text-xs text-gray-400 mt-1">Contact support for a new payment link.</p>
        </div>
      </Shell>
    )
  }

  // ─── Success ──────────────────────────────────────────────────────────────────

  if (charge.phase === 'success') {
    return (
      <Shell>
        <div className="px-6 py-8 border-b border-gray-100">
          <p className="text-xs text-gray-400 uppercase tracking-widest mb-1">Chambu POS</p>
          <p className="font-semibold text-gray-900">{data.shopName}</p>
        </div>
        <div className="px-6 py-8">
          <p className="text-3xl font-bold text-gray-900">KES {fmt(data.amountKes)}</p>
          {data.billingPeriod && <p className="text-sm text-gray-400 mt-1">{data.billingPeriod}</p>}
          <div className="flex items-center gap-1.5 text-green-600 mt-5">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
            <span className="text-sm font-medium">Payment confirmed</span>
          </div>
        </div>
      </Shell>
    )
  }

  // ─── Main payment form ────────────────────────────────────────────────────────

  return (
    <Shell>
      {/* Card header — business name */}
      <div className="px-6 py-5 border-b border-gray-100 bg-gray-50/60">
        <p className="text-xs text-gray-400 uppercase tracking-widest mb-0.5">Chambu POS</p>
        <p className="font-semibold text-gray-900">{data.shopName}</p>
      </div>

      {/* Amount section */}
      <div className="px-6 py-6 border-b border-gray-100">
        <p className="text-3xl font-bold text-gray-900">KES {fmt(data.amountKes)}</p>
        {data.packageName && <p className="text-sm text-gray-500 mt-1">Subscription — {data.packageName}</p>}
        {data.billingPeriod && <p className="text-xs text-gray-400 mt-0.5">{data.billingPeriod}</p>}
        <p className="text-xs text-gray-400 mt-0.5">Due {data.dueDate}</p>
      </div>

      {/* Payment area */}
      <div className="px-6 py-6 space-y-4">

        {/* ── Idle ─────────────────────────────────────────────────────────── */}
        {charge.phase === 'idle' && (
          <>
            {/* Channel toggle */}
            <div className="flex border border-gray-200">
              {(['mpesa', 'card'] as Channel[]).map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setChannel(c)}
                  className={`flex-1 py-2.5 text-sm font-medium transition-colors ${
                    channel === c ? 'bg-green-600 text-white' : 'bg-white text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {c === 'mpesa' ? 'M-PESA' : 'Card'}
                </button>
              ))}
            </div>

            {/* M-PESA input */}
            {channel === 'mpesa' && (
              <div className="flex border border-gray-200">
                <span className="flex items-center px-3 bg-gray-50 text-gray-500 text-sm border-r border-gray-200 shrink-0">
                  +254
                </span>
                <input
                  type="tel"
                  value={phone}
                  onChange={e => {
                    let raw = e.target.value.replace(/\D/g, '')
                    if (raw.startsWith('254')) raw = raw.slice(3)
                    if (raw.startsWith('0'))   raw = raw.slice(1)
                    setPhone(raw.slice(0, 9))
                  }}
                  placeholder="7XX XXX XXX"
                  maxLength={9}
                  className="flex-1 px-3 py-2.5 text-sm outline-none"
                />
              </div>
            )}

            {/* Card email */}
            {channel === 'card' && (
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="Email address (required)"
                className="w-full border border-gray-200 px-3 py-2.5 text-sm outline-none focus:border-gray-400"
              />
            )}

            {/* Pay button */}
            <button
              type="button"
              onClick={handlePay}
              disabled={!canPay()}
              className="w-full bg-green-600 hover:bg-green-700 disabled:bg-gray-100 disabled:text-gray-400 text-white font-semibold py-3 text-sm transition-colors"
            >
              Pay KES {fmt(data.amountKes)}
            </button>
          </>
        )}

        {/* ── Sending request ───────────────────────────────────────────────── */}
        {charge.phase === 'loading' && (
          <div className="flex items-center gap-3 py-2">
            <Spinner size={16} />
            <p className="text-sm text-gray-500">Connecting to Safaricom…</p>
          </div>
        )}

        {/* ── Waiting for PIN ───────────────────────────────────────────────── */}
        {charge.phase === 'waiting' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Spinner size={16} />
              <p className="text-sm font-medium text-gray-700">Check your phone</p>
            </div>
            <p className="text-xs text-gray-400">
              M-PESA prompt sent to +254{phone}. Enter your PIN to complete the payment.
            </p>
            <button
              type="button"
              onClick={() => setCharge({ phase: 'idle' })}
              className="text-xs text-gray-400 hover:text-gray-600 underline underline-offset-2"
            >
              Didn't receive it? Try again
            </button>
          </div>
        )}

        {/* ── Polling ───────────────────────────────────────────────────────── */}
        {charge.phase === 'polling' && (
          <div className="flex items-center gap-3 py-2">
            <Spinner size={16} />
            <p className="text-sm text-gray-500">Verifying payment…</p>
          </div>
        )}

        {/* ── Card popup ────────────────────────────────────────────────────── */}
        {charge.phase === 'card_pending' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Spinner size={16} />
              <p className="text-sm text-gray-500">Complete the card form…</p>
            </div>
            <button
              type="button"
              onClick={() => setCharge({ phase: 'idle' })}
              className="text-xs text-gray-400 hover:text-gray-600 underline underline-offset-2"
            >
              Cancel
            </button>
          </div>
        )}

        {/* ── Failed ────────────────────────────────────────────────────────── */}
        {charge.phase === 'failed' && (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-medium text-gray-900">Payment failed</p>
              <p className="text-xs text-gray-400 mt-0.5">{charge.message}</p>
            </div>
            <button
              type="button"
              onClick={() => setCharge({ phase: 'idle' })}
              className="text-sm text-gray-600 hover:text-gray-900 underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        )}

      </div>
    </Shell>
  )
}
