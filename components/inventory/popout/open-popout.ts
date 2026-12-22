'use client'

//
// Shared "detach this panel" helper for the inventory module.
//
// One affordance per panel: a small ExternalLink icon in the panel's header
// (dialogs render it next to the title; the pop-out window itself does not).
// Reuses a named window per panel/product so re-clicking focuses the existing
// detached window instead of stacking duplicates. Must be invoked from a click
// handler so popup blockers allow it.
//

import { toast } from 'sonner'

export function openInventoryPopout(panel: string, productId?: string) {
  const url =
    `/dashboard/retail/inventory/popout?panel=${panel}` +
    (productId ? `&productId=${encodeURIComponent(productId)}` : '')
  const target = `chambu-inv-${panel}${productId ? `-${productId}` : ''}`
  try {
    const win = window.open(url, target, 'noopener')
    if (!win) {
      toast.error('Pop-up blocked — allow pop-ups for this site to detach panels.')
      return
    }
  } catch {
    toast.error('Could not open the detached window.')
  }
}
