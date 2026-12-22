'use client'

//
// ── PopoutShell ─────────────────────────────────────────────────────────────
// Renders one detached inventory panel inside the pop-out route.
// (/dashboard/retail/inventory/popout?panel=…&productId=…)
//

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertCircle, Loader2, PackageCheck } from 'lucide-react'
import { useAuth } from '@/hooks/use-auth'
import { ProductForm } from '@/components/inventory/product-form'
import { BatchProductForm, type BatchProductFormHandle } from '@/components/inventory/batch-product-form'
import { StockInModal } from '@/components/inventory/stock-in-modal'
import { StockCountModal } from '@/components/inventory/stock-count-modal'
import { InlinePanel } from '@/components/inventory/popout/inline-panel'
import { subscribeInventoryEvents, emitInventoryEvent } from '@/lib/inventory-events'
import { useBranchStore } from '@/lib/branch-store'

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

function panelTitle(panel: string): string {
  switch (panel) {
    case 'create':      return 'Create Products'
    case 'edit':        return 'Edit Product'
    case 'stock-in':    return 'Stock In'
    case 'stock-count': return 'Stock Count'
    default:            return 'Inventory'
  }
}

// ── CreatePanel ───────────────────────────────────────────────────────────────
// Owns branch state + renders InlinePanel with sticky header / footer.
// Drives BatchProductForm via an imperative ref — no setState crossing
// the parent/child boundary on every render.

function CreatePanel({ onSuccess }: { onSuccess: () => void }) {
  const formRef = useRef<BatchProductFormHandle>(null)

  const [branches,         setBranches]         = useState<{ _id: string; name: string; code: string }[]>([])
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [loading,          setLoading]          = useState(false)
  // Summary displayed in footer — updated at submit time and on branch change
  // We read it lazily from the ref to avoid re-rendering on every keystroke.
  const [summary, setSummary] = useState({ items: 1, variants: 1, stock: 0 })

  useEffect(() => {
    fetch('/api/branches?status=active')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        const active = data.branches || []
        setBranches(active)
        const stored = useBranchStore.getState().currentBranchId
        const matched = stored && active.find((b: any) => b._id === stored)
        setSelectedBranchId(matched ? stored : active[0]?._id || '')
      })
      .catch(() => {})
  }, [])

  // Refresh footer summary on a short interval while the panel is open.
  // This is cheap (just reads a ref) and avoids wiring up callbacks that
  // would cause the form to setState-into-parent on every keystroke.
  useEffect(() => {
    const id = setInterval(() => {
      const s = formRef.current?.getSummary()
      if (s) {
        setSummary({ items: s.items, variants: s.variants, stock: s.stock })
        setLoading(s.loading)
      }
    }, 300)
    return () => clearInterval(id)
  }, [])

  const headerExtra = (
    <div>
      <label className="text-xs font-medium text-muted-foreground">Create items in branch</label>
      {branches.length <= 1 ? (
        <div className="mt-1 flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-medium text-muted-foreground">
          {branches[0]?.name || 'No branch available'}
        </div>
      ) : (
        <select
          value={selectedBranchId}
          onChange={e => setSelectedBranchId(e.target.value)}
          className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
          disabled={loading}
        >
          <option value="">Select branch…</option>
          {branches.map(b => (
            <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
          ))}
        </select>
      )}
    </div>
  )

  const footer = (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <PackageCheck size={15} className="shrink-0 text-emerald-600" />
        <span className="font-medium text-foreground">{summary.items} item{summary.items !== 1 ? 's' : ''}</span>
        <span className="text-muted-foreground/50">·</span>
        <span>{summary.variants} variant{summary.variants !== 1 ? 's' : ''}</span>
        <span className="text-muted-foreground/50">·</span>
        <span>{summary.stock} total stock</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button" variant="ghost" size="sm" disabled={loading}
          onClick={() => formRef.current?.clearAll()}
          className="h-8 text-sm text-rose-600 hover:bg-rose-50 hover:text-rose-700"
        >
          Clear All
        </Button>
        <Button
          type="button" size="sm" disabled={loading || !selectedBranchId}
          onClick={() => formRef.current?.submitBatch()}
          className="h-8 flex-1 sm:flex-none sm:min-w-[160px] bg-emerald-600 text-white hover:bg-emerald-700"
        >
          {loading
            ? <><Loader2 size={14} className="mr-1.5 animate-spin" />Saving…</>
            : <>Save All Items ({summary.items})</>
          }
        </Button>
      </div>
    </div>
  )

  return (
    <InlinePanel
      title="Create Products"
      description="Add one or multiple products to your inventory"
      onClose={closeWindow}
      headerExtra={headerExtra}
      footer={footer}
    >
      <BatchProductForm
        ref={formRef}
        branchId={selectedBranchId}
        onSuccess={onSuccess}
        draftScope="batch-create"
      />
    </InlinePanel>
  )
}

// ── PopoutShell ───────────────────────────────────────────────────────────────

export function PopoutShell({ panel, productId }: PopoutShellProps) {
  const { user, permissions } = useAuth()
  const canSeeCost = user?.type === 'user' || permissions?.['pos.buying-price'] === true

  const [products,  setProducts]  = useState<PopoutProduct[] | null>(null)
  const [loadError, setLoadError] = useState(false)

  const needsCatalog = panel === 'edit' || panel === 'stock-in' || panel === 'stock-count'
  const fetchRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!needsCatalog) return
    let cancelled = false
    const doFetch = () => {
      fetch('/api/products', { cache: 'no-store' })
        .then(r => r.ok ? r.json() : Promise.reject(new Error('failed')))
        .then(d => { if (!cancelled) setProducts(d.products || []) })
        .catch(() => { if (!cancelled) setLoadError(true) })
    }
    fetchRef.current = doFetch
    doFetch()
    return () => { cancelled = true }
  }, [needsCatalog])

  useEffect(() => {
    let debounce: ReturnType<typeof setTimeout> | null = null
    const unsub = subscribeInventoryEvents(ev => {
      if (ev.type === 'products-changed' && ev.source !== 'popout') {
        if (debounce) clearTimeout(debounce)
        debounce = setTimeout(() => { debounce = null; fetchRef.current?.() }, 400)
      }
    })
    function handleStorage(e: StorageEvent) {
      if (e.key === 'branch-store') { setProducts(null); setLoadError(false); fetchRef.current?.() }
    }
    window.addEventListener('storage', handleStorage)
    return () => { if (debounce) clearTimeout(debounce); unsub(); window.removeEventListener('storage', handleStorage) }
  }, [])

  if (!['create', 'edit', 'stock-in', 'stock-count'].includes(panel)) {
    return (
      <InlinePanel title={panelTitle(panel)} description="This panel cannot be detached yet.">
        <Alert><AlertCircle className="h-4 w-4" /><AlertDescription>Unknown panel: <strong>{panel}</strong>.</AlertDescription></Alert>
        <div className="mt-4"><Button variant="outline" onClick={closeWindow}>Close window</Button></div>
      </InlinePanel>
    )
  }

  if ((panel === 'create' || panel === 'edit') && user && !canSeeCost) {
    return (
      <InlinePanel title={panelTitle(panel)} description="Permission required">
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>You don&apos;t have permission to create or edit products. Please contact your manager.</AlertDescription>
        </Alert>
      </InlinePanel>
    )
  }

  if (panel === 'create') {
    return (
      <CreatePanel onSuccess={() => {
        emitInventoryEvent({ type: 'products-changed', hint: 'created', source: 'popout' })
        closeWindow()
      }} />
    )
  }

  if (needsCatalog && products === null && !loadError) {
    return <InlinePanel title={panelTitle(panel)}><div className="py-16 text-center text-muted-foreground">Loading products…</div></InlinePanel>
  }

  if (loadError) {
    return (
      <InlinePanel title={panelTitle(panel)}>
        <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertDescription>Failed to load products. Close this window and try again.</AlertDescription></Alert>
        <div className="mt-4"><Button variant="outline" onClick={closeWindow}>Close window</Button></div>
      </InlinePanel>
    )
  }

  if (panel === 'edit') {
    const target = (products || []).find(p => p._id === productId)
    if (!target) {
      return (
        <InlinePanel title="Edit Product" description="Product not found">
          <Alert><AlertCircle className="h-4 w-4" /><AlertDescription>
            {productId ? 'This product could not be found in the current branch catalog.' : 'No product id was supplied.'}
          </AlertDescription></Alert>
          <div className="mt-4"><Button variant="outline" onClick={closeWindow}>Close window</Button></div>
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
        <StockInModal inline open initialProducts={products || []}
          onOpenChange={o => { if (!o) closeWindow() }}
          onSuccess={() => { emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'popout' }); closeWindow() }}
        />
      </InlinePanel>
    )
  }

  return (
    <InlinePanel title="Stock Count" description="Count physical stock and reconcile differences" onClose={closeWindow}>
      <StockCountModal inline open initialProducts={products || []}
        onOpenChange={o => { if (!o) closeWindow() }}
        onSuccess={() => { emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'popout' }); closeWindow() }}
      />
    </InlinePanel>
  )
}
