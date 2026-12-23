'use client'

//
// ── BatchProductForm ─────────────────────────────────────────────────────────
// Bulk product + variant creation form.
//
// In pop-out mode (InlinePanel) the parent owns the branch selector, sticky
// footer, and submit trigger. This component:
//   • Accepts `branchId` as a prop (instead of managing it internally).
//   • Exposes an imperative handle via `ref`:
//       handle.submitBatch()   — validate + POST all cards
//       handle.clearAll()      — reset to one empty card
//       handle.getSummary()    — { items, variants, stock, loading }
//   • Renders only the scrollable card list (no outer scroll container).
//
// In dialog mode (no ref needed) `branchId` is still required; the caller
// renders the branch selector above this component.
//
// API payload shape (unchanged):
//   POST /api/products { productName, category, supplierId, unit,
//                        lowStockThreshold, description, trackLots, lotUnit,
//                        brand, model, variant, stock, barcode, buyingPrice,
//                        sellingPrice, wholeSale, lotContainerName, lotSize,
//                        lotPrice, images, branchId }
//
// Category inline-create uses POST /api/categories { name } which already
// exists and returns 201 on success, 400 if the name is a duplicate.
// description is already in productSchema (line 24: description: String).
// No backend changes are needed.
//

import {
  useState, useEffect, useRef, useImperativeHandle, forwardRef,
} from 'react'
import { useBranchStore } from '@/lib/branch-store'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import {
  Check,
  ChevronsUpDown,
  ImagePlus,
  X,
  Loader2,
  Plus,
  Trash2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Layers,
  Copy,
  PackageCheck,
  FileText,
  Merge,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { ProductImage } from '@/components/ui/product-image'
import { QuickAddSupplierDialog } from '@/components/suppliers/quick-add-supplier-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Switch } from '@/components/ui/switch'
import { clearDraft, draftKey, loadDraft, saveDraft, saveDraftDebounced } from '@/lib/drafts'
import { emitInventoryEvent } from '@/lib/inventory-events'

// ── Types ────────────────────────────────────────────────────────────────────

interface SearchProduct {
  _id: string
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
}

interface ProductVariant {
  id: string
  brand: string
  model: string
  variant: string
  stock: number
  barcode: string
  images: string[]
  errors: Record<string, string>
  buyingPrice: number
  sellingPrice: number
  wholeSale: number
  lotContainerName: string
  lotSize: number
  lotPrice: number
  initialLots: InitialLot[]
}

interface InitialLot {
  id: string
  label: string
  quantity: number
}

interface ProductCardState {
  id: string
  productName: string
  category: string
  supplierId?: string
  unit: string
  lowStockThreshold: number
  description?: string
  variants: ProductVariant[]
  errors: Record<string, string>
  trackLots: boolean
  lotUnit: string
  duplicate: boolean
  /** Catalog _id of the existing product when creation was rejected as a duplicate (409). */
  existingId?: string
  /** Stable client key for idempotent POST retries — assigned on first submit. */
  idempotencyKey?: string
  /** Whether this card is collapsed to its 1-line summary bar. */
  collapsed: boolean
}

/** Imperative handle exposed via forwardRef for pop-out usage. */
export interface BatchProductFormHandle {
  submitBatch: () => Promise<void>
  clearAll: () => void
  getSummary: () => { items: number; variants: number; stock: number; loading: boolean }
}

interface BatchProductFormProps {
  /**
   * The branch to create products in.
   * In pop-out mode this is controlled by CreatePanel in popout-shell.tsx.
   * In dialog mode (inventory page) leave undefined and the form renders its
   * own branch selector exactly as the original did.
   */
  branchId?: string
  onSuccess: () => void
  onDirtyChange?: (dirty: boolean) => void
  draftScope?: string
  /**
   * Called when the user clicks "Merge & Count" on a duplicate-flagged card
   * (the POST returned 409). Receives the existing catalog product's _id plus
   * the card's entered data so the host page can open the merge dialog in
   * single-record mode with the entered values offered as proposed fields.
   */
  onMergeDuplicate?: (existingId: string, card: ProductCardState) => void
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function createEmptyVariant(defaults?: Partial<ProductVariant>): ProductVariant {
  return {
    id: `var-${uid()}`,
    brand: '', model: '', variant: '', stock: 0, barcode: '',
    images: [], errors: {}, buyingPrice: 0, sellingPrice: 0, wholeSale: 0,
    lotContainerName: '', lotSize: 1, lotPrice: 0, initialLots: [],
    ...defaults,
  }
}

function createEmptyProduct(defaults?: Partial<ProductCardState>): ProductCardState {
  return {
    id: `prod-${uid()}`,
    productName: '', category: '', supplierId: '', unit: 'piece',
    lowStockThreshold: 10, description: '',
    variants: [createEmptyVariant()],
    errors: {}, trackLots: false, lotUnit: 'pieces',
    duplicate: false, collapsed: false,
    ...defaults,
  }
}

function createEmptyLot(): InitialLot {
  return { id: `lot-${uid()}`, label: '', quantity: 0 }
}

function marginPct(buy: number, sell: number): number | null {
  if (!sell || sell <= 0) return null
  return ((sell - buy) / sell) * 100
}

function MarginBadge({ buy, sell }: { buy: number; sell: number }) {
  const pct = marginPct(buy, sell)
  if (pct === null || (!buy && !sell)) return null
  return (
    <span className={cn(
      'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
      pct > 0   && 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      pct === 0 && 'bg-amber-50   text-amber-700   border border-amber-200',
      pct < 0   && 'bg-rose-50    text-rose-700    border border-rose-200',
    )}>
      {pct >= 0 ? '+' : ''}{pct.toFixed(1)}%
    </span>
  )
}

// ── Component ────────────────────────────────────────────────────────────────

export const BatchProductForm = forwardRef<BatchProductFormHandle, BatchProductFormProps>(
  function BatchProductForm(
    { branchId: branchIdProp, onSuccess, onDirtyChange, draftScope = 'batch-create', onMergeDuplicate },
    ref,
  ) {
    // ── Branch state ─────────────────────────────────────────────────────────
    const isControlled = branchIdProp !== undefined
    const [internalBranches,         setInternalBranches]         = useState<{ _id: string; name: string; code: string }[]>([])
    const [internalSelectedBranchId, setInternalSelectedBranchId] = useState('')
    const branchId = isControlled ? branchIdProp : internalSelectedBranchId

    const draftK = draftKey(draftScope)
    const initialDraft = loadDraft<{ products: ProductCardState[] }>(draftK)
    const restoredDraftRef = useRef(initialDraft !== null)

    const [products, setProducts] = useState<ProductCardState[]>(
      initialDraft?.products?.length ? initialDraft.products : [createEmptyProduct()]
    )
    const [loading, setLoading] = useState(false)
    const [categories, setCategories] = useState<string[]>([])
    const [suppliers,  setSuppliers]  = useState<{ _id: string; name: string }[]>([])
    const [productSearchResults, setProductSearchResults] = useState<SearchProduct[]>([])

    // Which card's name/category/supplier popover is open (at most one each)
    const [openNamePopover,     setOpenNamePopover]     = useState<string | null>(null)
    const [openCategoryPopover, setOpenCategoryPopover] = useState<string | null>(null)
    const [openSupplierPopover, setOpenSupplierPopover] = useState<string | null>(null)

    // Track inline category search text per-card so the input stays independent
    const [categorySearch, setCategorySearch] = useState<Record<string, string>>({})
    // Track which category creation is in-flight (cardId → true)
    const [creatingCategory, setCreatingCategory] = useState<Record<string, boolean>>({})

    // Which product card has its Description panel expanded (accordion: 0 or 1 open at a time)
    // Key: productId. The variant image panels are managed in VariantRow local state,
    // but we coordinate them via a global "active panel" id so only one is open at once.
    const [openDescriptionId, setOpenDescriptionId] = useState<string | null>(null)
    // Global active-panel tracking for variant image panels so accordion closes others.
    // Format: `${productId}::${variantId}` or null.
    const [openImagePanelKey, setOpenImagePanelKey] = useState<string | null>(null)

    const [quickAddSupplierOpen, setQuickAddSupplierOpen] = useState(false)
    const [quickAddSupplierId,   setQuickAddSupplierId]   = useState<string | null>(null)
    const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({})

    // ── Fetch reference data ─────────────────────────────────────────────────
    useEffect(() => {
      fetch('/api/categories')
        .then(r => r.ok ? r.json() : null)
        .then(d => d && setCategories(d.categories.map((c: any) => c.name).sort()))
        .catch(() => {})
      fetch('/api/suppliers')
        .then(r => r.ok ? r.json() : null)
        .then(d => d && setSuppliers(d.suppliers || []))
        .catch(() => {})
      if (!isControlled) {
        fetch('/api/branches?status=active')
          .then(r => r.ok ? r.json() : null)
          .then(data => {
            if (!data) return
            const active = data.branches || []
            setInternalBranches(active)
            const stored = useBranchStore.getState().currentBranchId
            const matched = stored && active.find((b: any) => b._id === stored)
            setInternalSelectedBranchId(matched ? stored : active[0]?._id || '')
          })
          .catch(() => {})
      }
    }, [isControlled])

    // ── Draft dirty-state + persistence ─────────────────────────────────────
    useEffect(() => {
      const hasInput =
        loading ||
        products.some(p =>
          (p.productName || '').trim() ||
          (p.category    || '').trim() ||
          (p.supplierId  || '')        ||
          (p.description || '')        ||
          p.variants.length > 1 ||
          p.variants.some(v =>
            (v.brand   || '').trim() || (v.model   || '').trim() ||
            (v.variant || '').trim() || (v.barcode || '').trim() ||
            v.stock > 0 || v.buyingPrice > 0 || v.sellingPrice > 0 ||
            v.images.length > 0 || v.initialLots.length > 0
          )
        )
      onDirtyChange?.(!!hasInput)
      if (hasInput && !loading) {
        saveDraftDebounced(draftK, {
          products: products.map(p => ({
            ...p, errors: {}, duplicate: false,
            variants: p.variants.map(v => ({ ...v, errors: {} })),
          })),
        })
      } else if (!hasInput) {
        clearDraft(draftK)
      }
    }, [products, loading, onDirtyChange, draftK])

    useEffect(() => {
      if (restoredDraftRef.current) {
        restoredDraftRef.current = false
        toast.info('Restored your unsaved product draft', {
          description: 'Cards from your last session were kept.',
        })
      }
    }, [])

    useEffect(() => {
      const onLeave = () =>
        saveDraft(draftK, {
          products: products.map(p => ({
            ...p, errors: {}, duplicate: false,
            variants: p.variants.map(v => ({ ...v, errors: {} })),
          })),
        })
      window.addEventListener('pagehide', onLeave)
      return () => window.removeEventListener('pagehide', onLeave)
    }, [draftK, products])

    // ── Imperative handle ────────────────────────────────────────────────────
    useImperativeHandle(ref, () => ({
      submitBatch,
      clearAll: () => {
        setProducts([createEmptyProduct()])
        setOpenDescriptionId(null)
        setOpenImagePanelKey(null)
      },
      getSummary: () => ({
        items:    products.length,
        variants: products.reduce((s, p) => s + p.variants.length, 0),
        stock:    products.reduce((s, p) => s + p.variants.reduce((vs, v) => vs + (Number(v.stock) || 0), 0), 0),
        loading,
      }),
    }))

    // ── Mutators ─────────────────────────────────────────────────────────────

    function addCard() {
      const prev = products[products.length - 1]
      setProducts(ps => [...ps, createEmptyProduct(
        prev ? { category: prev.category, supplierId: prev.supplierId, unit: prev.unit, lowStockThreshold: prev.lowStockThreshold } : {}
      )])
    }

    function removeCard(id: string) {
      if (products.length <= 1) { toast.error('You must keep at least one product card'); return }
      setProducts(ps => ps.filter(p => p.id !== id))
    }

    function toggleCollapse(id: string) {
      setProducts(ps => ps.map(p => p.id === id ? { ...p, collapsed: !p.collapsed } : p))
    }

    function updateProduct(id: string, updates: Partial<ProductCardState>) {
      setProducts(ps => ps.map(p => {
        if (p.id !== id) return p
        const next = { ...p, ...updates }
        if (updates.lowStockThreshold !== undefined) {
          next.lowStockThreshold = typeof updates.lowStockThreshold === 'string'
            ? parseFloat(updates.lowStockThreshold as string) || 0
            : (updates.lowStockThreshold as number)
        }
        return next
      }))
    }

    function clearProductErrors(id: string) {
      setProducts(ps => ps.map(p => p.id === id ? { ...p, errors: {} } : p))
    }

    function addVariant(cardId: string) {
      setProducts(ps => ps.map(p => {
        if (p.id !== cardId) return p
        const prev = p.variants[p.variants.length - 1]
        const next = createEmptyVariant(prev ? {
          brand: prev.brand, buyingPrice: prev.buyingPrice,
          sellingPrice: prev.sellingPrice, wholeSale: prev.wholeSale,
        } : {})
        return { ...p, variants: [...p.variants, next] }
      }))
    }

    function duplicateVariant(cardId: string, variantId: string) {
      setProducts(ps => ps.map(p => {
        if (p.id !== cardId) return p
        const src = p.variants.find(v => v.id === variantId)
        if (!src) return p
        const copy: ProductVariant = {
          ...src, id: `var-${uid()}`, errors: {}, stock: 0,
          initialLots: src.initialLots.map(l => ({ ...l, id: `lot-${uid()}` })),
        }
        const idx = p.variants.findIndex(v => v.id === variantId)
        const next = [...p.variants]
        next.splice(idx + 1, 0, copy)
        return { ...p, variants: next }
      }))
    }

    function removeVariant(cardId: string, variantId: string) {
      setProducts(ps => ps.map(p => {
        if (p.id !== cardId || p.variants.length <= 1) return p
        return { ...p, variants: p.variants.filter(v => v.id !== variantId) }
      }))
    }

    function updateVariant(cardId: string, variantId: string, updates: Partial<ProductVariant>) {
      setProducts(ps => ps.map(p => {
        if (p.id !== cardId) return p
        return {
          ...p,
          variants: p.variants.map(v => {
            if (v.id !== variantId) return v
            const next = { ...v, ...updates }
            const coerce = (k: keyof ProductVariant, fb: number) => {
              const val = (updates as any)[k]
              if (val !== undefined) (next as any)[k] = typeof val === 'string' ? parseFloat(val) || fb : val
            }
            coerce('stock', 0); coerce('buyingPrice', 0); coerce('sellingPrice', 0)
            coerce('wholeSale', 0); coerce('lotSize', 1); coerce('lotPrice', 0)
            return next
          }),
        }
      }))
    }

    function clearVariantErrors(cardId: string, variantId: string) {
      setProducts(ps => ps.map(p => {
        if (p.id !== cardId) return p
        return { ...p, variants: p.variants.map(v => v.id === variantId ? { ...v, errors: {} } : v) }
      }))
    }

    // ── Lot helpers ──────────────────────────────────────────────────────────
    function addVariantLot(cardId: string, variantId: string) {
      setProducts(ps => ps.map(p => p.id !== cardId ? p : {
        ...p, variants: p.variants.map(v => v.id !== variantId ? v : {
          ...v, initialLots: [...v.initialLots, createEmptyLot()],
        }),
      }))
    }
    function removeVariantLot(cardId: string, variantId: string, lotId: string) {
      setProducts(ps => ps.map(p => p.id !== cardId ? p : {
        ...p, variants: p.variants.map(v => v.id !== variantId ? v : {
          ...v, initialLots: v.initialLots.filter(l => l.id !== lotId),
        }),
      }))
    }
    function updateVariantLot(cardId: string, variantId: string, lotId: string, field: keyof InitialLot, value: string | number) {
      setProducts(ps => ps.map(p => p.id !== cardId ? p : {
        ...p, variants: p.variants.map(v => v.id !== variantId ? v : {
          ...v, initialLots: v.initialLots.map(l => l.id !== lotId ? l : { ...l, [field]: value }),
        }),
      }))
    }

    // ── Category inline-create ────────────────────────────────────────────────
    async function createCategory(cardId: string, name: string) {
      const trimmed = name.trim()
      if (!trimmed) return
      if (categories.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
        const existing = categories.find(c => c.toLowerCase() === trimmed.toLowerCase())!
        updateProduct(cardId, { category: existing })
        setOpenCategoryPopover(null)
        return
      }
      setCreatingCategory(prev => ({ ...prev, [cardId]: true }))
      try {
        const res = await fetch('/api/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmed }),
        })
        if (res.ok) {
          setCategories(prev => [...prev, trimmed].sort())
          updateProduct(cardId, { category: trimmed })
          if (products.find(p => p.id === cardId)?.errors.category) clearProductErrors(cardId)
          setOpenCategoryPopover(null)
          setCategorySearch(prev => ({ ...prev, [cardId]: '' }))
          toast.success(`Category "${trimmed}" created`)
        } else {
          const d = await res.json()
          if (res.status === 400) {
            setCategories(prev => [...prev, trimmed].sort())
            updateProduct(cardId, { category: trimmed })
            setOpenCategoryPopover(null)
          } else {
            toast.error(d.error || 'Failed to create category')
          }
        }
      } catch {
        toast.error('Failed to create category')
      } finally {
        setCreatingCategory(prev => ({ ...prev, [cardId]: false }))
      }
    }

    // ── Product name search ──────────────────────────────────────────────────
    const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    function fetchProductSearch(query: string) {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
      if (!query || query.length < 2) { setProductSearchResults([]); return }
      searchTimerRef.current = setTimeout(async () => {
        try {
          const res = await fetch(`/api/products?search=${encodeURIComponent(query)}&namesOnly=true&limit=20`)
          if (res.ok) setProductSearchResults((await res.json()).products || [])
        } catch {}
      }, 220)
    }

    // ── Image upload ─────────────────────────────────────────────────────────
    async function uploadImages(cardId: string, variantId: string, files: FileList | File[]) {
      const newUrls: string[] = []
      for (const file of Array.from(files)) {
        const fd = new FormData(); fd.append('media', file)
        const res = await fetch('/api/media/upload', { method: 'POST', body: fd })
        if (!res.ok) { toast.error((await res.json()).error ?? `Failed to upload "${file.name}"`); continue }
        newUrls.push((await res.json()).url)
      }
      if (newUrls.length) {
        const v = products.find(p => p.id === cardId)?.variants.find(v => v.id === variantId)
        if (v) updateVariant(cardId, variantId, { images: [...v.images, ...newUrls] })
      }
    }
    function removeImage(cardId: string, variantId: string, index: number) {
      const v = products.find(p => p.id === cardId)?.variants.find(v => v.id === variantId)
      if (v) updateVariant(cardId, variantId, { images: v.images.filter((_, i) => i !== index) })
    }

    // ── Validation ───────────────────────────────────────────────────────────
    function validateAll(): boolean {
      let valid = true
      const updated = products.map(product => {
        const pe: Record<string, string> = {}
        if (!product.productName?.trim()) pe.productName = 'Product name is required'
        if (!product.category?.trim())    pe.category    = 'Category is required'
        if (!product.unit?.trim())        pe.unit        = 'Unit is required'
        if (Object.keys(pe).length) valid = false
        const variants = product.variants.map(v => {
          const ve: Record<string, string> = {}
          if (v.buyingPrice  <= 0) ve.buyingPrice  = 'Buying price required'
          if (v.sellingPrice <= 0) ve.sellingPrice = 'Selling price required'
          if (!product.trackLots && v.stock < 0) ve.stock = 'Stock ≥ 0'
          if (Object.keys(ve).length) valid = false
          return { ...v, errors: ve }
        })
        return { ...product, variants, errors: pe }
      })
      setProducts(updated)
      return valid
    }

    // ── Submit ───────────────────────────────────────────────────────────────
    async function submitBatch() {
      if (!validateAll()) { toast.error('Please fix validation errors before submitting'); return }
      if (!branchId) { toast.error('Please select a branch'); return }

      setLoading(true)
      const results = { success: 0, failed: 0, duplicates: [] as string[], errors: [] as { productName: string; error: string }[] }

      // ── Idempotency keys ────────────────────────────────────────────────────
      // Assign a stable key per card on first submit and persist it so a network
      // retry of the same card reuses the key (server replays the created product
      // instead of duplicating it). Each variant derives its own request key.
      const keyByCardId = new Map<string, string>()
      for (const p of products) keyByCardId.set(p.id, p.idempotencyKey ?? `mk-${uid()}`)
      setProducts(prev => prev.map(p => {
        const k = keyByCardId.get(p.id)
        return k && p.idempotencyKey !== k ? { ...p, idempotencyKey: k } : p
      }))

      try {
        for (const product of products) {
          for (const variant of product.variants) {
            try {
              // Strip transient card fields — idempotency is applied per variant below.
              const { id: _pi, errors: _pe, variants: _pv, collapsed: _pc, duplicate: _pd, existingId: _px, idempotencyKey: _pk, ...prodData } = product
              const { id: _vi, errors: _ve, images: varImages, initialLots: varLots, ...varData } = variant

              const openingStock = product.trackLots
                ? varLots.reduce((s, l) => s + (Number(l.quantity) || 0), 0)
                : variant.stock
              const effectiveStock = product.trackLots && varLots.length > 0 ? 0 : openingStock

              const payload = {
                ...prodData, ...varData, stock: effectiveStock, images: varImages, branchId,
                idempotencyKey: `${keyByCardId.get(product.id) ?? product.idempotencyKey ?? 'mk'}:${variant.id}`,
              }

              const res = await fetch('/api/products', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              })

              if (!res.ok) {
                const data = await res.json()
                if (data.duplicate) {
                  setProducts(prev => prev.map(p => p.id === product.id ? { ...p, duplicate: true, existingId: data.existingId || p.existingId } : p))
                  results.duplicates.push([variant.variant, variant.brand, product.productName].filter(Boolean).join(' '))
                } else {
                  results.failed++
                  results.errors.push({ productName: `${product.productName}${variant.brand ? ` (${variant.brand})` : ''}`, error: data.error || 'Failed' })
                }
                continue
              }

              const created = await res.json()

              if (product.trackLots && varLots.length > 0) {
                const validLots = varLots.filter(l => Number(l.quantity) > 0)
                if (validLots.length) {
                  const br = await fetch(`/api/products/${created._id}/batches`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      branchId, lots: validLots.map(l => ({ label: l.label || `Lot ${l.id}`, quantity: Number(l.quantity) })),
                      buyingPrice: variant.buyingPrice, notes: 'Opening balance',
                    }),
                  })
                  if (!br.ok) {
                    const bd = await br.json()
                    toast.warning(`Product created but lots failed: ${bd.error || 'Unknown error'}. Add lots via Stock In.`)
                  }
                }
              }
              results.success++
            } catch (err) {
              results.failed++
              results.errors.push({ productName: `${product.productName} (${variant.variant || variant.brand})`, error: err instanceof Error ? err.message : 'Unknown error' })
            }
          }
        }

        if (results.success > 0) {
          toast.success(`✓ ${results.success} product${results.success !== 1 ? 's' : ''} created`)
          try { sessionStorage.removeItem('sessionProducts') } catch {}
          if (results.failed === 0 && results.duplicates.length === 0) clearDraft(draftK)
          emitInventoryEvent({ type: 'products-changed', hint: 'created', source: 'main' })
          onSuccess()
        }
        if (results.duplicates.length) {
          toast.warning(
            `Duplicate${results.duplicates.length !== 1 ? 's' : ''} detected: ${results.duplicates.join(', ')} already exist${results.duplicates.length === 1 ? 's' : ''} in your catalog`,
            { duration: 6000 }
          )
        }
        if (results.failed > 0) {
          toast.error(`${results.failed} item${results.failed !== 1 ? 's' : ''} failed to create`, {
            description: results.errors.map(e => `${e.productName}: ${e.error}`).join('\n'), duration: 6000,
          })
        }
        if (!results.success && !results.duplicates.length && !results.failed) toast.info('Nothing to create')
      } finally {
        setLoading(false)
      }
    }

    // ── Supplier quick-add ───────────────────────────────────────────────────
    function handleQuickAddSupplierSuccess(newSupplier: { _id: string; name: string }) {
      setSuppliers(prev => [...prev, newSupplier])
      if (quickAddSupplierId) { updateProduct(quickAddSupplierId, { supplierId: newSupplier._id }); setQuickAddSupplierId(null) }
    }

    // ── Render ───────────────────────────────────────────────────────────────
    const totalItems    = products.length
    const totalVariants = products.reduce((s, p) => s + p.variants.length, 0)
    const totalStock    = products.reduce((s, p) => s + p.variants.reduce((vs, v) => vs + (Number(v.stock) || 0), 0), 0)

    return (
      <div className="space-y-3">
        {/* Dialog-mode branch selector */}
        {!isControlled && (
          <div className="pb-1">
            <label className="text-xs font-medium text-muted-foreground">Create items in branch</label>
            {internalBranches.length <= 1 ? (
              <div className="mt-1 flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-medium text-muted-foreground">
                {internalBranches[0]?.name || 'No branch available'}
              </div>
            ) : (
              <select
                value={internalSelectedBranchId}
                onChange={e => setInternalSelectedBranchId(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                disabled={loading}
              >
                <option value="">Select branch…</option>
                {internalBranches.map(b => (
                  <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Product Cards */}
        <div className="space-y-3">
          {products.map((product, index) => (
            <ProductCard
              key={product.id}
              product={product}
              index={index}
              totalCards={products.length}
              loading={loading}
              categories={categories}
              suppliers={suppliers}
              productSearchResults={productSearchResults}
              openNamePopover={openNamePopover}
              openCategoryPopover={openCategoryPopover}
              openSupplierPopover={openSupplierPopover}
              categorySearch={categorySearch[product.id] || ''}
              creatingCategory={!!creatingCategory[product.id]}
              openDescriptionId={openDescriptionId}
              openImagePanelKey={openImagePanelKey}
              fileInputRefs={fileInputRefs}
              onToggleCollapse={() => toggleCollapse(product.id)}
              onRemoveCard={() => removeCard(product.id)}
              onUpdateProduct={u => updateProduct(product.id, u)}
              onClearProductErrors={() => clearProductErrors(product.id)}
              onAddVariant={() => addVariant(product.id)}
              onDuplicateVariant={vid => duplicateVariant(product.id, vid)}
              onRemoveVariant={vid => removeVariant(product.id, vid)}
              onUpdateVariant={(vid, u) => updateVariant(product.id, vid, u)}
              onClearVariantErrors={vid => clearVariantErrors(product.id, vid)}
              onAddLot={vid => addVariantLot(product.id, vid)}
              onRemoveLot={(vid, lid) => removeVariantLot(product.id, vid, lid)}
              onUpdateLot={(vid, lid, f, v) => updateVariantLot(product.id, vid, lid, f, v)}
              onUploadImages={(vid, files) => uploadImages(product.id, vid, files)}
              onRemoveImage={(vid, i) => removeImage(product.id, vid, i)}
              onSearchProducts={fetchProductSearch}
              onSetOpenNamePopover={setOpenNamePopover}
              onSetOpenCategoryPopover={setOpenCategoryPopover}
              onSetOpenSupplierPopover={setOpenSupplierPopover}
              onSetCategorySearch={(s) => setCategorySearch(prev => ({ ...prev, [product.id]: s }))}
              onCreateCategory={name => createCategory(product.id, name)}
              onSetOpenDescriptionId={setOpenDescriptionId}
              onSetOpenImagePanelKey={setOpenImagePanelKey}
              onOpenQuickAddSupplier={() => { setQuickAddSupplierId(product.id); setQuickAddSupplierOpen(true) }}
            />
          ))}
        </div>

        {/* Add Another Item */}
        <Button
          type="button"
          variant="outline"
          onClick={addCard}
          disabled={loading}
          className="w-full h-9 border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 hover:border-emerald-300 font-medium"
        >
          <Plus size={15} className="mr-1.5" />
          Add Another Item
        </Button>

        {/* Quick Add Supplier Dialog */}
        <QuickAddSupplierDialog
          open={quickAddSupplierOpen}
          onOpenChange={setQuickAddSupplierOpen}
          onSuccess={handleQuickAddSupplierSuccess}
        />

        {/* Dialog-mode footer */}
        {!isControlled && (
          <div className="flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <PackageCheck size={15} className="shrink-0 text-emerald-600" />
              <span className="font-medium text-foreground">{totalItems} item{totalItems !== 1 ? 's' : ''}</span>
              <span className="text-muted-foreground/50">·</span>
              <span>{totalVariants} variant{totalVariants !== 1 ? 's' : ''}</span>
              <span className="text-muted-foreground/50">·</span>
              <span>{totalStock} total stock</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={loading}
                onClick={() => { setProducts([createEmptyProduct()]); setOpenDescriptionId(null); setOpenImagePanelKey(null) }}
                className="h-8 text-sm text-rose-600 hover:bg-rose-50 hover:text-rose-700"
              >Clear All</Button>
              <Button type="button" size="sm" onClick={submitBatch} disabled={loading}
                className="h-8 flex-1 sm:flex-none sm:min-w-[160px] bg-emerald-600 text-white hover:bg-emerald-700"
              >
                {loading
                  ? <><Loader2 size={14} className="mr-1.5 animate-spin" />Saving…</>
                  : <>Save All Items ({totalItems})</>
                }
              </Button>
            </div>
          </div>
        )}
      </div>
    )
  }
)

// ── ProductCard ───────────────────────────────────────────────────────────────

interface ProductCardProps {
  product: ProductCardState
  index: number
  totalCards: number
  loading: boolean
  categories: string[]
  suppliers: { _id: string; name: string }[]
  productSearchResults: SearchProduct[]
  openNamePopover: string | null
  openCategoryPopover: string | null
  openSupplierPopover: string | null
  /** Current live search text for this card's category combobox */
  categorySearch: string
  creatingCategory: boolean
  /** Which product card has its Description panel open (accordion) */
  openDescriptionId: string | null
  /** Which variant image panel is open: `${productId}::${variantId}` or null */
  openImagePanelKey: string | null
  fileInputRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>
  onToggleCollapse: () => void
  onRemoveCard: () => void
  onUpdateProduct: (u: Partial<ProductCardState>) => void
  onClearProductErrors: () => void
  onAddVariant: () => void
  onDuplicateVariant: (variantId: string) => void
  onRemoveVariant: (variantId: string) => void
  onUpdateVariant: (variantId: string, u: Partial<ProductVariant>) => void
  onClearVariantErrors: (variantId: string) => void
  onAddLot: (variantId: string) => void
  onRemoveLot: (variantId: string, lotId: string) => void
  onUpdateLot: (variantId: string, lotId: string, field: keyof InitialLot, value: string | number) => void
  onUploadImages: (variantId: string, files: FileList | File[]) => void
  onRemoveImage: (variantId: string, index: number) => void
  onSearchProducts: (q: string) => void
  onSetOpenNamePopover: (id: string | null) => void
  onSetOpenCategoryPopover: (id: string | null) => void
  onSetOpenSupplierPopover: (id: string | null) => void
  onSetCategorySearch: (s: string) => void
  onCreateCategory: (name: string) => void
  onSetOpenDescriptionId: (id: string | null) => void
  onSetOpenImagePanelKey: (key: string | null) => void
  onOpenQuickAddSupplier: () => void
}

function ProductCard({
  product, index, totalCards, loading,
  categories, suppliers, productSearchResults,
  openNamePopover, openCategoryPopover, openSupplierPopover,
  categorySearch, creatingCategory,
  openDescriptionId, openImagePanelKey,
  fileInputRefs,
  onToggleCollapse, onRemoveCard, onUpdateProduct, onClearProductErrors,
  onAddVariant, onDuplicateVariant, onRemoveVariant, onUpdateVariant, onClearVariantErrors,
  onAddLot, onRemoveLot, onUpdateLot,
  onUploadImages, onRemoveImage, onSearchProducts,
  onSetOpenNamePopover, onSetOpenCategoryPopover, onSetOpenSupplierPopover,
  onSetCategorySearch, onCreateCategory,
  onSetOpenDescriptionId, onSetOpenImagePanelKey,
  onOpenQuickAddSupplier,
}: ProductCardProps) {
  const hasErrors    = Object.keys(product.errors).length > 0
  const isDuplicate  = product.duplicate && !hasErrors
  const supplierName = suppliers.find(s => s._id === product.supplierId)?.name ?? ''
  const descOpen     = openDescriptionId === product.id
  const hasDesc      = !!(product.description || '').trim()

  const varCount   = product.variants.length
  const totalStock = product.variants.reduce((s, v) => s + (Number(v.stock) || 0), 0)
  const totalBuy   = product.variants.reduce((s, v) => s + (Number(v.buyingPrice) || 0) * (Number(v.stock) || 0), 0)

  // Category combobox: filter by live search
  const catQuery    = categorySearch.trim().toLowerCase()
  const filteredCats = catQuery
    ? categories.filter(c => c.toLowerCase().includes(catQuery))
    : categories
  const showCreateCat = catQuery.length >= 1 && !categories.some(c => c.toLowerCase() === catQuery)

  function toggleDescription() {
    onSetOpenDescriptionId(descOpen ? null : product.id)
  }

  return (
    <Card className={cn(
      'border transition-colors',
      hasErrors   && 'border-red-300 bg-red-50/40',
      isDuplicate && 'border-orange-300 bg-orange-50/40',
      !hasErrors && !isDuplicate && 'border-gray-200 hover:border-gray-300',
    )}>
      <CardContent className="p-0">
        {/* ── Card Header Bar ─────────────────────────────────────── */}
        <div
          className="flex cursor-pointer select-none items-center gap-2 border-b border-gray-100 px-3 py-2"
          onClick={onToggleCollapse}
        >
          <span className="shrink-0 rounded bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500">
            {index + 1}
          </span>
          <div className="flex flex-1 min-w-0 flex-wrap items-center gap-2">
            {product.productName
              ? <span className="truncate text-sm font-medium">{product.productName}</span>
              : <span className="text-sm italic text-muted-foreground">Unnamed product</span>
            }
            {product.collapsed && (
              <>
                <span className="text-xs text-muted-foreground/50">·</span>
                <span className="text-xs text-muted-foreground">{varCount} variant{varCount !== 1 ? 's' : ''}</span>
                <span className="text-xs text-muted-foreground/50">·</span>
                <span className="text-xs text-muted-foreground">{totalStock} pcs</span>
                {totalBuy > 0 && (
                  <>
                    <span className="text-xs text-muted-foreground/50">·</span>
                    <span className="text-xs text-muted-foreground">Est. Buy: {totalBuy.toLocaleString()}</span>
                  </>
                )}
              </>
            )}
            {hasErrors && (
              <span className="flex items-center gap-1 text-xs font-medium text-red-600">
                <AlertCircle size={11} />{Object.keys(product.errors).length} error{Object.keys(product.errors).length !== 1 ? 's' : ''}
              </span>
            )}
            {isDuplicate && (
              <span className="flex items-center gap-1 text-xs font-medium text-orange-600">
                <AlertCircle size={11} />Duplicate
              </span>
            )}
            {isDuplicate && product.existingId && onMergeDuplicate && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs text-orange-700 border-orange-300 hover:bg-orange-50"
                disabled={loading}
                onClick={e => {
                  e.stopPropagation()
                  onMergeDuplicate(product.existingId!, product)
                }}
              >
                <Merge size={11} className="mr-1" />
                Merge &amp; Count
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5" onClick={e => e.stopPropagation()}>
            {totalCards > 1 && (
              <Button
                type="button" variant="ghost" size="sm" onClick={onRemoveCard} disabled={loading}
                className="h-6 w-6 p-0 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                title="Remove item"
              >
                <Trash2 size={13} />
              </Button>
            )}
          </div>
          <span className="shrink-0 text-muted-foreground">
            {product.collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </span>
        </div>

        {/* ── Card Body ───────────────────────────────────────────── */}
        {!product.collapsed && (
          <div className="space-y-3 p-3">
            {hasErrors && (
              <Alert className="border-red-200 bg-red-50/60 px-3 py-2">
                <AlertCircle className="h-3 w-3" />
                <AlertDescription className="text-xs">{Object.values(product.errors).join(' · ')}</AlertDescription>
              </Alert>
            )}

            {/* ── Zone 1 — Product Details ─────────────────────── */}
            {/* Mobile: stacked. Desktop: 4-col grid (Name 2, Category 1, Supplier 1) */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">

              {/* Product Name — unified smart combobox */}
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs font-medium">
                  Product Name{product.errors.productName && <span className="ml-1 text-red-500">*</span>}
                </Label>
                <Popover
                  open={openNamePopover === product.id}
                  onOpenChange={open => { onSetOpenNamePopover(open ? product.id : null); if (!open) onSearchProducts('') }}
                >
                  <PopoverTrigger asChild>
                    <div className="relative">
                      <Input
                        value={product.productName}
                        onChange={e => {
                          onUpdateProduct({ productName: e.target.value, duplicate: false })
                          onSearchProducts(e.target.value)
                          onSetOpenNamePopover(e.target.value.length >= 1 ? product.id : null)
                          if (product.errors.productName) onClearProductErrors()
                        }}
                        onFocus={() => { if (product.productName.length >= 1) { onSetOpenNamePopover(product.id); onSearchProducts(product.productName) } }}
                        onKeyDown={e => { if (e.key === 'Escape') onSetOpenNamePopover(null) }}
                        disabled={loading}
                        placeholder="Type to search or create…"
                        className={cn('h-9 text-sm pr-7', product.errors.productName && 'border-red-500')}
                      />
                      <ChevronsUpDown size={13} className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-muted-foreground" />
                    </div>
                  </PopoverTrigger>
                  {/* w-[min(320px,90vw)] prevents the popover from clipping on narrow screens */}
                  <PopoverContent className="w-[min(360px,90vw)] p-0" align="start" onOpenAutoFocus={e => e.preventDefault()}>
                    <Command shouldFilter={false}>
                      <CommandList className="max-h-[min(260px,50vh)] overflow-y-auto overscroll-contain">
                        {productSearchResults.length === 0 ? (
                          product.productName.length >= 2 ? (
                            <CommandItem value={product.productName} onSelect={() => onSetOpenNamePopover(null)} className="text-xs italic text-muted-foreground">
                              <Plus size={12} className="mr-1.5 shrink-0" />Create &ldquo;{product.productName}&rdquo;
                            </CommandItem>
                          ) : (
                            <div className="px-3 py-2 text-xs text-muted-foreground">Type to search existing products</div>
                          )
                        ) : (
                          <CommandGroup>
                            <CommandItem
                              value={`__create__${product.productName}`}
                              onSelect={() => onSetOpenNamePopover(null)}
                              className="mb-0.5 border-b border-gray-100 text-xs italic text-muted-foreground"
                            >
                              <Plus size={12} className="mr-1.5 shrink-0" />Create &ldquo;{product.productName}&rdquo;
                            </CommandItem>
                            {productSearchResults.map(match => (
                              <CommandItem
                                key={match._id}
                                value={match._id}
                                onSelect={() => {
                                  onUpdateProduct({
                                    productName: match.productName, category: match.category,
                                    unit: match.unit || 'piece', lowStockThreshold: match.lowStockThreshold ?? 10,
                                    supplierId: match.supplierId, description: match.description || '',
                                    trackLots: match.trackLots || false, lotUnit: match.lotUnit || 'pieces',
                                  })
                                  if (product.variants.length > 0) {
                                    onUpdateVariant(product.variants[0].id, {
                                      brand: match.brand || '', model: match.model || '',
                                      variant: match.variant || '', buyingPrice: match.buyingPrice,
                                      sellingPrice: match.sellingPrice, wholeSale: match.wholeSale || 0,
                                    })
                                  }
                                  onClearProductErrors()
                                  onSetOpenNamePopover(null)
                                }}
                                className="text-xs"
                              >
                                <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
                                  <span className="truncate font-medium">{match.productName}</span>
                                  {/* Show brand · model · variant so the user can distinguish similar names */}
                                  {(match.brand || match.model || match.variant) && (
                                    <span className="truncate text-[11px] font-semibold text-foreground/70">
                                      {[match.brand, match.model, match.variant].filter(Boolean).join(' · ')}
                                    </span>
                                  )}
                                  <span className="truncate text-[11px] text-muted-foreground">
                                    {[match.category, match.barcode && `Barcode: ${match.barcode}`].filter(Boolean).join(' · ')}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground">
                                    Buy {match.buyingPrice.toLocaleString()} · Sell {match.sellingPrice.toLocaleString()}
                                    {match.stock !== undefined ? ` · Stock: ${match.stock}` : ''}
                                  </span>
                                </div>
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        )}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>

              {/* Category — search-or-create combobox */}
              <div className="space-y-1 sm:col-span-1">
                <Label className="text-xs font-medium">
                  Category{product.errors.category && <span className="ml-1 text-red-500">*</span>}
                </Label>
                <Popover
                  open={openCategoryPopover === product.id}
                  onOpenChange={open => {
                    onSetOpenCategoryPopover(open ? product.id : null)
                    if (!open) onSetCategorySearch('')
                  }}
                >
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline" role="combobox" type="button" disabled={loading}
                      className={cn('h-9 w-full justify-between text-xs font-normal', product.errors.category && 'border-red-500')}
                    >
                      <span className="truncate">{product.category || 'Select or create…'}</span>
                      <ChevronsUpDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[min(260px,90vw)] p-0" align="start" onOpenAutoFocus={e => e.preventDefault()}>
                    <Command shouldFilter={false}>
                      <CommandInput
                        placeholder="Search or type to create…"
                        className="h-9"
                        value={categorySearch}
                        onValueChange={onSetCategorySearch}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && showCreateCat) {
                            e.preventDefault()
                            onCreateCategory(categorySearch)
                          }
                          if (e.key === 'Escape') onSetOpenCategoryPopover(null)
                        }}
                      />
                      <CommandList className="max-h-[min(220px,45vh)] overflow-y-auto overscroll-contain">
                        {showCreateCat && (
                          <CommandGroup>
                            <CommandItem
                              value={`__create__${categorySearch}`}
                              onSelect={() => onCreateCategory(categorySearch)}
                              disabled={creatingCategory}
                              className="text-xs"
                            >
                              {creatingCategory
                                ? <Loader2 size={12} className="mr-1.5 shrink-0 animate-spin" />
                                : <Plus size={12} className="mr-1.5 shrink-0 text-emerald-600" />
                              }
                              <span>
                                {creatingCategory ? 'Creating…' : <>Create <strong>&ldquo;{categorySearch.trim()}&rdquo;</strong></>}
                              </span>
                            </CommandItem>
                          </CommandGroup>
                        )}
                        {filteredCats.length > 0 && (
                          <CommandGroup heading={catQuery ? 'Matches' : 'All categories'}>
                            {filteredCats.map(cat => (
                              <CommandItem
                                key={cat}
                                value={cat}
                                onSelect={() => {
                                  onUpdateProduct({ category: cat })
                                  if (product.errors.category) onClearProductErrors()
                                  onSetOpenCategoryPopover(null)
                                  onSetCategorySearch('')
                                }}
                                className="text-xs"
                              >
                                <Check className={cn('mr-2 h-3 w-3', product.category === cat ? 'opacity-100' : 'opacity-0')} />
                                {cat}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        )}
                        {filteredCats.length === 0 && !showCreateCat && (
                          <CommandEmpty className="px-3 py-2 text-xs text-muted-foreground">
                            No categories found
                          </CommandEmpty>
                        )}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>

              {/* Supplier + quick-add */}
              <div className="space-y-1 sm:col-span-1">
                <Label className="text-xs font-medium">Supplier</Label>
                <div className="flex gap-1">
                  <Popover
                    open={openSupplierPopover === product.id}
                    onOpenChange={open => onSetOpenSupplierPopover(open ? product.id : null)}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline" role="combobox" type="button" disabled={loading}
                        className="h-9 min-w-0 flex-1 justify-between text-xs font-normal"
                      >
                        <span className="truncate">{supplierName || 'None'}</span>
                        <ChevronsUpDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[min(240px,90vw)] p-0" align="start">
                      <Command>
                        <CommandInput placeholder="Search…" className="h-9 text-xs" />
                        <CommandList className="max-h-[min(220px,45vh)] overflow-y-auto overscroll-contain">
                          <CommandEmpty className="px-3 py-2 text-xs text-muted-foreground">None</CommandEmpty>
                          <CommandGroup>
                            <CommandItem value="" onSelect={() => { onUpdateProduct({ supplierId: '' }); onSetOpenSupplierPopover(null) }} className="text-xs">
                              <Check className={cn('mr-2 h-3 w-3', !product.supplierId ? 'opacity-100' : 'opacity-0')} />None
                            </CommandItem>
                            {suppliers.map(s => (
                              <CommandItem key={s._id} value={s.name} onSelect={() => { onUpdateProduct({ supplierId: s._id }); onSetOpenSupplierPopover(null) }} className="text-xs">
                                <Check className={cn('mr-2 h-3 w-3', product.supplierId === s._id ? 'opacity-100' : 'opacity-0')} />{s.name}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                  <Button
                    type="button" variant="outline" size="icon" onClick={onOpenQuickAddSupplier} disabled={loading}
                    className="h-9 w-9 shrink-0 border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                    title="Add supplier"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>

            {/* ── Product-Level Secondary Fields ─────────────────── */}
            {/* Unit + Low Stock — 2-col on all screen sizes (they're short) */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs font-medium">
                  Unit{product.errors.unit && <span className="ml-1 text-red-500">*</span>}
                </Label>
                <Input
                  value={product.unit || ''}
                  onChange={e => { onUpdateProduct({ unit: e.target.value }); if (product.errors.unit) onClearProductErrors() }}
                  disabled={loading}
                  className={cn('h-9 text-sm', product.errors.unit && 'border-red-500')}
                  placeholder="piece"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium">Low Stock Alert</Label>
                <Input
                  type="number"
                  value={product.lowStockThreshold ?? ''}
                  onChange={e => onUpdateProduct({ lowStockThreshold: e.target.value as any })}
                  onFocus={e => e.target.select()}
                  disabled={loading}
                  className="h-9 text-sm"
                  placeholder="10"
                />
              </div>
            </div>

            {/* ── Description pill + collapsible panel ───────────── */}
            <div>
              <button
                type="button"
                aria-expanded={descOpen}
                onClick={toggleDescription}
                onKeyDown={e => { if (e.key === 'Escape' && descOpen) toggleDescription() }}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  descOpen
                    ? 'border-violet-300 bg-violet-100 text-violet-700'
                    : hasDesc
                    ? 'border-violet-200 bg-violet-50 text-violet-600 hover:bg-violet-100 hover:border-violet-300'
                    : 'border-violet-200 bg-violet-50 text-violet-500 hover:bg-violet-100 hover:border-violet-300',
                )}
              >
                <FileText size={11} />
                {descOpen
                  ? 'Description'
                  : hasDesc
                  ? <>Description <span className="text-violet-500">✓</span></>
                  : 'Description'
                }
                <ChevronDown size={11} className={cn('transition-transform', descOpen && 'rotate-180')} />
              </button>

              {descOpen && (
                <div
                  className="mt-2 rounded-lg border border-violet-100 bg-violet-50/30 p-2"
                  onClick={e => e.stopPropagation()}
                >
                  <Textarea
                    value={product.description || ''}
                    onChange={e => onUpdateProduct({ description: e.target.value })}
                    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onSetOpenDescriptionId(null) } }}
                    disabled={loading}
                    rows={2}
                    autoFocus
                    className="resize-none border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0"
                    placeholder="Optional product description…"
                  />
                </div>
              )}
            </div>

            {/* ── Lot tracking ────────────────────────────────────── */}
            <div className="rounded-lg border border-gray-200 bg-muted/30 p-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <Layers size={12} className="text-muted-foreground" />
                    <span className="text-xs font-semibold">Track individual lots / units</span>
                  </div>
                  <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">
                    Enable to track each roll, box, or carton separately.
                  </p>
                </div>
                <Switch checked={product.trackLots} onCheckedChange={checked => onUpdateProduct({ trackLots: checked })} disabled={loading} />
              </div>
              {product.trackLots && (
                <div className="mt-2 border-t border-gray-200 pt-2">
                  <Label className="text-[10px] text-muted-foreground">Base unit (sold individually)</Label>
                  <Input
                    value={product.lotUnit ?? ''}
                    onChange={e => onUpdateProduct({ lotUnit: e.target.value })}
                    placeholder="e.g. metres, pieces, kg"
                    disabled={loading}
                    className="mt-1 h-7 text-xs"
                  />
                </div>
              )}
            </div>

            {/* ── Zone 2 — Variants Table ──────────────────────────── */}
            <div className="border-t border-gray-100 pt-2">
              {/* Scroll wrapper: on mobile this lets the table scroll horizontally */}
              <div className="overflow-x-auto overscroll-x-contain -mx-3 px-3">
                {/* Column headers */}
                <div className={cn(
                  'mb-1 grid gap-1.5 px-1 min-w-[480px]',
                  product.trackLots
                    ? 'grid-cols-[1fr_1fr_1fr_1fr_1fr_1fr_44px]'
                    : 'grid-cols-[1fr_1fr_1fr_1fr_1fr_1fr_1fr_44px]',
                )}>
                  {(['Brand', 'Model', 'Variant', 'Buy', 'Sell', 'W/Sale'] as const).map(h => (
                    <span key={h} className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{h}</span>
                  ))}
                  {!product.trackLots && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Stock</span>
                  )}
                  <span className="text-right text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Del</span>
                </div>

                {/* Variant rows */}
                <div className="space-y-2">
                  {product.variants.map(variant => (
                    <VariantRow
                      key={variant.id}
                      variant={variant}
                      product={product}
                      loading={loading}
                      fileInputRefs={fileInputRefs}
                      canDelete={product.variants.length > 1}
                      openImagePanelKey={openImagePanelKey}
                      onUpdate={u => onUpdateVariant(variant.id, u)}
                      onClearErrors={() => onClearVariantErrors(variant.id)}
                      onDuplicate={() => onDuplicateVariant(variant.id)}
                      onDelete={() => onRemoveVariant(variant.id)}
                      onAddLot={() => onAddLot(variant.id)}
                      onRemoveLot={lid => onRemoveLot(variant.id, lid)}
                      onUpdateLot={(lid, f, v) => onUpdateLot(variant.id, lid, f, v)}
                      onUploadImages={files => onUploadImages(variant.id, files)}
                      onRemoveImage={i => onRemoveImage(variant.id, i)}
                      onAddNextVariant={onAddVariant}
                      onSetOpenImagePanelKey={onSetOpenImagePanelKey}
                    />
                  ))}
                </div>
              </div>

              <Button
                type="button" variant="outline" size="sm" onClick={onAddVariant} disabled={loading}
                className="mt-2 h-7 w-full gap-1 border-blue-200 bg-blue-50 text-xs text-blue-700 hover:bg-blue-100"
              >
                <Plus size={13} />Add Variant
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ── VariantRow ────────────────────────────────────────────────────────────────

interface VariantRowProps {
  variant: ProductVariant
  product: ProductCardState
  loading: boolean
  fileInputRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>
  canDelete: boolean
  /** Global accordion key — `${productId}::${variantId}` or null */
  openImagePanelKey: string | null
  onUpdate: (u: Partial<ProductVariant>) => void
  onClearErrors: () => void
  onDuplicate: () => void
  onDelete: () => void
  onAddLot: () => void
  onRemoveLot: (lotId: string) => void
  onUpdateLot: (lotId: string, field: keyof InitialLot, value: string | number) => void
  onUploadImages: (files: FileList | File[]) => void
  onRemoveImage: (index: number) => void
  onAddNextVariant: () => void
  onSetOpenImagePanelKey: (key: string | null) => void
}

function VariantRow({
  variant: v, product: p, loading, fileInputRefs, canDelete,
  openImagePanelKey,
  onUpdate, onClearErrors, onDuplicate, onDelete,
  onAddLot, onRemoveLot, onUpdateLot,
  onUploadImages, onRemoveImage, onAddNextVariant,
  onSetOpenImagePanelKey,
}: VariantRowProps) {
  const rowKey   = `${p.id}-${v.id}`
  const panelKey = `${p.id}::${v.id}`
  const imgOpen  = openImagePanelKey === panelKey
  const imgCount = v.images.length

  function toggleImages() {
    onSetOpenImagePanelKey(imgOpen ? null : panelKey)
  }

  const variantLabel = [v.brand, v.model, v.variant].filter(Boolean).join(' · ') || `Variant ${p.variants.indexOf(v) + 1}`

  return (
    <div className="rounded-md border border-gray-100 bg-white">
      {/* Input row — min-w matches the header min-w so columns stay aligned */}
      <div className={cn(
        'grid items-center gap-1.5 px-1.5 py-1 min-w-[480px]',
        p.trackLots
          ? 'grid-cols-[1fr_1fr_1fr_1fr_1fr_1fr_44px]'
          : 'grid-cols-[1fr_1fr_1fr_1fr_1fr_1fr_1fr_44px]',
        (v.errors.buyingPrice || v.errors.sellingPrice || v.errors.stock) && 'bg-red-50/60 rounded-t-md',
      )}>
        <Input value={v.brand} onChange={e => { onUpdate({ brand: e.target.value }); if (v.errors.brand) onClearErrors() }}
          disabled={loading} className={cn('h-7 text-xs', v.errors.brand && 'border-red-500')} placeholder="Brand"
        />
        <Input value={v.model} onChange={e => onUpdate({ model: e.target.value })}
          disabled={loading} className="h-7 text-xs" placeholder="Model"
        />
        <Input value={v.variant} onChange={e => onUpdate({ variant: e.target.value })}
          disabled={loading} className="h-7 text-xs" placeholder="Variant"
        />
        {/* Buy */}
        <Input type="number" step="0.01" value={v.buyingPrice || ''}
          onChange={e => { onUpdate({ buyingPrice: e.target.value as any }); if (v.errors.buyingPrice) onClearErrors() }}
          onFocus={e => e.target.select()} disabled={loading}
          className={cn('h-7 text-xs', v.errors.buyingPrice && 'border-red-500')} placeholder="0.00"
        />
        {/* Sell + margin badge */}
        <div className="flex flex-col gap-0.5">
          <Input type="number" step="0.01"
            value={p.trackLots && v.lotSize > 1 && v.lotContainerName ? (v.lotPrice || '') : (v.sellingPrice || '')}
            onChange={e => {
              if (p.trackLots && v.lotSize > 1 && v.lotContainerName) { onUpdate({ lotPrice: e.target.value as any }) }
              else { onUpdate({ sellingPrice: e.target.value as any }); if (v.errors.sellingPrice) onClearErrors() }
            }}
            onFocus={e => e.target.select()} disabled={loading}
            className={cn('h-7 text-xs', v.errors.sellingPrice && 'border-red-500')} placeholder="0.00"
          />
          {(v.buyingPrice > 0 || v.sellingPrice > 0) && (
            <MarginBadge buy={v.buyingPrice} sell={v.sellingPrice} />
          )}
        </div>
        {/* W/Sale */}
        <Input type="number" step="0.01" value={v.wholeSale || ''}
          onChange={e => onUpdate({ wholeSale: e.target.value as any })}
          onFocus={e => e.target.select()} disabled={loading} className="h-7 text-xs" placeholder="0.00"
        />
        {/* Stock */}
        {!p.trackLots && (
          <Input type="number" value={v.stock || ''}
            onChange={e => { onUpdate({ stock: e.target.value as any }); if (v.errors.stock) onClearErrors() }}
            onFocus={e => e.target.select()}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onAddNextVariant() } }}
            disabled={loading} className={cn('h-7 text-xs', v.errors.stock && 'border-red-500')} placeholder="0"
          />
        )}
        {/* Delete */}
        <div className="flex justify-end">
          {canDelete && (
            <button type="button" onClick={onDelete} disabled={loading} title="Remove variant"
              className="rounded p-1 text-rose-400 transition-colors hover:text-rose-600"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* ── Pill action bar beneath inputs ─────────────────────── */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-gray-100 px-1.5 py-1">
        {/* Image pill */}
        <button
          type="button"
          aria-expanded={imgOpen}
          onClick={toggleImages}
          onKeyDown={e => { if (e.key === 'Escape' && imgOpen) toggleImages() }}
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
            imgOpen
              ? 'border-sky-300 bg-sky-100 text-sky-700'
              : imgCount > 0
              ? 'border-sky-200 bg-sky-50 text-sky-600 hover:bg-sky-100 hover:border-sky-300'
              : 'border-sky-200 bg-sky-50 text-sky-600 hover:bg-sky-100 hover:border-sky-300',
          )}
        >
          <ImagePlus size={11} />
          {imgCount > 0 ? `Image (${imgCount})` : 'Image'}
          <ChevronDown size={10} className={cn('transition-transform', imgOpen && 'rotate-180')} />
        </button>

        {/* Duplicate pill */}
        <button
          type="button"
          onClick={onDuplicate}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-600 transition-colors hover:bg-amber-100 hover:border-amber-300 hover:text-amber-700 disabled:opacity-40"
        >
          <Copy size={11} />
          Duplicate
        </button>

        {/* Variant label — subtle, right-aligned */}
        <span className="ml-auto truncate text-[10px] text-muted-foreground/60" title={variantLabel}>
          {variantLabel}
        </span>
      </div>

      {/* ── Image panel (collapsible, inside the row boundary) ─── */}
      {imgOpen && (
        <div
          className="border-t border-blue-100 bg-blue-50/20 px-2 pb-2 pt-1.5 space-y-2"
          onClick={e => e.stopPropagation()}
        >
          {/* Drop zone */}
          <div
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); if (e.dataTransfer.files.length) onUploadImages(e.dataTransfer.files) }}
            onClick={() => fileInputRefs.current[rowKey]?.click()}
            className="cursor-pointer rounded-md border-2 border-dashed border-blue-200 bg-white p-3 text-center transition-colors hover:border-blue-300"
          >
            <div className="flex flex-col items-center gap-1 text-xs text-muted-foreground">
              <ImagePlus className="h-4 w-4 text-blue-400" />
              <span>Drop or click to upload</span>
            </div>
          </div>
          <input
            ref={r => { fileInputRefs.current[rowKey] = r }}
            type="file" accept="image/*" multiple className="hidden"
            onChange={e => { if (e.target.files?.length) onUploadImages(e.target.files); e.target.value = '' }}
          />
          {/* Image previews */}
          {v.images.length > 0 && (
            <div className="grid grid-cols-5 gap-1">
              {v.images.map((src, i) => (
                <div key={i} className="group relative aspect-square overflow-hidden rounded border border-gray-200 bg-white">
                  <ProductImage src={src} alt={`Image ${i + 1}`} size="lg" className="h-full w-full" />
                  <button
                    type="button" onClick={() => onRemoveImage(i)}
                    className="absolute right-0.5 top-0.5 rounded-full bg-black/60 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <X className="h-2 w-2" />
                  </button>
                  {i === 0 && (
                    <span className="absolute bottom-0.5 left-0.5 rounded bg-emerald-600 px-0.5 py-px text-[9px] font-semibold text-white">
                      Main
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Lot tracking extras ──────────────────────────────────── */}
      {p.trackLots && (
        <div className="border-t border-dashed border-gray-200 bg-muted/20 px-2 pb-2 pt-1.5 space-y-2">
          {/* Lot fields: 2-col on mobile, 4-col on sm+ */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground">Container name</span>
              <Input value={v.lotContainerName ?? ''} onChange={e => onUpdate({ lotContainerName: e.target.value })} placeholder="e.g. box, roll" disabled={loading} className="h-7 text-xs" />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground">{p.lotUnit || 'units'} per {v.lotContainerName || 'container'}</span>
              <Input type="number" min="1" step="any" value={v.lotSize ?? 1} onChange={e => onUpdate({ lotSize: e.target.value as any })} onFocus={e => e.target.select()} disabled={loading} className="h-7 text-xs" />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground">Price per {p.lotUnit || 'unit'}</span>
              <Input type="number" step="0.01" value={v.sellingPrice || ''} onChange={e => onUpdate({ sellingPrice: e.target.value as any })} onFocus={e => e.target.select()} disabled={loading} className="h-7 text-xs" />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground">Price per {v.lotContainerName || 'container'}</span>
              <Input type="number" step="0.01" value={v.lotPrice ?? 0} onChange={e => onUpdate({ lotPrice: e.target.value as any })} onFocus={e => e.target.select()} disabled={loading} className="h-7 text-xs" />
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Opening lots <span className="normal-case font-normal">(optional)</span>
              </span>
              {v.initialLots.length > 0 && (
                <span className="text-[10px] text-muted-foreground">
                  Total: {v.initialLots.reduce((s, l) => s + (Number(l.quantity) || 0), 0)} {p.lotUnit}
                </span>
              )}
            </div>
            {v.initialLots.map((lot, li) => (
              <div key={lot.id} className="grid grid-cols-12 items-center gap-1.5">
                <div className="col-span-7">
                  <Input value={lot.label} onChange={e => onUpdateLot(lot.id, 'label', e.target.value)} placeholder={`e.g. ${v.lotContainerName || 'Batch'} ${li + 1}`} disabled={loading} className="h-7 text-xs" />
                </div>
                <div className="col-span-4">
                  <Input type="number" min="0" step="any" value={lot.quantity || ''} onChange={e => onUpdateLot(lot.id, 'quantity', parseFloat(e.target.value) || 0)} onFocus={e => e.target.select()} placeholder="0" disabled={loading} className="h-7 text-xs" />
                </div>
                <div className="col-span-1 flex justify-end">
                  <button type="button" onClick={() => onRemoveLot(lot.id)} disabled={loading} className="p-0.5 text-rose-400 hover:text-rose-600">
                    <X size={12} />
                  </button>
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={onAddLot} disabled={loading} className="h-7 w-full border-dashed text-xs gap-1">
              <Plus size={12} />{v.initialLots.length === 0 ? 'Add opening lot' : 'Add another lot'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
