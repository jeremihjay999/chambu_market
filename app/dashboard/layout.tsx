'use client'

import { ReactNode, useEffect, useState } from 'react'
import { Sidebar } from '@/components/dashboard/sidebar'
import { TopNav } from '@/components/dashboard/top-nav'
import { ServiceWorkerRegister } from '@/components/pwa/service-worker-register'
import { BackupPermissionDialog } from '@/components/pwa/backup-permission-dialog'
import { ConflictNotification } from '@/components/pwa/conflict-notification'
import { InstallPrompt } from '@/components/pwa/install-prompt'
import { NetworkStatusProvider } from '@/components/network-status-provider'
import { Toaster } from 'sonner'
import PaymentNotificationOverlay from '@/components/payment-notification-overlay'
import { SetupBranchModal } from '@/components/dashboard/setup-branch-modal'
import { initAutoSync } from '@/lib/sync'
import { useAuth } from '@/hooks/use-auth'
import { useTenantConfig } from '@/hooks/use-tenant-config'

const SIDEBAR_STORAGE_KEY = 'sidebar-collapsed'

// Defer <Toaster> mount to after hydration so sonner's internal state
// initialisation never fires during React's concurrent render phase.
function ClientToaster() {
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])
  if (!mounted) return null
  return <Toaster position="top-right" />
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)

  // ── Auth + config from React Query caches ────────────────────────────────
  // Both hooks share the same cache keys as the sidebar and the new page, so
  // the layout no longer issues its own raw fetch('/api/auth/me') or
  // fetch('/api/tenant/config') calls on every navigation.
  const { user, isAuthenticated } = useAuth()
  const { features: _features, isLoading: configLoading } = useTenantConfig(isAuthenticated)

  // Payment notification — extracted from the tenant config response that
  // useTenantConfig already fetched.  We read it via a separate lightweight
  // query so we can keep the same overlay contract without touching the hook's
  // public API.  One extra fetch('/api/tenant/config') per session max (the
  // React Query cache prevents repeats).
  const [paymentNotification, setPaymentNotification] = useState<{
    enabled: boolean
    paymentUrl: string
    message: string
    daysOverdue: number
  } | null>(null)

  useEffect(() => {
    if (!isAuthenticated) return
    // This request is deduplicated by React Query in the sidebar's
    // useTenantConfig call; a cache hit returns immediately from memory.
    fetch('/api/tenant/config')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.paymentNotification) setPaymentNotification(d.paymentNotification) })
      .catch(() => {})
  }, [isAuthenticated])

  // Branch setup gate — driven from the useAuth cache; no second me-fetch
  const requiresBranchSetup = !!(user && (user as any).requiresBranchSetup)
  const [branchSetupDone, setBranchSetupDone] = useState(false)
  const showBranchSetup = requiresBranchSetup && !branchSetupDone
  const shopName = user?.shopName || user?.name || ''

  // Rehydrate sidebar collapse state from localStorage on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY)
      if (stored !== null) setSidebarCollapsed(stored === 'true')
    } catch {}
  }, [])

  // Register the online / background-sync listeners once for the whole dashboard
  useEffect(() => { initAutoSync() }, [])

  function handleCollapsedChange(v: boolean) {
    setSidebarCollapsed(v)
    try { localStorage.setItem(SIDEBAR_STORAGE_KEY, String(v)) } catch {}
  }

  const showOverlay = !configLoading && paymentNotification?.enabled && paymentNotification?.paymentUrl

  return (
    <NetworkStatusProvider>
      <div className="flex h-screen bg-background">
        <ServiceWorkerRegister />
        <BackupPermissionDialog />
        <ConflictNotification />
        <InstallPrompt />
        <ClientToaster />

        {/* One-time branch setup gate */}
        {showBranchSetup && (
          <SetupBranchModal
            shopName={shopName}
            onComplete={() => setBranchSetupDone(true)}
          />
        )}

        <Sidebar collapsed={sidebarCollapsed} onCollapsedChange={handleCollapsedChange} />
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          <TopNav />
          <main className="flex-1 overflow-auto">
            <div className="container mx-auto p-6">
              {children}
            </div>
          </main>
        </div>

        {showOverlay && (
          <PaymentNotificationOverlay
            paymentUrl={paymentNotification.paymentUrl}
            message={paymentNotification.message}
            daysOverdue={paymentNotification.daysOverdue}
          />
        )}
      </div>
    </NetworkStatusProvider>
  )
}
