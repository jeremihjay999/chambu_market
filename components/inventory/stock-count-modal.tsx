'use client'

import { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react'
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
  RotateCcw,
  Minus,
  StickyNote,
  Loader2,
  AlertCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/hooks/use-auth'
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard'
import { clearDraft, draftKey, loadDraft, saveDraft, saveDraftDebounced } from '@/lib/drafts'
import { openInventoryPopout } from '@/components/inventory/popout/open-popout'
import { emitInventoryEvent } from '@/lib/inventory-events'
import { cn } from '@/lib/utils'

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
  buyingPrice?: number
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

// ── Memoized table row ────────────────────────────────────────────────────────
// Receives only primitives + stable callback props so an edit in one row's
// Physical input does not re-render the other ~535 rows. Lot sub-rows and the
// inline enable-lots config stay in the parent (they only exist for expanded
// rows), so this component renders exactly the main <tr>.
interface CountRowProps {
  productId: string
  productName: string
  sub: string
  systemStock: number
  physical: number
  diff: number
  isLotProduct: boolean
  lotUnit: string
  lotsExpanded: boolean
  lotPhysicalTotal: number | null
  onToggleLots: (productId: string) => void
  onSetPhysical: (productId: string, value: number) => void
  onUndo: (productId: string) => void
  onEnableLots: (productId: string) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>, productId: string) => void
  registerInput: (productId: string, el: HTMLInputElement | null) => void
}

function rowDiffBadge(d: number) {
  if (d === 0) return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700">Match</span>
  if (d > 0)  return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-sky-100 text-sky-700">+{d}</span>
  return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-red-100 text-red-700">{d}</span>
}

const CountRow = memo(function CountRow(props: CountRowProps) {
  const {
    productId, productName, sub, systemStock, physical, diff,
    isLotProduct, lotUnit, lotsExpanded, lotPhysicalTotal,
    onToggleLots, onSetPhysical, onUndo, onEnableLots, onKeyDown, registerInput,
  } = props
  const isAdjusted = diff !== 0

  return (
    <tr
      className={cn(
        'border-t transition-colors',
        diff < 0 ? 'bg-red-50/40 hover:bg-red-50/70' :
        diff > 0 ? 'bg-sky-50/40 hover:bg-sky-50/70' :
        isLotProduct ? 'hover:bg-blue-50/40 cursor-pointer' :
        'hover:bg-muted/40'
      )}
      onClick={() => isLotProduct && onToggleLots(productId)}
    >
      {/* Product name */}
      <td className="px-3 py-2 max-w-0 w-full">
        <div className="flex items-start gap-1.5 min-w-0">
          {isLotProduct && (
            <span className="text-blue-500 shrink-0 mt-0.5">
              {lotsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold truncate">{productName}</span>
              {isLotProduct && <Layers size={11} className="text-blue-400 shrink-0" />}
              {!isLotProduct && (
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onEnableLots(productId) }}
                  className="shrink-0 text-[10px] text-muted-foreground hover:text-indigo-600 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 rounded px-1.5 py-0.5 transition-colors"
                  title="Enable lot tracking"
                >+ Lots</button>
              )}
            </div>
            {sub && <div className="text-[11px] text-muted-foreground truncate">{sub}</div>}
          </div>
        </div>
      </td>

      {/* System stock */}
      <td className="px-3 py-2 text-right text-xs text-muted-foreground tabular-nums whitespace-nowrap">
        {systemStock}
        {isLotProduct && <span className="text-[10px] ml-0.5">{lotUnit}</span>}
      </td>

      {/* Physical input with stepper */}
      <td className="px-2 py-1.5 text-right" onClick={e => isLotProduct && e.stopPropagation()}>
        {isLotProduct ? (
          <span className="text-xs font-medium tabular-nums">
            {lotPhysicalTotal ?? physical}
            <span className="text-[10px] ml-0.5 text-muted-foreground">{lotUnit}</span>
          </span>
        ) : (
          <div className="flex items-center justify-end gap-1">
            {isAdjusted && (
              <button
                type="button"
                title="Reset to system stock"
                onClick={e => { e.stopPropagation(); onUndo(productId) }}
                className="p-1 rounded text-muted-foreground/50 hover:text-amber-600 hover:bg-amber-50 transition-colors"
              >
                <RotateCcw size={11} />
              </button>
            )}
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onSetPhysical(productId, Math.max(0, physical - 1)) }}
              className="h-7 w-6 flex items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
            >
              <Minus size={11} />
            </button>
            <input
              ref={el => registerInput(productId, el)}
              type="number"
              min="0"
              value={physical}
              onChange={e => onSetPhysical(productId, parseInt(e.target.value) || 0)}
              onFocus={e => e.target.select()}
              onKeyDown={e => onKeyDown(e, productId)}
              onClick={e => e.stopPropagation()}
              className="w-14 text-center text-xs h-7 border rounded-md bg-background tabular-nums focus:outline-none focus:ring-1 focus:ring-emerald-500"
            />
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onSetPhysical(productId, physical + 1) }}
              className="h-7 w-6 flex items-center justify-center rounded border text-muted-foreground hover:bg-muted transition-colors text-xs"
            >
              <Plus size={11} />
            </button>
          </div>
        )}
      </td>

      {/* Diff */}
      <td className="px-3 py-2 text-right whitespace-nowrap">
        {rowDiffBadge(diff)}
      </td>
    </tr>
  )
})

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
  // ── New UI state ────────────────────────────────────────────────────────────
  const [activeFilter, setActiveFilter]   = useState<'all' | 'adjusted' | 'zero'>('all')
  const [notesOpen, setNotesOpen]         = useState(false)
  const [showPreview, setShowPreview]     = useState(false)
  // ── Performance: sparse override map ────────────────────────────────────────
  // Physical counts equal system stock until staff edit a row. Storing only the
  // edited values (productId → physical) means one keystroke updates ONE key
  // instead of cloning a 536-element counts array. The counts array keeps only
  // structural/lot state and is touched solely by sparse lot interactions.
  const [overrides, setOverrides]         = useState<Record<string, number>>({})
  // Ref map for keyboard navigation between Physical inputs (productId → input el)
  const physicalInputRefs = useRef<Map<string, HTMLInputElement>>(new Map())
  // Latest-value refs so the stable row callbacks never go stale.
  const countsRef = useRef<CountItem[]>(counts)
  countsRef.current = counts
  const overridesRef = useRef<Record<string, number>>(overrides)
  overridesRef.current = overrides
  const filteredIdsRef = useRef<string[]>([])
  const fnsRef = useRef<{ fetchBatches: (productId: string, countIndex: number) => Promise<void> }>({
    fetchBatches: async () => {},
  })

  // ── Draft persistence ───────────────────────────────────────────────────────
  // Serializable subset of the count sheet; branch-bound so a draft is never
  // replayed against a different branch's stock list.
  const draftK = draftKey('stock-count')
  const draftAppliedRef = useRef(false)

  interface CountDraftRow {
    productId: string
    physicalStock?: number
    migrationMode?: boolean
    migrationLots?: Array<{ label: string; quantity: number }>
    needsProductPatch?: boolean
    pendingContainerName?: string
    pendingLotUnit?: string
    pendingLotSize?: number
    batches?: Array<{ batchId: string; physicalQuantity: number }>
  }
  interface CountDraft {
    branchId: string
    reason: string
    notes: string
    rows: CountDraftRow[]
  }

  function toDraft(): CountDraft {
    // Sparse serialization: override entries + rows carrying lot/migration
    // state. A clean sheet serializes to an empty rows array.
    const structuralRows: CountDraftRow[] = counts
      .filter(c =>
        (c.isLotProduct && c.batches.some(b => b.physicalQuantity !== b.systemQuantity)) ||
        (c.migrationMode && c.migrationLots.length > 0) ||
        c.needsProductPatch
      )
      .map(c => ({
        productId: c.productId,
        migrationMode: c.migrationMode,
        migrationLots: c.migrationLots.map(l => ({ label: l.label, quantity: l.quantity })),
        needsProductPatch: c.needsProductPatch,
        pendingContainerName: c.pendingContainerName,
        pendingLotUnit: c.pendingLotUnit,
        pendingLotSize: c.pendingLotSize,
        batches: c.batches
          .filter(b => b.physicalQuantity !== b.systemQuantity)
          .map(b => ({ batchId: b.batchId, physicalQuantity: b.physicalQuantity })),
      }))
    const overrideRows: CountDraftRow[] = Object.entries(overridesRef.current).map(([pid, v]) => ({
      productId: pid,
      physicalStock: v,
    }))
    return { branchId: selectedBranchId, reason, notes, rows: [...overrideRows, ...structuralRows] }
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
      Object.keys(overridesRef.current).length > 0 ||
      countsRef.current.some(c =>
        (c.isLotProduct && c.batches.length > 0 && c.batches.some(b => b.physicalQuantity !== b.systemQuantity)) ||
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

    // Override rows → rebuild the sparse override map
    const restoredOverrides: Record<string, number> = {}
    for (const r of draft.rows) {
      if (typeof r.physicalStock === 'number') restoredOverrides[r.productId] = r.physicalStock
    }

    // Structural rows → patch matching count items (migration/lot state)
    const structuralById = new Map(
      draft.rows.filter(r => r.migrationMode || r.batches?.length || r.needsProductPatch).map(r => [r.productId, r])
    )
    setCounts(prev => prev.map(c => {
      const r = structuralById.get(c.productId)
      if (!r) return c
      return {
        ...c,
        migrationMode: r.migrationMode ?? c.migrationMode,
        migrationLots: r.migrationLots
          ? r.migrationLots.map(l => ({ id: `lot-${Math.random().toString(36).slice(2)}`, label: l.label, quantity: l.quantity }))
          : c.migrationLots,
        needsProductPatch: r.needsProductPatch ?? c.needsProductPatch,
        pendingContainerName: r.pendingContainerName ?? c.pendingContainerName,
        pendingLotUnit: r.pendingLotUnit ?? c.pendingLotUnit,
        pendingLotSize: r.pendingLotSize ?? c.pendingLotSize,
        batches: Array.isArray(r.batches) && r.batches.length > 0
          ? c.batches.map(b => {
              const db = r.batches!.find(x => x.batchId === b.batchId)
              return db ? { ...b, physicalQuantity: db.physicalQuantity } : b
            })
          : c.batches,
      }
    }))
    if (Object.keys(restoredOverrides).length > 0) setOverrides(restoredOverrides)
    if (draft.reason) setReason(draft.reason)
    if (draft.notes) setNotes(draft.notes)
    const appliedCount = Object.keys(restoredOverrides).length + structuralById.size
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
      Object.keys(overrides).length > 0 ||
      counts.some(c =>
        (c.isLotProduct && c.batches.length > 0 && c.batches.some(b => b.physicalQuantity !== b.systemQuantity)) ||
        (c.migrationMode && c.migrationLots.length > 0) ||
        c.needsProductPatch
      )
    if (!open) return
    if (dirty && !submitting) {
      saveDraftDebounced(draftK, toDraft())
    } else if (!dirty) {
      clearDraft(draftK)
    }
  }, [open, counts, overrides, reason, notes, submitting, selectedBranchId])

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
      setOverrides({})
      setReason('Weekly stock count')
      setNotes('')
      setSearchQuery('')
      setSelectedCategory('all')
      setSelectedBranchId('')
      setActiveFilter('all')
      setNotesOpen(false)
      setShowPreview(false)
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

  // Effective physical count for a row: override map first, then the lot-batch
  // sum, then system stock. Editing one input touches ONLY the override map.
  function physicalOf(c: CountItem): number {
    const o = overrides[c.productId]
    if (o !== undefined) return o
    if (c.isLotProduct && c.batches.length > 0) {
      return c.batches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)
    }
    return c.systemStock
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
    return physicalOf(c) - c.systemStock
  }

  // Signed net diff across all adjusted products (positive = surplus, negative = shortage)
  function netDiff() {
    return counts.reduce((s, c) => s + productDiff(c), 0)
  }

  // Returns true if the variance looks like a probable typo (> 50% change or > ±10 units
  // when going from non-zero to zero, or change ≥ 50 units absolute)
  function isSuspicious(c: CountItem): boolean {
    const d = productDiff(c)
    if (d === 0) return false
    const sys = c.systemStock
    const phys = physicalOf(c)
    if (sys > 0 && phys === 0) return true              // wiped to zero
    if (sys > 0 && Math.abs(d) / sys >= 0.5) return true // ≥50% swing
    if (Math.abs(d) >= 50) return true                   // large absolute
    return false
  }

  // Estimated value impact in KSh for the preview modal
  function estimatedValueImpact(c: CountItem): number | null {
    const p = productsById.get(c.productId)
    if (!p?.buyingPrice) return null
    return productDiff(c) * p.buyingPrice
  }

  function diffColor(d: number) {
    if (d === 0) return 'text-emerald-600'
    if (d > 0)  return 'text-sky-600'
    return 'text-red-600'
  }

  function diffBadge(d: number) {
    if (d === 0) return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700">Match</span>
    if (d > 0)  return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-sky-100 text-sky-700">+{d}</span>
    return <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold bg-red-100 text-red-700">{d}</span>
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

    // If there are adjustments, show the preview modal first
    if (hasChanges) {
      setShowPreview(true)
      return
    }

    // Migrations only — no diff to preview, run directly
    await runSubmit()
  }

  async function runSubmit() {
    setSubmitting(true)
    setShowPreview(false)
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
              physicalStock: physicalOf(c),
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

  // O(1) product lookup per row (was products.find → O(n) per row, O(n²)/render)
  const productsById = useMemo(
    () => new Map(products.map(p => [p._id, p])),
    [products]
  )

  const adjustmentCount = totalAdjustments()
  const categories      = Array.from(new Set(products.map(p => p.category))).sort()
  const zeroStockCount  = counts.filter(c => c.systemStock === 0).length
  const signed          = netDiff()

  const filteredCounts = useMemo(() => {
    return counts.filter(c => {
      // Active filter chip
      if (activeFilter === 'adjusted' && productDiff(c) === 0 && !c.migrationMode) return false
      if (activeFilter === 'zero' && c.systemStock !== 0) return false

      // Category dropdown
      const p = productsById.get(c.productId)
      if (!p) return false
      if (selectedCategory !== 'all' && p.category !== selectedCategory) return false

      // Search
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts, overrides, activeFilter, selectedCategory, searchQuery, productsById])

  // Flat ordered list of product IDs in current filtered view — kept in a ref
  // so the stable keyboard-navigation callback always sees the latest order.
  filteredIdsRef.current = filteredCounts.map(c => c.productId)

  function undoProductCount(productId: string) {
    setOverrides(prev => {
      const next = { ...prev }
      delete next[productId]
      return next
    })
    // Lot rows: snap every batch back to its system quantity
    setCounts(prev => prev.map(c =>
      c.productId !== productId ? c : {
        ...c,
        physicalStock: c.systemStock,
        batches: c.batches.map(b => ({ ...b, physicalQuantity: b.systemQuantity })),
      }
    ))
  }


  // ── Stable row callbacks (identity-safe for the memoized CountRow) ────────
  // All reads go through refs so these never need to be recreated, which keeps
  // CountRow's props identical across renders triggered by unrelated rows.

  const rowToggleLots = useCallback((productId: string) => {
    const idx = countsRef.current.findIndex(c => c.productId === productId)
    if (idx === -1) return
    const item = countsRef.current[idx]
    if (!item.isLotProduct) return
    const willExpand = !item.lotsExpanded
    setCounts(prev => prev.map((c, i) => i === idx ? { ...c, lotsExpanded: willExpand } : c))
    if (willExpand && item.batches.length === 0 && !item.batchesLoading) {
      fnsRef.current.fetchBatches(productId, idx)
    }
  }, [])

  const rowEnableLots = useCallback((productId: string) => {
    const idx = countsRef.current.findIndex(c => c.productId === productId)
    if (idx === -1) return
    setCounts(prev => prev.map((c, i) =>
      i === idx ? { ...c, enableLotsMode: true, lotsExpanded: true } : c
    ))
  }, [])

  const rowSetPhysical = useCallback((productId: string, value: number) => {
    setOverrides(prev => ({ ...prev, [productId]: value }))
  }, [])

  const rowUndo = useCallback((productId: string) => {
    setOverrides(prev => {
      const next = { ...prev }
      delete next[productId]
      return next
    })
    setCounts(prev => prev.map(c =>
      c.productId !== productId ? c : {
        ...c,
        physicalStock: c.systemStock,
        batches: c.batches.map(b => ({ ...b, physicalQuantity: b.systemQuantity })),
      }
    ))
  }, [])

  const rowKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>, productId: string) => {
    if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const ids = filteredIdsRef.current
    const idx = ids.indexOf(productId)
    if (idx === -1) return
    const targetIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= ids.length) return
    const el = physicalInputRefs.current.get(ids[targetIdx])
    if (el) { el.focus(); el.select() }
  }, [])

  const rowRegisterInput = useCallback((productId: string, el: HTMLInputElement | null) => {
    if (el) physicalInputRefs.current.set(productId, el)
    else physicalInputRefs.current.delete(productId)
  }, [])

  // Keep the lazy batch loader reachable from the stable callbacks above.
  fnsRef.current.fetchBatches = fetchBatchesForProduct

  // ── Reason presets ─────────────────────────────────────────────────────────
  const REASON_PRESETS = [
    'Weekly stock count',
    'Monthly audit',
    'Spot check',
    'Damaged / Expired',
  ]

  // ── Preview adjusted items ─────────────────────────────────────────────────
  const previewItems = counts.filter(c => productDiff(c) !== 0 && !c.migrationMode)

  // Total estimated value impact (only for items where buyingPrice is known)
  const totalValueImpact = previewItems.reduce((sum, c) => {
    const v = estimatedValueImpact(c)
    return v !== null ? sum + v : sum
  }, 0)
  const hasValueData = previewItems.some(c => estimatedValueImpact(c) !== null)

  // ── Render ─────────────────────────────────────────────────────────────────

  // Header uses Radix primitives, so it is only mounted in dialog mode; the
  // inline pop-out path supplies its own plain-text header via InlinePanel.
  const dialogHeader = (
    <DialogHeader className="px-4 pt-4 pb-2 sm:px-6 sm:pt-5 sm:pb-3 shrink-0 border-b">
      <div className="flex items-center gap-3 flex-wrap">
        <DialogTitle className="flex items-center gap-2 text-base font-semibold">
          <ClipboardCheck size={17} className="text-emerald-600" />
          Stock Count
        </DialogTitle>
        {/* Branch selector inline in header */}
        {branches.length > 1 ? (
          <select
            value={selectedBranchId}
            onChange={e => { setSelectedBranchId(e.target.value); fetchProducts(e.target.value) }}
            className="h-7 px-2 border rounded-md text-xs bg-background ml-1"
          >
            {branches.map(b => <option key={b._id} value={b._id}>{b.name}</option>)}
          </select>
        ) : (
          <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded-md">
            {branches[0]?.name || '—'}
          </span>
        )}
        <Button
          type="button" variant="ghost" size="icon"
          className="ml-auto h-7 w-7 bg-slate-100 hover:bg-red-50 hover:text-red-600 text-slate-600 rounded-full"
          title="Detach to separate window"
          onClick={() => { openInventoryPopout('stock-count'); onOpenChange(false) }}
        >
          <ExternalLink size={13} />
        </Button>
      </div>
      <DialogDescription className="text-xs text-muted-foreground mt-1">
        Compare system stock with physical count. Adjustments update inventory immediately.
      </DialogDescription>
    </DialogHeader>
  )

  const content = (
    <>
      {/* ── Preview Modal ─────────────────────────────────────────────────── */}
      {showPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
          <div className="bg-background rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col border">
            {/* Preview header */}
            <div className="px-5 py-4 border-b shrink-0">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <ClipboardCheck size={17} className="text-emerald-600" />
                Review Stock Adjustments
              </h2>
              <div className="flex flex-wrap gap-2 mt-2">
                <span className="text-xs bg-slate-100 text-slate-700 px-2 py-1 rounded-full">
                  {branches.find(b => b._id === selectedBranchId)?.name || 'Branch'}
                </span>
                <span className="text-xs bg-slate-100 text-slate-700 px-2 py-1 rounded-full">
                  {reason}
                </span>
                <span className="text-xs bg-amber-100 text-amber-800 px-2 py-1 rounded-full font-medium">
                  {previewItems.length} item{previewItems.length !== 1 ? 's' : ''} adjusted
                </span>
                <span className={cn(
                  'text-xs px-2 py-1 rounded-full font-semibold',
                  signed > 0 ? 'bg-sky-100 text-sky-700' :
                  signed < 0 ? 'bg-red-100 text-red-700' :
                  'bg-slate-100 text-slate-600'
                )}>
                  Net {signed > 0 ? '+' : ''}{signed} units
                </span>
                {hasValueData && (
                  <span className={cn(
                    'text-xs px-2 py-1 rounded-full font-semibold',
                    totalValueImpact >= 0 ? 'bg-sky-100 text-sky-700' : 'bg-red-100 text-red-700'
                  )}>
                    Est. {totalValueImpact >= 0 ? '+' : ''}KSh {Math.round(Math.abs(totalValueImpact)).toLocaleString()}
                  </span>
                )}
              </div>
            </div>

            {/* Preview table */}
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted z-10">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium text-xs text-muted-foreground">Product</th>
                    <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground">System</th>
                    <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground">Physical</th>
                    <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground">Diff</th>
                    <th className="w-8 px-2 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {previewItems.map(c => {
                    const diff = productDiff(c)
                    const suspicious = isSuspicious(c)
                    const valueImpact = estimatedValueImpact(c)
                    const p = productsById.get(c.productId)
                    const sub = p ? [p.brand, p.model, p.variant].filter(Boolean).join(' · ') : ''
                    return (
                      <tr key={c.productId}
                        className={cn(
                          'border-t',
                          diff < 0 ? 'bg-red-50/40' : diff > 0 ? 'bg-sky-50/40' : ''
                        )}
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-start gap-1.5">
                            {suspicious && (
                              <AlertCircle size={13} className="text-amber-500 shrink-0 mt-0.5" title="Large or suspicious variance — please verify" />
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-xs leading-tight truncate">{p?.productName ?? c.productName}</div>
                              {sub && <div className="text-[11px] text-muted-foreground truncate">{sub}</div>}
                              {valueImpact !== null && (
                                <div className={cn('text-[11px] font-medium', valueImpact >= 0 ? 'text-sky-600' : 'text-red-600')}>
                                  {valueImpact >= 0 ? '+' : ''}KSh {Math.round(valueImpact).toLocaleString()}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right text-xs text-muted-foreground tabular-nums">{c.systemStock}</td>
                        <td className="px-3 py-2.5 text-right text-xs font-medium tabular-nums">{physicalOf(c)}</td>
                        <td className="px-3 py-2.5 text-right">{diffBadge(diff)}</td>
                        <td className="px-2 py-2.5 text-right">
                          <button
                            type="button"
                            title="Undo — reset to system stock"
                            onClick={() => undoProductCount(c.productId)}
                            className="p-1 rounded text-muted-foreground hover:text-amber-600 hover:bg-amber-50 transition-colors"
                          >
                            <RotateCcw size={13} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {notes.trim() && (
                <div className="px-4 py-3 border-t text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Notes: </span>{notes}
                </div>
              )}
              {previewItems.some(c => isSuspicious(c)) && (
                <div className="mx-4 my-3 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
                  <AlertCircle size={13} className="shrink-0 mt-0.5 text-amber-500" />
                  <span>Some variances look unusually large. Please verify before confirming.</span>
                </div>
              )}
            </div>

            {/* Preview footer */}
            <div className="px-5 py-3 border-t shrink-0 flex gap-2 justify-end">
              <Button
                type="button"
                onClick={() => setShowPreview(false)}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 h-9 px-4 text-sm font-medium"
                variant="ghost"
                disabled={submitting}
              >
                Back to Edit
              </Button>
              <Button
                type="button"
                onClick={runSubmit}
                disabled={submitting}
                className="bg-emerald-600 hover:bg-emerald-700 text-white h-9 px-5 text-sm font-semibold gap-2"
              >
                {submitting
                  ? <><Loader2 size={15} className="animate-spin" /> Submitting…</>
                  : <><CheckCircle2 size={15} /> Confirm & Submit</>
                }
              </Button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
          <Loader2 size={26} className="animate-spin text-emerald-500" />
          <span className="text-sm">Loading products…</span>
        </div>
      ) : (
        <div className="flex flex-col">

          {/* ── KPI summary cards (compact single row) ──────────────────────── */}
          <div className="px-4 pt-3 pb-2 sm:px-6 flex gap-2">
            {/* Products */}
            <button
              type="button"
              onClick={() => setActiveFilter('all')}
              className={cn(
                'flex-1 flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors',
                activeFilter === 'all'
                  ? 'bg-slate-100 border-slate-300'
                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
              )}
            >
              <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-wide">Products</span>
              <span className="text-xl font-bold leading-tight">{counts.length}</span>
            </button>

            {/* Adjustments */}
            <button
              type="button"
              onClick={() => setActiveFilter(activeFilter === 'adjusted' ? 'all' : 'adjusted')}
              className={cn(
                'flex-1 flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors',
                adjustmentCount > 0
                  ? activeFilter === 'adjusted'
                    ? 'bg-amber-100 border-amber-300'
                    : 'bg-amber-50 border-amber-200 hover:bg-amber-100'
                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
              )}
            >
              <span className={cn('text-[10px] font-medium uppercase tracking-wide', adjustmentCount > 0 ? 'text-amber-700' : 'text-muted-foreground')}>Adjustments</span>
              <span className={cn('text-xl font-bold leading-tight', adjustmentCount > 0 ? 'text-amber-800' : '')}>{adjustmentCount}</span>
            </button>

            {/* Net Diff */}
            <button
              type="button"
              onClick={() => setActiveFilter(activeFilter === 'zero' ? 'all' : 'zero')}
              className={cn(
                'flex-1 flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors',
                signed < 0
                  ? 'bg-red-50 border-red-200 hover:bg-red-100'
                  : 'bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
              )}
            >
              <span className={cn('text-[10px] font-medium uppercase tracking-wide', signed < 0 ? 'text-red-700' : 'text-emerald-700')}>Net Diff</span>
              <span className={cn('text-xl font-bold leading-tight', signed < 0 ? 'text-red-700' : 'text-emerald-700')}>
                {signed > 0 ? '+' : ''}{signed}
              </span>
            </button>
          </div>

          {/* ── Filter chips + Search + Category ────────────────────────────── */}
          <div className="px-4 pb-2 sm:px-6 flex flex-wrap gap-2 items-center">
            {/* Quick chips */}
            <div className="flex gap-1.5">
              {(['all', 'adjusted', 'zero'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setActiveFilter(f)}
                  className={cn(
                    'rounded-full px-3 py-1 text-xs font-medium border transition-colors',
                    activeFilter === f
                      ? 'bg-foreground text-background border-foreground'
                      : 'bg-background border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground'
                  )}
                >
                  {f === 'all' ? `All (${counts.length})` :
                   f === 'adjusted' ? `Adjusted (${adjustmentCount})` :
                   `Zero Stock (${zeroStockCount})`}
                </button>
              ))}
            </div>

            {/* Search */}
            <Input
              placeholder="Search products…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="h-7 text-xs flex-1 min-w-[140px]"
            />

            {/* Category */}
            <select
              value={selectedCategory}
              onChange={e => setSelectedCategory(e.target.value)}
              className="h-7 px-2 border rounded-md text-xs bg-background"
            >
              <option value="all">All categories</option>
              {categories.map(cat => (
                <option key={cat} value={cat}>{cat} ({products.filter(p => p.category === cat).length})</option>
              ))}
            </select>
          </div>

          {/* ── Product table ────────────────────────────────────────────────── */}
          <div className="px-4 sm:px-6">
            <div className="border rounded-lg overflow-hidden">
              <div className="overflow-y-auto" style={{ maxHeight: 'min(calc(100vh - 380px), 55vh)', minHeight: '180px' }}>
                <table className="w-full">
                  <thead className="bg-muted sticky top-0 z-10">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium text-xs text-muted-foreground">Product</th>
                      <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground whitespace-nowrap">System</th>
                      <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground whitespace-nowrap">Physical</th>
                      <th className="text-right px-3 py-2 font-medium text-xs text-muted-foreground whitespace-nowrap">Diff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCounts.map(count => {
                      const diff = productDiff(count)
                      const p = productsById.get(count.productId)
                      const sub = p ? [p.brand, p.model, p.variant].filter(Boolean).join(' · ') : ''
                      const globalIdx = counts.findIndex(c => c.productId === count.productId)
                      const physical = physicalOf(count)
                      const lotPhysicalTotal = count.batches.length > 0
                        ? count.batches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)
                        : null

                      return (
                        <>
                          {/* ── Product row (memoized — unaffected rows skip re-render) ── */}
                          <CountRow
                            key={count.productId}
                            productId={count.productId}
                            productName={p?.productName ?? count.productName}
                            sub={sub}
                            systemStock={count.systemStock}
                            physical={physical}
                            diff={diff}
                            isLotProduct={count.isLotProduct}
                            lotUnit={count.lotUnit}
                            lotsExpanded={count.lotsExpanded}
                            lotPhysicalTotal={lotPhysicalTotal}
                            onToggleLots={rowToggleLots}
                            onSetPhysical={rowSetPhysical}
                            onUndo={rowUndo}
                            onEnableLots={rowEnableLots}
                            onKeyDown={rowKeyDown}
                            registerInput={rowRegisterInput}
                          />

                          {/* ── Enable lots inline config ── */}
                          {count.enableLotsMode && (
                            <tr key={`${count.productId}-enable`} className="bg-indigo-50/50 border-t">
                              <td colSpan={4} className="px-4 py-3">
                                <div className="space-y-2">
                                  <p className="text-xs font-semibold text-indigo-800 flex items-center gap-1.5">
                                    <Layers size={12} />Configure lot tracking for {p?.productName ?? count.productName}
                                  </p>
                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                    <div className="space-y-1">
                                      <span className="text-[10px] text-muted-foreground">Container name</span>
                                      <Input value={count.pendingContainerName}
                                        onChange={e => updatePending(globalIdx, 'pendingContainerName', e.target.value)}
                                        placeholder="e.g. box, roll" className="h-7 text-xs" />
                                    </div>
                                    <div className="space-y-1">
                                      <span className="text-[10px] text-muted-foreground">Base unit</span>
                                      <Input value={count.pendingLotUnit}
                                        onChange={e => updatePending(globalIdx, 'pendingLotUnit', e.target.value)}
                                        placeholder="e.g. pieces, metres" className="h-7 text-xs" />
                                    </div>
                                    <div className="space-y-1">
                                      <span className="text-[10px] text-muted-foreground">
                                        {count.pendingLotUnit || 'units'} per {count.pendingContainerName || 'container'}
                                      </span>
                                      <Input type="number" min="1" step="1"
                                        value={count.pendingLotSize}
                                        onChange={e => updatePending(globalIdx, 'pendingLotSize', e.target.value)}
                                        onFocus={e => e.target.select()}
                                        className="h-7 text-xs" />
                                    </div>
                                  </div>
                                  <div className="flex gap-2">
                                    <Button type="button" size="sm" className="h-7 text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
                                      onClick={() => confirmEnableLots(globalIdx)}>Confirm</Button>
                                    <Button type="button" variant="ghost" size="sm" className="h-7 text-xs"
                                      onClick={() => cancelEnableLots(globalIdx)}>Cancel</Button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}

                          {/* ── Lot sub-rows ── */}
                          {count.isLotProduct && count.lotsExpanded && (
                            <tr key={`${count.productId}-lots`} className="bg-blue-50/30">
                              <td colSpan={4} className="px-3 pb-3 pt-1">
                                {count.batchesLoading ? (
                                  <div className="text-xs text-muted-foreground py-2 pl-6 flex items-center gap-2">
                                    <Loader2 size={12} className="animate-spin" /> Loading lots…
                                  </div>
                                ) : count.migrationMode ? (
                                  <div className="pl-6 space-y-2">
                                    <div className="flex items-start gap-2 p-2 bg-amber-50 border border-amber-200 rounded-lg">
                                      <PackageCheck size={13} className="text-amber-600 shrink-0 mt-0.5" />
                                      <div className="text-xs text-amber-800">
                                        <span className="font-semibold">No lots defined yet.</span>{' '}
                                        System stock is <span className="font-semibold">{count.systemStock} {count.lotUnit}</span>.
                                        Define batches below — they must total exactly {count.systemStock}.
                                      </div>
                                    </div>
                                    <div className="hidden sm:grid grid-cols-12 gap-2 text-[10px] text-muted-foreground px-1">
                                      <span className="col-span-6">Label</span>
                                      <span className="col-span-4 text-right">Qty ({count.lotUnit})</span>
                                      <span className="col-span-2" />
                                    </div>
                                    {count.migrationLots.map(row => (
                                      <div key={row.id} className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center">
                                        <div className="col-span-2 sm:col-span-6">
                                          <Input value={row.label}
                                            onChange={e => updateMigrationRow(globalIdx, row.id, 'label', e.target.value)}
                                            placeholder="e.g. Box 1" className="h-7 text-xs" />
                                        </div>
                                        <div className="sm:col-span-4">
                                          <Input type="number" min="0" step="any"
                                            value={row.quantity || ''}
                                            onChange={e => updateMigrationRow(globalIdx, row.id, 'quantity', e.target.value)}
                                            onFocus={e => e.target.select()}
                                            placeholder="0" className="h-7 text-xs text-right w-full" />
                                        </div>
                                        <div className="col-span-1 sm:col-span-2 flex justify-end">
                                          <button type="button"
                                            onClick={() => removeMigrationRow(globalIdx, row.id)}
                                            className="p-1 text-muted-foreground hover:text-red-500 transition-colors">
                                            <Trash2 size={12} />
                                          </button>
                                        </div>
                                      </div>
                                    ))}
                                    <div className={cn(
                                      'flex justify-between text-xs px-1 font-medium',
                                      migrationTotal(count.migrationLots) === count.systemStock ? 'text-emerald-600' : 'text-amber-600'
                                    )}>
                                      <span>Total allocated:</span>
                                      <span>{migrationTotal(count.migrationLots)} / {count.systemStock} {count.lotUnit}</span>
                                    </div>
                                    <button type="button"
                                      onClick={() => addMigrationRow(globalIdx)}
                                      className="w-full flex items-center justify-center gap-1 h-7 text-xs border border-dashed rounded-md text-muted-foreground hover:border-indigo-400 hover:text-indigo-600 transition-colors">
                                      <Plus size={12} />Add {count.lotContainerName || 'batch'}
                                    </button>
                                  </div>
                                ) : count.batches.length === 0 ? (
                                  <div className="text-xs text-muted-foreground py-2 pl-6">
                                    No active lots found. Receive stock first to create lots.
                                  </div>
                                ) : (
                                  <div className="pl-6 space-y-1.5">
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
                                        <div key={batch.batchId} className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center py-0.5">
                                          <div className="col-span-2 sm:col-span-4">
                                            <div className="text-xs font-medium truncate">{batch.lotLabel}</div>
                                            <div className="text-[10px] text-muted-foreground truncate">{batch.lotId}</div>
                                          </div>
                                          <div className="col-span-1 sm:col-span-2 text-right text-xs text-muted-foreground tabular-nums">
                                            <span className="sm:hidden mr-1">Sys:</span>{batch.systemQuantity}
                                          </div>
                                          <div className="col-span-1 sm:col-span-3">
                                            <Input type="number" min="0"
                                              value={batch.physicalQuantity}
                                              onChange={e => updateBatchPhysical(globalIdx, batch.batchId, parseFloat(e.target.value) || 0)}
                                              onClick={e => e.stopPropagation()}
                                              className="w-full text-right text-xs h-7" />
                                          </div>
                                          <div className="col-span-1 sm:col-span-2 text-right">
                                            <span className={cn('text-xs font-semibold tabular-nums', diffColor(bd))}>
                                              {bd > 0 ? '+' : ''}{bd !== 0 ? bd : <span className="text-emerald-500">✓</span>}
                                            </span>
                                          </div>
                                          <div className="col-span-1 sm:col-span-1 text-[10px] text-muted-foreground text-right">
                                            {batch.status === 'depleted' && <span className="text-orange-500">dep.</span>}
                                          </div>
                                        </div>
                                      )
                                    })}
                                    <div className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 sm:gap-2 items-center pt-1.5 border-t text-xs font-semibold">
                                      <div className="col-span-1 sm:col-span-4 text-muted-foreground">Total</div>
                                      <div className="col-span-1 sm:col-span-2 text-right text-muted-foreground tabular-nums">
                                        {count.batches.reduce((s, b) => s + b.systemQuantity, 0)}
                                      </div>
                                      <div className="col-span-1 sm:col-span-3 text-right tabular-nums">
                                        {count.batches.reduce((s, b) => s + (Number(b.physicalQuantity) || 0), 0)}
                                        <span className="text-[10px] font-normal ml-0.5 text-muted-foreground">{count.lotUnit}</span>
                                      </div>
                                      <div className="col-span-1 sm:col-span-2 text-right tabular-nums">
                                        {(() => { const td = count.batches.reduce((s, b) => s + batchDiff(b), 0); return <span className={diffColor(td)}>{td > 0 ? '+' : ''}{td}</span> })()}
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
          </div>

          {/* ── Reason presets + collapsed Notes ────────────────────────────── */}
          <div className="px-4 pt-3 pb-2 sm:px-6 space-y-2">
            {/* Reason quick-select */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-medium text-muted-foreground shrink-0">Reason:</span>
              <div className="flex flex-wrap gap-1.5">
                {REASON_PRESETS.map(r => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-xs border transition-colors',
                      reason === r
                        ? 'bg-foreground text-background border-foreground'
                        : 'bg-background border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground'
                    )}
                  >{r}</button>
                ))}
                {!REASON_PRESETS.includes(reason) && reason.trim() && (
                  <span className="rounded-full px-2.5 py-1 text-xs border bg-foreground text-background border-foreground">
                    {reason}
                  </span>
                )}
              </div>
            </div>

            {/* Notes toggle */}
            <button
              type="button"
              onClick={() => setNotesOpen(v => !v)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              <StickyNote size={12} />
              {notes.trim() ? 'Notes' : '+ Add note'}
              {notes.trim() && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              {notesOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
            {notesOpen && (
              <Textarea
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Additional observations, damaged items, etc."
                rows={2}
                className="text-sm resize-none"
                // Focus on expand WITHOUT the browser's focus-scroll — autoFocus
                // here was jumping scroll containers and pushing the notes block
                // visually outside the dialog bounds.
                ref={el => el?.focus({ preventScroll: true })}
              />
            )}
          </div>

          {/* ── Sticky footer action bar ─────────────────────────────────────── */}
          <div className="px-4 py-3 sm:px-6 border-t bg-background mt-auto flex items-center gap-3">
            <div className="flex-1 min-w-0">
              {adjustmentCount > 0 ? (
                <span className="text-xs text-amber-700 font-medium">
                  {adjustmentCount} item{adjustmentCount !== 1 ? 's' : ''} adjusted
                  {' · '}
                  <span className={signed < 0 ? 'text-red-600' : 'text-sky-600'}>
                    Net {signed > 0 ? '+' : ''}{signed} units
                  </span>
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">No adjustments yet</span>
              )}
            </div>
            <Button
              type="button"
              onClick={() => closeGuard.guardedOnOpenChange(false)}
              disabled={submitting}
              className="bg-slate-100 hover:bg-slate-200 text-slate-700 h-9 px-4 text-sm font-medium"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={submitting}
              className={cn(
                'h-9 px-5 text-sm font-semibold gap-2',
                adjustmentCount > 0 || counts.some(c => c.migrationMode && c.migrationLots.length > 0)
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                  : 'bg-slate-200 text-slate-500 cursor-default'
              )}
            >
              {submitting
                ? <><Loader2 size={15} className="animate-spin" /> Processing…</>
                : adjustmentCount > 0
                  ? <>Submit Count ({adjustmentCount})</>
                  : <>Submit Count</>
              }
            </Button>
          </div>
        </div>
      )}

      {closeGuard.guardDialog}
    </>
  )

  // Pop-out window: render just the body content; PopoutShell provides the
  // InlinePanel frame.
  if (inline) {
    return <div className="w-full max-w-7xl mx-auto flex flex-col h-full">{content}</div>
  }

  return (
    <Dialog open={open} onOpenChange={closeGuard.guardedOnOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-6xl h-[calc(100vh-2rem)] sm:h-auto sm:max-h-[92vh] flex flex-col p-0 gap-0">
        {dialogHeader}
        {content}
      </DialogContent>
    </Dialog>
  )
}
