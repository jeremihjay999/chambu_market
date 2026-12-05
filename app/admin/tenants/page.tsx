'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Plus, Building2, Pencil, Trash2 } from 'lucide-react'
import { featuresToModuleKeys, MODULES } from '@/lib/modules'
import {
  AdminButton,
  Badge,
  Card,
  EmptyState,
  LoadingRows,
  PageHeader,
  StatusPill,
} from '@/components/admin/ui'

interface Tenant {
  _id: string
  subdomain: string
  shopName: string
  isActive: boolean
  features: Record<string, boolean>
  createdAt: string
}

export default function TenantsPage() {
  const router = useRouter()
  const [tenants, setTenants] = useState<Tenant[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => { load() }, [])

  async function load() {
    const res = await fetch('/api/admin/tenants')
    if (res.status === 401) { router.push('/admin/login'); return }
    if (!res.ok) { console.error('Failed to load tenants:', res.status); setLoading(false); return }
    const data = await res.json()
    setTenants(data.tenants || [])
    setLoading(false)
  }

  async function toggleActive(id: string, current: boolean) {
    await fetch(`/api/admin/tenants/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !current }),
    })
    load()
  }

  async function deleteTenant(id: string, subdomain: string) {
    if (!confirm(`Delete tenant "${subdomain}"? This cannot be undone.`)) return
    await fetch(`/api/admin/tenants/${id}`, { method: 'DELETE' })
    load()
  }

  function getEnabledModules(features: Record<string, boolean>) {
    const moduleKeys = featuresToModuleKeys(features)
    return moduleKeys.map(key => {
      const module = MODULES.find(m => m.key === key)
      return module ? module.label : key
    })
  }

  if (loading) return <LoadingRows rows={5} />

  return (
    <div>
      <PageHeader
        title="Tenants"
        description={`${tenants.length} tenant${tenants.length === 1 ? '' : 's'} on the platform`}
      >
        <Link href="/admin/tenants/new">
          <AdminButton>
            <Plus size={16} />
            New Tenant
          </AdminButton>
        </Link>
      </PageHeader>

      {tenants.length === 0 ? (
        <EmptyState
          title="No tenants yet"
          description="Create your first tenant to get a shop up and running."
          action={
            <Link href="/admin/tenants/new">
              <AdminButton>
                <Plus size={16} />
                Create your first tenant
              </AdminButton>
            </Link>
          }
        />
      ) : (
        <>
          {/* Mobile: card list */}
          <div className="space-y-3 md:hidden">
            {tenants.map(t => {
              const enabledModules = getEnabledModules(t.features || {})
              return (
                <Card key={t._id} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-gray-900">{t.shopName || '—'}</p>
                      <p className="mt-0.5 truncate font-mono text-xs text-emerald-700">{t.subdomain}</p>
                    </div>
                    <StatusPill
                      active={t.isActive}
                      onClick={() => toggleActive(t._id, t.isActive)}
                    />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {enabledModules.length > 0 ? (
                      enabledModules.slice(0, 4).map(m => (
                        <Badge key={m} tone="blue">{m}</Badge>
                      ))
                    ) : (
                      <span className="text-xs text-gray-400">No modules</span>
                    )}
                    {enabledModules.length > 4 && (
                      <Badge tone="gray">+{enabledModules.length - 4} more</Badge>
                    )}
                  </div>
                  <div className="mt-4 flex items-center justify-between border-t border-gray-100 pt-3">
                    <span className="text-xs text-gray-400">
                      {new Date(t.createdAt).toLocaleDateString()}
                    </span>
                    <div className="flex gap-1">
                      <Link
                        href={`/admin/tenants/${t._id}`}
                        className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
                      >
                        <Pencil size={13} /> Edit
                      </Link>
                      <button
                        onClick={() => deleteTenant(t._id, t.subdomain)}
                        className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-50"
                      >
                        <Trash2 size={13} /> Delete
                      </button>
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>

          {/* Desktop: table */}
          <Card className="hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-gray-200 bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left font-medium text-gray-600">Subdomain</th>
                    <th className="px-4 py-3 text-left font-medium text-gray-600">Shop Name</th>
                    <th className="px-4 py-3 text-left font-medium text-gray-600">Modules</th>
                    <th className="px-4 py-3 text-left font-medium text-gray-600">Status</th>
                    <th className="px-4 py-3 text-left font-medium text-gray-600">Created</th>
                    <th className="py-3 pr-4" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {tenants.map(t => {
                    const enabledModules = getEnabledModules(t.features || {})
                    return (
                      <tr key={t._id} className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                              <Building2 size={15} />
                            </span>
                            <span className="font-mono text-emerald-700">{t.subdomain}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-gray-800">{t.shopName || '—'}</td>
                        <td className="px-4 py-3">
                          <div className="flex max-w-xs flex-wrap gap-1">
                            {enabledModules.length > 0 ? (
                              enabledModules.map(moduleName => (
                                <Badge key={moduleName} tone="blue">{moduleName}</Badge>
                              ))
                            ) : (
                              <span className="text-xs text-gray-400">None</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusPill
                            active={t.isActive}
                            onClick={() => toggleActive(t._id, t.isActive)}
                          />
                        </td>
                        <td className="px-4 py-3 text-gray-500">
                          {new Date(t.createdAt).toLocaleDateString()}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex justify-end gap-1">
                            <Link
                              href={`/admin/tenants/${t._id}`}
                              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
                            >
                              Edit
                            </Link>
                            <button
                              onClick={() => deleteTenant(t._id, t.subdomain)}
                              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-50"
                            >
                              Delete
                            </button>
                          </div>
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
