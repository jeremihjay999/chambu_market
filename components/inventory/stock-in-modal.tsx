'use client'

import { useState, useEffect } from 'react'
import { useBranchStore } from '@/lib/branch-store'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { Badge } from '@/components/ui/badge'
import { Plus, Trash2, Package, Check, ChevronsUpDown, Layers, ChevronDown, ChevronUp, AlertCircle, ArrowDownToLine, ExternalLink, PackagePlus, Loader2, RefreshCw, ChevronRight, StickyNote } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard'
import { openInventoryPopout } from '@/components/inventory/popout/open-popout'
import { emitInventoryEvent } from '@/lib/inventory-events'
import { QuickAddSupplierDialog } from '@/components/suppliers/quick-add-supplier-dialog'

interface Supplier {
  _id: string
  name: string
}

interface ProductMeta {
  _id: string
  productName: string
  brand?: string
  variant?: string
  model?: string
  trackLots?: boolean
  lotUnit?: string
  lotContainerName?: string
  lotSize?: number
  lotPrice?: number
  // Extended for auto-fill and stock preview
  buyingPrice?: number
  stock?: number
}

interface LotEntry {
  label: string
  quantity: number
}

interface StockInItem {
  productId: string
  productName: string
  quantity: number
  unitCost: number
  // lot fields — only populated when the chosen product has trackLots===true
  lotsExpanded: boolean
  lots: LotEntry[]
  // container mode — when product has lotContainerName + lotSize configured
  containerCount: number  // how many containers the user says they're receiving
  // UI: briefly highlight this row when quantity was bumped due to duplicate pick
  highlighted?: boolean
}

interface Branch {
  _id: string
  name: string
  code: string
  status?: string
}

interface StockInModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
  /** Products already loaded by the parent page — skips the duplicate fetch. */
  initialProducts?: ProductMeta[]
  /** Pop-out window: render the body inside InlinePanel instead of a Dialog. */
  inline?: boolean
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Generate a fresh SI-YYYYMMDD-XXXX reference number. */
function generateAutoRef(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase()
  return `SI-${y}${m}${d}-${rand}`
}

/** Format a number as KSh with thousands separators. */
function fmtKsh(n: number): string {
  if (n === 0) return 'KSh 0'
  return `KSh ${n.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}

const LAST_SUPPLIER_KEY = 'stock-in-last-supplier'

export function StockInModal({ open, onOpenChange, onSuccess, initialProducts, inline }: StockInModalProps) {
  const [suppliers, setSuppliers]           = useState<Supplier[]>([])
  const [products, setProducts]             = useState<ProductMeta[]>([])
  const [supplierId, setSupplierId]         = useState('')
  const [supplierOpen, setSupplierOpen]     = useState(false)
  const [quickAddSupplierOpen, setQuickAddSupplierOpen] = useState(false)
  // Advance linking: if supplier has outstanding prepaid receipts, user can link to one
  const [advanceReceipts, setAdvanceReceipts] = useState<Array<{ _id: string; receiptNumber: string; totalCost: number; paymentMethod?: string; bankProviderName?: string; customMethodName?: string; paidAt?: string }>>([])
  const [linkedAdvanceId, setLinkedAdvanceId] = useState('')

  // Variance handling (when goods total ≠ advance amount)
  type VarianceAction = 'none' | 'payable' | 'pay_now' | 'refund' | 'credit'
  const [varianceAction, setVarianceAction]   = useState<VarianceAction>('none')
  const [varPayMethod,   setVarPayMethod]     = useState('cash')
  const [varBankId,      setVarBankId]        = useState('')
  const [varPayRef,      setVarPayRef]        = useState('')
  const [reference, setReference]           = useState('')
  const [notes, setNotes]                   = useState('')
  const [notesOpen, setNotesOpen]           = useState(false)
  const [paymentStatus, setPaymentStatus]   = useState<'paid' | 'unpaid'>('paid')
  const [paymentMethod, setPaymentMethod]   = useState('cash')
  const [selectedBankId, setSelectedBankId]   = useState('')
  const [selectedCustomMethodId, setSelectedCustomMethodId] = useState('')
  const [paymentReference, setPaymentReference] = useState('')
  const [bankProviders, setBankProviders]   = useState<Array<{ _id: string; name: string }>>([])
  const [customMethods, setCustomMethods]   = useState<Array<{ _id: string; name: string }>>([])
  const [items, setItems]                   = useState<StockInItem[]>([
    { productId: '', productName: '', quantity: 1, unitCost: 0, lotsExpanded: false, lots: [], containerCount: 0 },
  ])
  const [productOpenStates, setProductOpenStates] = useState<Record<number, boolean>>({})
  const [submitting, setSubmitting]         = useState(false)
  const [loadingData, setLoadingData]       = useState(true)
  // Row highlight (flashes briefly when duplicate product is detected)
  const [highlightedRow, setHighlightedRow] = useState<number | null>(null)

  // Branch selection — explicit, never inferred from cookie
  const [branches, setBranches]             = useState<Branch[]>([])
  const [selectedBranchId, setSelectedBranchId] = useState('')

  // ── Dismissal guard ─────────────────────────────────────────────────────────
  // Blocks overlay-click / Escape close while the user has entered receiving
  // data or a submit is in flight. Reference-data state (suppliers, products,
  // banks, branches, popover flags) is intentionally excluded from dirty.
  const closeGuard = useUnsavedGuard({
    isDirty: () =>
      submitting ||
      supplierId !== '' ||
      linkedAdvanceId !== '' ||
      reference.trim() !== '' ||
      notes.trim() !== '' ||
      paymentStatus !== 'paid' ||
      paymentMethod !== 'cash' ||
      selectedBankId !== '' ||
      selectedCustomMethodId !== '' ||
      paymentReference.trim() !== '' ||
      varianceAction !== 'none' ||
      varBankId !== '' ||
      varPayRef.trim() !== '' ||
      items.length > 1 ||
      items.some(it =>
        it.productId !== '' ||
        it.quantity > 0 ||
        it.unitCost > 0 ||
        it.lots.length > 0 ||
        it.containerCount > 0
      ),
    isBusy: () => submitting,
    onClose: () => onOpenChange(false),
  })

  useEffect(() => {
    if (open) {
      fetchInitialData()
    } else {
      setSupplierId('')
      setSupplierOpen(false)
      setAdvanceReceipts([])
      setLinkedAdvanceId('')
      setVarianceAction('none')
      setVarPayMethod('cash')
      setVarBankId('')
      setVarPayRef('')
      setReference(generateAutoRef())
      setNotes('')
      setNotesOpen(false)
      setPaymentStatus('paid')
      setPaymentMethod('cash')
      setSelectedBankId('')
      setSelectedCustomMethodId('')
      setPaymentReference('')
      setItems([{ productId: '', productName: '', quantity: 1, unitCost: 0, lotsExpanded: false, lots: [], containerCount: 0 }])
      setProductOpenStates({})
      setHighlightedRow(null)
      setSelectedBranchId('')
    }
  }, [open])

  async function fetchInitialData() {
    try {
      setLoadingData(true)
      const [suppliersRes, productsRes, bankRes, customRes, branchesRes] = await Promise.all([
        fetch('/api/suppliers'),
        // Skip the product fetch when the parent page already has the full list —
        // avoids running the same expensive branch-scoped ProductInventory query twice.
        initialProducts && initialProducts.length > 0 ? null : fetch('/api/products'),
        fetch('/api/bank-providers'),
        fetch('/api/payment-methods'),
        fetch('/api/branches?status=active'),
      ])
      if (suppliersRes.ok) {
        const d = await suppliersRes.json()
        const loadedSuppliers: Supplier[] = d.suppliers || []
        setSuppliers(loadedSuppliers)
        // Restore last-used supplier (if still in list)
        try {
          const lastId = localStorage.getItem(LAST_SUPPLIER_KEY)
          if (lastId && loadedSuppliers.find(s => s._id === lastId)) {
            setSupplierId(lastId)
            fetchAdvancesForSupplier(lastId)
          }
        } catch {}
      }
      if (productsRes && productsRes.ok) {
        const d = await productsRes.json()
        setProducts(d.products || [])
      } else if (initialProducts && initialProducts.length > 0) {
        setProducts(initialProducts)
      }
      if (bankRes.ok) {
        const d = await bankRes.json()
        setBankProviders(d.providers || [])
      }
      if (customRes.ok) {
        const d = await customRes.json()
        setCustomMethods(d.methods || [])
      }
      if (branchesRes.ok) {
        const d = await branchesRes.json()
        const activeBranches: Branch[] = d.branches || []
        setBranches(activeBranches)

        // Pre-select: the branch store's current branch if valid, otherwise first branch
        const storeBranchId = useBranchStore.getState().currentBranchId

        const matchedStore = storeBranchId && activeBranches.find(b => b._id === storeBranchId)
        setSelectedBranchId(matchedStore ? storeBranchId : activeBranches[0]?._id || '')
      }
    } catch (error) {
      toast.error('Failed to load data')
      console.error(error)
    } finally {
      setLoadingData(false)
    }
  }

  function formatProductName(p: ProductMeta) {
    return [p.brand, p.variant, p.model, p.productName].filter(Boolean).join(' › ')
  }

  function getProduct(id: string): ProductMeta | undefined {
    return products.find(p => p._id === id)
  }

  // ── Lot helpers ────────────────────────────────────────────────────────────

  /** Auto-generate N lot entries with default labels from a total quantity. */
  function autoGenerateLots(item: StockInItem): LotEntry[] {
    if (item.quantity <= 0) return []
    const product = getProduct(item.productId)
    // If product has container config, use container-based seeding
    if (product?.lotContainerName && product?.lotSize && product.lotSize > 1) {
      const containerName = product.lotContainerName
      const full = Math.floor(item.quantity / product.lotSize)
      const remainder = item.quantity % product.lotSize
      const rows: LotEntry[] = []
      for (let i = 1; i <= full; i++) {
        rows.push({ label: `${containerName} ${i}`, quantity: product.lotSize })
      }
      if (remainder > 0) {
        rows.push({ label: `${containerName} ${full + 1}`, quantity: remainder })
      }
      return rows
    }
    // Default: one lot covering the whole quantity
    return [{ label: 'Lot 1', quantity: item.quantity }]
  }

  /** Generate lot rows from a container count (e.g. "5 rolls" → 5 rows of lotSize each). */
  function generateContainerLots(itemIndex: number, count: number) {
    setItems(prev => prev.map((item, i) => {
      if (i !== itemIndex) return item
      const product = getProduct(item.productId)
      if (!product?.lotContainerName || !product?.lotSize || product.lotSize <= 1) return item
      const containerName = product.lotContainerName
      const lotSize = product.lotSize
      const rows: LotEntry[] = []
      for (let i = 1; i <= count; i++) {
        rows.push({ label: `${containerName} ${i}`, quantity: lotSize })
      }
      return {
        ...item,
        containerCount: count,
        lots: rows,
        quantity: count * lotSize,
      }
    }))
  }

  function addLotRow(itemIndex: number) {
    setItems(prev => prev.map((item, i) => {
      if (i !== itemIndex) return item
      const next = item.lots.length + 1
      return { ...item, lots: [...item.lots, { label: `Lot ${next}`, quantity: 0 }] }
    }))
  }

  function removeLotRow(itemIndex: number, lotIndex: number) {
    setItems(prev => prev.map((item, i) => {
      if (i !== itemIndex) return item
      return { ...item, lots: item.lots.filter((_, li) => li !== lotIndex) }
    }))
  }

  function updateLot(itemIndex: number, lotIndex: number, field: keyof LotEntry, value: string | number) {
    setItems(prev => prev.map((item, i) => {
      if (i !== itemIndex) return item
      return {
        ...item,
        lots: item.lots.map((lot, li) =>
          li === lotIndex ? { ...lot, [field]: value } : lot
        ),
      }
    }))
  }

  function toggleLotsExpanded(itemIndex: number) {
    setItems(prev => prev.map((item, i) => {
      if (i !== itemIndex) return item
      const willExpand = !item.lotsExpanded
      // When expanding for the first time with no lots defined, auto-seed one row
      const lots = willExpand && item.lots.length === 0
        ? autoGenerateLots(item)
        : item.lots
      return { ...item, lotsExpanded: willExpand, lots }
    }))
  }

  function lotsTotal(lots: LotEntry[]): number {
    return lots.reduce((s, l) => s + (Number(l.quantity) || 0), 0)
  }

  // ── Item helpers ───────────────────────────────────────────────────────────

  function addItem() {
    setItems(prev => [
      ...prev,
      { productId: '', productName: '', quantity: 1, unitCost: 0, lotsExpanded: false, lots: [], containerCount: 0 },
    ])
  }

  function removeItem(index: number) {
    if (items.length === 1) { toast.error('At least one item is required'); return }
    setItems(prev => prev.filter((_, i) => i !== index))
  }

  function updateItem(index: number, field: keyof StockInItem, value: any) {
    if (field === 'productId') {
      const product = products.find(p => p._id === value)
      if (!product) return

      // Duplicate detection: if this product is already in another row,
      // bump that row's quantity and highlight it instead of creating a dupe.
      const existingIdx = items.findIndex((it, ei) => ei !== index && it.productId === value)
      if (existingIdx !== -1) {
        const isEmptyRow = items[index].productId === ''
        setItems(prev => {
          const bumped = prev.map((it, bi) =>
            bi === existingIdx ? { ...it, quantity: it.quantity + 1 } : it
          )
          return isEmptyRow ? bumped.filter((_, ci) => ci !== index) : bumped
        })
        const targetIdx = existingIdx > index && isEmptyRow ? existingIdx - 1 : existingIdx
        setHighlightedRow(targetIdx)
        setTimeout(() => setHighlightedRow(null), 1200)
        setProductOpenStates(ps => ({ ...ps, [index]: false }))
        return
      }

      setItems(prev => prev.map((item, i) => {
        if (i !== index) return item
        // Catalog buyingPrice on container-configured cards (roll/box/carton)
        // is stored PER CONTAINER, but receiving works in base units. Seed the
        // per-unit cost (buyingPrice / lotSize) so receipt totals, catalog
        // buyingPrice writes, and sale-time COGS all stay on one unit basis.
        const isContainer = !!(product.lotContainerName && (product.lotSize || 0) > 1)
        const perUnitCost = product.buyingPrice && product.buyingPrice > 0
          ? (isContainer ? product.buyingPrice / (product.lotSize || 1) : product.buyingPrice)
          : item.unitCost
        return {
          ...item,
          productId:    value,
          productName:  formatProductName(product),
          unitCost:     perUnitCost,
          quantity:     item.quantity > 0 ? item.quantity : 1,
          lots:         [],
          containerCount: 0,
          lotsExpanded: product.trackLots === true,
        }
      }))
      return
    }

    setItems(prev => prev.map((item, i) => {
      if (i !== index) return item
      if (field === 'quantity') {
        const updated = { ...item, quantity: value }
        if (updated.lots.length === 1) {
          updated.lots = [{ ...updated.lots[0], quantity: value }]
        }
        return updated
      }
      return { ...item, [field]: value }
    }))
  }

  function handleQuickAddSupplierSuccess(newSupplier: { _id: string; name: string }) {
    setSuppliers(prev => [...prev, newSupplier])
    setSupplierId(newSupplier._id)
    fetchAdvancesForSupplier(newSupplier._id)
    try { localStorage.setItem(LAST_SUPPLIER_KEY, newSupplier._id) } catch {}
  }

  async function fetchAdvancesForSupplier(id: string) {
    if (!id) { setAdvanceReceipts([]); return }
    try {
      const res = await fetch(`/api/stock-receipts?status=prepaid&supplierId=${id}`)
      if (res.ok) {
        const data = await res.json()
        setAdvanceReceipts(data.receipts || [])
      }
    } catch { /* silently fail */ }
  }

  function calculateTotal() {
    return items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0)
  }

  // ── Validation ─────────────────────────────────────────────────────────────

  function validateLots(item: StockInItem): string | null {
    const product = getProduct(item.productId)
    if (!product?.trackLots) return null
    if (!item.lotsExpanded || item.lots.length === 0) return null // will auto-create one lot
    const total = lotsTotal(item.lots)
    if (total !== item.quantity) {
      return `Lot quantities sum to ${total} but received quantity is ${item.quantity}`
    }
    return null
  }

  // ── Submit ──────────────────────────────────────────────────────────────────

  async function handleSubmit() {
    if (!supplierId) { toast.error('Please select a supplier'); return }
    if (!selectedBranchId) { toast.error('Please select a branch'); return }

    const validItems = items.filter(item => item.productId && item.quantity > 0 && item.unitCost > 0)
    if (validItems.length === 0) { toast.error('Please add at least one valid item'); return }

    for (const item of validItems) {
      const err = validateLots(item)
      if (err) { toast.error(err); return }
    }

    setSubmitting(true)
    try {
      const isCustom = paymentMethod.startsWith('custom:')
      const normalizedMethod = isCustom ? 'custom' : paymentMethod
      const resolvedCustomId = isCustom ? paymentMethod.split(':')[1] : selectedCustomMethodId
      const resolvedCustomName = resolvedCustomId
        ? customMethods.find(m => m._id === resolvedCustomId)?.name || ''
        : ''
      const resolvedBankName = selectedBankId
        ? bankProviders.find(b => b._id === selectedBankId)?.name || ''
        : ''

      const payload = {
        branchId: selectedBranchId,
        supplierId,
        reference,
        notes,
        paymentStatus,
        paymentMethod: paymentStatus === 'paid' ? normalizedMethod : '',
        bankProviderId: paymentStatus === 'paid' && normalizedMethod === 'bank' ? selectedBankId : '',
        bankProviderName: paymentStatus === 'paid' && normalizedMethod === 'bank' ? resolvedBankName : '',
        customMethodId: paymentStatus === 'paid' && normalizedMethod === 'custom' ? resolvedCustomId : '',
        customMethodName: paymentStatus === 'paid' && normalizedMethod === 'custom' ? resolvedCustomName : '',
        paymentReference: paymentStatus === 'paid' ? paymentReference : '',
        items: validItems.map(item => {
          const product = getProduct(item.productId)
          const base = {
            productId: item.productId,
            quantity:  item.quantity,
            unitCost:  item.unitCost,
          }
          // Only send lots array for lot-tracked products when staff defined them
          if (product?.trackLots && item.lots.length > 0) {
            return { ...base, lots: item.lots }
          }
          return base
        }),
      }

      // If linked to an advance, use the receive endpoint instead
      const endpoint = linkedAdvanceId
        ? `/api/stock-receipts/${linkedAdvanceId}/receive`
        : '/api/inventory/stock-in'

      // Validate variance decision before submitting
      if (linkedAdvanceId) {
        const adv = advanceReceipts.find(a => a._id === linkedAdvanceId)
        if (adv) {
          const goodsTotal = calculateTotal()
          const variance   = goodsTotal - adv.totalCost
          if (Math.abs(variance) > 0.01 && varianceAction === 'none') {
            toast.error(
              variance > 0
                ? 'Goods cost more than the advance — choose how to handle the shortfall'
                : 'Goods cost less than the advance — choose what to do with the surplus'
            )
            setSubmitting(false)
            return
          }
          if (varianceAction === 'pay_now' && varPayMethod === 'bank' && !varBankId) {
            toast.error('Select a bank for the shortfall payment')
            setSubmitting(false)
            return
          }
          if (varianceAction === 'refund' && varPayMethod === 'bank' && !varBankId) {
            toast.error('Select a bank for the refund')
            setSubmitting(false)
            return
          }
        }
      }

      const isVarCustom   = varPayMethod.startsWith('custom:')
      const varNormMethod = isVarCustom ? 'custom' : varPayMethod
      const varCustomId   = isVarCustom ? varPayMethod.split(':')[1] : ''
      const varCustomName = varCustomId ? customMethods.find(m => m._id === varCustomId)?.name || '' : ''
      const varBankName   = varBankId   ? bankProviders.find(b => b._id === varBankId)?.name || ''   : ''

      const response = await fetch(endpoint, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    linkedAdvanceId
          ? JSON.stringify({
              branchId: selectedBranchId,
              items: validItems.map(item => ({
                productId: item.productId,
                quantity:  item.quantity,
                unitCost:  item.unitCost,
              })),
              notes,
              varianceAction,
              variancePaymentMethod:    varNormMethod,
              varianceBankProviderId:   varNormMethod === 'bank' ? varBankId   : '',
              varianceBankProviderName: varNormMethod === 'bank' ? varBankName : '',
              varianceCustomMethodId:   varNormMethod === 'custom' ? varCustomId   : '',
              varianceCustomMethodName: varNormMethod === 'custom' ? varCustomName : '',
              variancePaymentReference: varPayRef,
            })
          : JSON.stringify(payload),
      })

      if (response.ok) {
        const data = await response.json()
        if (linkedAdvanceId) {
          const varMsg = data.varianceAction === 'payable'  ? ` · shortfall KES ${Math.round(Math.abs(data.variance)).toLocaleString()} recorded as payable`
                       : data.varianceAction === 'pay_now'  ? ` · shortfall KES ${Math.round(Math.abs(data.variance)).toLocaleString()} paid`
                       : data.varianceAction === 'credit'   ? ` · KES ${Math.round(Math.abs(data.variance)).toLocaleString()} left as supplier credit`
                       : data.varianceAction === 'refund'   ? ` · KES ${Math.round(Math.abs(data.variance)).toLocaleString()} refunded`
                       : ''
          toast.success(`Goods received against advance ${data.receiptNumber}${varMsg}`)
        } else {
          const batchMsg = data.batchesCreated?.length
            ? ` (${data.batchesCreated.length} lot${data.batchesCreated.length !== 1 ? 's' : ''} created)`
            : ''
          const receiptMsg = data.receiptNumber ? ` · ${data.receiptNumber}` : ''
          const payMsg = data.paymentStatus === 'unpaid' ? ' · on credit' : ''
          const totalStr = fmtKsh(data.totalCost || calculateTotal())
          toast.success(`Received ${data.itemCount} item${data.itemCount !== 1 ? 's' : ''} — ${totalStr} from ${data.supplier}${batchMsg}${receiptMsg}${payMsg}`)
        }
        // Persist last-used supplier for next session
        try { if (supplierId) localStorage.setItem(LAST_SUPPLIER_KEY, supplierId) } catch {}
        emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'main' })
        onOpenChange(false)
        onSuccess()
      } else {
        const data = await response.json()
        toast.error(data.error || 'Failed to receive stock')
      }
    } catch (error) {
      toast.error('Error receiving stock')
      console.error(error)
    } finally {
      setSubmitting(false)
    }
  }

  // ── Validation hint ─────────────────────────────────────────────────────────
  const validItems = items.filter(i => i.productId && i.quantity > 0 && i.unitCost > 0)
  const canSubmit  = !submitting && supplierId !== '' && selectedBranchId !== '' && validItems.length > 0
  const validationHint =
    !supplierId        ? 'Select a supplier to continue' :
    !selectedBranchId  ? 'Select a branch to continue' :
    validItems.length === 0 ? 'Add at least one product with quantity and unit cost' :
    null

  // ── Reference placeholder helper ─────────────────────────────────────────
  function paymentReferencePlaceholder(): string {
    if (paymentMethod === 'mobile_money') return 'e.g. QJH7X2P3A (M-Pesa code)'
    if (paymentMethod === 'bank')         return 'Receipt / cheque no.'
    if (paymentMethod === 'card')         return 'Card receipt no. (optional)'
    return 'Reference (optional)'
  }

  // ── Total ─────────────────────────────────────────────────────────────────
  const grandTotal   = calculateTotal()
  const totalUnits   = validItems.reduce((s, i) => s + i.quantity, 0)

  // ── Render ──────────────────────────────────────────────────────────────────

  // Header uses Radix primitives, so it is only mounted in dialog mode; the
  // inline pop-out path supplies its own plain-text header via InlinePanel.
  const dialogHeader = (
    <DialogHeader>
      <div className="flex items-center gap-2">
        <DialogTitle className="flex items-center gap-2">
          <Package size={20} />
          Stock In
        </DialogTitle>
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto h-8 w-8"
          title="Detach this panel to a separate window"
          onClick={() => {
            openInventoryPopout('stock-in')
            // Detach intentionally bypasses the dismissal guard: the draft
            // persists and the pop-out window restores it.
            onOpenChange(false)
          }}
        >
          <ExternalLink size={14} />
        </Button>
      </div>
      <DialogDescription>
        Receive stock from a supplier and update inventory
      </DialogDescription>
    </DialogHeader>
  )

  const content = (
    <>
      {loadingData ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
          <Loader2 size={28} className="animate-spin text-emerald-500" />
          <span className="text-sm">Loading…</span>
        </div>
      ) : (

        // ── 2-column layout ───────────────────────────────────────────────────
        <div className="flex flex-col lg:flex-row gap-0 lg:gap-6 min-h-0">

          {/* ── LEFT: Main content (Branch + Products) ──────────────────────── */}
          <div className="flex-1 min-w-0 space-y-5 pb-24 lg:pb-6">

            {/* ── Receipt Details header row ─────────────────────────────────── */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">

              {/* Branch */}
              <div>
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Branch</Label>
                {branches.length <= 1 ? (
                  <div className="mt-1 flex items-center h-9 px-3 border rounded-md bg-muted text-sm font-medium text-foreground">
                    {branches[0]?.name || 'No branch'}
                  </div>
                ) : (
                  <select
                    value={selectedBranchId}
                    onChange={e => setSelectedBranchId(e.target.value)}
                    className="mt-1 w-full h-9 px-3 border rounded-md text-sm bg-background"
                  >
                    <option value="">Select branch…</option>
                    {branches.map(b => (
                      <option key={b._id} value={b._id}>{b.name}</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Supplier */}
              <div>
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Supplier *</Label>
                <div className="flex gap-1.5 mt-1">
                  <Popover open={supplierOpen} onOpenChange={setSupplierOpen}>
                    <PopoverTrigger asChild>
                      <Button variant="outline" role="combobox" aria-expanded={supplierOpen}
                        className="flex-1 justify-between h-9 text-sm" type="button">
                        <span className="truncate">
                          {supplierId
                            ? suppliers.find(s => s._id === supplierId)?.name || 'Select…'
                            : 'Select supplier…'}
                        </span>
                        <ChevronsUpDown className="ml-1.5 h-3.5 w-3.5 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[320px] p-0" align="start">
                      <Command>
                        <CommandInput placeholder="Search suppliers…" />
                        <CommandList>
                          <CommandEmpty>No supplier found.</CommandEmpty>
                          <CommandGroup>
                            {suppliers.map(s => (
                              <CommandItem key={s._id} value={s.name}
                                onSelect={() => {
                                  setSupplierId(s._id)
                                  setSupplierOpen(false)
                                  fetchAdvancesForSupplier(s._id)
                                  setLinkedAdvanceId('')
                                  try { localStorage.setItem(LAST_SUPPLIER_KEY, s._id) } catch {}
                                }}>
                                <Check className={cn('mr-2 h-4 w-4', supplierId === s._id ? 'opacity-100' : 'opacity-0')} />
                                {s.name}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                  <Button
                    type="button"
                    size="sm"
                    title="Add new supplier"
                    onClick={() => setQuickAddSupplierOpen(true)}
                    className="h-9 px-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 shrink-0"
                    variant="ghost"
                  >
                    <Plus size={15} />
                  </Button>
                </div>
              </div>

              {/* Reference */}
              <div>
                <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Invoice / Ref No.</Label>
                <div className="flex gap-1.5 mt-1">
                  <Input
                    id="reference"
                    value={reference}
                    onChange={e => setReference(e.target.value)}
                    placeholder="SI-20261223-XXXX"
                    className="h-9 text-sm flex-1 font-mono"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title="Generate a new reference number"
                    onClick={() => setReference(generateAutoRef())}
                    className="h-9 px-2 text-muted-foreground hover:text-foreground shrink-0"
                  >
                    <RefreshCw size={13} />
                  </Button>
                </div>
              </div>
            </div>

            {/* ── Advance linking ────────────────────────────────────────────── */}
            {advanceReceipts.length > 0 && (
              <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 space-y-2">
                <p className="text-xs font-medium text-purple-800 flex items-center gap-1.5">
                  <ArrowDownToLine size={12} />
                  This supplier has {advanceReceipts.length} outstanding advance{advanceReceipts.length !== 1 ? 's' : ''}. Apply these goods to one?
                </p>
                <select
                  value={linkedAdvanceId}
                  onChange={e => { setLinkedAdvanceId(e.target.value); setVarianceAction('none'); setVarPayMethod('cash'); setVarBankId(''); setVarPayRef('') }}
                  className="w-full h-9 px-3 border rounded-md text-sm bg-background"
                >
                  <option value="">No — create a new stock receipt</option>
                  {advanceReceipts.map(adv => (
                    <option key={adv._id} value={adv._id}>
                      {adv.receiptNumber} — KES {Math.round(adv.totalCost).toLocaleString()} advance
                    </option>
                  ))}
                </select>
                {linkedAdvanceId && (
                  <p className="text-xs text-purple-600">Goods received will be linked to this advance and marked as settled.</p>
                )}
              </div>
            )}

            {/* ── Advance variance decision ──────────────────────────────────── */}
            {linkedAdvanceId && (() => {
              const adv = advanceReceipts.find(a => a._id === linkedAdvanceId)
              if (!adv) return null
              const goodsTotal = calculateTotal()
              const variance   = goodsTotal - adv.totalCost
              const hasVariance = Math.abs(variance) > 0.01 && goodsTotal > 0

              function fmtAdv(n: number) {
                return `KES ${Math.round(Math.abs(n)).toLocaleString()}`
              }

              return (
                <div className="space-y-3">
                  <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-sm space-y-1">
                    <p className="font-medium text-purple-800 flex items-center gap-1.5">
                      <ArrowDownToLine size={14} />
                      No new payment — settled against advance {adv.receiptNumber}
                    </p>
                    <p className="text-xs text-purple-600">
                      Advance paid: {fmtAdv(adv.totalCost)}
                      {adv.paymentMethod === 'cash' ? ' · Cash'
                        : adv.paymentMethod === 'mobile_money' ? ' · M-Pesa'
                        : adv.bankProviderName ? ` · ${adv.bankProviderName}`
                        : adv.customMethodName ? ` · ${adv.customMethodName}`
                        : ''}
                    </p>
                  </div>
                  {hasVariance && (
                    <div className={`border rounded-lg p-3 space-y-3 ${variance > 0 ? 'bg-amber-50 border-amber-300' : 'bg-green-50 border-green-300'}`}>
                      {variance > 0 ? (
                        <>
                          <p className="text-sm font-semibold text-amber-800">Shortfall: {fmtAdv(variance)} more than the advance</p>
                          <p className="text-xs text-amber-700">How do you want to handle the extra {fmtAdv(variance)}?</p>
                          <div className="flex flex-col gap-2">
                            <label className="flex items-center gap-2 text-sm cursor-pointer">
                              <input type="radio" name="varAction" value="payable" checked={varianceAction === 'payable'} onChange={() => setVarianceAction('payable')} />
                              Record as payable — settle with supplier later
                            </label>
                            <label className="flex items-center gap-2 text-sm cursor-pointer">
                              <input type="radio" name="varAction" value="pay_now" checked={varianceAction === 'pay_now'} onChange={() => setVarianceAction('pay_now')} />
                              Pay now
                            </label>
                          </div>
                          {varianceAction === 'pay_now' && (
                            <div className="space-y-2 pt-1">
                              <select value={varPayMethod} onChange={e => { setVarPayMethod(e.target.value); setVarBankId('') }}
                                className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                                <option value="cash">Cash</option>
                                <option value="mobile_money">M-Pesa / Mobile Money</option>
                                <option value="card">Card</option>
                                {bankProviders.length > 0 && <option value="bank">Bank Transfer</option>}
                                {customMethods.map(m => <option key={m._id} value={`custom:${m._id}`}>{m.name}</option>)}
                              </select>
                              {varPayMethod === 'bank' && (
                                <select value={varBankId} onChange={e => setVarBankId(e.target.value)}
                                  className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                                  <option value="">Select bank…</option>
                                  {bankProviders.map(b => <option key={b._id} value={b._id}>{b.name}</option>)}
                                </select>
                              )}
                              <Input value={varPayRef} onChange={e => setVarPayRef(e.target.value)}
                                placeholder="M-Pesa code, receipt no." className="h-9 text-sm" />
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <p className="text-sm font-semibold text-green-800">Surplus: {fmtAdv(variance)} less than the advance</p>
                          <p className="text-xs text-green-700">The supplier has {fmtAdv(variance)} of yours. What should happen to it?</p>
                          <div className="flex flex-col gap-2">
                            <label className="flex items-center gap-2 text-sm cursor-pointer">
                              <input type="radio" name="varAction" value="credit" checked={varianceAction === 'credit'} onChange={() => setVarianceAction('credit')} />
                              Leave as supplier credit — apply to next order
                            </label>
                            <label className="flex items-center gap-2 text-sm cursor-pointer">
                              <input type="radio" name="varAction" value="refund" checked={varianceAction === 'refund'} onChange={() => setVarianceAction('refund')} />
                              Supplier refunded the difference
                            </label>
                          </div>
                          {varianceAction === 'refund' && (
                            <div className="space-y-2 pt-1">
                              <select value={varPayMethod} onChange={e => { setVarPayMethod(e.target.value); setVarBankId('') }}
                                className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                                <option value="cash">Cash</option>
                                <option value="mobile_money">M-Pesa / Mobile Money</option>
                                <option value="card">Card</option>
                                {bankProviders.length > 0 && <option value="bank">Bank Transfer</option>}
                                {customMethods.map(m => <option key={m._id} value={`custom:${m._id}`}>{m.name}</option>)}
                              </select>
                              {varPayMethod === 'bank' && (
                                <select value={varBankId} onChange={e => setVarBankId(e.target.value)}
                                  className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                                  <option value="">Select bank…</option>
                                  {bankProviders.map(b => <option key={b._id} value={b._id}>{b.name}</option>)}
                                </select>
                              )}
                              <Input value={varPayRef} onChange={e => setVarPayRef(e.target.value)}
                                placeholder="M-Pesa code, receipt no." className="h-9 text-sm" />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}

            {/* ── Products section ───────────────────────────────────────────── */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-foreground">Products</h3>
                <Button
                  type="button"
                  onClick={addItem}
                  size="sm"
                  className="h-8 gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-medium"
                  variant="ghost"
                >
                  <Plus size={14} />
                  Add Product
                </Button>
              </div>

              {/* Column headers */}
              <div className="hidden sm:grid grid-cols-12 gap-2 px-1">
                <span className="col-span-5 text-xs font-medium text-muted-foreground uppercase tracking-wide">Product</span>
                <span className="col-span-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Qty</span>
                <span className="col-span-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Unit Cost</span>
                <span className="col-span-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Total</span>
                <span className="col-span-1" />
              </div>

              {items.map((item, index) => {
                const product      = getProduct(item.productId)
                const isLotProduct = product?.trackLots === true
                const lotError     = validateLots(item)
                const sumLots      = lotsTotal(item.lots)
                const isHighlighted = highlightedRow === index
                // Stock preview: current → after receive
                const currentStock = product?.stock ?? null
                const afterStock   = currentStock !== null ? currentStock + item.quantity : null

                return (
                  <div
                    key={index}
                    className={cn(
                      'border rounded-lg p-3 space-y-3 transition-all duration-300',
                      isHighlighted
                        ? 'border-emerald-400 bg-emerald-50 shadow-sm'
                        : 'border-border bg-background hover:border-muted-foreground/30'
                    )}
                  >
                    {/* Row: product / qty / cost / total / delete */}
                    <div className="grid grid-cols-12 gap-2 items-start">
                      <div className="col-span-12 sm:col-span-5">
                        <Popover
                          open={productOpenStates[index] || false}
                          onOpenChange={o => setProductOpenStates(prev => ({ ...prev, [index]: o }))}>
                          <PopoverTrigger asChild>
                            <Button
                              variant="outline"
                              role="combobox"
                              aria-expanded={productOpenStates[index] || false}
                              className={cn(
                                'w-full justify-between h-9 text-sm font-normal',
                                !item.productId && 'text-muted-foreground'
                              )}
                              type="button"
                            >
                              {item.productId ? (() => {
                                const sel = products.find(p => p._id === item.productId)
                                if (!sel) return <span className="truncate">Select product…</span>
                                const sub = [sel.brand, sel.model, sel.variant].filter(Boolean).join(' · ')
                                return (
                                  <span className="flex flex-col items-start min-w-0 leading-tight text-left">
                                    <span className="truncate font-medium text-foreground w-full">{sel.productName}</span>
                                    {sub && <span className="truncate text-[11px] text-muted-foreground w-full">{sub}</span>}
                                  </span>
                                )
                              })() : <span className="truncate">Select product…</span>}
                              <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-50" />
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent className="w-[min(400px,90vw)] p-0" align="start">
                            <Command>
                              <CommandInput placeholder="Search by name, brand, barcode…" />
                              <CommandList className="max-h-[min(300px,50vh)] overflow-y-auto">
                                <CommandEmpty>No product found.</CommandEmpty>
                                <CommandGroup>
                                  {products.map(p => {
                                    const sub = [p.brand, p.model, p.variant].filter(Boolean).join(' · ')
                                    const isSelected = item.productId === p._id
                                    return (
                                      <CommandItem
                                        key={p._id}
                                        value={formatProductName(p)}
                                        onSelect={() => {
                                          updateItem(index, 'productId', p._id)
                                          setProductOpenStates(prev => ({ ...prev, [index]: false }))
                                        }}
                                        className="items-start gap-2 py-2"
                                      >
                                        <Check className={cn('mt-0.5 h-4 w-4 shrink-0', isSelected ? 'opacity-100 text-emerald-600' : 'opacity-0')} />
                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                          <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="truncate font-medium text-sm">{p.productName}</span>
                                            {p.trackLots && <Layers size={11} className="shrink-0 text-blue-500" />}
                                          </div>
                                          {sub && (
                                            <span className="truncate text-[11px] font-medium text-foreground/60">{sub}</span>
                                          )}
                                          <span className="truncate text-[11px] text-muted-foreground">
                                            {p.stock !== undefined ? `Stock: ${p.stock.toLocaleString()}` : ''}
                                            {p.buyingPrice ? `  ·  Cost: ${p.buyingPrice.toLocaleString()}` : ''}
                                          </span>
                                        </div>
                                      </CommandItem>
                                    )
                                  })}
                                </CommandGroup>
                              </CommandList>
                            </Command>
                          </PopoverContent>
                        </Popover>

                        {/* Stock preview badge */}
                        {item.productId && afterStock !== null && (
                          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                            <span className="font-medium">Stock:</span>
                            <span>{currentStock?.toLocaleString() ?? 0}</span>
                            <ChevronRight size={10} />
                            <span className="text-emerald-600 font-semibold">{afterStock.toLocaleString()}</span>
                          </div>
                        )}
                      </div>

                      <div className="col-span-4 sm:col-span-2">
                        <span className="sm:hidden text-xs text-muted-foreground mb-1 block">Qty</span>
                        <Input
                          type="number"
                          min="1"
                          value={item.quantity || ''}
                          onChange={e => updateItem(index, 'quantity', parseInt(e.target.value) || 0)}
                          onFocus={e => e.target.select()}
                          placeholder="1"
                          className="h-9 text-sm text-center"
                        />
                      </div>

                      <div className="col-span-4 sm:col-span-2">
                        <span className="sm:hidden text-xs text-muted-foreground mb-1 block">Unit Cost</span>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitCost || ''}
                          onChange={e => updateItem(index, 'unitCost', parseFloat(e.target.value) || 0)}
                          onFocus={e => e.target.select()}
                          placeholder="0.00"
                          className="h-9 text-sm"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-2">
                        <span className="sm:hidden text-xs text-muted-foreground mb-1 block">Total</span>
                        <div className="h-9 flex items-center px-3 border rounded-md bg-muted text-sm font-semibold tabular-nums">
                          {(item.quantity * item.unitCost).toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                        </div>
                      </div>

                      <div className="col-span-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeItem(index)}
                          disabled={items.length === 1}
                          className="h-9 w-9 p-0 text-muted-foreground/50 hover:text-red-600 hover:bg-red-50 rounded-md disabled:opacity-20"
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                    </div>

                    {/* Lot tracking section */}
                    {isLotProduct && item.productId && (
                      <div className="pt-2 border-t border-dashed">
                        {(!product?.lotContainerName || !product?.lotSize || product.lotSize <= 1) && (
                          <div className="flex items-center gap-2 py-1.5">
                            <span className="text-xs text-muted-foreground shrink-0">Container:</span>
                            <Input
                              key={`cn-${item.productId}`}
                              type="text"
                              placeholder="e.g. roll, box"
                              className="w-24 h-7 text-xs"
                              onBlur={async (e) => {
                                const val = e.target.value.trim()
                                if (!val) return
                                await fetch(`/api/products/${item.productId}`, {
                                  method: 'PUT',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ lotContainerName: val }),
                                })
                                fetchInitialData()
                              }}
                            />
                            <span className="text-xs text-muted-foreground shrink-0">Units/container:</span>
                            <Input
                              key={`ls-${item.productId}`}
                              type="number"
                              min="1"
                              placeholder="e.g. 90"
                              className="w-16 h-7 text-xs"
                              onBlur={async (e) => {
                                const val = parseInt(e.target.value) || 0
                                if (val <= 1) return
                                await fetch(`/api/products/${item.productId}`, {
                                  method: 'PUT',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ lotSize: val }),
                                })
                                fetchInitialData()
                              }}
                            />
                            <span className="text-[10px] text-muted-foreground ml-auto">Set once to enable container quick-fill</span>
                          </div>
                        )}

                        {product?.lotContainerName && product?.lotSize && product.lotSize > 1 && (
                          <div className="flex items-center gap-2 py-1.5">
                            <span className="text-xs text-muted-foreground shrink-0">Receiving</span>
                            <Input
                              type="number"
                              min="0"
                              value={item.containerCount || ''}
                              onChange={e => {
                                const count = parseInt(e.target.value) || 0
                                if (count > 0) {
                                  generateContainerLots(index, count)
                                } else {
                                  setItems(prev => prev.map((it, i) =>
                                    i === index ? { ...it, containerCount: 0, lots: [], quantity: 0 } : it
                                  ))
                                }
                              }}
                              onFocus={e => e.target.select()}
                              placeholder="0"
                              className="w-16 h-8 text-sm text-center"
                            />
                            <span className="text-xs text-muted-foreground">
                              {product.lotContainerName}{item.containerCount !== 1 ? 's' : ''}
                            </span>
                            {item.containerCount > 0 && (
                              <span className="text-xs text-muted-foreground">
                                = {item.containerCount * product.lotSize} {product.lotUnit || 'units'}
                              </span>
                            )}
                            <span className="text-[10px] text-muted-foreground ml-auto">
                              {product.lotSize} {product.lotUnit} per {product.lotContainerName}
                            </span>
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => toggleLotsExpanded(index)}
                          className="flex items-center gap-2 text-xs text-blue-600 hover:text-blue-800 transition-colors mt-1"
                        >
                          <Layers size={13} />
                          <span className="font-medium">Define individual lots</span>
                          <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                            {item.lots.length === 0
                              ? item.quantity > 0
                                ? `1 auto-lot of ${item.quantity} ${product?.lotUnit || 'units'}`
                                : `lot tracking enabled — enter quantity`
                              : `${item.lots.length} lot${item.lots.length !== 1 ? 's' : ''} — ${sumLots} / ${item.quantity || '?'} ${product?.lotUnit || 'units'}`}
                          </Badge>
                          {item.lotsExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </button>

                        {item.lotsExpanded && (
                          <div className="mt-3 space-y-2">
                            <div className="grid grid-cols-12 gap-2 text-xs text-muted-foreground px-1">
                              <span className="col-span-6">Lot label</span>
                              <span className="col-span-4">Quantity ({product?.lotUnit || 'units'})</span>
                              <span className="col-span-2" />
                            </div>
                            {item.lots.map((lot, li) => (
                              <div key={li} className="grid grid-cols-12 gap-2 items-center">
                                <div className="col-span-6">
                                  <Input
                                    value={lot.label}
                                    onChange={e => updateLot(index, li, 'label', e.target.value)}
                                    placeholder={`e.g. Roll ${li + 1}`}
                                    className="h-8 text-sm"
                                  />
                                </div>
                                <div className="col-span-4">
                                  <Input
                                    type="number"
                                    min="0"
                                    value={lot.quantity || ''}
                                    onChange={e => updateLot(index, li, 'quantity', parseFloat(e.target.value) || 0)}
                                    onFocus={e => e.target.select()}
                                    placeholder="0"
                                    className="h-8 text-sm"
                                  />
                                </div>
                                <div className="col-span-2 flex justify-end">
                                  <Button type="button" variant="ghost" size="sm"
                                    className="h-8 w-8 p-0 text-muted-foreground/50 hover:text-red-600 hover:bg-red-50"
                                    onClick={() => removeLotRow(index, li)}
                                    disabled={item.lots.length === 1}>
                                    <Trash2 size={13} />
                                  </Button>
                                </div>
                              </div>
                            ))}
                            <Button type="button" variant="outline" size="sm"
                              className="w-full h-8 text-xs border-dashed"
                              onClick={() => addLotRow(index)}>
                              <Plus size={13} className="mr-1" /> Add another lot
                            </Button>
                            {lotError ? (
                              <div className="flex items-center gap-1.5 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">
                                <AlertCircle size={12} /> {lotError}
                              </div>
                            ) : sumLots === item.quantity && item.lots.length > 0 ? (
                              <div className="flex items-center gap-1.5 text-xs text-green-600 bg-green-50 border border-green-200 rounded px-2 py-1.5">
                                <Check size={12} /> All {item.quantity} {product?.lotUnit || 'units'} accounted for across {item.lots.length} lot{item.lots.length !== 1 ? 's' : ''}
                              </div>
                            ) : null}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}

              {/* Products subtotal */}
              {validItems.length > 0 && (
                <div className="flex justify-end items-center gap-2 pt-1 pr-1 text-sm text-muted-foreground">
                  <span>{validItems.length} product{validItems.length !== 1 ? 's' : ''} · {totalUnits} units</span>
                </div>
              )}
            </div>

          </div>

          {/* ── RIGHT: Sticky Summary + Payment + Actions ────────────────────── */}
          <div className="hidden lg:flex flex-col w-80 xl:w-96 shrink-0 self-start sticky top-0 gap-4">

            {/* Payment card */}
            {!linkedAdvanceId && (
              <div className="border rounded-xl p-4 bg-card space-y-3 shadow-sm">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Payment</h3>

                {/* Paid / On Credit toggle */}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentStatus('paid')}
                    className={cn(
                      'flex-1 h-9 rounded-lg text-sm font-semibold transition-colors',
                      paymentStatus === 'paid'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    )}
                  >
                    Paid
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentStatus('unpaid')}
                    className={cn(
                      'flex-1 h-9 rounded-lg text-sm font-semibold transition-colors',
                      paymentStatus === 'unpaid'
                        ? 'bg-amber-500 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    )}
                  >
                    On Credit
                  </button>
                </div>

                {/* Payment method — only when Paid */}
                {paymentStatus === 'paid' && (
                  <div className="space-y-2.5">
                    <div>
                      <Label className="text-xs text-muted-foreground">Method</Label>
                      <select
                        value={paymentMethod}
                        onChange={e => {
                          setPaymentMethod(e.target.value)
                          setSelectedBankId('')
                          if (!e.target.value.startsWith('custom:')) setSelectedCustomMethodId('')
                        }}
                        className="w-full h-9 px-3 border rounded-md text-sm mt-1 bg-background"
                      >
                        <optgroup label="Standard Methods">
                          <option value="cash">Cash</option>
                          <option value="mobile_money">M-Pesa / Mobile Money</option>
                          <option value="card">Card</option>
                          {bankProviders.length > 0 && <option value="bank">Bank Transfer</option>}
                        </optgroup>
                        {customMethods.length > 0 && (
                          <optgroup label="Custom Methods">
                            {customMethods.map(m => (
                              <option key={m._id} value={`custom:${m._id}`}>{m.name}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>

                    {paymentMethod === 'bank' && (
                      <div>
                        <Label className="text-xs text-muted-foreground">Bank</Label>
                        <select
                          value={selectedBankId}
                          onChange={e => setSelectedBankId(e.target.value)}
                          className="w-full h-9 px-3 border rounded-md text-sm mt-1 bg-background"
                        >
                          <option value="">Select bank…</option>
                          {bankProviders.map(b => (
                            <option key={b._id} value={b._id}>{b.name}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Reference — contextual placeholder, hidden for cash */}
                    {paymentMethod !== 'cash' && (
                      <div>
                        <Label className="text-xs text-muted-foreground">Reference <span className="font-normal">(optional)</span></Label>
                        <Input
                          value={paymentReference}
                          onChange={e => setPaymentReference(e.target.value)}
                          placeholder={paymentReferencePlaceholder()}
                          className="mt-1 h-9 text-sm"
                        />
                      </div>
                    )}
                  </div>
                )}

                {paymentStatus === 'unpaid' && (
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Recorded as a payable. Settle later from the Payables section in Suppliers.
                  </p>
                )}
              </div>
            )}

            {/* Order summary card */}
            <div className="border rounded-xl p-4 bg-card space-y-3 shadow-sm">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Order Summary</h3>

              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between text-muted-foreground">
                  <span>Products</span>
                  <span className="font-medium text-foreground">{validItems.length}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Total units</span>
                  <span className="font-medium text-foreground">{totalUnits.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Payment</span>
                  <span>
                    {linkedAdvanceId ? (
                      <Badge className="bg-purple-100 text-purple-800 hover:bg-purple-100 text-xs">Via advance</Badge>
                    ) : paymentStatus === 'paid' ? (
                      <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 text-xs">Paid</Badge>
                    ) : (
                      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 text-xs">On Credit</Badge>
                    )}
                  </span>
                </div>
              </div>

              <div className="border-t pt-3">
                <div className="flex justify-between items-baseline">
                  <span className="text-sm font-medium text-muted-foreground">Total Cost</span>
                  <span className="text-2xl font-bold text-foreground tabular-nums">
                    {fmtKsh(grandTotal)}
                  </span>
                </div>
              </div>
            </div>

            {/* Notes — collapsed by default */}
            <div className="border rounded-xl bg-card shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setNotesOpen(v => !v)}
                className="w-full flex items-center justify-between px-4 py-3 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                <span className="flex items-center gap-2 font-medium">
                  <StickyNote size={14} />
                  {notes.trim() ? 'Notes' : 'Add a note'}
                  {notes.trim() && <span className="h-1.5 w-1.5 rounded-full bg-amber-400 ml-0.5" />}
                </span>
                {notesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {notesOpen && (
                <div className="px-4 pb-4">
                  <Textarea
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Delivery notes, lot references, discounts…"
                    rows={3}
                    className="text-sm resize-none"
                    // Focus without focus-scroll jumping (see stock-count notes fix)
                    ref={el => el?.focus({ preventScroll: true })}
                  />
                </div>
              )}
            </div>

            {/* Validation hint */}
            {validationHint && (
              <div className="flex items-center gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <AlertCircle size={13} className="shrink-0" />
                {validationHint}
              </div>
            )}

            {/* Action buttons */}
            <div className="space-y-2">
              <Button
                type="button"
                onClick={handleSubmit}
                disabled={!canSubmit}
                className={cn(
                  'w-full h-11 font-semibold text-sm gap-2 shadow-sm transition-all',
                  canSubmit
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'opacity-50 cursor-not-allowed bg-emerald-600 text-white'
                )}
              >
                {submitting ? (
                  <><Loader2 size={16} className="animate-spin" /> Receiving stock…</>
                ) : (
                  <><PackagePlus size={16} /> Receive Stock</>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => closeGuard.guardedOnOpenChange(false)}
                disabled={submitting}
                className="w-full h-9 text-sm bg-slate-100 hover:bg-slate-200 text-slate-700"
              >
                Cancel
              </Button>
            </div>

          </div>{/* end RIGHT */}
        </div>
      )}

      {/* ── Mobile sticky bottom bar ─────────────────────────────────────────── */}
      {!loadingData && (
        <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t bg-background/95 backdrop-blur-sm px-4 py-3 space-y-2">
          {validationHint && (
            <div className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
              <AlertCircle size={12} className="shrink-0" /> {validationHint}
            </div>
          )}
          <div className="flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="text-lg font-bold tabular-nums">{fmtKsh(grandTotal)}</div>
            </div>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={!canSubmit}
              className={cn(
                'h-11 px-6 font-semibold text-sm gap-2 shadow-sm',
                canSubmit
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'opacity-50 cursor-not-allowed bg-emerald-600 text-white'
              )}
            >
              {submitting ? (
                <><Loader2 size={15} className="animate-spin" /> Receiving…</>
              ) : (
                <><PackagePlus size={15} /> Receive Stock</>
              )}
            </Button>
          </div>
        </div>
      )}

      {/* Mobile: Payment + Notes in main flow (shown below products on small screens) */}
      {!loadingData && (
        <div className="lg:hidden mt-4 space-y-4">
          {!linkedAdvanceId && (
            <div className="border rounded-xl p-4 bg-card space-y-3">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Payment</h3>
              <div className="flex gap-2">
                <button type="button" onClick={() => setPaymentStatus('paid')}
                  className={cn('flex-1 h-9 rounded-lg text-sm font-semibold transition-colors',
                    paymentStatus === 'paid' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  )}>Paid</button>
                <button type="button" onClick={() => setPaymentStatus('unpaid')}
                  className={cn('flex-1 h-9 rounded-lg text-sm font-semibold transition-colors',
                    paymentStatus === 'unpaid' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  )}>On Credit</button>
              </div>
              {paymentStatus === 'paid' && (
                <div className="space-y-2.5">
                  <select value={paymentMethod} onChange={e => { setPaymentMethod(e.target.value); setSelectedBankId('') }}
                    className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                    <optgroup label="Standard Methods">
                      <option value="cash">Cash</option>
                      <option value="mobile_money">M-Pesa / Mobile Money</option>
                      <option value="card">Card</option>
                      {bankProviders.length > 0 && <option value="bank">Bank Transfer</option>}
                    </optgroup>
                    {customMethods.length > 0 && (
                      <optgroup label="Custom Methods">
                        {customMethods.map(m => <option key={m._id} value={`custom:${m._id}`}>{m.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                  {paymentMethod === 'bank' && (
                    <select value={selectedBankId} onChange={e => setSelectedBankId(e.target.value)}
                      className="w-full h-9 px-3 border rounded-md text-sm bg-background">
                      <option value="">Select bank…</option>
                      {bankProviders.map(b => <option key={b._id} value={b._id}>{b.name}</option>)}
                    </select>
                  )}
                  {paymentMethod !== 'cash' && (
                    <Input value={paymentReference} onChange={e => setPaymentReference(e.target.value)}
                      placeholder={paymentReferencePlaceholder()} className="h-9 text-sm" />
                  )}
                </div>
              )}
              {paymentStatus === 'unpaid' && (
                <p className="text-xs text-muted-foreground">Settle later from the Payables section in Suppliers.</p>
              )}
            </div>
          )}

          <div className="border rounded-xl bg-card overflow-hidden">
            <button type="button" onClick={() => setNotesOpen(v => !v)}
              className="w-full flex items-center justify-between px-4 py-3 text-sm text-muted-foreground hover:text-foreground">
              <span className="flex items-center gap-2 font-medium">
                <StickyNote size={14} />
                {notes.trim() ? 'Notes' : 'Add a note'}
                {notes.trim() && <span className="h-1.5 w-1.5 rounded-full bg-amber-400 ml-0.5" />}
              </span>
              {notesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            {notesOpen && (
              <div className="px-4 pb-4">
                <Textarea value={notes} onChange={e => setNotes(e.target.value)}
                  placeholder="Delivery notes, lot references, discounts…" rows={3}
                  className="text-sm resize-none"
                  // Focus without focus-scroll jumping (see stock-count notes fix)
                  ref={el => el?.focus({ preventScroll: true })}
                />
              </div>
            )}
          </div>
        </div>
      )}

      <QuickAddSupplierDialog
        open={quickAddSupplierOpen}
        onOpenChange={setQuickAddSupplierOpen}
        onSuccess={handleQuickAddSupplierSuccess}
      />
      {closeGuard.guardDialog}
    </>
  )

  // Pop-out window: render just the body content; PopoutShell provides the
  // InlinePanel frame with the matching title and close button.
  if (inline) {
    return <div className="w-full max-w-6xl mx-auto">{content}</div>
  }

  return (
    <Dialog open={open} onOpenChange={closeGuard.guardedOnOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        {dialogHeader}
        {content}
      </DialogContent>
    </Dialog>
  )
}
