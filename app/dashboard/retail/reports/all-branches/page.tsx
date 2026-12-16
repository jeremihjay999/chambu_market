'use client'
// Redirect shim — the sidebar nav item points to /dashboard/retail/reports/all-branches
// (consistent with other retail/* nav hrefs), but the real page lives at
// /dashboard/reports/all-branches (shared with the reports index).
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

export default function AllBranchesRedirect() {
  const router = useRouter()
  useEffect(() => { router.replace('/dashboard/reports/all-branches') }, [])
  return null
}
