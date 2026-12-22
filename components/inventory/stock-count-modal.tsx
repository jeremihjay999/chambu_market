'use client'

import { useState, useEffect, useRef } from 'react'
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
import { Badge } from '@/components/ui/badge'
import {
  ClipboardCheck,
  AlertTriangle,
  CheckCircle2,
  Layers,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
  PackageCheck,
  ExternalLink,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/hooks/use-auth'
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard'
import { clearDraft, draftKey, loadDraft, saveDraft, saveDraftDebounced } from '@/lib/drafts'
import { openInventoryPopout } from '@/components/inventory/popout/open-popout'
import { emitInventoryEvent } from '@/lib/inventory-events'

// ── Types ─────────────────────────────────────────────────────────────────────

interface Branch {
  _id: string
  name: string
  code: string
}

interface ProductMeta {
  _id: string
  productName: string
  category: string
  brand?: string
  variant?: string
  model?: string
  stock: number
  trackLots?: boolean
  lotUnit?: string
  lotSize?: number
  lotContainerName?: string
}

interface BatchRow {
  batchId: string
  lotId: string
  lotLabel: string
  systemQuantity: number   // what the DB says right now
  physicalQuantity: number // what staff count physically
  status: string
}

interface MigrationRow {
  id: string        // local key only
  label: string
  quantity: number
}

interface CountItem {
  productId: string
  productName: string
  systemStock: number
  physicalStock: number
  // lot fields
  isLotProduct: boolean
  lotUnit: string
  lotSize: number
  lotContainerName: string
  lotsExpanded: boolean
  batches: BatchRow[]
  batchesLoading: boolean
  // migration fields
  migrationMode: boolean
  migrationLots: MigrationRow[]
  // enable-lots-in-place fields (for products that never had trackLots)
  enableLotsMode: boolean
  pendingContainerName: string
  pendingLotUnit: string
  pendingLotSize: number
  needsProductPatch: boolean  // true when trackLots was enabled in-place here
}

interface StockCountModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
  /** Products already loaded by the parent page — skips the internal fetch when provided */
  initialProducts?: ProductMeta[]
  /** Pop-out window: render the body inside InlinePanel instead of a Dialog. */
  inline?: boolean
}

// ── Component ─────────────────────────────────────────────────────────────────

export function StockCountModal({ open, onOpenChange, onSuccess, initialProducts, inline }: StockCountModalProps) {
  const { user } = useAuth()

  const [branches, setBranches]           = useState<Branch[]>([])
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [products, setProducts]           = useState<ProductMeta[]>([])
  const [counts, setCounts]               = useState<CountItem[]>([])
  const [reason, setReason]               = useState('Weekly stock count')
  const [notes, setNotes]                 = useState('')
  const [submitting, setSubmitting]       = useState(false)
  const [loading, setLoading]             = useState(true)
  const [searchQuery, setSearchQuery]     = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')

  // ── Draft persistence ───────────────────────────────────────────────────────
  // Serializable subset of the count sheet; branch-bound so a draft is never
  // replayed against a different branch's stock list.
  const draftK = draftKey('stock-count')
  const draftAppliedRef = useRef(false)

  interface CountDraftRow {
    productId: string
    physicalStock: number
    migrationMode: boolean
    migrationLots: Array<{ id?: string; label: string; quantity: number }>
    needsProductPatch: boolean
    pendingContainerName: string
    pendingLotUnit: string
    pendingLotSize: number
    batches: Array<{ batchId: string; physicalQuantity: number }>
  }
  interface CountDraft {
    branchId: string
    reason: string
    notes: string
    rows: CountDraftRow[]
  }

  function toDraft(): CountDraft {
    return {
      branchId: selectedBranchId,
      reason,
      notes,
      rows: counts.map(c => ({
        productId: c.productId,
        physicalStock: c.physicalStock,
        migrationMode: c.migrationMode,
        migrationLots: c.migrationLots.map(l => ({ label: l.label, quantity: l.quantity })),
        needsProductPatch: c.needsProductPatch,
        pendingContainerName: c.pendingContainerName,
        pendingLotUnit: c.pendingLotUnit,
        pendingLotSize: c.pendingLotSize,
        batches: c.batches.map(b => ({ batchId: b.batchId, physicalQuantity: b.physicalQuantity })),
      })),
    }
  }

  // ── Dismissal guard ─────────────────────────────────────────────────────────
  // Blocks overlay-click / Escape close while counted quantities diverge from
  // system stock, migrations/lot edits are in progress, notes/reason were
  // edited, or a submit is in flight. Branch selection is prefilled, so it is
  // intentionally not treated as user input.
  const closeGuard = useUnsavedGuard({
    isDirty: () =>
      submitting ||
      reason !== 'Weekly stock count' ||
      notes.trim() !== '' ||
      counts.some(c =>
        productDiff(c) !== 0 ||
        (c.migrationMode && c.migrationLots.length > 0) ||
        c.needsProductPatch
      ),
    isBusy: () => submitting,
    onClose: () => {
      // Confirmed discard (or a clean close) — drop the persisted draft too.
      clearDraft(draftK)
      onOpenChange(false)
    },
  })

  // ── Draft restore (branch-validated, once per open) ──────────────────────────
  useEffect(() => {
    if (!open || loading || counts.length === 0 || draftAppliedRef.current) return
    const draft = loadDraft<CountDraft>(draftK)
    if (!draft) {
      draftAppliedRef.current = true
      return
    }
    // Branch not resolved yet — wait for it instead of guessing.
    if (!selectedBranchId) return
    draftAppliedRef.current = true
    if (draft.branchId !== selectedBranchId) {
      clearDraft(draftK) // stale draft from another branch — unusable here
      return
    }
    const byId = new Map(draft.rows.map(r => [r.productId, r]))
    let appliedCount = 0
    setCounts(prev =>
      prev.map(c => {
        const r = byId.get(c.productId)
        if (!r) return c
        appliedCount++
        return {
          ...c,
          physicalStock: r.physicalStock,
          migrationMode: r.migrationMode,
          migrationLots: r.migrationLots.map(l => ({ id: `lot-${Math.random().toString(36).slice(2)}`, label: l.label, quantity: l.quantity })),
          needsProductPatch: r.needsProductPatch,
          pendingContainerName: r.pendingContainerName,
          pendingLotUnit: r.pendingLotUnit,
          pendingLotSize: r.pendingLotSize,
          batches: Array.isArray(r.batches)
            ? c.batches.map(b => {
                const db = r.batches.find(x => x.batchId === b.batchId)
                return db ? { ...b, physicalQuantity: db.physicalQuantity } : b
              })
            : c.batches,
        }
      })
    )
    if (draft.reason) setReason(draft.reason)
    if (draft.notes) setNotes(draft.notes)
    if (appliedCount > 0) {
      toast.info('Restored your stock count draft', { description: `${appliedCount} counted item${appliedCount !== 1 ? 's' : ''} recovered.` })
    }
  }, [open, loading, counts.length, selectedBranchId])

  // Re-arm the restore pass on the next open.
  useEffect(() => {
    if (!open) draftAppliedRef.current = false
  }, [open])

  // ── Draft save (debounced while dirty) ─────────────────────────────────────
  useEffect(() => {
    const dirty =
      submitting ||
      reason !== 'Weekly stock count' ||
      notes.trim() !== '' ||
      counts.some(c =>
        productDiff(c) !== 0 ||
        (c.migrationMode && c.migrationLots.length > 0) ||
        c.needsProductPatch
      )
    if (!open) return
    if (dirty && !submitting) {
      saveDraftDebounced(draftK, toDraft())
    } else if (!dirty) {
      clearDraft(draftK)
    }
  }, [open, counts, reason, notes, submitting, selectedBranchId])

  // Flush the tail of a debounced save when the tab is closed/refreshed.
  useEffect(() => {
    const onLeave = () => saveDraft(draftK, toDraft())
    window.addEventListener('pagehide', onLeave)
    return () => window.removeEventListener('pagehide', onLeave)
  })

  useEffect(() => {
    if (open) {
      fetchBranches()
    } else {
      setCounts([])
      setReason('Weekly stock count')
      setNotes('')
      setSearchQuery('')
      setSelectedCategory('all')
      setSelectedBranchId('')
    }
  }, [open])

  // ── Data loading ───────────────────────────────────────────────────────────

  async function fetchBranches() {
    try {
      const res = await fetch('/api/branches?status=active')
      if (!res.ok) return
      const data = await res.json()
      const activeBranches: Branch[] = data.branches || []
      setBranches(activeBranches)
      // Pre-select from the branch store (single client truth), fall back to first branch
      const storeBranchId = useBranchStore.getState().currentBranchId
      const matched = storeBranchId && activeBranches.find(b => b._id === storeBranchId)
      const preselected = matched ? storeBranchId : activeBranches[0]?._id || ''
      setSelectedBranchId(preselected)
      // Fetch products once branch is known
      fetchProducts(preselected)
    } catch {
      toast.error('Failed to load branches')
    }
  }

  async function fetchProducts(branchId?: string) {
    const bid = branchId ?? selectedBranchId
    // If the parent already loaded products for this branch, use them directly
    // to avoid a redundant full-catalog fetch on every modal open.
    if (initialProducts && initialProducts.length > 0 && !branchId) {
      setProducts(initialProducts)
      setCounts(
        initialProducts.map(p => ({
          productId:    p._id,
          productName:  formatProductName(p),
          systemStock:  p.stock || 0,
          physicalStock: p.stock || 0,
          isLotProduct: p.trackLots === true,
          lotUnit:      p.lotUnit || 'units',
          lotSize:      (p as any).lotSize || 0,
          lotContainerName: (p as any).lotContainerName || '',
          lotsExpanded: false,
          batches:      [],
          batchesLoading: false,
          migrationMode: false,
          migrationLots: [],
          enableLotsMode: false,
          pendingContainerName: '',
          pendingLotUnit: '',
          pendingLotSize: 1,
          needsProductPatch: false,
        }))
      )
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const headers: Record<string, string> = {}
      if (bid) headers['X-Branch-Context'] = bid
      const res = await fetch('/api/products', { headers })
      if (!res.ok) throw new Error()
      const data = await res.json()
      const prods: ProductMeta[] = data.products || []
      setProducts(prods)
      setCounts(
        prods.map(p => ({
          productId:    p._id,
          productName:  formatProductName(p),
          systemStock:  p.stock || 0,
          physicalStock: p.stock || 0,
          isLotProduct: p.trackLots === true,
          lotUnit:      p.lotUnit || 'units',
          lotSize:      (p as any).lotSize || 0,
          lotContainerName: (p as any).lotContainerName || '',
          lotsExpanded: false,
          batches:      [],
          batchesLoading: false,
          migrationMode: false,
          migrationLots: [],
          enableLotsMode: false,
          pendingContainerName: '',
          pendingLotUnit: '',
          pendingLotSize: 1,
          needsProductPatch: false,
        }))
      )
    } catch {
      toast.error('Failed to load products')
    } finally {
      setLoading(false)
    }
  }

  async function fetchBatchesForProduct(productId: string, countIndex: number) {
    setCounts(prev => prev.map((c, i) =>
      i === countIndex ? { ...c, batchesLoading: true } : c
    ))
    try {
      const params = new URLSearchParams({ status: 'active,depleted' })
      if (selectedBranchId) params.set('branchId', selectedBranchId)
      const res = await fetch(`/api/products/${productId}/batches?${params.toString()}`)
      if (!res.ok) throw new Error()
      const data = await res.json()
      const batches: BatchRow[] = (data.batches || []).map((b: any) => ({
        batchId:          b._id,
        lotId:            b.lotId,
        lotLabel:         b.lotLabel || b.lotId,
        systemQuantity:   b.quantity,
        physicalQuantity: b.quantity,
        status:           b.status,
      }))

      // ── Migration mode: no batches exist yet ───────────────────────────────
      if (batches.length === 0) {
        setCounts(prev => prev.map((c, i) => {
          if (i !== countIndex) return c
          // Auto-seed rows from lotSize if configured
          const migrationLots = autoSeedMigrationRows(c)
          return {
            ...c,
            batches:        [],
            batchesLoading: false,
            migrationMode:  true,
            migrationLots,
          }
        }))
        return
      }

      setCounts(prev => prev.map((c, i) =>
        i === countIndex ? { ...c, batches, batchesLoading: false } : c
      ))
    } catch {
      toast.error('Failed to load lots')
      setCounts(prev => prev.map((c, i) =>
        i === countIndex ? { ...c, batchesLoading: false } : c
      ))
    }
  }

  function autoSeedMigrationRows(count: CountItem): MigrationRow[] {
    const stock    = count.systemStock
    const lotSize  = count.lotSize
    const name     = count.lotContainerName || 'Batch'
    if (stock <= 0) return [{ id: uid(), label: `${name} 1`, quantity: 0 }]
    if (!lotSize || lotSize <= 1) {
      // No container config — one row with full stock
      return [{ id: uid(), label: `${name} 1`, quantity: stock }]
    }
    const full      = Math.floor(stock / lotSize)
    const remainder = stock % lotSize
    const rows: MigrationRow[] = []
    for (let i = 1; i <= full; i++) {
      rows.push({ id: uid(), label: `${name} ${i}`, quantity: lotSize })
    }
    if (remainder > 0) {
      rows.push({ id: uid(), label: `${name} ${full + 1}`, quantity: remainder })
    }
    return rows
  }

  function uid() { return Math.random().toString(36).slice(2) }

  function addMigrationRow(countIndex: number) {
    setCounts(prev => prev.map((c, i) => {
      if (i !== countIndex) return c
      const next = c.migrationLots.length + 1
      return {
        ...c,
        migrationLots: [
          ...c.migrationLots,
          { id: uid(), label: `${c.lotContainerName || 'Batch'} ${next}`, quantity: 0 },
        ],
      }
    }))
  }

  function removeMigrationRow(countIndex: number, rowId: string) {
    setCounts(prev => prev.map((c, i) =>
      i !== countIndex ? c : { ...c, migrationLots: c.migrationLots.filter(r => r.id !== rowId) }
    ))
  }

  function updateMigrationRow(countIndex: number, rowId: string, field: 'label' | 'quantity', value: string) {
    setCounts(prev => prev.map((c, i) => {
      if (i !== countIndex) return c
      return {
        ...c,
        migrationLots: c.migrationLots.map(r =>
          r.id !== rowId ? r : {
            ...r,
            [field]: field === 'quantity' ? (parseFloat(value) || 0) : value,
          }
        ),
      }
    }))
  }

  function migrationTotal(lots: MigrationRow[]) {
    return lots.reduce((s, r) => s + (Number(r.quantity) || 0), 0)
  }

  function enableLotsForProduct(countIndex: number) {
    setCounts(prev => prev.map((c, i) =>
      i !== countIndex ? c : { ...c, enableLotsMode: true, lotsExpanded: true }
    ))
  }

  function confirmEnableLots(countIndex: number) {
    setCounts(prev => prev.map((c, i) => {
      if (i !== countIndex) return c
      if (!c.pendingLotUnit.trim()) {
        toast.error('Base unit is required')
        return c
      }
      // Switch to lot product + migration mode
      const updated: CountItem = {
        ...c,
        isLotProduct:      true,
        lotUnit:           c.pendingLotUnit.trim(),
        lotContainerName:  c.pendingContainerName.trim(),
        lotSize:           c.pendingLotSize > 0 ? c.pendingLotSize : 1,
        enableLotsMode:    false,
        migrationMode:     true,
        needsProductPatch: true,
        migrationLots:     autoSeedMigrationRows({
          ...c,
          lotUnit:          c.pendingLotUnit.trim(),
          lotContainerName: c.pendingContainerName.trim(),
          lotSize:          c.pendingLotSize > 0 ? c.pendingLotSize : 1,
        }),
      }
      return updated
    }))
  }

  function cancelEnableLots(countIndex: number) {
    setCounts(prev => prev.map((c, i) =>
      i !== countIndex ? c : {
        ...c,
        enableLotsMode: false,
        lotsExpanded: false,
        pendingContainerName: '',
        pendingLotUnit: '',
        pendingLotSize: 1,
      }
    ))
  }

  function updatePending(countIndex: number, field: 'pendingContainerName' | 'pendingLotUnit' | 'pendingLotSize', value: string) {
    setCounts(prev => prev.map((c, i) => {
      if (i !== countIndex) return c
      return {
        ...c,
        [field]: field === 'pendingLotSize' ? (parseFloat(value) || 1) : value,
      }
    }))
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  function formatProductName(p: ProductMeta) {
    return [p.brand, p.variant, p.model, p.productName].filter(Boolean).join(' › ')
  }

  function toggleLots(countIndex: number) {
    const item = counts[countIndex]
    if (!item.isLotProduct) return
    const willExpand = !item.lotsExpanded
    setCounts(prev => prev.map((c, i) =>
      i === countIndex ? { ...c, lotsExpanded: willExpand } : c
    ))
    // Lazy-load batches on first expand
    if (willExpand && item.batches.length === 0 && !item.batchesLoading) {
      fetchBatchesForProduct(item.productId, countIndex)
    }
  }

  function updatePhysicalCount(productId: string, value: number) {
    setCounts(prev => prev.map(c =>
      c.productId === productId ? { ...c, physicalStock: value } : c
    ))
  }

  function updateBatchPhysical(countIndex: number, batchId: string, value: number) {
    setCounts(prev => prev.map((c, i) => {
      if (i !== countIndex) return c
      const updatedBatches = c.batches.map(b =>
        b.batchId === batchId ? { ...b, physicalQuantity: value } : b
      )
      // Recompute physicalStock as the sum of all batch physicalQuantities
      const newPhysical = updatedBatches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)
      return { ...c, batches: updatedBatches, physicalStock: newPhysical }
    }))
  }

  function batchDiff(b: BatchRow) { return b.physicalQuantity - b.systemQuantity }

  function productDiff(c: CountItem) {
    if (c.migrationMode) return 0  // migration items don't show as adjustments
    if (c.isLotProduct && c.batches.length > 0) {
      return c.batches.reduce((s, b) => s + batchDiff(b), 0)
    }
    return c.physicalStock - c.systemStock
  }

  function diffColor(d: number) {
    if (d === 0) return 'text-green-600'
    if (d > 0)  return 'text-blue-600'
    return 'text-red-600'
  }

  function diffBadge(d: number) {
    if (d === 0) return <Badge className="bg-green-100 text-green-800 text-[10px]">Match</Badge>
    if (d > 0)  return <Badge className="bg-blue-100 text-blue-800 text-[10px]">+{d}</Badge>
    return <Badge className="bg-red-100 text-red-800 text-[10px]">{d}</Badge>
  }

  function totalAdjustments() {
    return counts.filter(c => productDiff(c) !== 0).length
  }

  function totalAbsDiff() {
    return counts.reduce((s, c) => s + Math.abs(productDiff(c)), 0)
  }

  // ── Submit ─────────────────────────────────────────────────────────────────

  async function handleSubmit() {
    const hasChanges = counts.some(c => productDiff(c) !== 0)
    const hasMigrations = counts.some(c => c.migrationMode && c.migrationLots.length > 0)

    if (!hasChanges && !hasMigrations) {
      toast.info('All counts match system stock. No adjustments needed.')
      onOpenChange(false)
      return
    }
    if (!reason.trim()) {
      toast.error('Please provide a reason for the stock count')
      return
    }

    if (!selectedBranchId) {
      toast.error('Please select a branch')
      return
    }

    // Validate migration items
    for (const c of counts) {
      if (!c.migrationMode) continue
      const total = migrationTotal(c.migrationLots)
      if (total !== c.systemStock) {
        toast.error(`${c.productName}: lots total ${total} but system stock is ${c.systemStock}. They must match exactly.`)
        return
      }
    }

    setSubmitting(true)
    try {
      // ── Step 1: run migrations first ───────────────────────────────────────
      const migrationItems = counts.filter(c => c.migrationMode && c.migrationLots.length > 0)
      for (const c of migrationItems) {
        // If trackLots was enabled in-place, PATCH the product first
        if (c.needsProductPatch) {
          const patchRes = await fetch(`/api/products/${c.productId}`, {
            method:  'PUT',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({
              trackLots:        true,
              lotUnit:          c.lotUnit,
              lotContainerName: c.lotContainerName,
              lotSize:          c.lotSize,
            }),
          })
          if (!patchRes.ok) {
            const d = await patchRes.json()
            throw new Error(d.error || `Failed to enable lot tracking for ${c.productName}`)
          }
        }

        const res = await fetch(`/api/products/${c.productId}/migrate-to-lots`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            lots: c.migrationLots
              .filter(r => r.quantity > 0)
              .map(r => ({ label: r.label.trim() || 'Batch', quantity: r.quantity })),
          }),
        })
        if (!res.ok) {
          const d = await res.json()
          throw new Error(d.error || `Failed to migrate ${c.productName}`)
        }
      }

      // ── Step 2: stock count for non-migration items only ───────────────────
      const countItems = counts.filter(c => !c.migrationMode && productDiff(c) !== 0)
      if (countItems.length > 0) {
        const payload = {
          branchId: selectedBranchId,
          reason,
          notes,
          counts: countItems.map(c => {
            const base = {
              productId:    c.productId,
              systemStock:  c.systemStock,
              physicalStock: c.physicalStock,
            }
            if (c.isLotProduct && c.batches.length > 0) {
              return {
                ...base,
                batches: c.batches.map(b => ({
                  batchId:         b.batchId,
                  physicalQuantity: b.physicalQuantity,
                })),
              }
            }
            return base
          }),
        }

        const res = await fetch('/api/inventory/stock-count', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify(payload),
        })

        if (!res.ok) {
          const d = await res.json()
          throw new Error(d.error || 'Failed to process stock count')
        }

        const data = await res.json()
        const lotMsg = data.batchAdjustmentCount
          ? `, ${data.batchAdjustmentCount} lot${data.batchAdjustmentCount !== 1 ? 's' : ''} updated`
          : ''
        const migrateMsg = migrationItems.length > 0
          ? `, ${migrationItems.length} product${migrationItems.length !== 1 ? 's' : ''} migrated to lots`
          : ''
        toast.success(
          data.adjustmentCount > 0
            ? `Stock count complete. ${data.adjustmentCount} adjustment${data.adjustmentCount !== 1 ? 's' : ''} made${lotMsg}${migrateMsg}.`
            : `Stock count complete${migrateMsg}.`
        )
      } else if (migrationItems.length > 0) {
        toast.success(
          `${migrationItems.length} product${migrationItems.length !== 1 ? 's' : ''} successfully migrated to lots.`
        )
      }

      clearDraft(draftK)
      emitInventoryEvent({ type: 'products-changed', hint: 'stock', source: 'main' })
      onOpenChange(false)
      onSuccess()
    } catch (e: any) {
      toast.error(e.message || 'Error processing stock count')
    } finally {
      setSubmitting(false)
    }
  }

  // ── Derived display data ───────────────────────────────────────────────────

  const adjustmentCount = totalAdjustments()
  const totalDiff       = totalAbsDiff()
  const categories      = Array.from(new Set(products.map(p => p.category))).sort()

  const filteredCounts = counts.filter(c => {
    const p = products.find(pr => pr._id === c.productId)
    if (!p) return false
    if (selectedCategory !== 'all' && p.category !== selectedCategory) return false
    if (searchQuery) {
      const q = searchQuery.toLowerCase()
      return (
        p.productName?.toLowerCase().includes(q) ||
        p.brand?.toLowerCase().includes(q) ||
        p.variant?.toLowerCase().includes(q) ||
        p.category?.toLowerCase().includes(q)
      )
    }
    return true
  })

  // ── Render ─────────────────────────────────────────────────────────────────

  // Header uses Radix primitives, so it is only mounted in dialog mode; the
  // inline pop-out path supplies its own plain-text header via InlinePanel.
  const dialogHeader = (
    <DialogHeader className="px-4 pt-4 pb-2 sm:px-6 sm:pt-6 sm:pb-4 shrink-0">
      <div className="flex items-center gap-2">
        <DialogTitle className="flex items-center gap-2 text-base sm:text-lg">
          <ClipboardCheck size={18} />
          Stock Count
        </DialogTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto h-7 w-7"
          title="Detach this panel to a separate window"
          onClick={() => {
            openInventoryPopout('stock-count')
            onOpenChange(false)
          }}
        >
          <ExternalLink size={13} />
        </Button>
      </div>
      <DialogDescription className="text-xs sm:text-sm">
        Compare system stock with physical count. Expand lot-tracked products to count per unit.
      </DialogDescription>
    </DialogHeader>
  )

  const content = (
    <>

        {loading ? (
          <div className="text-center py-8">Loading products...</div>
        ) : (
          <div className="flex-1 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-6">
            <div className="space-y-4">

              {/* Branch selector */}
              <div>
                <Label className="text-xs sm:text-sm">Branch *</Label>
                {branches.length <= 1 ? (
                  <div className="mt-1 flex items-center h-9 px-3 border rounded-md bg-muted text-sm font-medium text-muted-foreground">
                    {branches[0]?.name || 'No branch available'}
                  </div>
                ) : (
                  <select
                    value={selectedBranchId}
                    onChange={e => {
                      setSelectedBranchId(e.target.value)
                      fetchProducts(e.target.value)
                    }}
                    className="mt-1 w-full h-9 px-3 border rounded-md text-sm bg-background"
                  >
                    <option value="">Select branch…</option>
                    {branches.map(b => (
                      <option key={b._id} value={b._id}>{b.name}</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Summary cards */}
              <div className="grid grid-cols-3 gap-2 sm:gap-4">
                <div className="border rounded-lg p-2 sm:p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs sm:text-sm text-muted-foreground">Products</span>
                    <CheckCircle2 size={14} className="text-muted-foreground" />
                  </div>
                  <p className="text-lg sm:text-2xl font-bold mt-1">{counts.length}</p>
                </div>
                <div className="border rounded-lg p-2 sm:p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs sm:text-sm text-muted-foreground">Adjustments</span>
                    <AlertTriangle size={14} className={adjustmentCount > 0 ? 'text-orange-600' : 'text-muted-foreground'} />
                  </div>
                  <p className={`text-lg sm:text-2xl font-bold mt-1 ${adjustmentCount > 0 ? 'text-orange-600' : ''}`}>
                    {adjustmentCount}
                  </p>
                </div>
                <div className="border rounded-lg p-2 sm:p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs sm:text-sm text-muted-foreground">Total Diff</span>
                  </div>
                  <p className={`text-lg sm:text-2xl font-bold mt-1 ${totalDiff > 0 ? 'text-red-600' : 'text-green-600'}`}>
                    {totalDiff}
                  </p>
                </div>
              </div>

              {/* Filters */}
              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                <div className="flex-1">
                  <Label htmlFor="search" className="text-xs font-medium mb-1 block">Search</Label>
                  <Input id="search" placeholder="Search products..."
                    value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                    className="h-9 text-sm" />
                </div>
                <div className="w-full sm:w-48">
                  <Label htmlFor="category" className="text-xs font-medium mb-1 block">Category</Label>
                  <select id="category" value={selectedCategory}
                    onChange={e => setSelectedCategory(e.target.value)}
                    className="h-9 w-full px-3 border border-input rounded-md text-sm bg-background">
                    <option value="all">All ({products.length})</option>
                    {categories.map(cat => (
                      <option key={cat} value={cat}>
                        {cat} ({products.filter(p => p.category === cat).length})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Count table */}
              <div className="border rounded-lg overflow-hidden">
                <div className="overflow-x-auto" style={{ maxHeight: 'min(calc(100vh - 420px), 62vh)', minHeight: '160px' }}>
                  <table className="w-full">
                    <thead className="bg-muted sticky top-0 z-10">
                      <tr>
                        <th className="text-left p-2 font-medium text-xs sm:text-sm">Product</th>
                        <th className="text-right p-2 font-medium text-xs sm:text-sm whitespace-nowrap">
                          <span className="hidden sm:inline">System</span>
                          <span className="sm:hidden">Sys</span>
                        </th>
                        <th className="text-right p-2 font-medium text-xs sm:text-sm whitespace-nowrap">
                          <span className="hidden sm:inline">Physical</span>
                          <span className="sm:hidden">Count</span>
                        </th>
                        <th className="text-right p-2 font-medium text-xs sm:text-sm whitespace-nowrap">Diff</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCounts.map((count, countIndex) => {
                        const diff = productDiff(count)
                        return (
                          <>
                            {/* ── Product row ── */}
                            <tr key={count.productId}
                              className={`border-t ${count.isLotProduct ? 'hover:bg-blue-50/50 cursor-pointer' : 'hover:bg-muted/50'}`}
                              onClick={() => count.isLotProduct && toggleLots(countIndex)}>
                              <td className="p-2 text-xs sm:text-sm">
                                <div className="flex items-center gap-1.5">
                                  {count.isLotProduct && (
                                    <span className="text-blue-500 shrink-0">
                                      {count.lotsExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                    </span>
                                  )}
                                  <span className="font-medium line-clamp-2 break-words">
                                    {count.productName}
                                  </span>
                                  {count.isLotProduct && (
                                    <Layers size={12} className="text-blue-400 shrink-0" />
                                  )}
                                  {!count.isLotProduct && !count.enableLotsMode && (
                                    <button
                                      type="button"
                                      onClick={e => { e.stopPropagation(); enableLotsForProduct(countIndex) }}
                                      className="ml-1 text-[10px] text-muted-foreground hover:text-blue-600 border border-dashed rounded px-1 py-0.5 transition-colors shrink-0"
                                      title="Enable lot tracking for this product"
                                    >
                                      + Lots
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="p-2 text-right text-muted-foreground text-xs sm:text-sm whitespace-nowrap">
                                {count.systemStock}
                                {count.isLotProduct && (
                                  <span className="text-[10px] ml-0.5 text-muted-foreground">{count.lotUnit}</span>
                                )}
                              </td>
                              <td className="p-2 text-right" onClick={e => count.isLotProduct && e.stopPropagation()}>
                                {count.isLotProduct ? (
                                  /* For lot products show computed total (read-only) */
                                  <span className="text-xs sm:text-sm font-medium">
                                    {count.batches.length > 0
                                      ? count.batches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)
                                      : count.physicalStock}
                                    <span className="text-[10px] ml-0.5 text-muted-foreground">{count.lotUnit}</span>
                                  </span>
                                ) : (
                                  <Input
                                    type="number"
                                    min="0"
                                    value={count.physicalStock}
                                    onChange={e => updatePhysicalCount(count.productId, parseInt(e.target.value) || 0)}
                                    className="w-14 sm:w-20 ml-auto text-right text-sm h-8"
                                  />
                                )}
                              </td>
                              <td className="p-2 text-right whitespace-nowrap">
                                {diffBadge(diff)}
                              </td>
                            </tr>

                            {/* ── Enable lots inline config ── */}
                            {count.enableLotsMode && (
                              <tr key={`${count.productId}-enable`} className="bg-blue-50/40 border-t">
                                <td colSpan={4} className="px-3 py-3">
                                  <div className="space-y-2">
                                    <p className="text-xs font-semibold text-blue-800 flex items-center gap-1.5">
                                      <Layers size={12} />
                                      Configure lot tracking for {count.productName}
                                    </p>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                      <div className="space-y-1">
                                        <span className="text-[10px] text-muted-foreground">Container name</span>
                                        <Input
                                          value={count.pendingContainerName}
                                          onChange={e => updatePending(countIndex, 'pendingContainerName', e.target.value)}
                                          placeholder="e.g. box, roll"
                                          className="h-7 text-xs"
                                        />
                                      </div>
                                      <div className="space-y-1">
                                        <span className="text-[10px] text-muted-foreground">Base unit</span>
                                        <Input
                                          value={count.pendingLotUnit}
                                          onChange={e => updatePending(countIndex, 'pendingLotUnit', e.target.value)}
                                          placeholder="e.g. pieces, metres"
                                          className="h-7 text-xs"
                                        />
                                      </div>
                                      <div className="space-y-1">
                                        <span className="text-[10px] text-muted-foreground">
                                          {count.pendingLotUnit || 'units'} per {count.pendingContainerName || 'container'}
                                        </span>
                                        <Input
                                          type="number"
                                          min="1"
                                          step="1"
                                          value={count.pendingLotSize}
                                          onChange={e => updatePending(countIndex, 'pendingLotSize', e.target.value)}
                                          onFocus={e => e.target.select()}
                                          className="h-7 text-xs"
                                        />
                                      </div>
                                    </div>
                                    <div className="flex gap-2 pt-1">
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => confirmEnableLots(countIndex)}
                                      >
                                        Confirm
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => cancelEnableLots(countIndex)}
                                      >
                                        Cancel
                                      </Button>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}

                            {/* ── Lot sub-rows (expanded) ── */}
                            {count.isLotProduct && count.lotsExpanded && (
                              <tr key={`${count.productId}-lots`} className="bg-blue-50/30">
                                <td colSpan={4} className="px-2 pb-3 pt-1">
                                  {count.batchesLoading ? (
                                    <div className="text-xs text-muted-foreground py-2 pl-6">Loading lots…</div>
                                  ) : count.migrationMode ? (
                                    // ── Migration mode: no batches exist, define them ──
                                    <div className="pl-6 space-y-2">
                                      <div className="flex items-center gap-2 p-2 bg-amber-50 border border-amber-200 rounded-lg">
                                        <PackageCheck size={14} className="text-amber-600 shrink-0" />
                                        <div className="text-xs text-amber-800">
                                          <span className="font-semibold">No lots defined yet.</span>{' '}
                                          This product has <span className="font-semibold">{count.systemStock} {count.lotUnit}</span> in stock.
                                          Define batches below — they must total exactly {count.systemStock}.
                                        </div>
                                      </div>

                                      {/* Column headers — hidden on mobile */}
                                      <div className="hidden sm:grid grid-cols-12 gap-2 text-[10px] text-muted-foreground px-1">
                                        <span className="col-span-6">Label</span>
                                        <span className="col-span-4 text-right">Qty ({count.lotUnit})</span>
                                        <span className="col-span-2" />
                                      </div>

                                      {count.migrationLots.map((row) => (
                                        <div key={row.id} className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center">
                                          <div className="col-span-2 sm:col-span-6">
                                            <Input
                                              value={row.label}
                                              onChange={e => updateMigrationRow(countIndex, row.id, 'label', e.target.value)}
                                              placeholder="e.g. Box 1"
                                              className="h-7 text-xs"
                                            />
                                          </div>
                                          <div className="sm:col-span-4">
                                            <Input
                                              type="number"
                                              min="0"
                                              step="any"
                                              value={row.quantity || ''}
                                              onChange={e => updateMigrationRow(countIndex, row.id, 'quantity', e.target.value)}
                                              onFocus={e => e.target.select()}
                                              placeholder="0"
                                              className="h-7 text-xs text-right w-full"
                                            />
                                          </div>
                                          <div className="col-span-1 sm:col-span-2 flex justify-end">
                                            <button
                                              type="button"
                                              onClick={() => removeMigrationRow(countIndex, row.id)}
                                              className="p-1 text-muted-foreground hover:text-red-500 transition-colors"
                                            >
                                              <Trash2 size={12} />
                                            </button>
                                          </div>
                                        </div>
                                      ))}

                                      {/* Running total */}
                                      <div className={`flex justify-between text-xs px-1 font-medium ${
                                        migrationTotal(count.migrationLots) === count.systemStock
                                          ? 'text-green-600'
                                          : 'text-amber-600'
                                      }`}>
                                        <span>Total allocated:</span>
                                        <span>{migrationTotal(count.migrationLots)} / {count.systemStock} {count.lotUnit}</span>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() => addMigrationRow(countIndex)}
                                        className="w-full flex items-center justify-center gap-1 h-7 text-xs border border-dashed rounded-md text-muted-foreground hover:border-primary hover:text-primary transition-colors"
                                      >
                                        <Plus size={12} />
                                        Add {count.lotContainerName || 'batch'}
                                      </button>
                                    </div>
                                  ) : count.batches.length === 0 ? (
                                    <div className="text-xs text-muted-foreground py-2 pl-6">
                                      No active lots found. Receive stock first to create lots.
                                    </div>
                                  ) : (
                                    <div className="pl-6 space-y-1.5">
                                      {/* Sub-header — hidden on mobile */}
                                      <div className="hidden sm:grid grid-cols-12 gap-2 text-[10px] text-muted-foreground px-1 pb-0.5 border-b">
                                        <span className="col-span-4">Lot</span>
                                        <span className="col-span-2 text-right">System</span>
                                        <span className="col-span-3 text-right">Physical</span>
                                        <span className="col-span-2 text-right">Diff</span>
                                        <span className="col-span-1" />
                                      </div>

                                      {count.batches.map(batch => {
                                        const bd = batchDiff(batch)
                                        return (
                                          <div key={batch.batchId}
                                            className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center py-0.5">
                                            <div className="col-span-2 sm:col-span-4">
                                              <div className="text-xs font-medium truncate">{batch.lotLabel}</div>
                                              <div className="text-[10px] text-muted-foreground truncate">{batch.lotId}</div>
                                            </div>
                                            <div className="col-span-1 sm:col-span-2 text-right text-xs text-muted-foreground">
                                              <span className="sm:hidden mr-1">Sys:</span>{batch.systemQuantity}
                                            </div>
                                            <div className="col-span-1 sm:col-span-3">
                                              <Input
                                                type="number"
                                                min="0"
                                                value={batch.physicalQuantity}
                                                onChange={e => updateBatchPhysical(
                                                  countIndex,
                                                  batch.batchId,
                                                  parseFloat(e.target.value) || 0
                                                )}
                                                onClick={e => e.stopPropagation()}
                                                className="w-full text-right text-xs h-7"
                                              />
                                            </div>
                                            <div className="col-span-1 sm:col-span-2 text-right">
                                              <span className={`text-xs font-semibold ${diffColor(bd)}`}>
                                                {bd > 0 ? '+' : ''}{bd !== 0 ? bd : ''}
                                                {bd === 0 && <span className="text-green-500">✓</span>}
                                              </span>
                                            </div>
                                            <div className="col-span-1 sm:col-span-1 text-[10px] text-muted-foreground text-right">
                                              {batch.status === 'depleted' && (
                                                <span className="text-orange-500">dep.</span>
                                              )}
                                            </div>
                                          </div>
                                        )
                                      })}

                                      {/* Lot totals bar */}
                                      <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center pt-1.5 border-t text-xs font-semibold">
                                        <div className="col-span-1 sm:col-span-4 text-muted-foreground">Total</div>
                                        <div className="col-span-1 sm:col-span-2 text-right text-muted-foreground">
                                          {count.batches.reduce((s, b) => s + b.systemQuantity, 0)}
                                        </div>
                                        <div className="col-span-1 sm:col-span-3 text-right">
                                          {count.batches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)}
                                          <span className="text-[10px] font-normal ml-0.5 text-muted-foreground">
                                            {count.lotUnit}
                                          </span>
                                        </div>
                                        <div className="col-span-1 sm:col-span-2 text-right">
                                          {(() => {
                                            const td = count.batches.reduce((s, b) => s + batchDiff(b), 0)
                                            return (
                                              <span className={diffColor(td)}>
                                                {td > 0 ? '+' : ''}{td}
                                              </span>
                                            )
                                          })()}
                                        </div>
                                        <div className="hidden sm:block sm:col-span-1" />
                                      </div>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Reason & notes */}
              <div className="space-y-3">
                <div>
                  <Label htmlFor="reason" className="text-xs sm:text-sm">Reason *</Label>
                  <Input id="reason" value={reason}
                    onChange={e => setReason(e.target.value)}
                    placeholder="e.g., Weekly stock count"
                    className="text-sm h-9 mt-1" />
                </div>
                <div>
                  <Label htmlFor="notes" className="text-xs sm:text-sm">Notes</Label>
                  <Textarea id="notes" value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Additional observations..." rows={2}
                    className="text-sm mt-1" />
                </div>
              </div>

              {/* Warning */}
              {(adjustmentCount > 0 || counts.some(c => c.migrationMode && c.migrationLots.length > 0)) && (
                <div className="border border-orange-200 bg-orange-50 rounded-lg p-3 flex items-start gap-2">
                  <AlertTriangle size={16} className="text-orange-600 shrink-0 mt-0.5" />
                  <div className="text-xs sm:text-sm">
                    <p className="font-semibold text-orange-900">
                      {adjustmentCount > 0 && `${adjustmentCount} product${adjustmentCount !== 1 ? 's' : ''} will be adjusted`}
                      {adjustmentCount > 0 && counts.some(c => c.migrationMode) && ' · '}
                      {counts.filter(c => c.migrationMode && c.migrationLots.length > 0).length > 0 && (
                        `${counts.filter(c => c.migrationMode && c.migrationLots.length > 0).length} product${counts.filter(c => c.migrationMode && c.migrationLots.length > 0).length !== 1 ? 's' : ''} will be migrated to lots`
                      )}
                    </p>
                    <p className="text-orange-700 mt-1 hidden sm:block">
                      Stock levels will be updated to match physical counts.
                    </p>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => closeGuard.guardedOnOpenChange(false)}
                  className="flex-1 text-sm h-9" disabled={submitting}>
                  Cancel
                </Button>
                <Button type="button" onClick={handleSubmit}
                  className="flex-1 text-sm h-9" disabled={submitting}>
                  {submitting ? 'Processing...' : 'Submit Count'}
                </Button>              </div>
            </div>
          </div>
        )}
      {closeGuard.guardDialog}
    </>
  )

  // Pop-out window: render just the body content; PopoutShell provides the
  // InlinePanel frame.
  if (inline) {
    return <div className="max-w-5xl">{content}</div>
  }

  return (
    <Dialog open={open} onOpenChange={closeGuard.guardedOnOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-5xl h-[calc(100vh-2rem)] sm:h-auto sm:max-h-[90vh] flex flex-col p-0">
        {dialogHeader}
        {content}
      </DialogContent>
    </Dialog>
  )
}
