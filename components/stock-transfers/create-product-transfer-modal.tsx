'use client'

import { useState, useEffect, useRef } from 'react'
import { useBranchStore } from '@/lib/branch-store'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Plus, Trash2, Package, Layers, ChevronDown, ChevronUp, AlertCircle,
  ArrowRightLeft, ArrowRight, ArrowDown, Repeat, Loader2, StickyNote, Minus,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard'
import { emitInventoryEvent } from '@/lib/inventory-events'

interface Branch {
  _id: string
  name: string
  code: string
}

interface Product {
  _id: string
  productName: string
  category: string
  brand?: string
  variant?: string
  model?: string
  sku: string
  sellingPrice: number
  buyingPrice?: number
  stock: number
  trackLots?: boolean
  lotUnit?: string
  lotContainerName?: string
}

interface BatchRow {
  batchId: string
  lotLabel: string
  lotId: string
  available: number   // remaining qty in this batch
  quantity: number    // how much to transfer from this batch
  wholeLot: boolean   // true = transfer the entire batch
}

interface TransferItem {
  productId: string
  itemName: string
  quantitySent: number
  unitPrice: number
  availableStock: number
  // lot fields
  trackLots: boolean
  lotUnit: string
  batches: BatchRow[]
  batchesLoading: boolean
  batchesLoaded: boolean
  lotsExpanded: boolean
}

interface CreateProductTransferModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
  /** Products already loaded by the parent page — skips the internal fetch when provided */
  initialProducts?: Product[]
}

export function CreateProductTransferModal({ isOpen, onClose, onSuccess, initialProducts }: CreateProductTransferModalProps) {
  const [branches, setBranches] = useState<Branch[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [fromBranchId, setFromBranchId] = useState('')
  const [toBranchId, setToBranchId] = useState('')
  const [items, setItems] = useState<TransferItem[]>([])
  const [notes, setNotes] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // ── UI state ────────────────────────────────────────────────────────────────
  const [notesOpen, setNotesOpen] = useState(false)
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Qty input refs (productId → element) for auto-focus/select after add
  const qtyInputRefs = useRef<Map<string, HTMLInputElement>>(new Map())

  // Keep Notes expanded whenever text exists (e.g. draft restore / reopen)
  useEffect(() => {
    if (notes.trim()) setNotesOpen(true)
  }, [notes])

  function flashRow(productId: string) {
    setHighlightedId(productId)
    if (highlightTimer.current) clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlightedId(null), 1200)
  }

  function focusQty(productId: string) {
    // Wait one paint so the new row's input is mounted before focusing.
    requestAnimationFrame(() => {
      const el = qtyInputRefs.current.get(productId)
      if (el) { el.focus(); el.select() }
    })
  }

  // ── Dismissal guard ─────────────────────────────────────────────────────────
  // Blocks overlay-click / Escape close while transfer lines, destination branch,
  // notes, or batch allocations are pending, or while a submit is in flight.
  // Source branch and search/filter state are prefilled/ephemeral, not drafts.
  const closeGuard = useUnsavedGuard({
    isDirty: () =>
      isSubmitting ||
      isLoading ||
      toBranchId !== '' ||
      notes.trim() !== '' ||
      items.length > 0 ||
      items.some(i =>
        i.quantitySent > 0 ||
        i.batches.some(b => b.quantity > 0 || b.wholeLot)
      ),
    isBusy: () => isSubmitting,
    onClose: () => onClose(),
  })

  useEffect(() => {
    if (isOpen) {
      Promise.all([fetchBranches(), fetchProducts()])
    }
  }, [isOpen])

  async function fetchBranches() {
    try {
      const response = await fetch('/api/branches?status=active')
      if (response.ok) {
        const data = await response.json()
        const activeBranches: Branch[] = data.branches || []
        setBranches(activeBranches)
        // Pre-select source branch from the branch store (single client truth)
        const storeBranchId = useBranchStore.getState().currentBranchId
        const matched = storeBranchId && activeBranches.find(b => b._id === storeBranchId)
        setFromBranchId(matched ? storeBranchId : activeBranches[0]?._id || '')
      }
    } catch (error) {
      console.error('Failed to fetch branches:', error)
    }
  }

  async function fetchProducts() {
    // If the parent passed products, use them — avoids a redundant catalog fetch.
    // Note: transfer modal shows source-branch stock, so if fromBranchId changes
    // after open we re-fetch with that branch's context header.
    if (initialProducts && initialProducts.length > 0) {
      setProducts(initialProducts)
      return
    }
    setIsLoading(true)
    try {
      const storeBranchId = useBranchStore.getState().currentBranchId
      const headers: Record<string, string> = {}
      if (storeBranchId) headers['X-Branch-Context'] = storeBranchId
      const response = await fetch('/api/products', { headers })
      if (response.ok) {
        const data = await response.json()
        setProducts(data.products || [])
      }
    } catch (error) {
      console.error('Failed to fetch products:', error)
      toast.error('Failed to load products')
    } finally {
      setIsLoading(false)
    }
  }

  function formatProductName(product: Product) {
    // Compose a unique display name from brand / variant / model / productName
    // so two items that share a productName but differ by brand/model/variant
    // don't look like the same item. Matches the format used by the Stock In
    // and Stock Count modals.
    return [product.brand, product.variant, product.model, product.productName]
      .filter(Boolean)
      .join(' › ')
  }

  function addItem(product: Product) {
    // Duplicate selection → bump that row's Qty (capped at available) and flash it
    const existing = items.find(i => i.productId === product._id)
    if (existing) {
      if (existing.trackLots) {
        toast.info('Already added — allocate lots on its row below')
        flashRow(product._id)
        setSearchQuery('')
        return
      }
      if (existing.availableStock <= existing.quantitySent) {
        toast.error(`All ${existing.availableStock} available units of this product are already in the transfer`)
        flashRow(product._id)
        setSearchQuery('')
        return
      }
      setItems(prev => prev.map(i =>
        i.productId === product._id
          ? { ...i, quantitySent: Math.min(i.quantitySent + 1, i.availableStock) }
          : i
      ))
      flashRow(product._id)
      setSearchQuery('')
      return
    }

    if (product.stock <= 0) {
      toast.error('No stock available for this product')
      return
    }

    const newItem: TransferItem = {
      productId:      product._id,
      itemName:       formatProductName(product),
      quantitySent:   1, // never blank — staff type over a selected "1"
      unitPrice:      product.sellingPrice,
      availableStock: product.stock,
      trackLots:      product.trackLots ?? false,
      lotUnit:        product.lotUnit ?? 'units',
      batches:        [],
      batchesLoading: false,
      batchesLoaded:  false,
      lotsExpanded:   product.trackLots ?? false,
    }

    setItems(prev => [...prev, newItem])
    setSearchQuery('')
    if (!product.trackLots) focusQty(product._id)

    // Auto-fetch batches for lot-tracked products
    if (product.trackLots) {
      fetchBatchesForItem(product._id, items.length)
    }
  }

  // Swap source ↔ destination in one tap; clears destination if it would
  // collide with the new source (same-branch transfers are impossible).
  function swapBranches() {
    if (!fromBranchId || !toBranchId || fromBranchId === toBranchId) return
    const nextFrom = toBranchId
    const nextTo = fromBranchId
    setFromBranchId(nextFrom)
    setToBranchId(nextTo)
    // Product availability follows the source branch — drop lines whose stock
    // data belonged to the previous source to keep the sheet truthful.
    setItems([])
    toast.info('Source and destination swapped — transfer items cleared for the new source branch')
  }

  async function fetchBatchesForItem(productId: string, itemIndex: number) {
    setItems(prev => prev.map((it, i) =>
      i === itemIndex ? { ...it, batchesLoading: true } : it
    ))
    try {
      const res = await fetch(`/api/products/${productId}/batches?status=active`)
      if (!res.ok) throw new Error()
      const data = await res.json()
      const batches: BatchRow[] = (data.batches || []).map((b: any) => ({
        batchId:   b._id,
        lotLabel:  b.lotLabel || b.lotId,
        lotId:     b.lotId,
        available: b.quantity,
        quantity:  0,
        wholeLot:  false,
      }))
      setItems(prev => prev.map((it, i) =>
        i === itemIndex
          ? { ...it, batches, batchesLoading: false, batchesLoaded: true }
          : it
      ))
    } catch {
      toast.error('Failed to load lots')
      setItems(prev => prev.map((it, i) =>
        i === itemIndex ? { ...it, batchesLoading: false, batchesLoaded: true } : it
      ))
    }
  }

  function updateBatchQty(itemIndex: number, batchId: string, raw: string) {
    const val = parseFloat(raw) || 0
    setItems(prev => prev.map((it, i) => {
      if (i !== itemIndex) return it
      const batches = it.batches.map(b =>
        b.batchId === batchId
          ? { ...b, quantity: Math.min(Math.max(0, val), b.available) }
          : b
      )
      const total = batches.reduce((s, b) => s + b.quantity, 0)
      return { ...it, batches, quantitySent: total }
    }))
  }

  function toggleWholeLot(itemIndex: number, batchId: string) {
    setItems(prev => prev.map((it, i) => {
      if (i !== itemIndex) return it
      const batches = it.batches.map(b => {
        if (b.batchId !== batchId) return b
        const nowWhole = !b.wholeLot
        return { ...b, wholeLot: nowWhole, quantity: nowWhole ? b.available : 0 }
      })
      const total = batches.reduce((s, b) => s + b.quantity, 0)
      return { ...it, batches, quantitySent: total }
    }))
  }

  function toggleLotsExpanded(itemIndex: number) {
    setItems(prev => prev.map((it, i) =>
      i === itemIndex ? { ...it, lotsExpanded: !it.lotsExpanded } : it
    ))
  }

  function updateItemQuantity(productId: string, quantity: number) {
    setItems(items.map(item =>
      item.productId === productId && !item.trackLots
        ? { ...item, quantitySent: Math.min(Math.max(0, quantity), item.availableStock) }
        : item
    ))
  }

  /** One-tap "move everything": set Qty to this row's full available stock. */
  function setItemMax(productId: string) {
    setItems(prev => prev.map(item =>
      item.productId === productId && !item.trackLots
        ? { ...item, quantitySent: item.availableStock }
        : item
    ))
  }

  function removeItem(productId: string) {
    setItems(items.filter(item => item.productId !== productId))
  }

  async function handleSubmit() {
    if (!toBranchId) {
      toast.error('Please select destination branch')
      return
    }

    if (!fromBranchId) {
      toast.error('Please select source branch')
      return
    }

    if (fromBranchId === toBranchId) {
      toast.error('Source and destination branch must be different')
      return
    }

    if (items.length === 0) {
      toast.error('Please add at least one item')
      return
    }

    const invalid = items.find(item => item.quantitySent < 1)
    if (invalid) {
      toast.error(`Enter a quantity of at least 1 for ${invalid.itemName}`)
      return
    }

    // Validate lot products have batches selected
    for (const item of items) {
      if (item.trackLots) {
        const total = item.batches.reduce((s, b) => s + b.quantity, 0)
        if (total < 1) {
          toast.error(`Select at least one lot for ${item.itemName}`)
          return
        }
        for (const b of item.batches) {
          if (b.quantity > b.available) {
            toast.error(`"${b.lotLabel}" only has ${b.available} ${item.lotUnit} available`)
            return
          }
        }
      }
    }

    setIsSubmitting(true)
    try {
      const response = await fetch('/api/stock-transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromBranchId,
          toBranchId,
          items: items.map(item => ({
            productId:    item.productId,
            itemName:     item.itemName,
            quantitySent: item.quantitySent,
            unitPrice:    item.unitPrice,
            ...(item.trackLots && item.batches.length > 0 && {
              lotBreakdown: item.batches
                .filter(b => b.quantity > 0)
                .map(b => ({
                  batchId:  b.batchId,
                  lotLabel: b.lotLabel,
                  quantity: b.quantity,
                })),
            }),
          })),
          notes,
        }),
      })

      if (response.ok) {
        const units = items.reduce((s, i) => s + i.quantitySent, 0)
        const fromName = branches.find(b => b._id === fromBranchId)?.name || 'source branch'
        const toName = branches.find(b => b._id === toBranchId)?.name || 'destination branch'
        toast.success(`Transferred ${units} unit${units !== 1 ? 's' : ''} from ${fromName} to ${toName}`)
        emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'main' })
        onSuccess()
        onClose()
        // Reset form
        setFromBranchId('')
        setToBranchId('')
        setItems([])
        setNotes('')
        setNotesOpen(false)
        setHighlightedId(null)
      } else {
        const data = await response.json()
        toast.error(data.error || 'Failed to create transfer')
      }
    } catch (error) {
      console.error('Failed to create transfer:', error)
      toast.error('Failed to create transfer')
    } finally {
      setIsSubmitting(false)
    }
  }

  const filteredProducts = products.filter((p) => {
    if (!searchQuery) return true
    const q = searchQuery.toLowerCase()
    // Match against the full composite name (brand › variant › model ›
    // productName) plus category and SKU, so an item can be found by brand,
    // model or variant alone — not just by product name.
    return (
      formatProductName(p).toLowerCase().includes(q) ||
      p.category?.toLowerCase().includes(q) ||
      p.sku?.toLowerCase().includes(q)
    )
  })

  // ── Derived validation + footer summary ────────────────────────────────────
  const totalUnits = items.reduce((s, i) => s + i.quantitySent, 0)
  const exceedsAvailable = items.some(i => i.quantitySent > i.availableStock)
  const zeroQty = items.some(i => i.quantitySent < 1)
  const canSubmit =
    !isSubmitting && !!toBranchId && !!fromBranchId &&
    fromBranchId !== toBranchId && items.length > 0 && !zeroQty && !exceedsAvailable
  const invalidHint =
    !toBranchId        ? 'Select a destination branch' :
    items.length === 0 ? 'Add at least one product to transfer' :
    zeroQty            ? 'Set a quantity of at least 1 on every item' :
    exceedsAvailable   ? 'Adjust highlighted quantities exceeding available stock' :
    null
  const fromBranch = branches.find(b => b._id === fromBranchId)
  const toBranch = branches.find(b => b._id === toBranchId)
  // Estimated transfer value — only meaningful when buying price is loaded
  const estValue = items.reduce((s, i) => {
    const bp = products.find(p => p._id === i.productId)?.buyingPrice
    return bp ? s + bp * i.quantitySent : s
  }, 0)
  const hasEstValue = items.some(i => products.find(p => p._id === i.productId)?.buyingPrice)

  return (
    <Dialog open={isOpen} onOpenChange={closeGuard.guardedOnOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft size={17} className="text-indigo-600" />
            Stock Out — Transfer to Branch
          </DialogTitle>
          <DialogDescription>
            Move products from your current branch to another branch
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">

          {/* ── Route bar: From → To in one compact card ───────────────────── */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
              {/* From */}
              <div className="flex-1 min-w-0">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">From</span>
                {branches.length <= 1 ? (
                  <div className="mt-1 flex items-center h-9 px-3 border rounded-md bg-muted text-sm font-medium text-foreground truncate">
                    {branches[0] ? `${branches[0].name} (${branches[0].code})` : 'No branch available'}
                  </div>
                ) : (
                  <select
                    value={fromBranchId}
                    onChange={e => {
                      setFromBranchId(e.target.value)
                      // Prevent accidental same-branch route the moment source changes
                      if (toBranchId === e.target.value) setToBranchId('')
                      // Availability is source-branch-scoped — stale lines would lie
                      setItems([])
                    }}
                    className="mt-1 w-full h-9 px-3 border rounded-md text-sm bg-background font-medium truncate"
                  >
                    {branches.map(b => (
                      <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Arrow / swap */}
              <div className="flex items-center justify-center gap-2 shrink-0 py-1 sm:py-0">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
                  <ArrowRight size={15} className="hidden sm:block" />
                  <ArrowDown size={15} className="sm:hidden" />
                </span>
                <button
                  type="button"
                  title="Swap source and destination"
                  onClick={swapBranches}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 hover:text-slate-700 transition-colors"
                >
                  <Repeat size={13} />
                </button>
              </div>

              {/* To — source branch is excluded from the list entirely */}
              <div className="flex-1 min-w-0">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">To</span>
                <select
                  value={toBranchId}
                  onChange={e => setToBranchId(e.target.value)}
                  className="mt-1 w-full h-9 px-3 border rounded-md text-sm bg-background font-medium truncate"
                >
                  <option value="">Select destination…</option>
                  {branches.filter(b => b._id !== fromBranchId).map(b => (
                    <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* ── Product search ──────────────────────────────────────────────── */}
          <div>
            <Label>Add Products</Label>
            <div className="relative">
              <Input
                placeholder="Search by name, brand, model, variant or SKU…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
              <Package className="absolute right-3 top-2.5 h-5 w-5 text-slate-400 pointer-events-none" />
            </div>
            {searchQuery && (
              <div className="mt-2 border rounded-lg max-h-72 overflow-y-auto bg-background shadow-sm">
                {isLoading ? (
                  <div className="p-4 text-sm text-slate-500 text-center">Loading products…</div>
                ) : filteredProducts.length === 0 ? (
                  <div className="p-4 text-sm text-slate-500 text-center">No products found</div>
                ) : (
                  filteredProducts.map(product => {
                    const sub = [product.brand, product.model, product.variant].filter(Boolean).join(' · ')
                    return (
                      <button
                        key={product._id}
                        onClick={() => addItem(product)}
                        className="w-full px-4 py-2 text-left hover:bg-indigo-50/60 flex items-center justify-between gap-3 border-b last:border-0 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-sm truncate">{product.productName}</div>
                          {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
                          <div className="text-[11px] text-slate-400">SKU: {product.sku || '—'}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-medium tabular-nums">KES {product.sellingPrice.toLocaleString()}</div>
                          <div className={cn('text-xs tabular-nums', product.stock > 0 ? 'text-slate-500' : 'text-red-600')}>
                            Stock: {product.stock}
                          </div>
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            )}
          </div>

          {/* ── Transfer items list (always mounted; empty state inside) ─────── */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Transfer Items{items.length > 0 ? ` (${items.length})` : ''}</Label>
            </div>
            <div className="border rounded-lg divide-y max-h-[300px] overflow-y-auto">
              {items.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">
                  Search above to add products for transfer
                </div>
              ) : (
                items.map((item, itemIndex) => {
                  const p = products.find(pr => pr._id === item.productId)
                  const sub = p ? [p.brand, p.model, p.variant].filter(Boolean).join(' · ') : ''
                  const remaining = item.availableStock - item.quantitySent
                  const overQty = item.quantitySent > item.availableStock
                  const lowQty = item.quantitySent < 1
                  return (
                    <div
                      key={item.productId}
                      className={cn(
                        'p-3 space-y-2 transition-all duration-300',
                        highlightedId === item.productId
                          ? 'border-l-4 border-emerald-400 bg-emerald-50/60'
                          : 'border-l-4 border-transparent'
                      )}
                    >
                      {/* Item header row */}
                      <div className="flex items-start gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            {item.trackLots && (
                              <button
                                type="button"
                                onClick={() => toggleLotsExpanded(itemIndex)}
                                className="flex items-center gap-1 text-blue-500 hover:text-blue-700 transition-colors shrink-0"
                                title={item.lotsExpanded ? 'Collapse lots' : 'Expand lots'}
                              >
                                <Layers size={13} />
                                {item.lotsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                              </button>
                            )}
                            <span className="font-semibold text-sm truncate">{p?.productName ?? item.itemName}</span>
                          </div>
                          {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
                          <div className="text-xs text-slate-500">
                            Available: {item.availableStock} {item.trackLots ? item.lotUnit : 'units'}
                            {item.trackLots && item.quantitySent > 0 && (
                              <span className="ml-2 text-blue-600 font-medium">
                                · {item.quantitySent} {item.lotUnit} selected
                              </span>
                            )}
                          </div>
                          {/* Live remaining-stock math */}
                          {!item.trackLots && (
                            <div className="text-[11px] mt-0.5">
                              <span className={cn(
                                'font-medium',
                                overQty ? 'text-red-600'
                                : remaining <= 0 ? 'text-amber-600'
                                : remaining <= 3 ? 'text-amber-600'
                                : 'text-slate-400'
                              )}>
                                After transfer: {Math.max(0, remaining)} left
                              </span>
                              {overQty && (
                                <span className="ml-2 text-red-600 font-semibold">
                                  Qty exceeds available ({item.availableStock})
                                </span>
                              )}
                              {lowQty && (
                                <span className="ml-2 text-red-600 font-semibold">Qty must be at least 1</span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Steppers — only for non-lot products */}
                        {!item.trackLots && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => updateItemQuantity(item.productId, Math.max(0, item.quantitySent - 1))}
                              className="h-8 w-7 flex items-center justify-center rounded-md border text-slate-500 hover:bg-slate-100 transition-colors"
                              title="Decrease"
                            >
                              <Minus size={12} />
                            </button>
                            <input
                              ref={el => {
                                if (el) qtyInputRefs.current.set(item.productId, el)
                                else qtyInputRefs.current.delete(item.productId)
                              }}
                              type="number"
                              min="1"
                              max={item.availableStock}
                              value={item.quantitySent || ''}
                              placeholder="1"
                              onChange={(e) => updateItemQuantity(item.productId, parseInt(e.target.value) || 0)}
                              onFocus={(e) => e.target.select()}
                              className={cn(
                                'w-14 h-8 text-center text-sm border rounded-md bg-background tabular-nums focus:outline-none focus:ring-1 focus:ring-indigo-500',
                                (overQty || lowQty) && 'border-red-400'
                              )}
                            />
                            <button
                              type="button"
                              onClick={() => updateItemQuantity(item.productId, item.quantitySent + 1)}
                              className="h-8 w-7 flex items-center justify-center rounded-md border text-slate-500 hover:bg-slate-100 transition-colors"
                              title="Increase"
                            >
                              <Plus size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setItemMax(item.productId)}
                              className="h-8 px-2 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-medium transition-colors"
                              title="Transfer all available units"
                            >
                              Max ({item.availableStock})
                            </button>
                          </div>
                        )}

                        {/* Lot product: computed total (read-only) */}
                        {item.trackLots && (
                          <div className="w-24 text-right shrink-0">
                            <div className="text-sm font-semibold tabular-nums">{item.quantitySent}</div>
                            <div className="text-[10px] text-slate-400">{item.lotUnit} total</div>
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => removeItem(item.productId)}
                          className="p-2 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                          title="Remove item"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      {/* Batch rows for lot-tracked products */}
                      {item.trackLots && item.lotsExpanded && (
                        <div className="ml-2 pl-3 border-l-2 border-blue-100 space-y-1.5">
                          {item.batchesLoading ? (
                            <p className="text-xs text-slate-500 py-1">Loading lots…</p>
                          ) : item.batches.length === 0 && item.batchesLoaded ? (
                            <div className="flex items-center gap-1.5 text-xs text-orange-600 py-1">
                              <AlertCircle size={12} />
                              No active lots — receive stock first
                            </div>
                          ) : (
                            <>
                              <div className="grid grid-cols-12 gap-2 text-[10px] text-slate-400 px-1">
                                <span className="col-span-1" />
                                <span className="col-span-5">Lot</span>
                                <span className="col-span-3 text-right">Available</span>
                                <span className="col-span-3 text-right">Transfer</span>
                              </div>
                              {item.batches.map(batch => {
                                const over = !batch.wholeLot && batch.quantity > batch.available
                                return (
                                  <div key={batch.batchId} className="grid grid-cols-12 gap-2 items-center">
                                    <div className="col-span-1 flex justify-center">
                                      <input
                                        type="checkbox"
                                        checked={batch.wholeLot}
                                        onChange={() => toggleWholeLot(itemIndex, batch.batchId)}
                                        title="Transfer whole lot"
                                        className="w-3.5 h-3.5 cursor-pointer accent-blue-600"
                                      />
                                    </div>
                                    <div className="col-span-5">
                                      <div className="text-xs font-medium truncate">{batch.lotLabel}</div>
                                      <div className="text-[10px] text-slate-400">{batch.lotId}</div>
                                    </div>
                                    <div className="col-span-3 text-right text-xs text-slate-500 tabular-nums">
                                      {batch.available} {item.lotUnit}
                                    </div>
                                    <div className="col-span-3">
                                      {batch.wholeLot ? (
                                        <div className="h-7 flex items-center justify-end pr-1">
                                          <span className="text-xs font-semibold text-blue-600 tabular-nums">
                                            {batch.available} {item.lotUnit}
                                          </span>
                                        </div>
                                      ) : (
                                        <>
                                          <Input
                                            type="number"
                                            min="0"
                                            max={batch.available}
                                            step="any"
                                            value={batch.quantity || ''}
                                            placeholder="0"
                                            onChange={e => updateBatchQty(itemIndex, batch.batchId, e.target.value)}
                                            onFocus={e => e.target.select()}
                                            className={`h-7 text-xs text-right ${over ? 'border-red-400' : ''}`}
                                          />
                                          {over && (
                                            <p className="text-[10px] text-red-500 mt-0.5">Max {batch.available}</p>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* ── Notes — collapsed behind a small toggle ─────────────────────── */}
          <div>
            <button
              type="button"
              onClick={() => setNotesOpen(v => !v)}
              className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800 transition-colors"
            >
              <StickyNote size={12} />
              {notes.trim() ? 'Notes' : '+ Add note'}
              {notes.trim() && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              {notesOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
            {notesOpen && (
              <Textarea
                placeholder="Add any notes about this transfer…"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                className="mt-2 text-sm resize-none"
                // Focus without focus-scroll jumping (see stock-count notes fix)
                ref={el => el?.focus({ preventScroll: true })}
              />
            )}
          </div>

          {/* ── Footer: live summary strip + validation hint + actions ──────── */}
          <div className="border-t pt-3 space-y-2">
            {(invalidHint || items.length > 0) && (
              <div className="flex items-center justify-between gap-3 text-xs">
                {items.length > 0 && (
                  <span className="text-slate-500 min-w-0 truncate">
                    {items.length} item{items.length !== 1 ? 's' : ''} · {totalUnits} unit{totalUnits !== 1 ? 's' : ''}
                    {fromBranch && toBranch && (
                      <> · {fromBranch.name} <ArrowRight size={11} className="inline mx-0.5" /> {toBranch.name}</>
                    )}
                    {hasEstValue && <> · Est. value: KSh {Math.round(estValue).toLocaleString()}</>}
                  </span>
                )}
              </div>
            )}
            {invalidHint && (
              <div className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                <AlertCircle size={12} className="shrink-0" />
                {invalidHint}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => closeGuard.guardedOnOpenChange(false)}
                disabled={isSubmitting}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 h-9 px-4 text-sm font-medium"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className={cn(
                  'h-9 px-5 text-sm font-semibold gap-2 shadow-sm',
                  canSubmit
                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    : 'opacity-50 cursor-not-allowed bg-indigo-600 text-white'
                )}
              >
                {isSubmitting
                  ? <><Loader2 size={15} className="animate-spin" /> Transferring…</>
                  : <><ArrowRightLeft size={15} /> {totalUnits > 0 ? `Transfer ${totalUnits} Unit${totalUnits !== 1 ? 's' : ''}` : 'Stock Out'}</>
                }
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
      {closeGuard.guardDialog}
    </Dialog>
  )
}
