'use client'

import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { toast } from 'sonner'
import { emitInventoryEvent } from '@/lib/inventory-events'
import { Check, ChevronsUpDown, ImagePlus, X, Loader2, Plus, Layers, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ProductImage } from '@/components/ui/product-image'
import { QuickAddSupplierDialog } from '@/components/suppliers/quick-add-supplier-dialog'
import { Switch } from '@/components/ui/switch'
import { clearDraft, draftKey, loadDraft, saveDraft, saveDraftDebounced } from '@/lib/drafts'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'

interface Product {
  _id?: string
  productName: string
  category: string
  supplierId?: string
  variant?: string
  brand?: string
  model?: string
  barcode?: string
  unit?: string
  buyingPrice: number
  sellingPrice: number
  wholeSale?: number
  lowStockThreshold?: number
  description?: string
  stock: number
  images?: string[]
  trackLots?: boolean
  lotUnit?: string
  lotContainerName?: string
  lotSize?: number
  lotPrice?: number
}

interface ProductFormProps {
  product?: Product | null
  onSuccess: () => void
  /** Notifies the hosting dialog when unsaved edits exist (drives dismissal guards). */
  onDirtyChange?: (dirty: boolean) => void
  /** Draft-persistence scope; the product id (or 'new') is appended automatically. */
  draftScope?: string
}

export function ProductForm({ product, onSuccess, onDirtyChange, draftScope = 'product-form' }: ProductFormProps) {
  const [loading, setLoading] = useState(false)
  const [categories, setCategories] = useState<string[]>([])
  const [suppliers, setSuppliers] = useState<Array<{ _id: string; name: string }>>([])
  const [categoryOpen, setCategoryOpen] = useState(false)
  const [supplierOpen, setSupplierOpen] = useState(false)
  const [quickAddSupplierOpen, setQuickAddSupplierOpen] = useState(false)

  // ── Draft persistence ────────────────────────────────────────────────────────
  // Restores an unsaved draft (if any) at mount so an accidental close or page
  // refresh never loses typed work. Baseline stays product-seeded, so a restored
  // draft is correctly reported as dirty to the dismissal guard.
  const draftK = draftKey(draftScope, product?._id ?? 'new')
  const initialDraft = loadDraft<{ formData: Product; images: string[] }>(draftK)
  const restoredDraftRef = useRef(initialDraft !== null)

  const [images, setImages] = useState<string[]>(
    initialDraft?.images ?? product?.images ?? []
  )
  const [uploadingImages, setUploadingImages] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Retry-stable idempotency key for create submissions — reused across failed
  // attempts so a network retry replays the created product instead of duplicating.
  const idempotencyKeyRef = useRef<string | null>(null)
  // Lots collapsible state (edit mode only)
  const [lotsOpen, setLotsOpen]       = useState(false)
  const [batches, setBatches]         = useState<Array<{ _id: string; lotId: string; lotLabel: string; quantity: number; initialQuantity: number; status: string; receivedDate: string }>>([])
  const [batchesLoading, setBatchesLoading] = useState(false)

  // Seed value the form shows with NO draft present — also the dirty baseline.
  const seedFormData: Product = product
    ? {
        ...product,
        // If lotPrice was never explicitly set (0), seed it from the computed
        // value (sellingPrice × lotSize) so the edit form pre-fills correctly.
        lotPrice: (!product.lotPrice || product.lotPrice === 0) && (product.lotSize ?? 1) > 1 && product.sellingPrice > 0
          ? product.sellingPrice * (product.lotSize ?? 1)
          : (product.lotPrice ?? 0),
      }
    : {
        productName: '',
        category: '',
        supplierId: '',
        variant: '',
        brand: '',
        model: '',
        barcode: '',
        unit: 'piece',
        buyingPrice: 0,
        sellingPrice: 0,
        wholeSale: 0,
        lowStockThreshold: 10,
        description: '',
        stock: 0,
        images: [],
        trackLots: false,
        lotUnit: 'pieces',
        lotContainerName: '',
        lotSize: 1,
        lotPrice: 0,
      }

  const [formData, setFormData] = useState<Product>(
    initialDraft?.formData ?? seedFormData
  )
  // Snapshot of the form as it was when the dialog opened — used to compute a
  // dirty flag so the hosting dialog can guard against accidental dismissal.
  // Always the product-seeded value, never a restored draft, so restored drafts
  // register as dirty and stay protected by the dismissal guard.
  const baselineRef = useRef(JSON.stringify(seedFormData))

  useEffect(() => {
    fetchCategories()
    fetchSuppliers()
  }, [])

  // ── Draft persistence ────────────────────────────────────────────────────────
  // Notify once when a draft was restored, then keep the stored draft in sync
  // (debounced) whenever the form is dirty; drop it when the form is clean.
  useEffect(() => {
    if (restoredDraftRef.current) {
      restoredDraftRef.current = false
      toast.info('Restored your unsaved product draft', { description: 'It was kept from your last session.' })
    }
  }, [])

  useEffect(() => {
    const snapshot = JSON.stringify({ ...formData, images })
    const dirty = snapshot !== baselineRef.current || loading || uploadingImages
    onDirtyChange?.(dirty)
    if (dirty) {
      saveDraftDebounced(draftK, { formData, images })
    } else {
      clearDraft(draftK)
    }
  }, [formData, images, loading, uploadingImages, onDirtyChange, draftK])

  // Flush the tail of a debounced save when the tab is being closed/refreshed.
  useEffect(() => {
    const onLeave = () => saveDraft(draftK, { formData, images })
    window.addEventListener('pagehide', onLeave)
    return () => window.removeEventListener('pagehide', onLeave)
  }, [draftK, formData, images])

  // Sync images when product prop changes (e.g. switching edit targets).
  // Skipped when a draft was restored so draft images are not clobbered.
  useEffect(() => {
    if (initialDraft) return
    setImages(product?.images || [])
  }, [product?._id])

  // When editing an existing lot-tracked product, lazily fetch batches when the
  // collapsible is opened for the first time.
  async function fetchBatchesForEdit() {
    if (!product?._id || !formData.trackLots) return
    setBatchesLoading(true)
    try {
      const res = await fetch(`/api/products/${product._id}/batches?status=all`)
      if (res.ok) {
        const data = await res.json()
        setBatches(data.batches || [])
      }
    } catch {
      // silently ignore
    } finally {
      setBatchesLoading(false)
    }
  }

  async function fetchCategories() {
    try {
      const response = await fetch('/api/categories')
      if (response.ok) {
        const data = await response.json()
        setCategories(data.categories.map((c: any) => c.name).sort())
      }
    } catch (error) {
      console.error('Failed to load categories:', error)
    }
  }

  async function fetchSuppliers() {
    try {
      const response = await fetch('/api/suppliers')
      if (response.ok) {
        const data = await response.json()
        setSuppliers(data.suppliers || [])
      }
    } catch (error) {
      console.error('Failed to load suppliers:', error)
    }
  }

  async function uploadImages(files: FileList | File[]) {
    setUploadingImages(true)
    try {
      const newUrls: string[] = []

      for (const file of Array.from(files)) {
        const fd = new FormData()
        fd.append('media', file)

        // Use product-specific route if we have an _id, generic route otherwise
        const endpoint = product?._id
          ? `/api/products/${product._id}/images`
          : '/api/media/upload'

        const res = await fetch(endpoint, { method: 'POST', body: fd })
        if (!res.ok) {
          const d = await res.json()
          toast.error(d.error ?? `Failed to upload "${file.name}"`)
          continue
        }
        const data = await res.json()

        if (product?._id) {
          // Route returns full updated images array
          setImages(data.images)
          setFormData(prev => ({ ...prev, images: data.images }))
          return // already updated in one shot
        } else {
          newUrls.push(data.url)
        }
      }

      if (newUrls.length) {
        setImages(prev => {
          const updated = [...prev, ...newUrls]
          setFormData(p => ({ ...p, images: updated }))
          return updated
        })
      }
    } catch (err: any) {
      toast.error(err.message || 'Upload failed')
    } finally {
      setUploadingImages(false)
    }
  }

  async function removeImage(index: number) {
    if (product?._id) {
      try {
        const res = await fetch(`/api/products/${product._id}/images`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ index }),
        })
        if (!res.ok) throw new Error('Failed')
        const data = await res.json()
        setImages(data.images)
        toast.success('Image removed')
      } catch {
        toast.error('Failed to remove image')
      }
    } else {
      const updated = images.filter((_, i) => i !== index)
      setImages(updated)
      setFormData(prev => ({ ...prev, images: updated }))
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    const numericFields = ['buyingPrice', 'sellingPrice', 'wholeSale', 'stock', 'lowStockThreshold', 'lotSize', 'lotPrice']
    setFormData((prev) => ({
      ...prev,
      [name]: numericFields.includes(name) ? parseFloat(value) || 0 : value,
    }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()

    // ── Client-side price guards ──────────────────────────────────────────────
    // A zero buying price silently produces COGS = 0 on every future sale of the
    // item, corrupting profit reporting. Block the save instead of letting it
    // through and fixing it later.
    if ((formData.buyingPrice ?? 0) <= 0) {
      toast.error('Buying price must be greater than 0')
      return
    }
    if ((formData.sellingPrice ?? 0) <= 0) {
      toast.error('Selling price must be greater than 0')
      return
    }

    setLoading(true)

    try {
      const method = product ? 'PUT' : 'POST'
      const url = product ? `/api/products/${product._id}` : '/api/products'

      if (!product && !idempotencyKeyRef.current) {
        idempotencyKeyRef.current = `pf-${Date.now()}-${Math.random().toString(36).slice(2)}`
      }

      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          images,
          // Undefined on edits — only create submissions are keyed.
          ...(idempotencyKeyRef.current ? { idempotencyKey: idempotencyKeyRef.current } : {}),
        }),
      })

      if (!response.ok) {
        const errData = await response.json()
        if (errData.duplicate) {
          toast.warning(errData.error, { duration: 5000 })
        } else {
          toast.error(errData.error || 'Failed to save product')
        }
        return
      }

      toast.success(product ? 'Product updated' : 'Product created')
      // A future create from this form instance must get a fresh key.
      idempotencyKeyRef.current = null
      // Bust the sales page session cache so the updated product data
      // (including lotPrice, lotSize etc.) is fetched fresh on next visit.
      try { sessionStorage.removeItem('sessionProducts') } catch {}
      clearDraft(draftK)
      emitInventoryEvent({ type: 'products-changed', hint: product ? 'updated' : 'created', source: 'main' })
      onSuccess()
    } catch (error) {
      toast.error('Error saving product')
      console.error(error)
    } finally {
      setLoading(false)
    }
  }

  function handleQuickAddSupplierSuccess(newSupplier: { _id: string; name: string }) {
    // Add to suppliers list
    setSuppliers(prev => [...prev, newSupplier])
    // Auto-select the new supplier
    setFormData(prev => ({ ...prev, supplierId: newSupplier._id }))
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-3 gap-4">
        <div className="space-y-2 col-span-3">
          <Label htmlFor="productName">Product Name *</Label>
          <Input
            id="productName"
            name="productName"
            value={formData.productName}
            onChange={handleChange}
            required
            disabled={loading}
          />
        </div>

        <div className="space-y-2 col-span-2">
          <Label htmlFor="category">Category *</Label>
          <Popover open={categoryOpen} onOpenChange={setCategoryOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                role="combobox"
                aria-expanded={categoryOpen}
                className="w-full justify-between"
                disabled={loading}
                type="button"
              >
                {formData.category || 'Select category...'}
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-full p-0">
              <Command>
                <CommandInput placeholder="Search or type new category..." />
                <CommandList>
                  <CommandEmpty>
                    <div className="p-2 text-sm">
                      Press Enter to create &quot;{formData.category}&quot;
                    </div>
                  </CommandEmpty>
                  <CommandGroup>
                    {categories.map((category) => (
                      <CommandItem
                        key={category}
                        value={category}
                        onSelect={(currentValue) => {
                          setFormData({ ...formData, category: currentValue })
                          setCategoryOpen(false)
                        }}
                      >
                        <Check
                          className={cn(
                            'mr-2 h-4 w-4',
                            formData.category === category ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                        {category}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          <Input
            type="text"
            value={formData.category}
            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
            className="mt-2"
            placeholder="Or type a new category"
            disabled={loading}
            required
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="supplier">Supplier</Label>
          <div className="flex gap-2">
            <Popover open={supplierOpen} onOpenChange={setSupplierOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  role="combobox"
                  aria-expanded={supplierOpen}
                  className="flex-1 justify-between"
                  disabled={loading}
                  type="button"
                >
                  {formData.supplierId
                    ? suppliers.find((s) => s._id === formData.supplierId)?.name || 'Select supplier...'
                    : 'Select supplier...'}
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-full p-0">
                <Command>
                  <CommandInput placeholder="Search supplier..." />
                  <CommandList>
                    <CommandEmpty>No suppliers found.</CommandEmpty>
                    <CommandGroup>
                      <CommandItem
                        value=""
                        onSelect={() => {
                          setFormData({ ...formData, supplierId: '' })
                          setSupplierOpen(false)
                        }}
                      >
                        <Check
                          className={cn(
                            'mr-2 h-4 w-4',
                            !formData.supplierId ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                        <span className="text-muted-foreground italic">None</span>
                      </CommandItem>
                      {suppliers.map((supplier) => (
                        <CommandItem
                          key={supplier._id}
                          value={supplier.name}
                          onSelect={() => {
                            setFormData({ ...formData, supplierId: supplier._id })
                            setSupplierOpen(false)
                          }}
                        >
                          <Check
                            className={cn(
                              'mr-2 h-4 w-4',
                              formData.supplierId === supplier._id ? 'opacity-100' : 'opacity-0'
                            )}
                          />
                          {supplier.name}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => setQuickAddSupplierOpen(true)}
              disabled={loading}
              title="Add new supplier"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="brand">Brand</Label>
          <Input
            id="brand"
            name="brand"
            value={formData.brand}
            onChange={handleChange}
            disabled={loading}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="model">Model</Label>
          <Input
            id="model"
            name="model"
            value={formData.model}
            onChange={handleChange}
            disabled={loading}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="variant">Variant</Label>
          <Input
            id="variant"
            name="variant"
            value={formData.variant}
            onChange={handleChange}
            disabled={loading}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="barcode">Barcode</Label>
          <Input
            id="barcode"
            name="barcode"
            value={formData.barcode ?? ''}
            onChange={handleChange}
            disabled={loading}
            placeholder="Scan or type barcode..."
            autoComplete="off"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="unit">Unit</Label>
          <Input
            id="unit"
            name="unit"
            value={formData.unit}
            onChange={handleChange}
            disabled={loading}
          />
        </div>

        {/* ── Lot / unit tracking ─────────────────────────────────────────── */}
        <div className="col-span-3 border rounded-lg p-4 space-y-4 bg-muted/30">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Layers size={16} className="text-muted-foreground" />
                <Label className="text-sm font-semibold">Track Individual Lots / Units</Label>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Enable to manage each physical unit separately — e.g. each roll of wire, each carton of nails.
                Stock count and sales will track remaining quantity per lot.
              </p>
            </div>
            <Switch
              checked={formData.trackLots ?? false}
              onCheckedChange={(checked) =>
                setFormData((prev) => ({ ...prev, trackLots: checked }))
              }
              disabled={loading}
            />
          </div>

          {formData.trackLots && (
            <div className="space-y-4 pt-2 border-t">
              {/* ── Container / lot pricing config ─────────────────────── */}
              <div className="pt-3 border-t space-y-3">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Container Pricing
                </Label>
                <p className="text-xs text-muted-foreground -mt-1">
                  Define the container and base unit (e.g. roll of 90 metres, box of 100 pieces).
                </p>
                {/* Row 1: container name + base unit */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="lotContainerName" className="text-xs">Container name</Label>
                    <Input
                      id="lotContainerName"
                      name="lotContainerName"
                      value={formData.lotContainerName ?? ''}
                      onChange={handleChange}
                      placeholder="e.g. roll, box, carton"
                      disabled={loading}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="lotUnit" className="text-xs">Base unit (sold individually)</Label>
                    <Input
                      id="lotUnit"
                      name="lotUnit"
                      value={formData.lotUnit ?? ''}
                      onChange={handleChange}
                      placeholder="e.g. metres, pieces, kg"
                      disabled={loading}
                      className="h-8 text-sm"
                    />
                  </div>
                </div>
                {/* Row 2: qty per container + price per base unit + price per container */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="lotSize" className="text-xs">
                      {formData.lotUnit || 'units'} per {formData.lotContainerName || 'container'}
                    </Label>
                    <Input
                      id="lotSize"
                      name="lotSize"
                      type="number"
                      min="1"
                      step="any"
                      value={formData.lotSize ?? 1}
                      onChange={handleChange}
                      onFocus={(e) => e.target.select()}
                      disabled={loading}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="sellingPrice" className="text-xs">
                      Price per {formData.lotUnit || 'unit'}
                    </Label>
                    <Input
                      id="sellingPrice"
                      name="sellingPrice"
                      type="number"
                      step="0.01"
                      value={formData.sellingPrice || ''}
                      onChange={handleChange}
                      onFocus={(e) => e.target.select()}
                      disabled={loading}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="lotPrice" className="text-xs">
                      Price per {formData.lotContainerName || 'container'}
                    </Label>
                    <Input
                      id="lotPrice"
                      name="lotPrice"
                      type="number"
                      step="0.01"
                      value={formData.lotPrice ?? 0}
                      onChange={handleChange}
                      onFocus={(e) => e.target.select()}
                      disabled={loading}
                      className="h-8 text-sm"
                    />
                    {(formData.lotSize ?? 1) > 1 && formData.sellingPrice > 0 && (
                      <p className="text-[10px] text-muted-foreground">
                        Full: {((formData.lotSize ?? 1) * formData.sellingPrice).toFixed(2)}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── Current lots (edit mode only, read-only) ─────────────────────── */}
        {product?._id && formData.trackLots && (
          <div className="col-span-3">
            <Collapsible
              open={lotsOpen}
              onOpenChange={(open) => {
                setLotsOpen(open)
                if (open && batches.length === 0) fetchBatchesForEdit()
              }}
            >
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground w-full text-left"
                >
                  <Layers size={14} />
                  Current lots
                  {batches.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">
                      ({batches.filter(b => b.status === 'active').length} active)
                    </span>
                  )}
                  <ChevronDown
                    size={14}
                    className={cn('ml-auto transition-transform', lotsOpen && 'rotate-180')}
                  />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2">
                {batchesLoading ? (
                  <p className="text-xs text-muted-foreground py-2">Loading lots…</p>
                ) : batches.length === 0 ? (
                  <p className="text-xs text-muted-foreground py-2">
                    No lots yet. Use <strong>Stock In</strong> to receive stock.
                  </p>
                ) : (
                  <div className="border rounded-lg overflow-hidden">
                    <table className="w-full text-xs">
                      <thead className="bg-muted">
                        <tr>
                          <th className="text-left p-2 font-medium">Lot</th>
                          <th className="text-right p-2 font-medium">Initial</th>
                          <th className="text-right p-2 font-medium">Remaining</th>
                          <th className="text-center p-2 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {batches.map(b => (
                          <tr key={b._id} className="border-t">
                            <td className="p-2">
                              <div className="font-medium">{b.lotLabel || b.lotId}</div>
                              <div className="text-[10px] text-muted-foreground">{b.lotId}</div>
                            </td>
                            <td className="p-2 text-right text-muted-foreground">{b.initialQuantity}</td>
                            <td className="p-2 text-right">
                              <span className={b.status === 'active' ? 'text-green-700 font-semibold' : 'text-muted-foreground'}>
                                {b.quantity}
                              </span>
                            </td>
                            <td className="p-2 text-center">
                              <span className={cn(
                                'px-1.5 py-0.5 rounded-full text-[10px] font-medium',
                                b.status === 'active'   && 'bg-green-100 text-green-800',
                                b.status === 'depleted' && 'bg-gray-100 text-gray-600',
                                b.status === 'sealed'   && 'bg-orange-100 text-orange-700',
                              )}>
                                {b.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CollapsibleContent>
            </Collapsible>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="stock">Stock Quantity *</Label>
          <Input
            id="stock"
            name="stock"
            type="number"
            value={formData.stock || ''}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            required
            disabled={true}
            className="bg-muted cursor-not-allowed"
          />
          <p className="text-xs text-muted-foreground">Stock is managed through Stock Movements</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="lowStockThreshold">Low Stock Alert Threshold</Label>
          <Input
            id="lowStockThreshold"
            name="lowStockThreshold"
            type="number"
            value={(formData as any).lowStockThreshold ?? ''}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            disabled={loading}
            placeholder="e.g. 10"
          />
          <p className="text-xs text-gray-400">Alert when stock falls at or below this number</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="buyingPrice">
            {formData.trackLots && (formData.lotSize ?? 1) > 1 && formData.lotContainerName
              ? `Buying Price per ${formData.lotContainerName} *`
              : 'Buying Price *'}
          </Label>
          <Input
            id="buyingPrice"
            name="buyingPrice"
            type="number"
            step="0.01"
            value={formData.trackLots && (formData.lotSize ?? 1) > 1 && formData.lotContainerName
              ? (formData.buyingPrice * (formData.lotSize ?? 1)) || ''
              : formData.buyingPrice || ''}
            onChange={formData.trackLots && (formData.lotSize ?? 1) > 1 && formData.lotContainerName
              ? (e) => setFormData(prev => ({ ...prev, buyingPrice: (parseFloat(e.target.value) || 0) / (formData.lotSize ?? 1) }))
              : handleChange}
            onFocus={(e) => e.target.select()}
            required
            disabled={loading}
          />
        </div>

        {!formData.trackLots && (
        <div className="space-y-2">
          <Label htmlFor="sellingPrice">Selling Price *</Label>
          <Input
            id="sellingPrice"
            name="sellingPrice"
            type="number"
            step="0.01"
            value={formData.sellingPrice || ''}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            required
            disabled={loading}
          />
        </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="wholeSale">Wholesale Price</Label>
          <Input
            id="wholeSale"
            name="wholeSale"
            type="number"
            step="0.01"
            value={formData.wholeSale || ''}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            disabled={loading}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="lowStockThreshold">Low Stock Threshold</Label>
          <Input
            id="lowStockThreshold"
            name="lowStockThreshold"
            type="number"
            step="1"
            min="1"
            value={formData.lowStockThreshold || 10}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            disabled={loading}
            placeholder="10"
          />
          <p className="text-xs text-muted-foreground">Alert when stock falls below this level</p>
        </div>

        <div className="space-y-2 col-span-3">
          <Label htmlFor="description">Description</Label>
          <Textarea
            id="description"
            name="description"
            value={formData.description}
            onChange={handleChange}
            disabled={loading}
            className="min-h-[60px]"
          />
        </div>

        {/* ── Image Upload ── */}
        <div className="col-span-3 space-y-2">
          <Label>Product Images <span className="text-xs text-muted-foreground">(max 20MB each)</span></Label>

          {/* Drop zone */}
          <div
            onDragOver={e => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => {
              e.preventDefault(); setDragOver(false)
              if (e.dataTransfer.files.length) uploadImages(e.dataTransfer.files)
            }}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              'border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors',
              dragOver ? 'border-green-500 bg-green-50' : 'border-gray-300 hover:border-gray-400'
            )}
          >
            {uploadingImages ? (
              <div className="flex items-center justify-center gap-2 text-sm text-gray-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Uploading…
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1 text-sm text-gray-500">
                <ImagePlus className="h-8 w-8 text-gray-400" />
                <span>Drop images here or click to browse</span>
                <span className="text-xs">PNG, JPG, WEBP</span>
              </div>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={e => { if (e.target.files?.length) uploadImages(e.target.files); e.target.value = '' }}
          />

          {/* Preview grid */}
          {images.length > 0 && (
            <div className="grid grid-cols-4 gap-2 mt-2">
              {images.map((src, i) => (
                <div key={i} className="relative group aspect-square rounded-lg overflow-hidden border border-gray-200">
                  <ProductImage src={src} alt={`Product image ${i + 1}`} size="lg" className="w-full h-full aspect-square" />
                  <button
                    type="button"
                    onClick={() => removeImage(i)}
                    className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <X className="h-3 w-3" />
                  </button>
                  {i === 0 && (
                    <span className="absolute bottom-1 left-1 bg-green-600 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded">
                      Main
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex gap-2 justify-end pt-4">
        <Button
          type="submit"
          disabled={loading}
          className="min-w-[100px]"
        >
          {loading ? 'Saving...' : product ? 'Update' : 'Create'}
        </Button>
      </div>

      {/* Quick Add Supplier Dialog */}
      <QuickAddSupplierDialog
        open={quickAddSupplierOpen}
        onOpenChange={setQuickAddSupplierOpen}
        onSuccess={handleQuickAddSupplierSuccess}
      />
    </form>
  )
}
