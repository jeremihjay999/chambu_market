/**
 * Email utility for Chambu POS SaaS billing notifications.
 *
 * Uses nodemailer over SMTP — works with any SMTP provider.
 * Configure via environment variables (Zoho Mail or any other provider).
 *
 * Required env vars:
 *   SMTP_HOST    — e.g. smtp.zoho.com
 *   SMTP_PORT    — 587 (STARTTLS) or 465 (SSL)
 *   SMTP_USER    — e.g. payments@chambudigital.co.ke
 *   SMTP_PASS    — Zoho app-specific password
 *   SMTP_FROM    — e.g. "Chambu POS <payments@chambudigital.co.ke>"
 *
 * Email is non-blocking — if SMTP is not configured the function logs a warning
 * and returns without throwing, so the billing engine still runs correctly.
 */

import nodemailer from 'nodemailer'

// ─── Transport ────────────────────────────────────────────────────────────────

function createTransport() {
  const host = process.env.SMTP_HOST
  const port = parseInt(process.env.SMTP_PORT || '587', 10)
  const user = process.env.SMTP_USER
  const pass = process.env.SMTP_PASS

  if (!host || !user || !pass) {
    return null
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    tls: {
      // Zoho sometimes presents certs with extended chains; keep this permissive
      // only in development. In production the cert chain should be valid.
      rejectUnauthorized: process.env.NODE_ENV === 'production',
    },
  })
}

function fromAddress(): string {
  return process.env.SMTP_FROM || process.env.SMTP_USER || 'noreply@chambudigital.co.ke'
}

// ─── Email templates ──────────────────────────────────────────────────────────

function paymentRequestHtml(opts: {
  shopName: string
  amountKes: number
  dueDate: string
  billingPeriod: string | null
  description: string
  paymentLink: string
}): string {
  const amount = opts.amountKes.toLocaleString('en-KE', { minimumFractionDigits: 0 })
  const period = opts.billingPeriod
    ? `<p style="margin:0 0 8px;">Billing period: <strong>${opts.billingPeriod}</strong></p>`
    : ''

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;font-family:Arial,sans-serif;background:#f4f4f4;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <!-- Header -->
        <tr>
          <td style="background:#1a56db;padding:28px 32px;">
            <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:600;">Chambu POS</h1>
            <p style="margin:4px 0 0;color:#bfdbfe;font-size:13px;">Subscription Payment Request</p>
          </td>
        </tr>
        <!-- Body -->
        <tr>
          <td style="padding:32px;">
            <p style="margin:0 0 16px;color:#111827;font-size:15px;">Hello <strong>${opts.shopName}</strong>,</p>
            <p style="margin:0 0 20px;color:#374151;font-size:14px;">
              A payment is due for your Chambu POS subscription. Please use the link below to complete your payment.
            </p>
            <!-- Amount box -->
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:6px;margin-bottom:20px;">
              <tr><td style="padding:16px 20px;">
                <p style="margin:0 0 4px;color:#0369a1;font-size:12px;text-transform:uppercase;letter-spacing:0.05em;">Amount Due</p>
                <p style="margin:0;color:#0c4a6e;font-size:28px;font-weight:700;">KES ${amount}</p>
                ${period}
                <p style="margin:4px 0 0;color:#374151;font-size:13px;">Due: <strong>${opts.dueDate}</strong></p>
              </td></tr>
            </table>
            ${opts.description ? `<p style="margin:0 0 20px;color:#6b7280;font-size:13px;">${opts.description}</p>` : ''}
            <!-- CTA button -->
            <table cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
              <tr><td style="background:#1a56db;border-radius:6px;">
                <a href="${opts.paymentLink}" target="_blank"
                   style="display:inline-block;padding:14px 28px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;">
                  Pay Now
                </a>
              </td></tr>
            </table>
            <p style="margin:0 0 8px;color:#6b7280;font-size:12px;">Or copy this link:</p>
            <p style="margin:0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:4px;padding:10px 12px;font-family:monospace;font-size:12px;color:#374151;word-break:break-all;">
              ${opts.paymentLink}
            </p>
          </td>
        </tr>
        <!-- Instructions -->
        <tr>
          <td style="padding:0 32px 24px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#fafafa;border:1px solid #e5e7eb;border-radius:6px;">
              <tr><td style="padding:16px 20px;">
                <p style="margin:0 0 8px;color:#374151;font-size:13px;font-weight:600;">How to pay with M-PESA:</p>
                <ol style="margin:0;padding-left:18px;color:#6b7280;font-size:13px;line-height:1.7;">
                  <li>Open the payment link above</li>
                  <li>Select <strong>M-PESA</strong> and enter your phone number</li>
                  <li>Click <strong>Pay Now</strong> — an STK push will arrive on your phone</li>
                  <li>Enter your M-PESA PIN to confirm</li>
                </ol>
              </td></tr>
            </table>
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td style="background:#f9fafb;border-top:1px solid #e5e7eb;padding:16px 32px;">
            <p style="margin:0;color:#9ca3af;font-size:11px;text-align:center;">
              Chambu POS &mdash; This is an automated payment notification.<br>
              If you believe this is an error, reply to this email.
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

// ─── Send functions ───────────────────────────────────────────────────────────

export interface PaymentRequestEmailOptions {
  to: string               // recipient email
  shopName: string
  amountKes: number
  dueDate: string          // formatted date string, e.g. "5 December 2026"
  billingPeriod: string | null  // e.g. "December 2026" or null for one-time
  description: string
  paymentLink: string      // full public URL e.g. https://pos.chambudigital.co.ke/pay/xxx
}

/**
 * Send a payment request email with the public payment link.
 * Returns true on success, false on failure (non-throwing).
 */
export async function sendPaymentRequestEmail(opts: PaymentRequestEmailOptions): Promise<boolean> {
  const transport = createTransport()
  if (!transport) {
    console.warn('[email] SMTP not configured — skipping payment request email to', opts.to)
    return false
  }

  const subject = opts.billingPeriod
    ? `Payment Due: KES ${opts.amountKes.toLocaleString()} — ${opts.billingPeriod}`
    : `Payment Due: KES ${opts.amountKes.toLocaleString()} — Chambu POS`

  try {
    await transport.sendMail({
      from: fromAddress(),
      to: opts.to,
      subject,
      html: paymentRequestHtml(opts),
      text: [
        `Hello ${opts.shopName},`,
        '',
        `A payment of KES ${opts.amountKes.toLocaleString()} is due${opts.billingPeriod ? ` for ${opts.billingPeriod}` : ''}.`,
        `Due date: ${opts.dueDate}`,
        '',
        `Pay here: ${opts.paymentLink}`,
        '',
        'How to pay with M-PESA:',
        '1. Open the link above',
        '2. Select M-PESA and enter your phone number',
        '3. An STK push will arrive on your phone',
        '4. Enter your M-PESA PIN to confirm',
        '',
        'Chambu POS — automated payment notification',
      ].join('\n'),
    })
    console.log('[email] Payment request email sent to', opts.to)
    return true
  } catch (err) {
    console.error('[email] Failed to send payment request email to', opts.to, err)
    return false
  }
}

/**
 * Send a payment confirmation email after successful payment.
 * Returns true on success, false on failure (non-throwing).
 */
export async function sendPaymentConfirmationEmail(opts: {
  to: string
  shopName: string
  amountKes: number
  billingPeriod: string | null
  transactionRef: string
  paidAt: string
  nextDueDate?: string
}): Promise<boolean> {
  const transport = createTransport()
  if (!transport) {
    console.warn('[email] SMTP not configured — skipping confirmation email to', opts.to)
    return false
  }

  const amount = opts.amountKes.toLocaleString('en-KE', { minimumFractionDigits: 0 })
  const subject = `Payment Confirmed — KES ${amount}${opts.billingPeriod ? ` (${opts.billingPeriod})` : ''}`

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;font-family:Arial,sans-serif;background:#f4f4f4;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <tr><td style="background:#16a34a;padding:28px 32px;">
          <h1 style="margin:0;color:#ffffff;font-size:20px;">✓ Payment Confirmed</h1>
          <p style="margin:4px 0 0;color:#bbf7d0;font-size:13px;">Chambu POS Subscription</p>
        </td></tr>
        <tr><td style="padding:32px;">
          <p style="margin:0 0 16px;color:#111827;font-size:15px;">Hello <strong>${opts.shopName}</strong>,</p>
          <p style="margin:0 0 20px;color:#374151;font-size:14px;">We've received your payment. Thank you!</p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;margin-bottom:20px;">
            <tr><td style="padding:16px 20px;">
              <p style="margin:0 0 4px;color:#166534;font-size:12px;text-transform:uppercase;letter-spacing:0.05em;">Amount Paid</p>
              <p style="margin:0 0 8px;color:#14532d;font-size:28px;font-weight:700;">KES ${amount}</p>
              ${opts.billingPeriod ? `<p style="margin:0 0 4px;color:#374151;font-size:13px;">Period: <strong>${opts.billingPeriod}</strong></p>` : ''}
              <p style="margin:0 0 4px;color:#374151;font-size:13px;">Paid: <strong>${opts.paidAt}</strong></p>
              <p style="margin:0;color:#374151;font-size:13px;">Ref: <code style="background:#e5e7eb;padding:1px 4px;border-radius:3px;">${opts.transactionRef}</code></p>
            </td></tr>
          </table>
          ${opts.nextDueDate ? `<p style="margin:0;color:#6b7280;font-size:13px;">Next payment due: <strong>${opts.nextDueDate}</strong></p>` : ''}
        </td></tr>
        <tr><td style="background:#f9fafb;border-top:1px solid #e5e7eb;padding:16px 32px;">
          <p style="margin:0;color:#9ca3af;font-size:11px;text-align:center;">Chambu POS — automated payment confirmation</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`

  try {
    await transport.sendMail({
      from: fromAddress(),
      to: opts.to,
      subject,
      html,
      text: [
        `Hello ${opts.shopName},`,
        '',
        `Payment confirmed: KES ${amount}${opts.billingPeriod ? ` (${opts.billingPeriod})` : ''}`,
        `Paid: ${opts.paidAt}`,
        `Reference: ${opts.transactionRef}`,
        opts.nextDueDate ? `Next due: ${opts.nextDueDate}` : '',
        '',
        'Chambu POS',
      ].filter(Boolean).join('\n'),
    })
    console.log('[email] Confirmation email sent to', opts.to)
    return true
  } catch (err) {
    console.error('[email] Failed to send confirmation email to', opts.to, err)
    return false
  }
}
