'use client'

/**
 * MergeAndCountDialog
 * ─────────────────────────────────────────────────────────────────────────────
 * Resolves duplicate product catalog entries in two steps:
 *   1. The user picks which record to keep (the winner) and optionally adopts
 *      field values from the other records — or from a proposed new entry.
 *   2. For each branch that holds inventory for any of the selected products,
 *      the user enters the physically-counted stock. Empty = skip that branch.
 *
 * On confirm, calls POST /api/products/:winnerId/merge which soft-archives the
 * losers, patches the winner, and upserts ProductInventory to the entered counts
 * with an ADJUSTMENT StockLedger entry for each branch.
 *
 * Two modes:
 *   • Multi-record (products.length >= 2) — full merge: pick winner, diff
 *     fields across records, count stock. Losers are soft-archived.
 *   • Single-record (products.length === 1, with proposedFields) — creation-time
 *     duplicate flow: the duplicate POST was rejected with 409 and the existing
 *     catalog record is passed as the sole product. The card's entered values
 *     arrive as proposedFields shown as a "Your entry" column. No losers are
 *     archived; the winner is patched with adopted values and stock counted.
 *
 * Usage:
 *   <MergeAndCountDialog
 *     open={open}
 *     onOpenChange={setOpen}
 *     products={selectedProducts}            // 1–5 Product objects
 *     branches={branches}                    // { _id, name }[]
 *     proposedFields={cardEntry}            // optional — single-record mode
 *     onSuccess={() => { fetchProducts(); setOpen(false) }}
 *   />
 */

import { useState, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Loader2, AlertTriangle, CheckCircle2, Merge } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MergeProduct {
  _id: string
  productName: string
  brand?: string
  model?: string
  variant?: string
  category?: string
  buyingPrice?: number
  sellingPrice?: number
  barcode?: string
  unit?: string
  description?: string
  createdAt?: string
  stock?: number
}

interface BranchInventory {
  branchId: string
  branchName: string
  stock: number
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  products: MergeProduct[]
  branches: { _id: string; name: string; code?: string }[]
  proposedFields?: Partial<Record<string, any>>  // entered values from the rejected card
  onSuccess: () => void
}

// Sentinel identifying the proposed (typed-but-never-saved) entry in overrides
const PROPOSED = '__proposed__'

const DIFFABLE_FIELDS: { key: string; label: string }[] = [
  { key: 'buyingPrice',  label: 'Buying price' },
  { key: 'sellingPrice', label: 'Selling price' },
  { key: 'barcode',      label: 'Barcode' },
  { key: 'unit',         label: 'Unit' },
  { key: 'category',     label: 'Category' },
  { key: 'description',  label: 'Description' },
]

function fmt(d: string | undefined) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MergeAndCountDialog({ open, onOpenChange, products, branches, proposedFields, onSuccess }: Props) {
  const [winnerId, setWinnerId]             = useState<string>('')
  const [fieldOverrides, setFieldOverrides] = useState<Record<string, string>>({})
  const [branchCounts, setBranchCounts]     = useState<Record<string, string>>({})
  const [branchInventory, setBranchInventory] = useState<BranchInventory[]>([])
  const [loadingInventory, setLoadingInventory] = useState(false)
  const [submitting, setSubmitting]         = useState(false)

  const singleMode = products.length === 1

  // Reset state whenever the dialog opens with a new set of products
  useEffect(() => {
    if (!open || products.length < 1) return
    if (singleMode) {
      setWinnerId(products[0]._id)
    } else {
      const sorted = [...products].sort((a, b) =>
        new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime()
      )
      setWinnerId(sorted[0]._id)
    }
    setFieldOverrides({})
    setBranchCounts({})
    fetchBranchInventory()
  }, [open, products.map(p => p._id).join(',')])

  async function fetchBranchInventory() {
    if (products.length < 1 || branches.length === 0) return
    setLoadingInventory(true)
    try {
      const ids = products.map(p => p._id)
      const res = await fetch(`/api/products/branch-inventory?ids=${ids.join(',')}`)
      if (res.ok) {
        const data = await res.json()
        const byBranch = new Map<string, number>()
        for (const inv of (data.inventory || [])) {
          byBranch.set(inv.branchId, (byBranch.get(inv.branchId) ?? 0) + inv.stock)
        }
        const enriched: BranchInventory[] = []
        for (const branch of branches) {
          const stock = byBranch.get(branch._id) ?? 0
          if (stock > 0 || branches.length === 1) {
            enriched.push({ branchId: branch._id, branchName: branch.name, stock })
          }
        }
        setBranchInventory(enriched.length > 0 ? enriched : [])
      } else {
        setBranchInventory([])
      }
    } catch {
      setBranchInventory([])
    } finally {
      setLoadingInventory(false)
    }
  }

  // ── Derived values ─────────────────────────────────────────────────────────
  const winner  = products.find(p => p._id === winnerId)
  const losers  = products.filter(p => p._id !== winnerId)

  // Fields that differ across products — or between the winner and the proposed
  // entry in single-record mode. Only those are shown in the diff table.
  const differingFields = DIFFABLE_FIELDS.filter(({ key }) => {
    const vals = products.map(p => String(p[key] ?? ''))
    if (new Set(vals).size > 1) return true
    if (proposedFields && proposedFields[key] !== undefined) {
      return String(proposedFields[key]) !== String(winner?.[key as keyof MergeProduct] ?? '')
    }
    return false
  })

  function buildCatalogPatches(): Record<string, any> {
    const patches: Record<string, any> = {}
    for (const [key, source] of Object.entries(fieldOverrides)) {
      if (source === PROPOSED) {
        if (proposedFields && proposedFields[key] !== undefined) patches[key] = proposedFields[key]
      } else {
        const sourceProduct = products.find(p => p._id === source)
        if (sourceProduct) patches[key] = (sourceProduct as any)[key]
      }
    }
    return patches
  }

  function buildBranchCounts() {
    return Object.entries(branchCounts)
      .filter(([, v]) => v !== '' && !isNaN(Number(v)))
      .map(([branchId, count]) => ({ branchId, count: Math.max(0, Math.floor(Number(count))) }))
  }

  // ── Submit ─────────────────────────────────────────────────────────────────
  async function handleConfirm() {
    if (!winnerId) { toast.error('Please select which record to keep'); return }

    const bc = buildBranchCounts()
    if (bc.length === 0) {
      toast.error('Enter the current stock count for at least one branch')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch(`/api/products/${winnerId}/merge`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loserIds:       losers.map(p => p._id),
          catalogPatches: buildCatalogPatches(),
          branchCounts:   bc,
        }),
      })

      if (!res.ok) {
        const err = await res.json()
        toast.error(err.error || 'Merge failed')
        return
      }

      toast.success(
        losers.length > 0
          ? `Merged ${losers.length} duplicate${losers.length !== 1 ? 's' : ''} — stock counts updated`
          : 'Record updated — stock counts set',
        { duration: 5000 }
      )
      onSuccess()
    } catch {
      toast.error('Network error — merge failed')
    } finally {
      setSubmitting(false)
    }
  }

  if (products.length < 1) return null

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <Dialog open={open} onOpenChange={open => { if (!submitting) onOpenChange(open) }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Merge size={18} className="text-orange-500" />
            Merge &amp; Count
          </DialogTitle>
          <DialogDescription>
            {singleMode
              ? 'This item already exists. Adopt any better values below, then enter the current physical stock.'
              : 'Keep one record, archive the rest, then enter the current physical stock.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 pt-1">

          {/* ── Step 1: Pick winner (multi-record mode only) ──────────────── */}
          {!singleMode && (
            <section>
              <Label className="text-sm font-semibold mb-2 block">1. Which record do you want to keep?</Label>
              <div className="space-y-2">
                {products.map(p => (
                  <button
                    key={p._id}
                    type="button"
                    onClick={() => setWinnerId(p._id)}
                    className={cn(
                      'w-full text-left px-3 py-2.5 rounded-lg border text-sm transition-colors',
                      p._id === winnerId
                        ? 'border-green-500 bg-green-50 ring-1 ring-green-400'
                        : 'border-gray-200 hover:border-gray-300 bg-white'
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        {[p.productName, p.brand, p.model, p.variant].filter(Boolean).join(' · ')}
                      </span>
                      <div className="flex items-center gap-2">
                        {p._id === winnerId && (
                          <Badge variant="outline" className="text-green-700 border-green-500 bg-green-50 text-xs">
                            <CheckCircle2 size={10} className="mr-1" /> Keep
                          </Badge>
                        )}
                        {p._id !== winnerId && (
                          <Badge variant="outline" className="text-gray-400 text-xs">Archive</Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          created {fmt(p.createdAt)}
                        </span>
                      </div>
                    </div>
                    {(p.buyingPrice || p.sellingPrice) && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Buy: {p.buyingPrice ?? '—'} · Sell: {p.sellingPrice ?? '—'}
                        {p.barcode ? ` · Barcode: ${p.barcode}` : ''}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* ── Step 2: Field diff (only shown if values differ) ──────────── */}
          {differingFields.length > 0 && (
            <section>
              <Label className="text-sm font-semibold mb-2 block">
                {singleMode ? '1.' : '2.'} These values differ — click one to use it
              </Label>
              <div className="border rounded-lg overflow-x-auto text-sm">
                <table className="w-full">
                  <thead>
                    <tr className="bg-muted text-xs text-muted-foreground">
                      <th className="text-left px-3 py-2 font-medium w-24">Field</th>
                      {products.map(p => (
                        <th key={p._id} className="text-left px-3 py-2 font-medium whitespace-nowrap">
                          {p._id === winnerId ? (
                            <span className="text-green-700">Keep ({p.productName.substring(0, 12)}…)</span>
                          ) : (
                            <span className="text-muted-foreground">{p.productName.substring(0, 12)}…</span>
                          )}
                        </th>
                      ))}
                      {proposedFields && (
                        <th className="text-left px-3 py-2 font-medium whitespace-nowrap text-orange-700">
                          Your new entry
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {differingFields.map(({ key, label }) => {
                      const selectedSource = fieldOverrides[key] ?? winnerId
                      return (
                        <tr key={key} className="border-t">
                          <td className="px-3 py-2 text-muted-foreground font-medium">{label}</td>
                          {products.map(p => {
                            const val = (p as any)[key]
                            const isSelected = selectedSource === p._id
                            return (
                              <td key={p._id} className="px-3 py-2">
                                <button
                                  type="button"
                                  onClick={() => setFieldOverrides(prev => ({ ...prev, [key]: p._id }))}
                                  className={cn(
                                    'text-left w-full px-2 py-1 rounded transition-colors text-xs',
                                    isSelected
                                      ? 'bg-green-100 text-green-800 ring-1 ring-green-400'
                                      : 'hover:bg-gray-50 text-muted-foreground'
                                  )}
                                >
                                  {val !== undefined && val !== null && val !== '' ? String(val) : <em className="opacity-50">empty</em>}
                                </button>
                              </td>
                            )
                          })}
                          {proposedFields && (
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                onClick={() => setFieldOverrides(prev => ({ ...prev, [key]: PROPOSED }))}
                                className={cn(
                                  'text-left w-full px-2 py-1 rounded transition-colors text-xs',
                                  selectedSource === PROPOSED
                                    ? 'bg-orange-100 text-orange-800 ring-1 ring-orange-400'
                                    : 'hover:bg-gray-50 text-muted-foreground'
                                )}
                              >
                                {proposedFields[key] !== undefined && proposedFields[key] !== null && proposedFields[key] !== ''
                                  ? String(proposedFields[key])
                                  : <em className="opacity-50">empty</em>}
                              </button>
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <p className="text-xs text-muted-foreground px-3 py-2 bg-muted/50">
                  Green cells update the kept record. Leave as-is to keep its existing value.
                </p>
              </div>
            </section>
          )}

          {/* ── Stock counts ─────────────────────────────────────────────── */}
          <section>
            <Label className="text-sm font-semibold mb-1 block">
              {differingFields.length > 0 ? (singleMode ? '2.' : '3.') : (singleMode ? '2.' : '2.')} Enter current physical stock count
            </Label>
            <p className="text-xs text-muted-foreground mb-3">
              Count what you physically have on the shelf right now. Leave a branch empty to skip it.
            </p>

            {loadingInventory ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-3">
                <Loader2 size={14} className="animate-spin" /> Loading branch inventory…
              </div>
            ) : (
              <div className="space-y-2">
                {(branchInventory.length > 0 ? branchInventory : branches.map(b => ({ branchId: b._id, branchName: b.name, stock: 0 }))).map(bi => (
                  <div key={bi.branchId} className="flex items-center gap-3">
                    <Label className="w-32 shrink-0 text-sm">{bi.branchName}</Label>
                    <Input
                      type="number"
                      min="0"
                      placeholder="count…"
                      value={branchCounts[bi.branchId] ?? ''}
                      onChange={e => setBranchCounts(prev => ({ ...prev, [bi.branchId]: e.target.value }))}
                      className="w-28 h-8 text-sm"
                    />
                    <span className="text-xs text-muted-foreground">
                      currently {bi.stock} in system
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* ── Summary alert ────────────────────────────────────────────── */}
          {losers.length > 0 && (
            <Alert className="border-orange-200 bg-orange-50/50">
              <AlertTriangle size={14} className="text-orange-600" />
              <AlertDescription className="text-xs text-orange-800">
                <strong>{losers.map(p => p.productName).join(', ')}</strong>
                {losers.length === 1 ? ' will be' : ' will each be'} archived and hidden from all lists.
                Historical sales referencing {losers.length === 1 ? 'it' : 'them'} remain intact.
              </AlertDescription>
            </Alert>
          )}

          {/* ── Actions ──────────────────────────────────────────────────── */}
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleConfirm}
              disabled={submitting || !winnerId || buildBranchCounts().length === 0}
              className="min-w-[140px]"
            >
              {submitting ? (
                <><Loader2 size={14} className="mr-1.5 animate-spin" /> Merging…</>
              ) : (
                <>Confirm Merge &amp; Count</>
              )}
            </Button>
          </div>

        </div>
      </DialogContent>
    </Dialog>
  )
}
