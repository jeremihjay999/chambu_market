'use client'

import { useState, useMemo, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from 'sonner'
import { Loader2, AlertCircle, ImagePlus, DollarSign } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { BulkImagesTab } from '@/components/inventory/bulk-images-tab'
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard'
import { clearDraft, draftKey, loadDraft, saveDraft, saveDraftDebounced } from '@/lib/drafts'
import { emitInventoryEvent } from '@/lib/inventory-events'

type Tab = 'prices' | 'images'

interface Product {
  _id: string
  productName: string
  category: string
  brand?: string
  variant?: string
  model?: string
  buyingPrice: number
  sellingPrice: number
  wholeSale?: number
  barcode?: string
  stock: number
  images?: string[]
  description?: string
}

interface EditRow {
  id: string
  productName: string
  buyingPrice: number | string
  sellingPrice: number | string
  wholeSale: number | string
  barcode: string
}

interface BulkEditModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  products: Product[]
  onSuccess: () => void
  canSeeCost?: boolean
}

export function BulkEditModal({ open, onOpenChange, products, onSuccess, canSeeCost = true }: BulkEditModalProps) {
  const [activeTab,        setActiveTab]        = useState<Tab>('prices')
  const [editRows,         setEditRows]         = useState<EditRow[]>([])
  const [showConfirm,      setShowConfirm]      = useState(false)
  const [submitting,       setSubmitting]       = useState(false)
  const [searchQuery,      setSearchQuery]      = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [imagesDirty,      setImagesDirty]      = useState(false)

  // ── Draft persistence (prices tab) ──────────────────────────────────────────
  const draftK = draftKey('bulk-edit-prices')

  // ── Dismissal guard ─────────────────────────────────────────────────────────
  // Blocks overlay-click / Escape close while price/barcode edits are pending,
  // the images tab holds unsaved batch work, the confirm step is showing, or a
  // bulk update is in flight. Filter/search inputs are not treated as drafts.
  const closeGuard = useUnsavedGuard({
    isDirty: () =>
      submitting ||
      showConfirm ||
      changes.length > 0 ||
      (activeTab === 'images' && imagesDirty),
    isBusy: () => submitting,
    onClose: () => {
      // Confirmed discard (or clean close) — drop the persisted prices draft.
      clearDraft(draftK)
      onOpenChange(false)
    },
  })

  // Extract unique categories
  const categories = useMemo(() => {
    const unique = Array.from(new Set(products.map(p => p.category).filter(Boolean)))
    return ['all', ...unique.sort()]
  }, [products])

  function formatProductName(product: Product) {
    if (!product) return 'Unknown Product'
    const parts = [
      product.brand,
      product.variant,
      product.model,
      product.productName,
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(' › ') : 'Unknown Product'
  }

  // Filter products based on search and category
  const filteredProducts = useMemo(() => {
    return products.filter(product => {
      // Category filter
      if (selectedCategory !== 'all' && product.category !== selectedCategory) {
        return false
      }

      // Search filter
      if (searchQuery) {
        const searchLower = searchQuery.toLowerCase()
        const productName = product.productName?.toLowerCase() || ''
        const brand = product.brand?.toLowerCase() || ''
        const variant = product.variant?.toLowerCase() || ''
        const model = product.model?.toLowerCase() || ''
        const category = product.category?.toLowerCase() || ''

        return (
          productName.includes(searchLower) ||
          brand.includes(searchLower) ||
          variant.includes(searchLower) ||
          model.includes(searchLower) ||
          category.includes(searchLower)
        )
      }

      return true
    })
  }, [products, searchQuery, selectedCategory])

  // Initialize edit rows when modal opens or filters change
  useEffect(() => {
    if (!open) {
      setEditRows([])
      setActiveTab('prices')
      return
    }

    if (filteredProducts.length > 0) {
      const seeded = filteredProducts.map((p) => ({
        id: p._id,
        productName: formatProductName(p),
        buyingPrice: p.buyingPrice ?? 0,
        sellingPrice: p.sellingPrice ?? 0,
        wholeSale: p.wholeSale ?? 0,
        barcode: p.barcode ?? '',
      }))

      // Overlay any persisted draft rows so accidental closes / refreshes /
      // background list refreshes never wipe in-progress edits.
      const draft = loadDraft<{ rows: EditRow[] }>(draftK)
      if (draft?.rows?.length) {
        const byId = new Map(draft.rows.map(r => [r.id, r]))
        let applied = 0
        const merged = seeded.map(s => {
          const d = byId.get(s.id)
          if (!d) return s
          applied++
          return {
            ...s,
            buyingPrice: d.buyingPrice ?? s.buyingPrice,
            sellingPrice: d.sellingPrice ?? s.sellingPrice,
            wholeSale: d.wholeSale ?? s.wholeSale,
            barcode: d.barcode ?? s.barcode,
          }
        })
        setEditRows(merged)
        if (applied > 0 && open) {
          toast.info('Restored your bulk edit draft', { description: `${applied} row${applied !== 1 ? 's' : ''} with pending changes recovered.` })
        }
      } else {
        setEditRows(seeded)
      }
    } else {
      setEditRows([])
    }
  }, [open, filteredProducts])  // Add formatProductName to deps if it uses external state

  function handleFieldChange(id: string, field: keyof EditRow, value: string | number) {
    setEditRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row))
    )
  }

  // Calculate what changed
  const changes = useMemo(() => {
    const changedItems = editRows
      .map((edit) => {
        const original = filteredProducts.find(p => p._id === edit.id)
        if (!original) return null

        const changed: any = {}
        if (edit.buyingPrice !== original.buyingPrice) changed.buyingPrice = edit.buyingPrice
        if (edit.sellingPrice !== original.sellingPrice) changed.sellingPrice = edit.sellingPrice
        if (edit.wholeSale !== (original.wholeSale || 0)) changed.wholeSale = edit.wholeSale
        if (edit.barcode !== (original.barcode || '')) changed.barcode = edit.barcode

        return Object.keys(changed).length > 0
          ? { id: edit.id, productName: edit.productName, ...changed }
          : null
      })
      .filter(Boolean)

    return changedItems
  }, [editRows, filteredProducts])

  // ── Draft save (debounced while price/barcode edits are pending) ────────────
  // Lives below the `changes` memo on purpose: the dependency array evaluates
  // `changes` during render, so declaring this effect above the memo would hit
  // its temporal dead zone ("Cannot access 'changes' before initialization").
  useEffect(() => {
    if (!open || activeTab !== 'prices') return
    if (changes.length > 0 && !submitting) {
      saveDraftDebounced(draftK, {
        rows: editRows.map(r => ({
          id: r.id,
          productName: r.productName,
          buyingPrice: r.buyingPrice,
          sellingPrice: r.sellingPrice,
          wholeSale: r.wholeSale,
          barcode: r.barcode,
        })),
      })
    } else if (changes.length === 0) {
      clearDraft(draftK)
    }
  }, [open, activeTab, changes, submitting, editRows, draftK])

  // Flush the tail of a debounced save when the tab is closed/refreshed.
  useEffect(() => {
    const onLeave = () => {
      if (changes.length === 0) return
      saveDraft(draftK, {
        rows: editRows.map(r => ({
          id: r.id,
          productName: r.productName,
          buyingPrice: r.buyingPrice,
          sellingPrice: r.sellingPrice,
          wholeSale: r.wholeSale,
          barcode: r.barcode,
        })),
      })
    }
    window.addEventListener('pagehide', onLeave)
    return () => window.removeEventListener('pagehide', onLeave)
  })

  async function handleSubmit() {
    if (changes.length === 0) {
      toast.error('No changes to save')
      return
    }

    setSubmitting(true)
    try {
      const items = changes.map((change) => {
        const { id, productName, ...updates } = change
        return {
          id,
          updates: Object.keys(updates).reduce((acc: any, key) => {
            if (['buyingPrice', 'sellingPrice', 'wholeSale', 'barcode'].includes(key)) {
              acc[key] = updates[key]
            }
            return acc
          }, {}),
        }
      })

      const response = await fetch('/api/products/bulk-update', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      })

      if (!response.ok) {
        const err = await response.json()
        throw new Error(err.error || 'Failed to update products')
      }

      const result = await response.json()
      toast.success(result.message)
      clearDraft(draftK)
      emitInventoryEvent({ type: 'products-changed', hint: 'updated', source: 'main' })
      setShowConfirm(false)
      onOpenChange(false)
      onSuccess()
    } catch (error: any) {
      toast.error(error.message || 'Failed to update products')
    } finally {
      setSubmitting(false)
    }
  }

  if (showConfirm) {
    return (
      <Dialog open={open} onOpenChange={closeGuard.guardedOnOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Confirm Bulk Update</DialogTitle>
            <DialogDescription>
              Review the changes below before confirming
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            {changes.map((change) => (
              <div key={change.id} className="border rounded-lg p-3 space-y-2">
                <p className="font-semibold text-sm">{formatProductName(products.find((p) => p._id === change.id) || { productName: change.productName, category: '', brand: '', variant: '' })}</p>
                <div className="text-xs space-y-1 text-muted-foreground">
                  {change.buyingPrice !== undefined && canSeeCost && (
                    <p>
                      Buying Price: KSh {(products.find((p) => p._id === change.id)?.buyingPrice ?? 0).toLocaleString()} →{' '}
                      <span className="text-primary font-semibold">
                        KSh {Number(change.buyingPrice).toLocaleString()}
                      </span>
                    </p>
                  )}
                  {change.sellingPrice !== undefined && (
                    <p>
                      Selling Price: KSh {(products.find((p) => p._id === change.id)?.sellingPrice ?? 0).toLocaleString()} →{' '}
                      <span className="text-primary font-semibold">
                        KSh {Number(change.sellingPrice).toLocaleString()}
                      </span>
                    </p>
                  )}
                  {change.wholeSale !== undefined && (
                    <p>
                      Wholesale: KSh {(products.find((p) => p._id === change.id)?.wholeSale || 0).toLocaleString()} →{' '}
                      <span className="text-primary font-semibold">
                        KSh {Number(change.wholeSale).toLocaleString()}
                      </span>
                    </p>
                  )}
                  {change.barcode !== undefined && (
                    <p>
                      Barcode: {products.find((p) => p._id === change.id)?.barcode || 'N/A'} →{' '}
                      <span className="text-primary font-semibold">{change.barcode}</span>
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>

          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>
              You are about to update {changes.length} product(s). This action cannot be undone.
            </AlertDescription>
          </Alert>

          <div className="flex gap-2 justify-end">
            <Button variant="outline" onClick={() => setShowConfirm(false)}>
              Back to Edit
            </Button>
            <Button onClick={handleSubmit} disabled={submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Confirm Update
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={closeGuard.guardedOnOpenChange}>
      <DialogContent className={`flex flex-col overflow-hidden ${activeTab === 'images' ? 'max-w-5xl h-[90vh]' : 'max-w-5xl max-h-[80vh]'}`}>
        <DialogHeader>
          <DialogTitle>Bulk Edit Products</DialogTitle>
          <DialogDescription>
            {activeTab === 'prices'
              ? 'Edit prices and barcodes for multiple items.'
              : 'Add images and descriptions for your public store.'
            }
          </DialogDescription>
        </DialogHeader>

        {/* ── Tab bar ──────────────────────────────────────────────────── */}
        <div className="flex border-b shrink-0">
          <button
            onClick={() => setActiveTab('prices')}
            className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'prices'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <DollarSign size={14} />
            Prices &amp; Barcodes
          </button>
          <button
            onClick={() => setActiveTab('images')}
            className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'images'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <ImagePlus size={14} />
            Images &amp; Descriptions
          </button>
        </div>

        {/* ── Tab content ──────────────────────────────────────────────── */}
        {activeTab === 'images' ? (
          <div className="flex-1 min-h-0 flex flex-col">
            <BulkImagesTab products={products} onSuccess={onSuccess} onDirtyChange={setImagesDirty} />
          </div>
        ) : (
          <>
            {/* Search and Filter Bar */}
            <div className="flex gap-3 pb-4 shrink-0">
              <div className="flex-1">
                <Input
                  placeholder="Search by name, brand, variant, model..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full"
                />
              </div>
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="px-3 py-2 border rounded-md bg-background"
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'all' ? 'All Categories' : cat}
                  </option>
                ))}
              </select>
              <div className="text-sm text-muted-foreground flex items-center whitespace-nowrap">
                Showing {filteredProducts.length} of {products.length}
              </div>
            </div>

            <div className="flex-1 overflow-x-auto border rounded">
              <table className="w-full text-sm">
                <thead className="bg-muted sticky top-0 z-10">
                  <tr>
                    <th className="text-left px-3 py-2 font-semibold min-w-[200px]">Product Name</th>
                    {canSeeCost && <th className="text-left px-3 py-2 font-semibold min-w-[120px]">Buying Price</th>}
                    <th className="text-left px-3 py-2 font-semibold min-w-[120px]">Selling Price</th>
                    <th className="text-left px-3 py-2 font-semibold min-w-[120px]">Wholesale</th>
                    <th className="text-left px-3 py-2 font-semibold min-w-[150px]">Barcode</th>
                  </tr>
                </thead>
                <tbody>
                  {editRows.map((row) => {
                    const original = filteredProducts.find(p => p._id === row.id)
                    const isChanged =
                      row.buyingPrice !== original?.buyingPrice ||
                      row.sellingPrice !== original?.sellingPrice ||
                      row.wholeSale !== (original?.wholeSale || 0) ||
                      row.barcode !== (original?.barcode || '')

                    return (
                      <tr key={row.id} className={`border-t ${isChanged ? 'bg-yellow-50' : ''}`}>
                        <td className="px-3 py-2 font-medium text-xs">{row.productName}</td>
                        {canSeeCost && (
                          <td className="px-3 py-2">
                            <Input
                              type="number"
                              value={row.buyingPrice}
                              onChange={(e) => handleFieldChange(row.id, 'buyingPrice', e.target.value ? parseFloat(e.target.value) : '')}
                              className="h-8 text-xs"
                              placeholder="0"
                            />
                          </td>
                        )}
                        <td className="px-3 py-2">
                          <Input
                            type="number"
                            value={row.sellingPrice}
                            onChange={(e) => handleFieldChange(row.id, 'sellingPrice', e.target.value ? parseFloat(e.target.value) : '')}
                            className="h-8 text-xs"
                            placeholder="0"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            type="number"
                            value={row.wholeSale}
                            onChange={(e) => handleFieldChange(row.id, 'wholeSale', e.target.value ? parseFloat(e.target.value) : '')}
                            className="h-8 text-xs"
                            placeholder="0"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            type="text"
                            value={row.barcode}
                            onChange={(e) => handleFieldChange(row.id, 'barcode', e.target.value)}
                            className="h-8 text-xs"
                            placeholder="Barcode"
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="text-xs text-muted-foreground pt-2 shrink-0">
              {changes.length > 0 && <p className="text-amber-600 font-semibold">{changes.length} item(s) have changes</p>}
              {changes.length === 0 && editRows.length > 0 && <p>No changes made yet</p>}
            </div>

            <div className="flex gap-2 justify-end pt-4 border-t shrink-0">
              <Button variant="outline" onClick={() => closeGuard.guardedOnOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={() => setShowConfirm(true)} disabled={changes.length === 0}>
                Review &amp; Save ({changes.length})
              </Button>
            </div>
          </>
        )}
      </DialogContent>
      {closeGuard.guardDialog}
    </Dialog>
  )
}
