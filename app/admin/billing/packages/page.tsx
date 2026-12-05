'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'
import {
  AdminButton,
  Badge,
  Card,
  EmptyState,
  LoadingRows,
  PageHeader,
  StatusPill,
} from '@/components/admin/ui'

interface BillingPackage {
  _id: string
  name: string
  description: string
  amountKes: number
  billingType: 'one_time' | 'monthly'
  isActive: boolean
  createdAt: string
}

function PackageForm({
  initial,
  onSave,
  onCancel,
}: {
  initial?: Partial<BillingPackage>
  onSave: () => void
  onCancel: () => void
}) {
  const [name,        setName]        = useState(initial?.name        || '')
  const [description, setDescription] = useState(initial?.description || '')
  const [amountKes,   setAmountKes]   = useState(String(initial?.amountKes || ''))
  const [billingType, setBillingType] = useState<'one_time' | 'monthly'>(initial?.billingType || 'monthly')
  const [saving,      setSaving]      = useState(false)
  const [error,       setError]       = useState('')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const amount = parseFloat(amountKes)
    if (isNaN(amount) || amount <= 0) { setError('Enter a valid amount'); return }
    setSaving(true); setError('')

    const url    = initial?._id ? `/api/admin/billing/packages/${initial._id}` : '/api/admin/billing/packages'
    const method = initial?._id ? 'PUT' : 'POST'

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description, amountKes: amount, billingType }),
    })
    if (!res.ok) {
      const d = await res.json()
      setError(d.error || 'Failed to save')
      setSaving(false)
      return
    }
    onSave()
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Package Name *</label>
        <input
          value={name} onChange={e => setName(e.target.value)} required
          placeholder="e.g. Starter, Standard, Pro"
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
        <input
          value={description} onChange={e => setDescription(e.target.value)}
          placeholder="Optional short description"
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Amount (KES) *</label>
          <input
            type="number" min="1" step="1" value={amountKes}
            onChange={e => setAmountKes(e.target.value)} required
            placeholder="1000"
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Billing Type *</label>
          <select
            value={billingType} onChange={e => setBillingType(e.target.value as any)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="monthly">Monthly</option>
            <option value="one_time">One-time</option>
          </select>
        </div>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className="flex gap-3">
        <button
          type="submit" disabled={saving}
          className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-5 py-2 rounded-lg disabled:opacity-50"
        >
          {saving ? 'Saving…' : initial?._id ? 'Save Changes' : 'Create Package'}
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">
          Cancel
        </button>
      </div>
    </form>
  )
}

export default function PackagesPage() {
  const router   = useRouter()
  const [packages, setPackages] = useState<BillingPackage[]>([])
  const [loading,  setLoading]  = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editing,  setEditing]  = useState<BillingPackage | null>(null)

  useEffect(() => { load() }, [])

  async function load() {
    const res = await fetch('/api/admin/billing/packages')
    if (res.status === 401) { router.push('/admin/login'); return }
    const d = await res.json()
    setPackages(d.packages || [])
    setLoading(false)
  }

  async function toggleActive(pkg: BillingPackage) {
    await fetch(`/api/admin/billing/packages/${pkg._id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !pkg.isActive }),
    })
    load()
  }

  async function deletePkg(pkg: BillingPackage) {
    if (!confirm(`Delete package "${pkg.name}"?`)) return
    const res = await fetch(`/api/admin/billing/packages/${pkg._id}`, { method: 'DELETE' })
    if (!res.ok) {
      const d = await res.json()
      alert(d.error || 'Failed to delete')
      return
    }
    load()
  }

  if (loading) return <LoadingRows rows={4} />

  return (
    <div>
      <PageHeader
        title="Packages"
        description="Define subscription packages and their pricing."
      >
        {!showForm && !editing && (
          <AdminButton variant="blue" onClick={() => setShowForm(true)}>
            <Plus size={16} />
            New Package
          </AdminButton>
        )}
      </PageHeader>

      {/* Create form */}
      {showForm && (
        <Card className="mb-6 p-4 sm:p-6">
          <h2 className="text-sm font-semibold text-gray-800 mb-4">New Package</h2>
          <PackageForm onSave={() => { setShowForm(false); load() }} onCancel={() => setShowForm(false)} />
        </Card>
      )}

      {/* Edit form */}
      {editing && (
        <Card className="mb-6 border-blue-200 p-4 sm:p-6">
          <h2 className="text-sm font-semibold text-gray-800 mb-4">Edit — {editing.name}</h2>
          <PackageForm
            initial={editing}
            onSave={() => { setEditing(null); load() }}
            onCancel={() => setEditing(null)}
          />
        </Card>
      )}

      {/* Table */}
      {packages.length === 0 && !showForm ? (
        <EmptyState
          title="No packages yet"
          action={
            <AdminButton variant="blue" onClick={() => setShowForm(true)}>
              Create your first package
            </AdminButton>
          }
        />
      ) : (
        <>
          {/* Mobile: card list */}
          <div className="space-y-3 md:hidden">
            {packages.map(pkg => (
              <Card key={pkg._id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-gray-900">{pkg.name}</p>
                    {pkg.description && (
                      <p className="truncate text-xs text-gray-400">{pkg.description}</p>
                    )}
                  </div>
                  <Badge tone={pkg.billingType === 'monthly' ? 'purple' : 'orange'}>
                    {pkg.billingType === 'monthly' ? 'Monthly' : 'One-time'}
                  </Badge>
                </div>
                <p className="mt-2 text-lg font-bold text-gray-800">
                  KES {pkg.amountKes.toLocaleString()}
                </p>
                <div className="mt-3 flex items-center justify-between border-t border-gray-100 pt-3">
                  <StatusPill active={pkg.isActive} onClick={() => toggleActive(pkg)} />
                  <div className="flex gap-1">
                    <button
                      onClick={() => { setEditing(pkg); setShowForm(false) }}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => deletePkg(pkg)}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </Card>
            ))}
          </div>

          {/* Desktop: table */}
          <Card className="hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Name</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Amount</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Billing</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Created</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {packages.map(pkg => (
                    <tr key={pkg._id} className="hover:bg-gray-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-gray-900">{pkg.name}</p>
                        {pkg.description && <p className="text-xs text-gray-400 mt-0.5">{pkg.description}</p>}
                      </td>
                      <td className="px-4 py-3 text-gray-800 font-medium">
                        KES {pkg.amountKes.toLocaleString()}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={pkg.billingType === 'monthly' ? 'purple' : 'orange'}>
                          {pkg.billingType === 'monthly' ? 'Monthly' : 'One-time'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill active={pkg.isActive} onClick={() => toggleActive(pkg)} />
                      </td>
                      <td className="px-4 py-3 text-gray-500">
                        {new Date(pkg.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex gap-1 justify-end">
                          <button onClick={() => { setEditing(pkg); setShowForm(false) }} className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50">
                            Edit
                          </button>
                          <button onClick={() => deletePkg(pkg)} className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-50">
                            Delete
                          </button>
                        </div>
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
