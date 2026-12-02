'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'

interface LatestTx {
  paystackReference: string
  channel: string
  status: string
  paidAt: string | null
  phone: string
}

interface Collection {
  _id: string
  tenant: { shopName: string; subdomain: string } | null
  amountKes: number
  description: string
  billingPeriod: string | null
  dueDate: string
  status: 'pending' | 'paid' | 'expired' | 'cancelled'
  paidAt: string | null
  paymentLink: string
  payToken: string
  createdAt: string
  latestTx: LatestTx | null
}

const STATUS_STYLES: Record<string, { label: string; cls: string }> = {
  pending:   { label: 'Pending',   cls: 'bg-amber-100 text-amber-700' },
  paid:      { label: 'Paid',      cls: 'bg-green-100 text-green-700' },
  expired:   { label: 'Expired',   cls: 'bg-gray-100 text-gray-500'   },
  cancelled: { label: 'Cancelled', cls: 'bg-gray-100 text-gray-500'   },
}

const CHANNEL_LABELS: Record<string, string> = {
  mobile_money: 'M-PESA',
  mpesa:        'M-PESA',
  card:         'Card',
  pesalink:     'PesaLink',
}

function fmt(d: string | null) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
}

function fmtPeriod(p: string | null) {
  if (!p) return null
  const [y, m] = p.split('-')
  return new Date(parseInt(y), parseInt(m) - 1, 1).toLocaleDateString('en-KE', { month: 'short', year: 'numeric' })
}

export default function CollectionsPage() {
  const router = useRouter()
  const [collections, setCollections] = useState<Collection[]>([])
  const [loading,     setLoading]     = useState(true)
  const [filterStatus, setFilterStatus] = useState('')
  const [copied,      setCopied]      = useState<string | null>(null)

  // Summary counts derived from loaded data
  const summary = {
    total:   collections.length,
    paid:    collections.filter(c => c.status === 'paid').length,
    pending: collections.filter(c => c.status === 'pending').length,
    overdue: collections.filter(c => c.status === 'pending' && new Date(c.dueDate) < new Date()).length,
    totalCollected: collections.filter(c => c.status === 'paid').reduce((s, c) => s + c.amountKes, 0),
    totalOutstanding: collections.filter(c => c.status === 'pending').reduce((s, c) => s + c.amountKes, 0),
  }

  const load = useCallback(async () => {
    const url = `/api/admin/billing/collections${filterStatus ? `?status=${filterStatus}` : ''}`
    const res = await fetch(url)
    if (res.status === 401) { router.push('/admin/login'); return }
    const d = await res.json()
    setCollections(d.collections || [])
    setLoading(false)
  }, [filterStatus, router])

  useEffect(() => { load() }, [load])

  async function copyLink(link: string, id: string) {
    await navigator.clipboard.writeText(link)
    setCopied(id)
    setTimeout(() => setCopied(null), 2000)
  }

  if (loading) return <p className="text-sm text-gray-500">Loading…</p>

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-bold text-gray-900">Collections</h1>
        <p className="text-sm text-gray-500 mt-0.5">Track all payment requests and their status.</p>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-4">
          <p className="text-xs text-gray-500 mb-1">Collected</p>
          <p className="text-xl font-bold text-green-700">KES {summary.totalCollected.toLocaleString()}</p>
          <p className="text-xs text-gray-400 mt-0.5">{summary.paid} payment{summary.paid !== 1 ? 's' : ''}</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-4">
          <p className="text-xs text-gray-500 mb-1">Outstanding</p>
          <p className="text-xl font-bold text-amber-700">KES {summary.totalOutstanding.toLocaleString()}</p>
          <p className="text-xs text-gray-400 mt-0.5">{summary.pending} pending</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-4">
          <p className="text-xs text-gray-500 mb-1">Overdue</p>
          <p className="text-xl font-bold text-red-600">{summary.overdue}</p>
          <p className="text-xs text-gray-400 mt-0.5">past due date</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-4">
          <p className="text-xs text-gray-500 mb-1">Total Requests</p>
          <p className="text-xl font-bold text-gray-800">{summary.total}</p>
          <p className="text-xs text-gray-400 mt-0.5">all time</p>
        </div>
      </div>

      {/* Filter */}
      <div className="flex items-center gap-2 mb-4">
        <span className="text-xs text-gray-500 font-medium">Filter:</span>
        {(['', 'pending', 'paid', 'expired', 'cancelled'] as const).map(s => (
          <button
            key={s}
            onClick={() => setFilterStatus(s)}
            className={`text-xs px-3 py-1 rounded-full border transition-colors ${
              filterStatus === s
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
            }`}
          >
            {s === '' ? 'All' : STATUS_STYLES[s]?.label || s}
          </button>
        ))}
        <button
          onClick={load}
          className="ml-auto text-xs text-gray-500 hover:text-gray-700 border border-gray-200 px-3 py-1 rounded-full hover:border-gray-300"
        >
          Refresh
        </button>
      </div>

      {/* Table */}
      {collections.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-gray-500">No payment requests found.</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
          <table className="w-full text-sm min-w-[800px]">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Customer</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Amount</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Period</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Due</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Method</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Paid</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Reference</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {collections.map(c => {
                const isOverdue = c.status === 'pending' && new Date(c.dueDate) < new Date()
                const statusStyle = STATUS_STYLES[c.status] || STATUS_STYLES.pending
                return (
                  <tr key={c._id} className={`hover:bg-gray-50 ${isOverdue ? 'bg-red-50/40' : ''}`}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900">{c.tenant?.shopName || '—'}</p>
                      <p className="text-xs text-gray-400 font-mono">{c.tenant?.subdomain}</p>
                    </td>
                    <td className="px-4 py-3 font-semibold text-gray-900">
                      KES {c.amountKes.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-gray-600 text-xs">
                      {fmtPeriod(c.billingPeriod) || <span className="text-gray-400">One-time</span>}
                    </td>
                    <td className="px-4 py-3 text-gray-600">
                      <span className={isOverdue ? 'text-red-600 font-medium' : ''}>{fmt(c.dueDate)}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusStyle.cls}`}>
                        {isOverdue && c.status === 'pending' ? 'Overdue' : statusStyle.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-gray-600 text-xs">
                      {c.latestTx?.channel
                        ? (CHANNEL_LABELS[c.latestTx.channel] || c.latestTx.channel)
                        : '—'}
                    </td>
                    <td className="px-4 py-3 text-gray-600 text-xs">
                      {fmt(c.paidAt || c.latestTx?.paidAt || null)}
                    </td>
                    <td className="px-4 py-3">
                      {c.latestTx?.paystackReference ? (
                        <span className="font-mono text-xs text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">
                          {c.latestTx.paystackReference.slice(-10)}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      {c.status === 'pending' && (
                        <button
                          onClick={() => copyLink(c.paymentLink, c._id)}
                          className="text-xs text-blue-600 hover:underline whitespace-nowrap"
                        >
                          {copied === c._id ? '✓ Copied' : 'Copy Link'}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
