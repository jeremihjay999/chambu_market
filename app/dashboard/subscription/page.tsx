'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/hooks/use-auth'

interface PendingPayment {
  amountKes: number
  packageName: string | null
  billingPeriod: string | null
  dueDate: string
  paymentLink: string
}

export default function SubscriptionPage() {
  const router = useRouter()
  const { user, isLoading: isLoadingAuth } = useAuth()
  const [pending, setPending] = useState<PendingPayment | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    // Staff cannot access this page
    if (!isLoadingAuth && user?.type === 'staff') {
      router.replace('/dashboard')
      return
    }
    if (!isLoadingAuth && user) {
      fetch('/api/billing/my-subscription')
        .then(r => r.json())
        .then(d => setPending(d.pending || null))
        .finally(() => setLoading(false))
    }
  }, [user, isLoadingAuth, router])

  if (isLoadingAuth || loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="text-sm text-gray-400">Loading…</div>
      </div>
    )
  }

  // No pending payment — nothing to show
  if (!pending) {
    return (
      <div className="max-w-lg">
        <h1 className="text-lg font-semibold text-gray-900 mb-6">Subscription</h1>
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm px-6 py-8 text-center">
          <p className="text-sm font-medium text-gray-900">All payments are up to date</p>
          <p className="text-xs text-gray-400 mt-1">No outstanding balance.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-lg">
      <h1 className="text-lg font-semibold text-gray-900 mb-6">Subscription</h1>

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        {/* Header */}
        <div className="px-6 py-5 border-b border-gray-100 bg-gray-50/60">
          <p className="text-xs text-gray-400 uppercase tracking-widest mb-0.5">Payment Due</p>
          <p className="text-2xl font-bold text-gray-900">
            KES {pending.amountKes.toLocaleString('en-KE', { minimumFractionDigits: 0 })}
          </p>
          {pending.packageName && (
            <p className="text-sm text-gray-500 mt-0.5">
              Subscription — {pending.packageName}
              {pending.billingPeriod ? ` · ${pending.billingPeriod}` : ''}
            </p>
          )}
        </div>

        {/* Body */}
        <div className="px-6 py-6 space-y-5">
          <div>
            <p className="text-xs text-gray-400 mb-0.5">Due date</p>
            <p className="text-sm font-medium text-gray-900">{pending.dueDate}</p>
          </div>

          <p className="text-sm text-gray-500 leading-relaxed">
            Please settle your subscription payment as early as possible to avoid any service interruptions.
          </p>

          <a
            href={pending.paymentLink}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-full text-center bg-green-600 hover:bg-green-700 text-white font-semibold py-3 text-sm transition-colors"
          >
            Pay Now
          </a>
        </div>
      </div>
    </div>
  )
}
