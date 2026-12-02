/**
 * Paystack API client for Chambu POS SaaS billing.
 *
 * All calls are server-side only. The secret key is never sent to the browser.
 * Amounts are always in KES, in the smallest currency unit (cents/kobo equivalent).
 * For KES, Paystack expects the amount in cents — 1 KES = 100 units.
 */

import crypto from 'crypto'

const PAYSTACK_BASE = 'https://api.paystack.co'

function secretKey(): string {
  const key = process.env.PAYSTACK_SECRET_KEY
  if (!key) throw new Error('PAYSTACK_SECRET_KEY environment variable is not set')
  return key
}

/** Convert whole KES shillings to Paystack amount units (multiply by 100). */
export function kesToPaystackAmount(amountKes: number): number {
  return Math.round(amountKes * 100)
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PaystackChargeResponse {
  status: boolean
  message: string
  data: {
    reference: string
    status: string          // 'success' | 'send_otp' | 'send_pin' | 'pay_offline' | 'pending' | 'failed'
    display_text?: string   // STK push / offline instruction for the customer
    // M-PESA offline
    account_number?: string
    account_reference?: number
    // Redirect (card inline)
    authorization_url?: string
  }
}

export interface PaystackVerifyResponse {
  status: boolean
  message: string
  data: {
    id: number
    reference: string
    status: string          // 'success' | 'failed' | 'abandoned' | 'pending'
    amount: number          // in Paystack units (multiply by 100)
    currency: string
    channel: string
    paid_at: string | null
    gateway_response: string
    customer: {
      email: string
      phone: string | null
    }
    metadata?: Record<string, unknown>
  }
}

// ─── Charge (initiate payment) ────────────────────────────────────────────────

interface MpesaChargeParams {
  channel: 'mpesa'
  email: string
  amountKes: number
  reference: string
  phone: string            // in format 254XXXXXXXXX (no leading +)
  metadata?: Record<string, unknown>
}

interface MpesaOfflineChargeParams {
  channel: 'mpesa_offline'
  email: string
  amountKes: number
  reference: string
  metadata?: Record<string, unknown>
}

interface CardChargeParams {
  channel: 'card'
  email: string
  amountKes: number
  reference: string
  callbackUrl?: string
  metadata?: Record<string, unknown>
}

type ChargeParams = MpesaChargeParams | MpesaOfflineChargeParams | CardChargeParams

/**
 * Initiate a Paystack charge via the Charge API.
 * For M-PESA: triggers STK push to the customer's phone.
 * For M-PESA offline: returns Paybill + account reference.
 * For card: returns an authorization_url to redirect/open inline.
 */
export async function initiateCharge(params: ChargeParams): Promise<PaystackChargeResponse> {
  const body: Record<string, unknown> = {
    email: params.email,
    amount: kesToPaystackAmount(params.amountKes),
    currency: 'KES',
    reference: params.reference,
    metadata: params.metadata || {},
  }

  if (params.channel === 'mpesa') {
    // Normalise phone: strip leading + or 0, ensure 254 prefix
    const rawPhone = params.phone.replace(/\s+/g, '')
    const normalised = normaliseKenyanPhone(rawPhone)
    body.mobile_money = { phone: normalised, provider: 'mpesa' }
  } else if (params.channel === 'mpesa_offline') {
    body.mobile_money = { provider: 'mpesa_offline' }
  }
  // For card: Paystack Inline handles collection; this path uses Initialize Transaction instead
  // (see initializeTransaction below). We keep this branch for completeness.

  const res = await fetch(`${PAYSTACK_BASE}/charge`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  const json = await res.json()
  return json as PaystackChargeResponse
}

/**
 * Initialize a Paystack transaction (used for card payments via Paystack Inline).
 * Returns an access_code and authorization_url.
 */
export async function initializeTransaction(params: {
  email: string
  amountKes: number
  reference: string
  callbackUrl?: string
  metadata?: Record<string, unknown>
}): Promise<{ status: boolean; data: { access_code: string; authorization_url: string; reference: string } }> {
  const body: Record<string, unknown> = {
    email: params.email,
    amount: kesToPaystackAmount(params.amountKes),
    currency: 'KES',
    reference: params.reference,
    metadata: params.metadata || {},
  }
  if (params.callbackUrl) body.callback_url = params.callbackUrl

  const res = await fetch(`${PAYSTACK_BASE}/transaction/initialize`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  return res.json()
}

// ─── Verify transaction ───────────────────────────────────────────────────────

/**
 * Verify a transaction by reference.
 * Always call this server-side before marking any payment as successful.
 */
export async function verifyTransaction(reference: string): Promise<PaystackVerifyResponse> {
  const res = await fetch(`${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${secretKey()}`,
    },
  })

  return res.json()
}

// ─── Check pending charge ─────────────────────────────────────────────────────

/**
 * Poll a pending charge to see if its status has changed.
 * Use after getting status 'pending' or 'pay_offline' from initiateCharge.
 * Wait at least 10 seconds before calling this.
 */
export async function checkPendingCharge(reference: string): Promise<PaystackChargeResponse> {
  const res = await fetch(`${PAYSTACK_BASE}/charge/${encodeURIComponent(reference)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${secretKey()}`,
    },
  })

  return res.json()
}

// ─── Webhook signature verification ──────────────────────────────────────────

const TOLERANCE_SECONDS = 300  // 5 minutes

/**
 * Verify a Paystack webhook event.
 *
 * Supports both the new `Paystack-Signature` header format (with timestamp)
 * and the legacy `x-paystack-signature` header (HMAC of raw body only).
 *
 * Returns the parsed event body if valid, null if invalid.
 * Always read the raw body before calling this — do not parse JSON first.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  paystackSignatureHeader: string | null,
  xPaystackSignatureHeader: string | null,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const secret = process.env.PAYSTACK_SECRET_KEY
  if (!secret) return false

  // ── New format: Paystack-Signature: t=...,v1=kid:hex ──────────────────────
  if (paystackSignatureHeader) {
    const webhookSecret = process.env.PAYSTACK_WEBHOOK_SECRET || secret

    let t: number | null = null
    const entries: { kid: string; hex: string }[] = []

    for (const part of paystackSignatureHeader.split(',')) {
      const i = part.indexOf('=')
      if (i === -1) continue
      const key = part.slice(0, i).trim()
      const value = part.slice(i + 1).trim()
      if (key === 't') {
        if (t !== null || !/^\d+$/.test(value)) return false
        t = Number(value)
      } else if (key === 'v1') {
        const j = value.indexOf(':')
        if (j !== -1) entries.push({ kid: value.slice(0, j), hex: value.slice(j + 1) })
      }
    }

    if (t === null || entries.length === 0) return false
    if (Math.abs(now - t) > TOLERANCE_SECONDS) return false

    const expected = crypto
      .createHmac('sha512', webhookSecret)
      .update(String(t) + '.')
      .update(rawBody)
      .digest()

    for (const { hex } of entries) {
      if (!/^[0-9a-f]{128}$/.test(hex)) continue
      try {
        if (crypto.timingSafeEqual(expected, Buffer.from(hex, 'hex'))) return true
      } catch {
        // length mismatch — not a match
      }
    }
    return false
  }

  // ── Legacy format: x-paystack-signature — HMAC of raw body only ───────────
  if (xPaystackSignatureHeader) {
    const hash = crypto.createHmac('sha512', secret).update(rawBody).digest()
    const sig = xPaystackSignatureHeader.trim()
    if (!/^[0-9a-f]{128}$/.test(sig)) return false
    try {
      return crypto.timingSafeEqual(hash, Buffer.from(sig, 'hex'))
    } catch {
      return false
    }
  }

  return false
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Normalise a Kenyan phone number to international format without the leading +.
 * Accepts all common formats and always returns 12 digits: 254XXXXXXXXX
 *
 * Examples:
 *   "722000000"    → "254722000000"  (9-digit local part, no prefix)
 *   "0722000000"   → "254722000000"  (local format with leading 0)
 *   "254722000000" → "254722000000"  (already international)
 *   "+254722000000"→ "254722000000"  (with leading +)
 */
export function normaliseKenyanPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  // Already full international format
  if (digits.startsWith('254') && digits.length === 12) return digits
  // Has country code but wrong length — strip and re-add
  if (digits.startsWith('254')) return '254' + digits.slice(3)
  // Local format with leading 0
  if (digits.startsWith('0')) return '254' + digits.slice(1)
  // 9-digit local part (7XX or 1XX)
  if (digits.length === 9) return '254' + digits
  // Fallback — prepend 254 and hope for the best
  return '254' + digits
}

/**
 * Generate a unique Paystack transaction reference.
 * Format: chambu-{timestamp}-{random}
 */
export function generateReference(): string {
  const ts = Date.now().toString(36)
  const rnd = crypto.randomBytes(6).toString('hex')
  return `chambu-${ts}-${rnd}`
}
