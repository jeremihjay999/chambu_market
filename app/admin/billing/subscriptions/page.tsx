'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'
import {
  AdminButton,
  Badge,
  Card,
  EmptyState,
  FilterPills,
  LoadingRows,
  PageHeader,
} from '@/components/admin/ui'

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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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

  if (loading) return <LoadingRows rows={5} />

  return (
    <div>
      <PageHeader
        title="Subscriptions"
        description="Manage customer subscriptions and payment links."
      >
        {!showForm && (
          <AdminButton variant="blue" onClick={() => setShowForm(true)}>
            <Plus size={16} />
            New Subscription
          </AdminButton>
        )}
      </PageHeader>

      {/* Create form */}
      {showForm && (
        <Card className="mb-6 p-4 sm:p-6">
          <h2 className="text-sm font-semibold text-gray-800 mb-4">New Subscription</h2>
          <CreateForm onSave={() => { setShowForm(false); load() }} onCancel={() => setShowForm(false)} />
        </Card>
      )}

      {/* Generated link banner */}
      {linkResult && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-blue-800 mb-1">Payment link</p>
            <input
              readOnly value={linkResult.link}
              className="w-full font-mono text-xs bg-white border border-blue-200 rounded px-3 py-1.5"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => navigator.clipboard.writeText(linkResult.link)}
              className="text-xs bg-blue-600 text-white px-3 py-2 rounded hover:bg-blue-700 shrink-0"
            >
              Copy
            </button>
            <button onClick={() => setLinkResult(null)} className="text-gray-400 hover:text-gray-600 text-lg leading-none px-1">×</button>
          </div>
        </div>
      )}

      {/* Filter */}
      <FilterPills
        value={filterStatus}
        onChange={setFilterStatus}
        options={[
          { value: '', label: 'All' },
          { value: 'active', label: 'Active' },
          { value: 'pending', label: 'Pending' },
          { value: 'overdue', label: 'Overdue' },
          { value: 'completed', label: 'Completed' },
          { value: 'cancelled', label: 'Cancelled' },
        ]}
      />

      {subs.length === 0 ? (
        <EmptyState
          title={`No subscriptions${filterStatus ? ` with status "${filterStatus}"` : ''} found`}
        />
      ) : (
        <>
          {/* Mobile: card list */}
          <div className="space-y-3 md:hidden">
            {subs.map(s => (
              <Card key={s._id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-gray-900">{s.tenant?.shopName || '—'}</p>
                    <p className="truncate font-mono text-xs text-gray-400">{s.tenant?.subdomain}</p>
                  </div>
                  <Badge tone={s.status === 'active' ? 'green' : s.status === 'overdue' ? 'red' : s.status === 'completed' ? 'blue' : s.status === 'pending' ? 'amber' : 'gray'}>
                    {s.status.charAt(0).toUpperCase() + s.status.slice(1)}
                  </Badge>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <div>
                    <p className="text-[11px] text-gray-400">Package</p>
                    <p className="text-gray-700">{s.package?.name || '—'}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-gray-400">Amount</p>
                    <p className="font-medium text-gray-800">KES {s.amountKes.toLocaleString()}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-gray-400">Next due</p>
                    <p className="text-gray-600">{fmt(s.nextPaymentDate)}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-gray-400">Last paid</p>
                    <p className="text-gray-600">{fmt(s.lastPaidDate)}</p>
                  </div>
                </div>
                <button
                  onClick={() => generateLink(s._id)}
                  disabled={generating === s._id}
                  className="mt-3 w-full rounded-lg border border-blue-200 bg-blue-50 py-2 text-xs font-medium text-blue-700 disabled:opacity-50"
                >
                  {generating === s._id ? 'Generating…' : 'Get Payment Link'}
                </button>
              </Card>
            ))}
          </div>

          {/* Desktop: table */}
          <Card className="hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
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
                        <Badge
                          tone={s.billingType === 'monthly' ? 'purple' : 'orange'}
                          className="ml-1.5"
                        >
                          {s.billingType === 'monthly' ? 'Monthly' : 'One-time'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-800">
                        KES {s.amountKes.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-gray-600">{fmt(s.nextPaymentDate)}</td>
                      <td className="px-4 py-3 text-gray-600">{fmt(s.lastPaidDate)}</td>
                      <td className="px-4 py-3">
                        <Badge tone={s.status === 'active' ? 'green' : s.status === 'overdue' ? 'red' : s.status === 'completed' ? 'blue' : s.status === 'pending' ? 'amber' : 'gray'}>
                          {s.status.charAt(0).toUpperCase() + s.status.slice(1)}
                        </Badge>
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
          </Card>
        </>
      )}
    </div>
  )
}
