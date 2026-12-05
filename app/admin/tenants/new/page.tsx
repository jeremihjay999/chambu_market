'use client'

import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import TenantForm from '../_form'

export default function NewTenantPage() {
  return (
    <div>
      <Link
        href="/admin/tenants"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-gray-500 transition-colors hover:text-gray-800"
      >
        <ChevronLeft size={16} />
        Back to tenants
      </Link>
      <h2 className="mb-6 text-xl font-bold text-gray-900">Create Tenant</h2>
      <TenantForm />
    </div>
  )
}
