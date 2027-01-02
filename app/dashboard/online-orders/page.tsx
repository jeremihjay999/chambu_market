'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  ShoppingBag, Search, ChevronRight, ChevronLeft,
  Phone, MapPin, Package, CheckCircle2, XCircle,
  Clock, RefreshCw, Banknote, ShoppingCart, Eye,
  Truck, PackageCheck,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogDescription,
} from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { resolveMediaUrl } from '@/lib/media-url'

// ── Types ─────────────────────────────────────────────────────────────────────
interface OrderItem {
  productId:    string | null
  productName:  string
  sellingPrice: number
  quantity:     number
  imageUrl:     string
}

interface OnlineOrder {
  _id:        string
  reference:  string
  status:     'pending' | 'confirmed' | 'processing' | 'dispatched' | 'fulfilled' | 'completed' | 'cancelled'
  customer: {
    name:     string
    phone:    string
    delivery: string
    notes:    string
  }
  items:      OrderItem[]
  subtotal:   number
  total:      number
  branchId:   string | null
  branchName: string
  saleId:     string | null
  seenAt:     string | null
  paidAt:     string | null
  createdAt:  string
  updatedAt:  string
}

// ── Status config ─────────────────────────────────────────────────────────────
const STATUS_CFG: Record<OnlineOrder['status'], { label: string; color: string; icon: React.ElementType }> = {
  pending:    { label: 'Pending',    color: 'bg-amber-100 text-amber-700 border-amber-200',     icon: Clock        },
  confirmed:  { label: 'Confirmed',  color: 'bg-blue-100 text-blue-700 border-blue-200',        icon: CheckCircle2 },
  processing: { label: 'Processing', color: 'bg-purple-100 text-purple-700 border-purple-200',  icon: RefreshCw    },
  dispatched: { label: 'Dispatched', color: 'bg-orange-100 text-orange-700 border-orange-200',  icon: Truck        },
  fulfilled:  { label: 'Fulfilled',  color: 'bg-green-100 text-green-700 border-green-200',     icon: PackageCheck },
  completed:  { label: 'Completed',  color: 'bg-green-100 text-green-700 border-green-200',     icon: CheckCircle2 },
  cancelled:  { label: 'Cancelled',  color: 'bg-red-100 text-red-700 border-red-200',           icon: XCircle      },
}

function StatusBadge({ status }: { status: OnlineOrder['status'] }) {
  const cfg = STATUS_CFG[status]
  const Icon = cfg.icon
  return (
    <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border', cfg.color)}>
      <Icon size={11} />
      {cfg.label}
    </span>
  )
}

function fmt(iso: string) {
  return new Date(iso).toLocaleDateString('en-KE', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

const PER_PAGE = 15

// ── Page ──────────────────────────────────────────────────────────────────────
export default function OnlineOrdersPage() {
  const router = useRouter()
  const [orders, setOrders]           = useState<OnlineOrder[]>([])
  const [filtered, setFiltered]       = useState<OnlineOrder[]>([])
  const [loading, setLoading]         = useState(true)
  const [search, setSearch]           = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [page, setPage]               = useState(1)
  const [unreadCount, setUnreadCount] = useState(0)

  // Detail dialog
  const [selected, setSelected]       = useState<OnlineOrder | null>(null)
  const [detailOpen, setDetailOpen]   = useState(false)
  const [updating, setUpdating]       = useState(false)
  const [stockMap, setStockMap]       = useState<Record<string, number>>({})

  // Cancel confirm
  const [cancelId, setCancelId]       = useState<string | null>(null)

  // ── Fetch ─────────────────────────────────────────────────────────────────
  const fetchOrders = useCallback(async () => {
    try {
      setLoading(true)
      const res = await fetch('/api/online-orders')
      if (!res.ok) throw new Error()
      const data = await res.json()
      setOrders(data.orders || [])
      setUnreadCount(data.unreadCount || 0)
    } catch {
      toast.error('Failed to load online orders')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchOrders() }, [fetchOrders])

  // Poll every 60s while tab is visible
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null
    function start() { interval = setInterval(fetchOrders, 60000) }
    function stop()  { if (interval) { clearInterval(interval); interval = null } }
    function onVisibility() {
      if (document.visibilityState === 'visible') { fetchOrders(); stop(); start() }
      else stop()
    }
    if (document.visibilityState === 'visible') { start() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility) }
  }, [fetchOrders])

  // ── Filter ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let f = [...orders]
    if (statusFilter !== 'all') f = f.filter(o => o.status === statusFilter)
    if (search) {
      const q = search.toLowerCase()
      f = f.filter(o =>
        o.reference.toLowerCase().includes(q) ||
        o.customer.name.toLowerCase().includes(q) ||
        o.customer.phone.includes(q) ||
        o.items.some(i => i.productName.toLowerCase().includes(q))
      )
    }
    setFiltered(f)
    setPage(1)
  }, [orders, search, statusFilter])

  // ── Open detail (marks seen) ──────────────────────────────────────────────
  async function openDetail(order: OnlineOrder) {
    setSelected(order)
    setDetailOpen(true)
    setStockMap({})  // clear while loading
    if (!order.seenAt) {
      setOrders(prev => prev.map(o => o._id === order._id ? { ...o, seenAt: new Date().toISOString() } : o))
      setUnreadCount(prev => Math.max(0, prev - 1))
    }
    // Always fetch to get stockMap; also marks seenAt server-side
    try {
      const res = await fetch(`/api/online-orders/${order._id}`)
      if (res.ok) {
        const data = await res.json()
        if (data.stockMap) setStockMap(data.stockMap)
      }
    } catch { /* non-fatal */ }
  }

  // ── Status update ─────────────────────────────────────────────────────────
  async function updateStatus(id: string, status: OnlineOrder['status']) {
    setUpdating(true)
    try {
      const res = await fetch(`/api/online-orders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) throw new Error()
      const data = await res.json()
      setOrders(prev => prev.map(o => o._id === id ? { ...o, ...data.order } : o))
      setSelected(prev => prev?._id === id ? { ...prev, ...data.order } : prev)
      toast.success(`Order ${STATUS_CFG[status].label.toLowerCase()}`)
    } catch {
      toast.error('Failed to update order')
    } finally {
      setUpdating(false)
    }
  }

  // ── Mark paid ─────────────────────────────────────────────────────────────
  async function togglePaid(order: OnlineOrder) {
    setUpdating(true)
    try {
      const res = await fetch(`/api/online-orders/${order._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paidAt: !order.paidAt }),
      })
      if (!res.ok) throw new Error()
      const data = await res.json()
      setOrders(prev => prev.map(o => o._id === order._id ? { ...o, ...data.order } : o))
      setSelected(prev => prev?._id === order._id ? { ...prev, ...data.order } : prev)
      toast.success(data.order.paidAt ? 'Marked as paid' : 'Payment mark removed')
    } catch {
      toast.error('Failed to update payment status')
    } finally {
      setUpdating(false)
    }
  }

  // ── Process in POS cart ───────────────────────────────────────────────────
  function processInPOS(order: OnlineOrder) {
    // Write a clean handoff consumed once by the POS cart page on mount.
    // Navigate to the cart (not straight to payment) so the owner can review
    // items, pick lots/batches, adjust quantities, and change the branch before
    // proceeding to payment — where all existing stock/lot/ledger logic runs.
    sessionStorage.setItem('pendingOnlineOrder', JSON.stringify({
      onlineOrderId:   order._id,
      reference:       order.reference,
      source:          'online',
      branchId:        order.branchId,
      branchName:      order.branchName,
      customerId:      (order as any).customerId ?? null,
      customerName:    order.customer.name,
      customerPhone:   order.customer.phone,
      deliveryAddress: order.customer.delivery,
      orderNotes:      order.customer.notes,
      items: order.items.map(item => ({
        productId:    item.productId,
        productName:  item.productName,
        sellingPrice: item.sellingPrice,
        wholeSale:    undefined,
        quantity:     item.quantity,
        discount:     0,
      })),
    }))
    // Remove any stale keys from the old flow so they don't interfere
    sessionStorage.removeItem('pendingSale')
    sessionStorage.removeItem('pendingOnlineOrderId')
    router.push('/dashboard/retail/sales')
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  const totalPages = Math.ceil(filtered.length / PER_PAGE)
  const paginated  = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE)

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">

      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-green-100 flex items-center justify-center">
            <ShoppingBag size={20} className="text-green-700" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              Online Orders
              {unreadCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </h1>
            <p className="text-sm text-gray-500">Orders submitted from your online store</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={fetchOrders} disabled={loading} className="gap-1.5">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          Refresh
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <Input
            placeholder="Search by ref, customer, item…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-9 h-9 text-sm"
          />
        </div>
        <div className="flex gap-1">
          {(['all', 'pending', 'confirmed', 'processing', 'completed', 'cancelled'] as const).map(s => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border',
                statusFilter === s
                  ? 'bg-green-600 text-white border-green-600'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
              )}
            >
              {s === 'all' ? 'All' : STATUS_CFG[s].label}
            </button>
          ))}
        </div>
      </div>

      {/* Summary */}
      {!loading && (
        <div className="text-xs text-gray-500">
          {filtered.length} order{filtered.length !== 1 ? 's' : ''}
          {statusFilter !== 'all' ? ` · ${STATUS_CFG[statusFilter as OnlineOrder['status']].label}` : ''}
          {search ? ` · "${search}"` : ''}
        </div>
      )}

      {/* Table */}
      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 py-16 text-center text-sm text-gray-400 flex items-center justify-center gap-2">
          <RefreshCw size={14} className="animate-spin" /> Loading…
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 py-16 text-center">
          <ShoppingBag size={32} className="mx-auto text-gray-300 mb-3" />
          <p className="text-sm text-gray-500 font-medium">No online orders yet</p>
          <p className="text-xs text-gray-400 mt-1">Orders from your online store will appear here.</p>
        </div>
      ) : (
        <>
          {/* Desktop */}
          <div className="hidden md:block bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="grid grid-cols-[180px_1fr_120px_110px_100px_80px] px-4 py-2.5 border-b border-gray-100 bg-gray-50">
              {['Reference', 'Customer', 'Branch', 'Total', 'Status', ''].map(h => (
                <span key={h} className="text-xs font-semibold text-gray-500">{h}</span>
              ))}
            </div>
            {paginated.map(order => (
              <div
                key={order._id}
                className={cn(
                  'grid grid-cols-[180px_1fr_120px_110px_100px_80px] px-4 py-3 border-b border-gray-100 last:border-0 hover:bg-gray-50 cursor-pointer transition-colors items-center',
                  !order.seenAt && 'bg-amber-50/40 hover:bg-amber-50'
                )}
                onClick={() => openDetail(order)}
              >
                <div>
                  <span className="text-sm font-mono font-semibold text-gray-900">{order.reference}</span>
                  {!order.seenAt && <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-red-500 align-middle" />}
                  <div className="text-xs text-gray-400 mt-0.5">{fmt(order.createdAt)}</div>
                </div>
                <div>
                  <span className="text-sm font-medium text-gray-900">{order.customer.name}</span>
                  <div className="text-xs text-gray-400">{order.customer.phone}</div>
                </div>
                <div className="text-sm text-gray-600 truncate">{order.branchName || '—'}</div>
                <div>
                  <span className="text-sm font-semibold text-gray-900">KES {order.total.toLocaleString()}</span>
                  {order.paidAt && <div className="text-[10px] text-green-600 font-semibold">PAID</div>}
                </div>
                <StatusBadge status={order.status} />
                <div className="flex justify-end items-center gap-1">
                  {order.saleId && (
                    <span className="text-[10px] font-bold text-green-700 bg-green-100 border border-green-200 rounded px-1.5 py-0.5 whitespace-nowrap">
                      Fulfilled
                    </span>
                  )}
                  <ChevronRight size={16} className="text-gray-400" />
                </div>
              </div>
            ))}
          </div>

          {/* Mobile */}
          <div className="md:hidden space-y-2">
            {paginated.map(order => (
              <div
                key={order._id}
                onClick={() => openDetail(order)}
                className={cn(
                  'bg-white rounded-xl border border-gray-200 p-3 cursor-pointer hover:shadow-sm transition-shadow',
                  !order.seenAt && 'border-amber-300 bg-amber-50/30'
                )}
              >
                <div className="flex items-start justify-between gap-2 mb-1.5">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-mono font-bold text-gray-900">{order.reference}</span>
                      {!order.seenAt && <span className="w-2 h-2 rounded-full bg-red-500" />}
                    </div>
                    <div className="text-xs text-gray-400">{fmt(order.createdAt)}</div>
                  </div>
                  <StatusBadge status={order.status} />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-gray-900">{order.customer.name}</div>
                    <div className="text-xs text-gray-400">{order.customer.phone}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold text-gray-900">KES {order.total.toLocaleString()}</div>
                    {order.paidAt && <div className="text-[10px] text-green-600 font-semibold">PAID</div>}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-end gap-1 pt-1">
              <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>
                <ChevronLeft size={14} />
              </Button>
              {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => i + 1).map(p => (
                <button key={p} onClick={() => setPage(p)}
                  className={cn('w-7 h-7 rounded text-sm font-semibold transition-colors',
                    p === page ? 'bg-white border border-gray-400 text-gray-900' : 'bg-white border border-gray-200 text-gray-600 hover:border-gray-400')}>
                  {p}
                </button>
              ))}
              <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}>
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
        </>
      )}

      {/* ── Detail Dialog ── */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-mono">
                  {selected.reference}
                  <StatusBadge status={selected.status} />
                </DialogTitle>
                <DialogDescription>{fmt(selected.createdAt)}</DialogDescription>
              </DialogHeader>

              {/* Customer */}
              <div className="bg-gray-50 rounded-lg p-3 space-y-1.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                  <Phone size={14} className="text-gray-500" />
                  {selected.customer.name} · {selected.customer.phone}
                </div>
                {selected.customer.delivery && (
                  <div className="flex items-start gap-2 text-sm text-gray-600">
                    <MapPin size={14} className="text-gray-400 mt-0.5 shrink-0" />
                    {selected.customer.delivery}
                  </div>
                )}
                {selected.customer.notes && (
                  <div className="text-xs text-gray-500 italic pl-5">{selected.customer.notes}</div>
                )}
              </div>

              {/* Branch */}
              {selected.branchName && (
                <div className="text-sm text-gray-600">
                  <span className="font-semibold text-gray-700">Branch:</span> {selected.branchName}
                </div>
              )}

              {/* Items */}
              <div className="space-y-1">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1">
                  <Package size={12} /> Items
                </p>
                <div className="bg-white rounded-lg border border-gray-200 divide-y divide-gray-100">
                  {selected.items.map((item, i) => {
                    const imgUrl = resolveMediaUrl(item.imageUrl)
                    const pid    = item.productId ? String(item.productId) : null
                    const stock  = pid != null ? (stockMap[pid] ?? null) : null
                    const qty    = item.quantity
                    const stockColor =
                      stock === null  ? 'text-gray-400' :
                      stock === 0     ? 'text-red-500' :
                      stock < qty     ? 'text-amber-600' :
                                        'text-green-600'
                    const stockLabel =
                      stock === null  ? '' :
                      stock === 0     ? 'Out of stock' :
                      stock < qty     ? `Only ${stock} left` :
                                        `${stock} in stock`
                    return (
                    <div key={i} className="flex items-center justify-between px-3 py-2 gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        {imgUrl ? (
                          <img src={imgUrl} alt="" className="w-9 h-9 rounded object-contain bg-gray-100 shrink-0" />
                        ) : (
                          <div className="w-9 h-9 rounded bg-gray-100 shrink-0 flex items-center justify-center">
                            <Package size={14} className="text-gray-400" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-gray-900 truncate">{item.productName}</div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-400">KES {item.sellingPrice.toLocaleString()} × {item.quantity}</span>
                            {stockLabel && (
                              <span className={`text-[10px] font-semibold ${stockColor}`}>{stockLabel}</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="text-sm font-semibold text-gray-900 shrink-0">
                        KES {(item.sellingPrice * item.quantity).toLocaleString()}
                      </div>
                    </div>
                    )
                  })}
                </div>
              </div>

              {/* Total */}
              <div className="flex justify-between items-center px-3 py-2 bg-gray-50 rounded-lg">
                <span className="text-sm font-semibold text-gray-700">Total</span>
                <span className="text-base font-bold text-gray-900">KES {selected.total.toLocaleString()}</span>
              </div>

              {/* Paid status */}
              <div className="flex items-center justify-between px-1">
                <span className="text-sm text-gray-600">
                  Payment: {selected.paidAt
                    ? <span className="font-semibold text-green-600">Paid {fmt(selected.paidAt)}</span>
                    : <span className="text-amber-600 font-semibold">Awaiting payment</span>}
                </span>
                <Button size="sm" variant="outline"
                  onClick={() => togglePaid(selected)}
                  disabled={updating}
                  className={selected.paidAt ? 'border-red-200 text-red-600 hover:bg-red-50' : 'border-green-200 text-green-700 hover:bg-green-50'}
                >
                  <Banknote size={14} className="mr-1.5" />
                  {selected.paidAt ? 'Unmark paid' : 'Mark as paid'}
                </Button>
              </div>

              {/* Actions */}
              {selected.status !== 'fulfilled' && selected.status !== 'completed' && selected.status !== 'cancelled' && (
                <div className="space-y-2 pt-1 border-t border-gray-100">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Actions</p>
                  <div className="flex flex-wrap gap-2">
                    {selected.status === 'pending' && (
                      <Button size="sm" variant="outline"
                        className="border-blue-200 text-blue-700 hover:bg-blue-50"
                        disabled={updating}
                        onClick={() => updateStatus(selected._id, 'confirmed')}
                      >
                        <CheckCircle2 size={14} className="mr-1.5" /> Confirm Order
                      </Button>
                    )}
                    {(selected.status === 'confirmed' || selected.status === 'pending') && (
                      <Button size="sm" variant="outline"
                        className="border-purple-200 text-purple-700 hover:bg-purple-50"
                        disabled={updating}
                        onClick={() => updateStatus(selected._id, 'processing')}
                      >
                        <RefreshCw size={14} className="mr-1.5" /> Mark Processing
                      </Button>
                    )}
                    {/* Process in POS — only before dispatched */}
                    {selected.status !== 'dispatched' && (
                      <Button size="sm"
                        className="bg-green-600 hover:bg-green-700 text-white"
                        disabled={updating}
                        onClick={() => { setDetailOpen(false); processInPOS(selected) }}
                      >
                        <ShoppingCart size={14} className="mr-1.5" /> Process in POS
                      </Button>
                    )}
                    {/* Mark Dispatched — only when processing */}
                    {selected.status === 'processing' && (
                      <Button size="sm" variant="outline"
                        className="border-orange-200 text-orange-700 hover:bg-orange-50"
                        disabled={updating}
                        onClick={() => updateStatus(selected._id, 'dispatched')}
                      >
                        <Truck size={14} className="mr-1.5" /> Mark Dispatched
                      </Button>
                    )}
                    {/* Mark Fulfilled — only when dispatched */}
                    {selected.status === 'dispatched' && (
                      <Button size="sm"
                        className="bg-green-600 hover:bg-green-700 text-white"
                        disabled={updating}
                        onClick={() => updateStatus(selected._id, 'fulfilled')}
                      >
                        <PackageCheck size={14} className="mr-1.5" /> Mark Fulfilled
                      </Button>
                    )}
                    <Button size="sm" variant="outline"
                      className="border-red-200 text-red-600 hover:bg-red-50"
                      disabled={updating}
                      onClick={() => { setDetailOpen(false); setCancelId(selected._id) }}
                    >
                      <XCircle size={14} className="mr-1.5" /> Cancel
                    </Button>
                  </div>
                </div>
              )}

              {selected.saleId && (
                <div className="text-xs text-gray-400 flex items-center gap-1">
                  <Eye size={12} /> Fulfilled via POS sale {String(selected.saleId).slice(-8).toUpperCase()}
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Cancel confirm */}
      <AlertDialog open={!!cancelId} onOpenChange={open => { if (!open) setCancelId(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this order?</AlertDialogTitle>
            <AlertDialogDescription>
              The customer will not be notified automatically. Contact them directly if needed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep Order</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 text-white"
              onClick={() => { if (cancelId) { updateStatus(cancelId, 'cancelled'); setCancelId(null) } }}
            >
              Cancel Order
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  )
}
