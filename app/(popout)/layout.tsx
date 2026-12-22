//
// Bare layout for the (popout) route group.
//
// Pages under app/(popout)/dashboard/... resolve to the same /dashboard/...
// URLs but WITHOUT the dashboard layout chrome (sidebar, top nav, PWA
// overlays, auto-sync) — exactly what the inventory pop-out windows need.
// The root layout still applies, so React Query, the Toaster, fonts and the
// service-worker registration remain available; this group adds no second
// Toaster to avoid duplicated toasts.
//

import type { ReactNode } from 'react'

export const metadata = {
  title: 'Inventory — Pop-out',
}

export default function PopoutLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-background">{children}</div>
}
