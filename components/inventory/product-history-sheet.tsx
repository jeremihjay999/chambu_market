'use client'

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  TrendingUp,
  TrendingDown,
  AlertCircle,
  Package,
  Search,
  Calendar,
  X,
  ArrowUpDown,
  Loader2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { branchFetch } from '@/lib/branch-fetch'

const PAGE_SIZE = 200

// ── Types ─────────────────────────────────────────────────────────────────────

interface Product {
  _id: string
  productName: string
  brand?: string
  model?: string
  variant?: string
}

interface LedgerEntry {
  _id: string
  type: string
  timestamp: string
  quantity: number
  previousStock: number
  newStock: number
  productId?: { _id: string; productName: string; brand?: string; variant?: string }
  branchId?: { _id: string; name: string; code: string } | null
  supplierId?: { _id: string; name: string } | null
  staffId?: { _id: string; name: string; firstName?: string; lastName?: string } | null
  supplierName?: string
  reference?: string
  orderNumber?: string
  reason?: string
  notes?: string
  lotLabel?: string
}

// Sale-price join returned by /api/inventory/stock-ledger for single-product
// queries — powers the "Sold at" line on SALE rows and the price summary strip.
interface SaleJoin {
  byOrder: Record<string, Array<{ unitPrice: number; saleType?: string }>>
  stats: { count: number; min: number; median: number; max: number } | null
  product: {
    sellingPrice: number | null
    wholeSale: number | null
    buyingPrice: number | null   // null when the caller lacks buying-price permission
    lotUnit: string
  } | null
}

// Movement-type filter pills. Keys map 1:1 to StockLedger `type` values.
const TYPE_FILTERS: Array<{ key: string; label: string }> = [
  { key: 'all',       label: 'All' },
  { key: 'SALE',      label: 'Sales' },
  { key: 'STOCK_IN',  label: 'Stock In' },
  { key: 'RETURN',    label: 'Returns' },
  { key: 'ADJUSTMENT', label: 'Adjustments' },
  { key: 'TRANSFER_IN',  label: 'Transfers In' },
  { key: 'TRANSFER_OUT', label: 'Transfers Out' },
  { key: 'DAMAGE',    label: 'Damage' },
]

interface Cursor {
  timestamp: string
  id: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const TYPE_META: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
  STOCK_IN:     { label: 'Stock In',      color: 'bg-emerald-100 text-emerald-800', icon: <TrendingUp size={13} className="text-emerald-600" /> },
  SALE:         { label: 'Sale',          color: 'bg-blue-100 text-blue-800',       icon: <TrendingDown size={13} className="text-blue-600" /> },
  RETURN:       { label: 'Return',        color: 'bg-purple-100 text-purple-800',   icon: <TrendingUp size={13} className="text-purple-600" /> },
  EXCHANGE_IN:  { label: 'Exchange In',   color: 'bg-cyan-100 text-cyan-800',       icon: <TrendingUp size={13} className="text-cyan-600" /> },
  EXCHANGE_OUT: { label: 'Exchange Out',  color: 'bg-cyan-100 text-cyan-800',       icon: <TrendingDown size={13} className="text-cyan-600" /> },
  TRANSFER_IN:  { label: 'Transfer In',   color: 'bg-indigo-100 text-indigo-800',   icon: <TrendingUp size={13} className="text-indigo-600" /> },
  TRANSFER_OUT: { label: 'Transfer Out',  color: 'bg-orange-100 text-orange-800',   icon: <TrendingDown size={13} className="text-orange-600" /> },
  ADJUSTMENT:   { label: 'Adjustment',    color: 'bg-yellow-100 text-yellow-800',   icon: <Package size={13} className="text-yellow-600" /> },
  DAMAGE:       { label: 'Damage',        color: 'bg-red-100 text-red-800',         icon: <AlertCircle size={13} className="text-red-600" /> },
  WASTAGE:      { label: 'Wastage',       color: 'bg-red-100 text-red-800',         icon: <AlertCircle size={13} className="text-red-600" /> },
  EXPIRED:      { label: 'Expired',       color: 'bg-red-100 text-red-800',         icon: <AlertCircle size={13} className="text-red-600" /> },
  LOSS:         { label: 'Loss',          color: 'bg-red-100 text-red-800',         icon: <AlertCircle size={13} className="text-red-600" /> },
  IMPORT:       { label: 'Import',        color: 'bg-emerald-100 text-emerald-800', icon: <TrendingUp size={13} className="text-emerald-600" /> },
  MANUAL:       { label: 'Manual',        color: 'bg-gray-100 text-gray-700',       icon: <Package size={13} className="text-gray-600" /> },
}

function getTypeMeta(type: string) {
  return TYPE_META[type] ?? { label: type, color: 'bg-gray-100 text-gray-700', icon: <Package size={13} /> }
}

function formatStaffName(s: LedgerEntry['staffId']): string {
  if (!s) return '—'
  if (s.firstName || s.lastName) return `${s.firstName ?? ''} ${s.lastName ?? ''}`.trim()
  return s.name || '—'
}

function formatProductLabel(p: Product) {
  return [p.brand, p.variant, p.productName].filter(Boolean).join(' › ')
}

function formatDetail(e: LedgerEntry): string | null {
  if (e.type === 'STOCK_IN' || e.type === 'IMPORT') {
    const parts: string[] = []
    if (e.supplierId?.name || e.supplierName) parts.push(`Supplier: ${e.supplierId?.name ?? e.supplierName}`)
    if (e.reference) parts.push(`Ref: ${e.reference}`)
    return parts.join(' · ') || null
  }
  if (e.type === 'SALE' || e.type === 'EXCHANGE_OUT' || e.type === 'RETURN' || e.type === 'EXCHANGE_IN') {
    return e.orderNumber ? `Order: ${e.orderNumber}` : null
  }
  if (e.type === 'ADJUSTMENT' || e.type === 'MANUAL' || e.type === 'DAMAGE' || e.type === 'WASTAGE' || e.type === 'LOSS' || e.type === 'EXPIRED') {
    return e.reason || e.notes || null
  }
  return e.notes || null
}

// ── Product search with debounce ──────────────────────────────────────────────

function useProductSearch(query: string) {
  const [results, setResults] = useState<Product[]>([])
  const [loading, setLoading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!query.trim()) { setResults([]); return }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await branchFetch(`/api/products?search=${encodeURIComponent(query)}&namesOnly=true&limit=20`)
        if (res.ok) {
          const data = await res.json()
          setResults(data.products || [])
        }
      } catch { /* ignore */ } finally { setLoading(false) }
    }, 150)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [query])

  return { results, loading }
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  open: boolean
  onOpenChange: (v: boolean) => void
  initialProduct?: Product | null
}

export function ProductHistorySheet({ open, onOpenChange, initialProduct }: Props) {
  // Product selection
  const [searchInput, setSearchInput]       = useState('')
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(initialProduct ?? null)
  const [showDropdown, setShowDropdown]     = useState(false)
  const { results: searchResults, loading: searchLoading } = useProductSearch(searchInput)

  // Date range (optional)
  const [startDate, setStartDate]           = useState('')
  const [endDate, setEndDate]               = useState('')
  const [showDateFilter, setShowDateFilter] = useState(false)

  // Ordering — default oldest-first (chronological story)
  const [newestFirst, setNewestFirst]       = useState(false)

  // Movement-type filter (SALE / STOCK_IN / …). 'all' shows every type.
  const [activeType, setActiveType]         = useState<string>('all')

  // Sale-price join for the selected product ("Sold at" + price summary)
  const [saleJoin, setSaleJoin]             = useState<SaleJoin | null>(null)

  // Paginated ledger data
  // All entries are stored newest-first (the DB sort order).
  // We flip the array for display when newestFirst === false.
  const [entries, setEntries]           = useState<LedgerEntry[]>([])
  const [hasMore, setHasMore]           = useState(false)
  const [nextCursor, setNextCursor]     = useState<Cursor | null>(null)
  const [loading, setLoading]           = useState(false)
  const [loadingMore, setLoadingMore]   = useState(false)

  // Reset when sheet closes
  useEffect(() => {
    if (!open) {
      setSearchInput('')
      setSelectedProduct(initialProduct ?? null)
      setEntries([])
      setHasMore(false)
      setNextCursor(null)
      setStartDate('')
      setEndDate('')
      setShowDateFilter(false)
      setNewestFirst(false)
      setActiveType('all')
      setSaleJoin(null)
    }
  }, [open, initialProduct])

  // ── Fetch first page ──────────────────────────────────────────────────────

  const fetchFirstPage = useCallback(async (product: Product) => {
    setLoading(true)
    setEntries([])
    setHasMore(false)
    setNextCursor(null)
    setSaleJoin(null)
    try {
      const params = new URLSearchParams({
        productId: product._id,
        pageSize:  String(PAGE_SIZE),
      })
      if (activeType !== 'all') params.append('type', activeType)
      if (startDate) params.append('startDate', startDate)
      if (endDate)   params.append('endDate', endDate + 'T23:59:59')

      const res = await branchFetch(`/api/inventory/stock-ledger?${params}`)
      if (res.ok) {
        const data = await res.json()
        setEntries(data.ledger || [])
        setHasMore(data.hasMore ?? false)
        setNextCursor(data.nextCursor ?? null)
        setSaleJoin(data.saleJoin ?? null)
      }
    } catch { /* network — keep empty */ } finally { setLoading(false) }
  }, [startDate, endDate, activeType])

  useEffect(() => {
    if (selectedProduct) fetchFirstPage(selectedProduct)
  }, [selectedProduct, fetchFirstPage])

  // ── Load more (append next page) ─────────────────────────────────────────

  async function loadMore() {
    if (!selectedProduct || !nextCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const params = new URLSearchParams({
        productId:       selectedProduct._id,
        pageSize:        String(PAGE_SIZE),
        beforeTimestamp: nextCursor.timestamp,
        beforeId:        nextCursor.id,
      })
      if (activeType !== 'all') params.append('type', activeType)
      if (startDate) params.append('startDate', startDate)
      if (endDate)   params.append('endDate', endDate + 'T23:59:59')

      const res = await branchFetch(`/api/inventory/stock-ledger?${params}`)
      if (res.ok) {
        const data = await res.json()
        setEntries(prev => [...prev, ...(data.ledger || [])])
        setHasMore(data.hasMore ?? false)
        setNextCursor(data.nextCursor ?? null)
      }
    } catch { /* network */ } finally { setLoadingMore(false) }
  }

  // ── UI helpers ────────────────────────────────────────────────────────────

  function selectProduct(p: Product) {
    setSelectedProduct(p)
    setSearchInput('')
    setShowDropdown(false)
  }

  function clearProduct() {
    setSelectedProduct(null)
    setEntries([])
    setHasMore(false)
    setNextCursor(null)
  }

  // Entries come from DB newest-first. Reverse for oldest-first display.
  const displayedEntries = useMemo(
    () => newestFirst ? entries : [...entries].reverse(),
    [entries, newestFirst]
  )

  // Current stock = most recent entry's newStock (entries[0] is newest)
  const currentStock = entries.length > 0 ? entries[0].newStock : null

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-xl flex flex-col p-0 gap-0">

        {/* Header */}
        <SheetHeader className="px-5 pt-5 pb-3 border-b shrink-0">
          <SheetTitle className="flex items-center gap-2 text-base">
            <Package size={18} className="text-primary" />
            Product History
          </SheetTitle>
          <SheetDescription className="text-xs">
            Full stock movement timeline for a product at the current branch.
          </SheetDescription>
        </SheetHeader>

        {/* Controls */}
        <div className="px-5 py-3 space-y-3 border-b shrink-0">

          {/* Product selection / search */}
          {selectedProduct ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">{formatProductLabel(selectedProduct)}</p>
                {currentStock !== null && (
                  <p className="text-xs text-muted-foreground">
                    Current stock at this branch:{' '}
                    <span className={cn('font-semibold', currentStock <= 0 ? 'text-red-600' : 'text-emerald-600')}>
                      {currentStock}
                    </span>
                  </p>
                )}
                {saleJoin?.product && (
                  <p className="text-xs text-muted-foreground">
                    List{' '}
                    <span className="font-semibold text-foreground">
                      {saleJoin.product.sellingPrice != null ? `KES ${saleJoin.product.sellingPrice.toLocaleString()}` : '—'}
                    </span>
                    {saleJoin.product.wholeSale ? ` · Wholesale KES ${saleJoin.product.wholeSale.toLocaleString()}` : ''}
                    {saleJoin.product.buyingPrice != null && ` · Cost KES ${saleJoin.product.buyingPrice.toLocaleString()}`}
                  </p>
                )}
                {saleJoin?.stats && (
                  <p className="text-xs text-muted-foreground">
                    Sold at:{' '}
                    <span className="font-semibold text-foreground">
                      min KES {saleJoin.stats.min.toLocaleString()} · typical KES {saleJoin.stats.median.toLocaleString()} · max KES {saleJoin.stats.max.toLocaleString()}
                    </span>
                    {' '}across {saleJoin.stats.count} sale line{saleJoin.stats.count !== 1 ? 's' : ''}
                  </p>
                )}
              </div>
              <button
                onClick={clearProduct}
                className="shrink-0 p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                aria-label="Clear product"
              >
                <X size={15} />
              </button>
            </div>
          ) : (
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <Input
                placeholder="Search product name…"
                value={searchInput}
                onChange={e => { setSearchInput(e.target.value); setShowDropdown(true) }}
                onFocus={() => setShowDropdown(true)}
                className="pl-9 h-9 text-sm"
                autoFocus
              />
              {showDropdown && searchInput.trim() && (
                <div className="absolute z-50 mt-1 w-full rounded-lg border bg-popover shadow-md overflow-hidden">
                  {searchLoading ? (
                    <p className="px-3 py-2 text-xs text-muted-foreground">Searching…</p>
                  ) : searchResults.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-muted-foreground">No products found</p>
                  ) : (
                    <ul className="max-h-52 overflow-y-auto divide-y">
                      {searchResults.map(p => (
                        <li key={p._id}>
                          <button
                            className="w-full text-left px-3 py-2 text-sm hover:bg-muted transition-colors"
                            onClick={() => selectProduct(p)}
                          >
                            <span className="font-medium">{formatProductLabel(p)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Date filter + order toggle */}
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="ghost" size="sm"
              className="h-7 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
              onClick={() => setShowDateFilter(v => !v)}
            >
              <Calendar size={13} />
              {showDateFilter ? 'Hide dates' : 'Filter by date'}
            </Button>
            {selectedProduct && entries.length > 0 && (
              <Button
                variant="ghost" size="sm"
                className="h-7 text-xs gap-1.5 text-muted-foreground hover:text-foreground ml-auto"
                onClick={() => setNewestFirst(v => !v)}
              >
                <ArrowUpDown size={13} />
                {newestFirst ? 'Newest first' : 'Oldest first'}
              </Button>
            )}
          </div>

          {selectedProduct && (
            <div className="flex gap-1.5 flex-wrap">
              {TYPE_FILTERS.map(f => (
                <button
                  key={f.key}
                  onClick={() => setActiveType(f.key)}
                  className={cn(
                    'rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition-colors',
                    activeType === f.key
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-muted-foreground border-border hover:border-muted-foreground/40'
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

          {showDateFilter && (
            <div className="flex gap-2 items-end">
              <div className="flex-1 space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">From</label>
                <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="h-8 text-sm" />
              </div>
              <div className="flex-1 space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">To</label>
                <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="h-8 text-sm" />
              </div>
              {(startDate || endDate) && (
                <Button
                  variant="ghost" size="sm"
                  className="h-8 text-xs text-muted-foreground"
                  onClick={() => { setStartDate(''); setEndDate('') }}
                >
                  Clear
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Timeline */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!selectedProduct ? (
            <div className="flex flex-col items-center justify-center h-40 text-center">
              <Package size={36} className="text-muted-foreground/30 mb-3" />
              <p className="text-sm text-muted-foreground">Search for a product above to see its full history.</p>
            </div>

          ) : loading ? (
            <div className="space-y-3">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="flex gap-3 items-start animate-pulse">
                  <div className="w-1.5 h-1.5 rounded-full bg-muted mt-2 shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 bg-muted rounded w-2/3" />
                    <div className="h-2.5 bg-muted rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>

          ) : entries.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-center">
              <AlertCircle size={32} className="text-muted-foreground/30 mb-3" />
              <p className="text-sm text-muted-foreground">
                No movements recorded{(startDate || endDate) ? ' in this date range' : ''} at this branch.
              </p>
            </div>

          ) : (
            <>
              <div className="relative">
                {/* Vertical guide line */}
                <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border" aria-hidden />

                <ol className="space-y-0">
                  {displayedEntries.map(entry => {
                    const meta   = getTypeMeta(entry.type)
                    const isIn   = entry.quantity > 0
                    const detail = formatDetail(entry)
                    const staff  = formatStaffName(entry.staffId)
                    // "Sold at" — per-base-unit price actually charged for this
                    // sale line (box-mode prices are normalised server-side).
                    const saleLine = entry.type === 'SALE' && entry.orderNumber
                      ? saleJoin?.byOrder?.[entry.orderNumber]?.[0]
                      : undefined

                    return (
                      <li key={entry._id} className="relative flex gap-3 pb-5">
                        {/* Timeline dot */}
                        <div className="relative z-10 flex h-4 w-4 shrink-0 mt-0.5 items-center justify-center">
                          <span className={cn(
                            'h-2.5 w-2.5 rounded-full border-2 border-background',
                            isIn
                              ? 'bg-emerald-500'
                              : entry.type === 'ADJUSTMENT' || entry.type === 'MANUAL'
                              ? 'bg-yellow-400'
                              : entry.type === 'DAMAGE' || entry.type === 'WASTAGE' || entry.type === 'EXPIRED' || entry.type === 'LOSS'
                              ? 'bg-red-500'
                              : 'bg-blue-500'
                          )} />
                        </div>

                        {/* Content */}
                        <div className="flex-1 min-w-0 -mt-0.5">
                          {/* Row 1: type badge + quantity + stock arrow */}
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge className={cn('text-[11px] px-1.5 py-0 font-medium gap-1', meta.color)}>
                              {meta.icon}{meta.label}
                            </Badge>
                            <span className={cn('text-sm font-semibold tabular-nums', isIn ? 'text-emerald-600' : 'text-red-600')}>
                              {isIn ? `+${entry.quantity}` : entry.quantity}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {entry.previousStock} → <span className="font-semibold text-foreground">{entry.newStock}</span>
                            </span>
                          </div>

                          {/* Row 2: date/time + branch chip */}
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="text-xs text-muted-foreground">
                              {new Date(entry.timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                              {' '}
                              <span className="text-muted-foreground/70">
                                {new Date(entry.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </span>
                            {entry.branchId?.name && (
                              <span className="text-[11px] bg-muted px-1.5 py-0.5 rounded font-medium text-muted-foreground">
                                {entry.branchId.name}
                              </span>
                            )}
                          </div>

                          {/* Row 3: contextual detail */}
                          {detail && <p className="text-xs text-muted-foreground mt-0.5 truncate">{detail}</p>}

                          {/* Sold-at price for SALE rows */}
                          {saleLine && (
                            <p className="text-xs mt-0.5">
                              <span className="text-muted-foreground">Sold at </span>
                              <span className="font-semibold text-foreground">
                                KES {saleLine.unitPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                              </span>
                              {saleLine.saleType === 'wholesale' && (
                                <span className="ml-1.5 text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-medium">Wholesale</span>
                              )}
                            </p>
                          )}

                          {/* Row 4: lot + staff */}
                          {(entry.lotLabel || staff !== '—') && (
                            <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                              {entry.lotLabel && <span className="text-[11px] text-muted-foreground">Lot: {entry.lotLabel}</span>}
                              {staff !== '—' && <span className="text-[11px] text-muted-foreground">By {staff}</span>}
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ol>
              </div>

              {/* Footer: count + load-more */}
              <div className="pt-1 pb-2 flex flex-col items-center gap-3">
                <p className="text-xs text-muted-foreground">
                  {entries.length.toLocaleString()} movement{entries.length !== 1 ? 's' : ''} loaded
                  {hasMore ? ' — more available' : ' — full history'}
                </p>
                {hasMore && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={loadMore}
                    disabled={loadingMore}
                  >
                    {loadingMore
                      ? <><Loader2 size={13} className="mr-1.5 animate-spin" />Loading…</>
                      : `Load ${PAGE_SIZE} more`}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
