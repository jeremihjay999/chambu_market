'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'

interface Tenant   { _id: string; shopName: string; subdomain: string }
interface Package  { _id: string; name: string; billingType: 'one_time' | 'monthly'; amountKes: number }
interface Subscription {
  _id: string
  tenantId: string
  amountKes: number
  billingType: 'one_time' | 'monthly'
  firstPaymentDate: string
  nextPaymentDate: string | null
  lastPaidDate: string | null
  status: 'active' | 'pending' | 'overdue' | 'cancelled' | 'completed'
  notes: string
  createdAt: string
  tenant: Tenant | null
  package: Package | null
}

const STATUS_STYLES: Record<string, string> = {
  active:    'bg-green-100 text-green-700',
  pending:   'bg-amber-100 text-amber-700',
  overdue:   'bg-red-100 text-red-700',
  cancelled: 'bg-gray-100 text-gray-500',
  completed: 'bg-blue-100 text-blue-700',
}

function fmt(d: string | null) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
}

function CreateForm({ onSave, onCancel }: { onSave: () => void; onCancel: () => void }) {
  const [tenants,    setTenants]    = useState<Tenant[]>([])
  const [packages,   setPackages]   = useState<Package[]>([])
  const [tenantId,   setTenantId]   = useState('')
  const [packageId,  setPackageId]  = useState('')
  const [firstDate,  setFirstDate]  = useState('')
  const [notes,      setNotes]      = useState('')
  const [sendEmail,  setSendEmail]  = useState(true)
  const [saving,     setSaving]     = useState(false)
  const [error,      setError]      = useState('')
  const [result,     setResult]     = useState<{ paymentLink: string } | null>(null)

  useEffect(() => {
    Promise.all([
      fetch('/api/admin/tenants').then(r => r.json()),
      fetch('/api/admin/billing/packages').then(r => r.json()),
    ]).then(([td, pd]) => {
      setTenants(td.tenants || [])
      setPackages((pd.packages || []).filter((p: Package) => p.isActive !== false))
    })
  }, [])

  const selectedPkg = packages.find(p => p._id === packageId)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!tenantId || !packageId || !firstDate) { setError('All fields are required'); return }
    setSaving(true); setError('')
    const res = await fetch('/api/admin/billing/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, packageId, firstPaymentDate: firstDate, notes, sendEmail }),
    })
    const d = await res.json()
    if (!res.ok) { setError(d.error || 'Failed to create'); setSaving(false); return }
    setResult({ paymentLink: d.paymentLink })
  }

  if (result) {
    return (
      <div className="space-y-4">
        <div className="bg-green-50 border border-green-200 rounded-xl p-4">
          <p className="text-sm font-semibold text-green-800 mb-1">✓ Subscription created</p>
          <p className="text-xs text-green-700 mb-3">Payment request generated. Share this link with the customer:</p>
          <div className="flex items-center gap-2">
            <input
              readOnly value={result.paymentLink}
              className="flex-1 font-mono text-xs bg-white border border-green-300 rounded px-3 py-2 text-gray-700"
            />
            <button
              onClick={() => navigator.clipboard.writeText(result.paymentLink)}
              className="text-xs bg-green-600 text-white px-3 py-2 rounded hover:bg-green-700"
            >
              Copy
            </button>
          </div>
        </div>
        <button onClick={onSave} className="text-sm text-blue-600 hover:underline">
          Done — view subscriptions
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Tenant *</label>
          <select
            value={tenantId} onChange={e => setTenantId(e.target.value)} required
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">Select tenant…</option>
            {tenants.map(t => (
              <option key={t._id} value={t._id}>{t.shopName || t.subdomain}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Package *</label>
          <select
            value={packageId} onChange={e => setPackageId(e.target.value)} required
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">Select package…</option>
            {packages.map(p => (
              <option key={p._id} value={p._id}>
                {p.name} — KES {p.amountKes.toLocaleString()} ({p.billingType === 'monthly' ? 'Monthly' : 'One-time'})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">First Payment Due *</label>
          <input
            type="date" value={firstDate} onChange={e => setFirstDate(e.target.value)} required
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {selectedPkg?.billingType === 'monthly' && firstDate && (
            <p className="text-xs text-gray-400 mt-1">
              Monthly billing on day {new Date(firstDate).getUTCDate()} of each month.
            </p>
          )}
        </div>
        {selectedPkg && (
          <div className="bg-blue-50 border border-blue-100 rounded-lg px-3 py-2 flex flex-col justify-center">
            <p className="text-xs text-blue-500 mb-0.5">Amount</p>
            <p className="text-lg font-bold text-blue-800">KES {selectedPkg.amountKes.toLocaleString()}</p>
            <p className="text-xs text-blue-500">{selectedPkg.billingType === 'monthly' ? 'per month' : 'one-time'}</p>
          </div>
        )}
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Notes (optional)</label>
        <input
          value={notes} onChange={e => setNotes(e.target.value)}
          placeholder="Internal notes"
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={sendEmail} onChange={e => setSendEmail(e.target.checked)} className="rounded" />
        <span className="text-sm text-gray-700">Send payment request email to tenant owner</span>
      </label>

      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className="flex gap-3">
        <button
          type="submit" disabled={saving}
          className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-5 py-2 rounded-lg disabled:opacity-50"
        >
          {saving ? 'Creating…' : 'Create Subscription'}
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
      </div>
    </form>
  )
}

export default function SubscriptionsPage() {
  const router = useRouter()
  const [subs,      setSubs]      = useState<Subscription[]>([])
  const [loading,   setLoading]   = useState(true)
  const [showForm,  setShowForm]  = useState(false)
  const [filterStatus, setFilterStatus] = useState('')
  const [linkResult,   setLinkResult]   = useState<{ id: string; link: string } | null>(null)
  const [generating,   setGenerating]   = useState<string | null>(null)

  const load = useCallback(async () => {
    const url = `/api/admin/billing/subscriptions${filterStatus ? `?status=${filterStatus}` : ''}`
    const res = await fetch(url)
    if (res.status === 401) { router.push('/admin/login'); return }
    const d = await res.json()
    setSubs(d.subscriptions || [])
    setLoading(false)
  }, [filterStatus, router])

  useEffect(() => { load() }, [load])

  async function generateLink(subId: string) {
    setGenerating(subId)
    setLinkResult(null)
    const res = await fetch(`/api/admin/billing/subscriptions/${subId}/generate-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sendEmail: false }),
    })
    const d = await res.json()
    setGenerating(null)
    if (res.ok) setLinkResult({ id: subId, link: d.paymentLink })
    else alert(d.error || 'Failed to generate link')
  }

  if (loading) return <p className="text-sm text-gray-500">Loading…</p>

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Subscriptions</h1>
          <p className="text-sm text-gray-500 mt-0.5">Manage customer subscriptions and payment links.</p>
        </div>
        {!showForm && (
          <button onClick={() => setShowForm(true)} className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-4 py-2 rounded-lg">
            + New Subscription
          </button>
        )}
      </div>

      {/* Create form */}
      {showForm && (
        <div className="bg-white border border-gray-200 rounded-xl p-6 mb-6">
          <h2 className="text-sm font-semibold text-gray-800 mb-4">New Subscription</h2>
          <CreateForm onSave={() => { setShowForm(false); load() }} onCancel={() => setShowForm(false)} />
        </div>
      )}

      {/* Generated link banner */}
      {linkResult && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-4 flex items-center gap-3">
          <div className="flex-1">
            <p className="text-xs font-semibold text-blue-800 mb-1">Payment link</p>
            <input
              readOnly value={linkResult.link}
              className="w-full font-mono text-xs bg-white border border-blue-200 rounded px-3 py-1.5"
            />
          </div>
          <button
            onClick={() => navigator.clipboard.writeText(linkResult.link)}
            className="text-xs bg-blue-600 text-white px-3 py-2 rounded hover:bg-blue-700 shrink-0"
          >
            Copy
          </button>
          <button onClick={() => setLinkResult(null)} className="text-gray-400 hover:text-gray-600 text-lg leading-none">×</button>
        </div>
      )}

      {/* Filter */}
      <div className="flex items-center gap-2 mb-4">
        <span className="text-xs text-gray-500 font-medium">Filter:</span>
        {(['', 'active', 'pending', 'overdue', 'completed', 'cancelled'] as const).map(s => (
          <button
            key={s}
            onClick={() => setFilterStatus(s)}
            className={`text-xs px-3 py-1 rounded-full border transition-colors ${
              filterStatus === s
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
            }`}
          >
            {s === '' ? 'All' : s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      {subs.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-gray-500 mb-3">No subscriptions{filterStatus ? ` with status "${filterStatus}"` : ''} found.</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Customer</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Package</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Amount</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Next Due</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Last Paid</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {subs.map(s => (
                <tr key={s._id} className="hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <p className="font-medium text-gray-900">{s.tenant?.shopName || '—'}</p>
                    <p className="text-xs text-gray-400 font-mono">{s.tenant?.subdomain}</p>
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    {s.package?.name || '—'}
                    <span className={`ml-1.5 text-[10px] px-1.5 py-0.5 rounded-full ${
                      s.billingType === 'monthly' ? 'bg-purple-100 text-purple-600' : 'bg-orange-100 text-orange-600'
                    }`}>
                      {s.billingType === 'monthly' ? 'Monthly' : 'One-time'}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-medium text-gray-800">
                    KES {s.amountKes.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-gray-600">{fmt(s.nextPaymentDate)}</td>
                  <td className="px-4 py-3 text-gray-600">{fmt(s.lastPaidDate)}</td>
                  <td className="px-4 py-3">
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_STYLES[s.status] || STATUS_STYLES.pending}`}>
                      {s.status.charAt(0).toUpperCase() + s.status.slice(1)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      onClick={() => generateLink(s._id)}
                      disabled={generating === s._id}
                      className="text-xs text-blue-600 hover:underline disabled:opacity-50"
                    >
                      {generating === s._id ? 'Generating…' : 'Get Link'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
