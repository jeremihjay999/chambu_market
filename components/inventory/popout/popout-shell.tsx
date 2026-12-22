'use client'

//
// ── PopoutShell ─────────────────────────────────────────────────────────────
// Renders one detached inventory panel inside the pop-out route
// (/dashboard/retail/inventory/popout?panel=…&productId=…).
//
// The shell fetches the branch-scoped product catalog ONCE and reuses it as
// `initialProducts` for the Stock In / Stock Count panels (they already skip
// their own catalog fetch when handed the list) and to resolve the Edit target.
// That keeps the extra window's Fluid-compute footprint to one page render,
// one catalog GET, and the panel's own reference fetches.
//
// Phase 3a panels: create | edit | stock-in | stock-count.
// Phase 4: BroadcastChannel sync — mutations performed here broadcast
// products-changed to the main window, and products-changed from the main
// window triggers a catalog re-fetch here so initialProducts stays current.
//

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertCircle } from 'lucide-react'
import { useAuth } from '@/hooks/use-auth'
import { ProductForm } from '@/components/inventory/product-form'
import { BatchProductForm } from '@/components/inventory/batch-product-form'
import { StockInModal } from '@/components/inventory/stock-in-modal'
import { StockCountModal } from '@/components/inventory/stock-count-modal'
import { InlinePanel } from '@/components/inventory/popout/inline-panel'
import { subscribeInventoryEvents, emitInventoryEvent } from '@/lib/inventory-events'

export interface PopoutProduct {
  _id: string
  productName: string
  category: string
  stock: number
  buyingPrice: number
  sellingPrice: number
  wholeSale?: number
  description?: string
  images?: string[]
  trackLots?: boolean
  lotUnit?: string
  lotContainerName?: string
  lotSize?: number
  lotPrice?: number
  brand?: string
  model?: string
  variant?: string
  barcode?: string
  unit?: string
}

export type PopoutPanelId = 'create' | 'edit' | 'stock-in' | 'stock-count'

interface PopoutShellProps {
  panel: string
  productId?: string
}

function closeWindow() {
  try { window.close() } catch {}
}

/** Opens nothing here — helper kept for symmetry with Phase 4 broadcasts. */
function panelTitle(panel: string): string {
  switch (panel) {
    case 'create':     return 'Create Products'
    case 'edit':       return 'Edit Product'
    case 'stock-in':   return 'Stock In'
    case 'stock-count': return 'Stock Count'
    default:           return 'Inventory'
  }
}

export function PopoutShell({ panel, productId }: PopoutShellProps) {
  const { user, permissions } = useAuth()
  const canSeeCost = user?.type === 'user' || permissions?.['pos.buying-price'] === true

  const [products, setProducts] = useState<PopoutProduct[] | null>(null)
  const [loadError, setLoadError] = useState(false)

  const needsCatalog = panel === 'edit' || panel === 'stock-in' || panel === 'stock-count'

  // ── Catalog fetch ─────────────────────────────────────────────────────────
  // Extracted into a ref-stable callback so the subscription cleanup and the
  // catalog-reload can share the same function without stale-closure issues.
  const fetchRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!needsCatalog) return
    let cancelled = false

    const doFetch = () => {
      fetch('/api/products', { cache: 'no-store' })
        .then(res => (res.ok ? res.json() : Promise.reject(new Error('failed'))))
        .then(data => { if (!cancelled) setProducts(data.products || []) })
        .catch(() => { if (!cancelled) setLoadError(true) })
    }

    fetchRef.current = doFetch
    doFetch()
    return () => { cancelled = true }
  }, [needsCatalog])

  // ── BroadcastChannel subscription ─────────────────────────────────────────
  // products-changed from the MAIN window triggers a catalog refresh here so
  // the pop-out's product lists (Edit target, Stock In, Stock Count) don't go
  // stale when stock or names were modified from the other window.
  // branch-changed is handled via the storage event (Zustand persist writes
  // localStorage, which fires a storage event in every other same-origin
  // window; a reload picks up the new branch cookie context automatically).
  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null

    const unsub = subscribeInventoryEvents((ev) => {
      if (ev.type === 'products-changed' && ev.source !== 'popout') {
        if (debounce) clearTimeout(debounce)
        debounce = setTimeout(() => {
          debounce = null
          fetchRef.current?.()
        }, 400)
      }
    })

    function handleStorage(e: StorageEvent) {
      if (e.key === 'branch-store') {
        setProducts(null)
        setLoadError(false)
        fetchRef.current?.()
      }
    }
    window.addEventListener('storage', handleStorage)

    return () => {
      if (debounce) clearTimeout(debounce)
      unsub()
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  // Unknown / not-yet-enabled panel
  if (!['create', 'edit', 'stock-in', 'stock-count'].includes(panel)) {
    return (
      <InlinePanel title={panelTitle(panel)} description="This panel cannot be detached yet.">
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            Unknown or unsupported panel: <strong>{panel}</strong>. Supported panels: create, edit,
            stock-in, stock-count.
          </AlertDescription>
        </Alert>
        <div className="mt-4">
          <Button variant="outline" onClick={closeWindow}>Close window</Button>
        </div>
      </InlinePanel>
    )
  }

  // Create/Edit mirror the main page's buying-price permission gate.
  if ((panel === 'create' || panel === 'edit') && user && !canSeeCost) {
    return (
      <InlinePanel title={panelTitle(panel)} description="Permission required">
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            You don&apos;t have permission to create or edit products. Please contact your manager.
          </AlertDescription>
        </Alert>
      </InlinePanel>
    )
  }

  // Create panel — the batch form renders directly; drafts use the same
  // `batch-create` scope as the main window dialog.
  if (panel === 'create') {
    return (
      <InlinePanel title="Create Products" description="Add one or multiple products to your inventory" onClose={closeWindow}>
        <BatchProductForm onSuccess={() => {
          emitInventoryEvent({ type: 'products-changed', hint: 'created', source: 'popout' })
          closeWindow()
        }} />
      </InlinePanel>
    )
  }

  // Catalog-dependent panels share one fetch (see component header).
  if (needsCatalog && products === null && !loadError) {
    return (
      <InlinePanel title={panelTitle(panel)}>
        <div className="py-16 text-center text-muted-foreground">Loading products…</div>
      </InlinePanel>
    )
  }

  if (loadError) {
    return (
      <InlinePanel title={panelTitle(panel)}>
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>Failed to load products. Close this window and try again.</AlertDescription>
        </Alert>
        <div className="mt-4">
          <Button variant="outline" onClick={closeWindow}>Close window</Button>
        </div>
      </InlinePanel>
    )
  }

  if (panel === 'edit') {
    const target = (products || []).find(p => p._id === productId)
    if (!target) {
      return (
        <InlinePanel title="Edit Product" description="Product not found">
          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>
              {productId
                ? 'This product could not be found in the current branch catalog. It may have been deleted, or belongs to another branch.'
                : 'No product id was supplied. Open the edit panel from the inventory page.'}
            </AlertDescription>
          </Alert>
          <div className="mt-4">
            <Button variant="outline" onClick={closeWindow}>Close window</Button>
          </div>
        </InlinePanel>
      )
    }
    return (
      <InlinePanel title="Edit Product" description="Update product information" onClose={closeWindow}>
        <ProductForm product={target} draftScope="product-edit" onSuccess={() => {
          emitInventoryEvent({ type: 'products-changed', hint: 'updated', source: 'popout' })
          closeWindow()
        }} />
      </InlinePanel>
    )
  }

  if (panel === 'stock-in') {
    return (
      <InlinePanel title="Stock In" description="Receive stock into a branch" onClose={closeWindow}>
        <StockInModal
          inline
          open
          initialProducts={products || []}
          onOpenChange={o => { if (!o) closeWindow() }}
          onSuccess={() => {
            emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'popout' })
            closeWindow()
          }}
        />
      </InlinePanel>
    )
  }

  // stock-count
  return (
    <InlinePanel title="Stock Count" description="Count physical stock and reconcile differences" onClose={closeWindow}>
      <StockCountModal
        inline
        open
        initialProducts={products || []}
        onOpenChange={o => { if (!o) closeWindow() }}
        onSuccess={() => {
          emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'popout' })
          closeWindow()
        }}
      />
    </InlinePanel>
  )
}
