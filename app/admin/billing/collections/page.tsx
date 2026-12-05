'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { RefreshCw } from 'lucide-react'
import {
  Badge,
  Card,
  EmptyState,
  FilterPills,
  LoadingRows,
  PageHeader,
  StatCard,
} from '@/components/admin/ui'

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

  if (loading) return <LoadingRows rows={5} />

  return (
    <div>
      <PageHeader
        title="Collections"
        description="Track all payment requests and their status."
      />

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-3 mb-6 lg:grid-cols-4 sm:gap-4">
        <StatCard
          label="Collected"
          value={`KES ${summary.totalCollected.toLocaleString()}`}
          sub={`${summary.paid} payment${summary.paid !== 1 ? 's' : ''}`}
          tone="green"
        />
        <StatCard
          label="Outstanding"
          value={`KES ${summary.totalOutstanding.toLocaleString()}`}
          sub={`${summary.pending} pending`}
          tone="amber"
        />
        <StatCard
          label="Overdue"
          value={String(summary.overdue)}
          sub="past due date"
          tone="red"
        />
        <StatCard
          label="Total Requests"
          value={String(summary.total)}
          sub="all time"
        />
      </div>

      {/* Filter */}
      <div className="flex items-center gap-2">
        <FilterPills
          value={filterStatus}
          onChange={setFilterStatus}
          options={[
            { value: '', label: 'All' },
            { value: 'pending', label: 'Pending' },
            { value: 'paid', label: 'Paid' },
            { value: 'expired', label: 'Expired' },
            { value: 'cancelled', label: 'Cancelled' },
          ]}
        />
        <button
          onClick={load}
          className="ml-auto flex shrink-0 items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-500 hover:border-gray-300 hover:text-gray-700"
        >
          <RefreshCw size={12} />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>

      {/* Table */}
      {collections.length === 0 ? (
        <EmptyState title="No payment requests found" />
      ) : (
        <>
          {/* Mobile: card list */}
          <div className="space-y-3 lg:hidden">
            {collections.map(c => {
              const isOverdue = c.status === 'pending' && new Date(c.dueDate) < new Date()
              const statusStyle = STATUS_STYLES[c.status] || STATUS_STYLES.pending
              return (
                <Card key={c._id} className={`p-4 ${isOverdue ? 'border-red-200 bg-red-50/30' : ''}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-gray-900">{c.tenant?.shopName || '—'}</p>
                      <p className="truncate font-mono text-xs text-gray-400">{c.tenant?.subdomain}</p>
                    </div>
                    <Badge
                      tone={isOverdue ? 'red' : c.status === 'paid' ? 'green' : c.status === 'pending' ? 'amber' : 'gray'}
                    >
                      {isOverdue ? 'Overdue' : statusStyle.label}
                    </Badge>
                  </div>
                  <p className="mt-2 text-lg font-bold text-gray-900">KES {c.amountKes.toLocaleString()}</p>
                  <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                    <div>
                      <p className="text-[11px] text-gray-400">Due</p>
                      <p className={isOverdue ? 'text-red-600 font-medium' : 'text-gray-600'}>{fmt(c.dueDate)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-gray-400">Paid</p>
                      <p className="text-gray-600">{fmt(c.paidAt || c.latestTx?.paidAt || null)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-gray-400">Period</p>
                      <p className="text-gray-600">
                        {fmtPeriod(c.billingPeriod) || 'One-time'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-gray-400">Method</p>
                      <p className="text-gray-600">
                        {c.latestTx?.channel ? (CHANNEL_LABELS[c.latestTx.channel] || c.latestTx.channel) : '—'}
                      </p>
                    </div>
                  </div>
                  {c.status === 'pending' && (
                    <button
                      onClick={() => copyLink(c.paymentLink, c._id)}
                      className="mt-3 w-full rounded-lg border border-blue-200 bg-blue-50 py-2 text-xs font-medium text-blue-700"
                    >
                      {copied === c._id ? '✓ Copied' : 'Copy Payment Link'}
                    </button>
                  )}
                </Card>
              )
            })}
          </div>

          {/* Desktop: table */}
          <Card className="hidden overflow-hidden lg:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[900px]">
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
                          <Badge tone={isOverdue ? 'red' : c.status === 'paid' ? 'green' : c.status === 'pending' ? 'amber' : 'gray'}>
                            {isOverdue && c.status === 'pending' ? 'Overdue' : statusStyle.label}
                          </Badge>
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
          </Card>
        </>
      )}
    </div>
  )
}
