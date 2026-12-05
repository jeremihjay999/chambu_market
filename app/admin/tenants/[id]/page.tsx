'use client'

import { useEffect, useState } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import TenantForm from '../_form'
import { LoadingRows } from '@/components/admin/ui'

export default function EditTenantPage() {
  const router = useRouter()
  const { id } = useParams<{ id: string }>()
  const [tenant, setTenant] = useState<any>(null)
  const [ownerEmail, setOwnerEmail] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function load() {
      const tenantRes = await fetch(`/api/admin/tenants/${id}`)
      if (tenantRes.status === 401) { router.push('/admin/login'); return }
      const tenantData = await tenantRes.json()
      setTenant(tenantData.tenant)

      const ownerRes = await fetch(`/api/admin/tenants/${id}/owner`)
      if (ownerRes.ok) {
        const ownerData = await ownerRes.json()
        setOwnerEmail(ownerData.email || '')
      }

      setLoading(false)
    }
    load()
  }, [id, router])

  return (
    <div>
      <Link
        href="/admin/tenants"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-gray-500 transition-colors hover:text-gray-800"
      >
        <ChevronLeft size={16} />
        Back to tenants
      </Link>
      <div className="mb-6 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-xl font-bold text-gray-900">Edit Tenant</h2>
        {tenant?.subdomain && (
          <span className="font-mono text-sm text-emerald-700">{tenant.subdomain}</span>
        )}
      </div>
      {loading ? <LoadingRows rows={4} /> : <TenantForm initial={tenant} ownerEmail={ownerEmail} />}
    </div>
  )
}
