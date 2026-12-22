'use client'

//
// Inventory pop-out entry route:
//   /dashboard/retail/inventory/popout?panel=<create|edit|stock-in|stock-count>&productId=<id>
//
// Rendered inside the bare (popout) route group (no dashboard sidebar/header),
// guarded by the same pos.inventory permission the main inventory page uses.
// useSearchParams is wrapped in Suspense so the route keeps a static shell.
//

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { PopoutShell } from '@/components/inventory/popout/popout-shell'

function PopoutRouteContent() {
  const params = useSearchParams()
  const panel = params.get('panel') || ''
  const productId = params.get('productId') || undefined

  return <PopoutShell panel={panel} productId={productId} />
}

export default function InventoryPopoutPage() {
  return (
    <PermissionGuard requiredPermission="pos.inventory">
      <Suspense fallback={<div className="p-8 text-muted-foreground">Loading panel…</div>}>
        <PopoutRouteContent />
      </Suspense>
    </PermissionGuard>
  )
}
