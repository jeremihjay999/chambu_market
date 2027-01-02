'use client'

import { useState, useEffect, useMemo } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowLeft, User, Phone, Mail, CreditCard, ChevronDown, ChevronUp,
  MessageCircle, ShoppingBag, Edit2, Store, Banknote, Wallet, AlertCircle,
  Link2, PiggyBank, Clock, SlidersHorizontal,
} from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { toast } from 'sonner'
import { LoadingOrOffline } from '@/components/offline-indicator'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { DepositDialog } from '@/components/deposits/deposit-dialog'
import { CustomerDepositsDialog } from '@/components/deposits/customer-deposits-dialog'

// ── Types ─────────────────────────────────────────────────────────────────────

interface LedgerEntry {
  _id: string
  type: string
  amount: number
  balance: number
  date: string
  saleId?: string
  depositId?: string
  note?: string
  paymentMethod?: string
  collectedByName?: string   // resolved by GET endpoint
  collectedByType?: string
  adjustTrack?: 'credit' | 'deposit'   // present on type='adjustment' entries
  saleIds?: string[]                   // all orders a multi-order payment settled
}

interface Customer {
  _id: string
  name: string
  phone?: string
  email?: string
  idNumber?: string
  creditBalance: number
  creditLimit: number
  depositBalance: number
  createdAt: string
  ledger: LedgerEntry[]
}

interface SaleItem {
  productName: string
  quantity: number
  price: number
  discount?: number
}

interface Sale {
  _id: string
  orderNumber: string
  createdAt: string
  total: number
  subtotal?: number
  discount?: number
  debt?: number
  paymentStatus: 'paid' | 'partial' | 'unpaid'
  paymentMethod?: string
  payments?: Array<{
    method: string
    amount: number
    bankProviderName?: string
    customMethodName?: string
  }>
  items: SaleItem[]
  staffId?: {
    _id: string
    name?: string
    firstName?: string
    lastName?: string
    isOwner?: boolean
  }
  branchId?: string
  branchName?: string
  returns?: Array<{ productName: string; quantity: number }>
  exchanges?: Array<{
    _id?: string
    status: 'pending' | 'approved' | 'rejected'
    priceDifference: number
    processedAt: string
    approvedAt?: string
    reason?: string
    // returned items
    returnedItems?: Array<{ productName: string; quantity: number; price: number }>
    returnedProductName?: string
    quantityReturned?: number
    // new items
    newItems?: Array<{ productName: string; quantity: number; effectivePrice: number }>
    newProductName?: string
    quantityReceived?: number
    // payment
    exchangePayments?: Array<{ method: string; amount: number; bankProviderName?: string; customMethodName?: string }>
    paymentMethod?: string
    bankProviderName?: string
    customMethodName?: string
    creditAmount?: number
  }>
}

interface ActiveDeposit {
  _id: string
  receiptNo: string
  amount: number
  balance: number
  status: string
  method: string
  bankProviderName?: string
  customMethodName?: string
  mpesaCode?: string
  mpesaPhone?: string
  paymentReference?: string
  createdAt: string
  createdByName?: string | null
  branchName?: string | null
  note?: string
  consumptions?: Array<{ amount: number; date?: string; note?: string }>
  refunds?: Array<{ amount: number; date?: string }>
}

// Allocation row in the payment / attach dialog
interface AllocRow {
  saleId: string
  orderNumber: string
  orderDate: string
  currentDebt: number
  amount: string
}

// One payment instrument entry in the multi-method payment dialog
interface PayEntry {
  id: string
  method: string       // cash | mobile_money | card | bank | custom:<id>
  amount: string
  mpesaCode: string
  mpesaPhone: string
  bankId: string
  bankName: string
  customMethodId: string
  customMethodName: string
}

type PageTab      = 'orders' | 'unallocated' | 'deposits' | 'adjustments'
type HistoryFilter = 'all' | 'unsettled' | 'paid'

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtKES(n: number) {
  return `KES ${Math.round(n).toLocaleString('en-KE')}`
}
function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}
function fmtTime(d: string) {
  return new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}
function formatPhone(phone: string): string {
  let cleaned = phone.replace(/\D/g, '')
  if (cleaned.startsWith('0')) cleaned = '254' + cleaned.slice(1)
  else if (!cleaned.startsWith('254')) cleaned = '254' + cleaned
  return cleaned
}
function resolveStaffName(staffId: Sale['staffId']): string {
  if (!staffId) return 'Unknown'
  if (staffId.isOwner) return staffId.name || 'Owner'
  const full = [staffId.firstName, staffId.lastName].filter(Boolean).join(' ')
  return full || staffId.name || 'Staff'
}
function resolvePaymentLabel(sale: Sale): string {
  if (sale.payments && sale.payments.length > 0) {
    const labels = sale.payments.map(p => {
      if (p.method === 'cash') return 'Cash'
      if (p.method === 'mobile_money') return 'M-Pesa'
      if (p.method === 'card') return 'Card'
      if (p.method === 'credit') return 'Credit'
      if (p.method === 'bank') return p.bankProviderName || 'Bank'
      if (p.method === 'custom') return p.customMethodName || 'Custom'
      if (p.method === 'deposit') return 'Store Credit'
      return p.method
    })
    return [...new Set(labels)].join(' + ')
  }
  if (!sale.paymentMethod) return '—'
  if (sale.paymentMethod === 'cash') return 'Cash'
  if (sale.paymentMethod === 'mobile_money') return 'M-Pesa'
  if (sale.paymentMethod === 'card') return 'Card'
  if (sale.paymentMethod === 'credit') return 'Credit'
  return sale.paymentMethod
}
function saleBalance(sale: Sale): number {
  if (sale.paymentStatus === 'paid') return 0
  return sale.debt ?? sale.total
}
function settlementStatus(sale: Sale): 'settled' | 'partial' | 'unpaid' {
  if (sale.paymentStatus === 'paid')    return 'settled'
  if (sale.paymentStatus === 'partial') return 'partial'
  return 'unpaid'
}
function settlementBadgeClass(s: ReturnType<typeof settlementStatus>) {
  if (s === 'settled') return 'bg-green-50 text-green-700 border-green-200'
  if (s === 'partial') return 'bg-amber-50 text-amber-700 border-amber-200'
  return 'bg-red-50 text-red-600 border-red-200'
}
function settlementLabel(s: ReturnType<typeof settlementStatus>) {
  if (s === 'settled') return 'Settled'
  if (s === 'partial') return 'Partial'
  return 'Unpaid'
}
function methodLabel(method?: string) {
  if (!method) return '—'
  if (method === 'cash')         return 'Cash'
  if (method === 'mobile_money') return 'M-Pesa'
  if (method === 'card')         return 'Card'
  if (method === 'bank')         return 'Bank'
  if (method === 'custom')       return 'Custom'
  return method
}

function depositMethodLabel(dep: ActiveDeposit): string {
  if (dep.method === 'cash') return 'Cash'
  if (dep.method === 'card') return 'Card'
  if (dep.method === 'mobile_money') {
    if (dep.mpesaCode) return `M-Pesa (${dep.mpesaCode})`
    return 'M-Pesa'
  }
  if (dep.method === 'bank') return dep.bankProviderName || 'Bank Transfer'
  if (dep.method === 'custom') return dep.customMethodName || 'Custom'
  return dep.method
}

function buildAccountWhatsApp(customer: Customer, shopName: string): string {
  return [
    `Hello ${customer.name},`,
    '',
    `Thank you for your business with ${shopName}!`,
    '',
    customer.creditBalance > 0
      ? [
          `Outstanding Balance: KES ${customer.creditBalance.toLocaleString()}`,
          customer.creditLimit > 0 ? `Credit Limit: KES ${customer.creditLimit.toLocaleString()}` : '',
          '',
          'Please contact us to settle your outstanding balance.',
        ].filter(Boolean).join('\n')
      : 'Your account is in good standing. Thank you for your prompt payments!',
    '',
    `Thank you for choosing ${shopName}!`,
  ].join('\n')
}

function buildOrderWhatsApp(sale: Sale, customer: Customer, shopName: string): string {
  const lines = [
    `Hello ${customer.name},`,
    '',
    `Here is your receipt from ${shopName}:`,
    '',
    `Order: ${sale.orderNumber}`,
    `Date:  ${fmtDate(sale.createdAt)} at ${fmtTime(sale.createdAt)}`,
    '',
    '— Items —',
    ...sale.items.map(i => {
      const disc = i.discount || 0
      const lineTotal = (i.price - disc) * i.quantity
      return disc > 0
        ? `${i.productName} ×${i.quantity}  KES ${lineTotal.toLocaleString()} (disc -KES ${disc.toLocaleString()})`
        : `${i.productName} ×${i.quantity}  KES ${lineTotal.toLocaleString()}`
    }),
    '',
    `Total: KES ${sale.total.toLocaleString()}`,
    `Payment: ${resolvePaymentLabel(sale)}`,
  ]
  const bal = saleBalance(sale)
  if (bal > 0) lines.push(`Balance Due: KES ${bal.toLocaleString()}`)
  lines.push('', 'Thank you for your business!')
  return lines.join('\n')
}

// ── Page wrapper ──────────────────────────────────────────────────────────────

export default function CustomerDetailPage() {
  return (
    <PermissionGuard requiredPermission="core.customers">
      <CustomerDetailContent />
    </PermissionGuard>
  )
}

// ── Main content ──────────────────────────────────────────────────────────────

function CustomerDetailContent() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const searchParams = useSearchParams()

  // ── Data ──────────────────────────────────────────────────────────────────
  const [customer, setCustomer]     = useState<Customer | null>(null)
  const [sales, setSales]           = useState<Sale[]>([])
  const [activeDeposits, setActiveDeposits] = useState<ActiveDeposit[]>([])
  const [loading, setLoading]       = useState(true)
  const [isOffline, setIsOffline]   = useState(false)

  // ── Support data ──────────────────────────────────────────────────────────
  const [shopSettings, setShopSettings]   = useState<any>(null)
  const [bankProviders, setBankProviders] = useState<Array<{ _id: string; name: string }>>([])
  const [customMethods, setCustomMethods] = useState<Array<{ _id: string; name: string }>>([])
  const [currentUser, setCurrentUser]     = useState<any>(null)
  const [branches, setBranches]           = useState<Array<{ _id: string; name: string }>>([])

  const isOwner           = currentUser?.type === 'user'
  const canTakeDeposits   = isOwner || !!currentUser?.permissions?.['pos.deposits.take']
  const canRefundDeposits = isOwner || !!currentUser?.permissions?.['pos.deposits.refund']

  // ── UI state ──────────────────────────────────────────────────────────────
  const [activeTab, setActiveTab]         = useState<PageTab>('orders')
  const [expanded, setExpanded]           = useState<string | null>(null)
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all')
  const [branchFilter, setBranchFilter]   = useState<string>('all')

  // ── Payment dialog ────────────────────────────────────────────────────────
  const [showPay, setShowPay]           = useState(false)
  const [paymentEntries, setPaymentEntries] = useState<PayEntry[]>([])
  const [payNote, setPayNote]           = useState('')
  const [allocRows, setAllocRows]       = useState<AllocRow[]>([])
  const [paying, setPaying]             = useState(false)

  function makePayEntry(method = 'cash', amount = ''): PayEntry {
    return { id: String(Date.now() + Math.random()), method, amount, mpesaCode: '', mpesaPhone: '', bankId: '', bankName: '', customMethodId: '', customMethodName: '' }
  }
  function updatePayEntry(id: string, patch: Partial<PayEntry>) {
    setPaymentEntries(prev => prev.map(e => e.id === id ? { ...e, ...patch } : e))
  }
  function removePayEntry(id: string) {
    setPaymentEntries(prev => prev.filter(e => e.id !== id))
  }

  // ── Edit dialog ───────────────────────────────────────────────────────────
  const [showEdit, setShowEdit]               = useState(false)
  const [editName, setEditName]               = useState('')
  const [editPhone, setEditPhone]             = useState('')
  const [editEmail, setEditEmail]             = useState('')
  const [editIdNumber, setEditIdNumber]       = useState('')
  const [editCreditLimit, setEditCreditLimit] = useState('')
  const [editing, setEditing]                 = useState(false)

  // ── Deposit dialogs ───────────────────────────────────────────────────────
  const [showDeposit, setShowDeposit]               = useState(false)
  const [showDepositsDialog, setShowDepositsDialog] = useState(false)

  // ── Ledger adjustment (owner-only) ────────────────────────────────────────
  const [showAdjust, setShowAdjust]       = useState(false)
  const [adjustTrack, setAdjustTrack]     = useState<'credit' | 'deposit'>('credit')
  const [adjustSign, setAdjustSign]       = useState<'add' | 'subtract'>('subtract')
  const [adjustAmount, setAdjustAmount]   = useState('')
  const [adjustReason, setAdjustReason]   = useState('')
  const [adjustDepositId, setAdjustDepositId] = useState('')
  const [adjusting, setAdjusting]         = useState(false)

  // ── Attach-to-order dialog (unallocated payments) ─────────────────────────
  const [attachEntry, setAttachEntry]       = useState<LedgerEntry | null>(null)
  const [attachAllocRows, setAttachAllocRows] = useState<AllocRow[]>([])
  const [attachExcess, setAttachExcess]     = useState('')
  const [attaching, setAttaching]           = useState(false)

  // ── Ledger lazy load ───────────────────────────────────────────────────────
  // The ledger is expensive (full subdoc scan + name resolution) so we skip it
  // on initial load and fetch it only when the Unallocated tab is first opened.
  const [ledgerLoaded, setLedgerLoaded]   = useState(false)
  const [ledgerLoading, setLedgerLoading] = useState(false)

  // ── Load ───────────────────────────────────────────────────────────────────
  useEffect(() => { load(); loadSupport() }, [id])

  useEffect(() => {
    if (searchParams.get('action') === 'pay' && customer && sales.length > 0) {
      openPay()
      router.replace(`/dashboard/customers/${id}`)
    }
  }, [searchParams, customer, sales])

  async function load() {
    setLoading(true)
    setIsOffline(false)
    setLedgerLoaded(false)   // force ledger re-fetch on next Unallocated tab visit
    try {
      const [custRes, salesRes, depositsRes] = await Promise.all([
        // No ledger on initial load — saves the full subdocument scan +
        // name-resolution queries. The Unallocated tab fetches it on demand.
        fetch(`/api/customers/${id}`),
        fetch(`/api/sales?customerId=${id}&ignoreBranch=true`),
        fetch(`/api/customers/${id}/deposits?all=true`),
      ])
      if (!custRes.ok) {
        if (custRes.status === 404) { toast.error('Customer not found'); router.push('/dashboard/customers'); return }
        throw new Error('failed')
      }
      setCustomer((await custRes.json()).customer)
      if (salesRes.ok)    setSales((await salesRes.json()).sales || [])
      if (depositsRes.ok) setActiveDeposits((await depositsRes.json()).deposits || [])
    } catch (err: any) {
      if (err?.name === 'TypeError') setIsOffline(true)
      else toast.error('Failed to load customer details')
    }
    setLoading(false)
  }

  async function loadLedger() {
    if (ledgerLoaded) return  // already fetched — don't re-fetch on tab switch
    setLedgerLoading(true)
    try {
      const res = await fetch(`/api/customers/${id}?includeLedger=true`)
      if (res.ok) {
        const data = await res.json()
        // Merge the ledger into the existing customer object without
        // triggering a full re-render of the page (sales/deposits unchanged)
        setCustomer(prev => prev ? { ...prev, ledger: data.customer.ledger || [] } : prev)
        setLedgerLoaded(true)
      }
    } catch { toast.error('Failed to load payment history') }
    setLedgerLoading(false)
  }

  async function loadSupport() {
    try {
      const [sRes, bRes, mRes, meRes, branchRes] = await Promise.all([
        fetch('/api/settings'),
        fetch('/api/bank-providers'),
        fetch('/api/payment-methods'),
        fetch('/api/auth/me'),
        fetch('/api/branches'),
      ])
      if (sRes.ok)      setShopSettings((await sRes.json()).settings || {})
      if (bRes.ok)      setBankProviders((await bRes.json()).providers || [])
      if (mRes.ok)      setCustomMethods((await mRes.json()).methods || [])
      if (meRes.ok)     setCurrentUser((await meRes.json()).user || null)
      if (branchRes.ok) setBranches((await branchRes.json()).branches || [])
    } catch {}
  }

  // ── Derived: unallocated payment ledger entries ───────────────────────────
  const unallocatedPayments = useMemo(() => {
    if (!customer?.ledger) return []
    return [...customer.ledger]
      .filter(e => e.type === 'payment' && !e.saleId && !(e.saleIds && e.saleIds.length))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
  }, [customer])

  // ── Derived: manual adjustment ledger entries ────────────────────────────
  const adjustmentEntries = useMemo(() => {
    if (!customer?.ledger) return []
    return [...customer.ledger]
      .filter(e => e.type === 'adjustment')
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
  }, [customer])
  const adjustmentsCount = adjustmentEntries.length

  // ── Derived: tab badge counts ─────────────────────────────────────────────
  const unallocatedCount = unallocatedPayments.length
  const depositsCount    = activeDeposits.filter(d => d.status === 'active' || d.status === 'partial').length

  // ── Payment dialog — open ─────────────────────────────────────────────────
  function openPay() {
    if (!customer) return
    const unsettled = [...sales]
      .filter(s => settlementStatus(s) !== 'settled')
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

    setAllocRows(unsettled.map(s => ({
      saleId:      s._id,
      orderNumber: s.orderNumber,
      orderDate:   s.createdAt,
      currentDebt: saleBalance(s),
      amount:      '',
    })))

    const totalDebt = unsettled.reduce((s, r) => s + r.currentDebt, 0)
    const hasDeposit = (customer.depositBalance || 0) > 0

    if (hasDeposit) {
      // Pre-fill a store credit entry capped at total outstanding debt
      const creditAmt = Math.min(customer.depositBalance, totalDebt)
      setPaymentEntries([makePayEntry('store_credit', String(creditAmt))])
    } else {
      setPaymentEntries([makePayEntry('cash')])
    }
    setPayNote('')
    setShowPay(true)
  }

  // ── Payment dialog — tally ────────────────────────────────────────────────
  const cashAllocTotal   = useMemo(
    () => allocRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0),
    [allocRows]
  )
  // Split payment entries into real-money vs store-credit
  const realPaymentEntries = useMemo(
    () => paymentEntries.filter(e => e.method !== 'store_credit'),
    [paymentEntries]
  )
  const storeCreditEntries = useMemo(
    () => paymentEntries.filter(e => e.method === 'store_credit'),
    [paymentEntries]
  )
  const totalPaymentsNum   = useMemo(
    () => realPaymentEntries.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0),
    [realPaymentEntries]
  )
  const depositUseNum = useMemo(
    () => storeCreditEntries.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0),
    [storeCreditEntries]
  )
  const totalIncoming    = totalPaymentsNum + depositUseNum
  // Surplus counts ONLY real money beyond the typed order rows. Store-credit
  // draws are attributed to orders server-side and never become new store
  // credit — including them here double-counted the surplus.
  const unallocatedNum   = Math.max(0, Math.round((totalPaymentsNum - cashAllocTotal) * 100) / 100)
  const isExcess         = unallocatedNum > 0.01
  const isUnder          = cashAllocTotal > totalIncoming + 0.01
  const availableDeposit = activeDeposits.filter(d => d.status === 'active' || d.status === 'partial').reduce((s, d) => s + (d.balance || 0), 0)

  const canSubmitPay = totalIncoming > 0 &&
    !isUnder &&
    allocRows.some(r => (parseFloat(r.amount) || 0) > 0)

  function setAllocAmount(saleId: string, value: string) {
    setAllocRows(prev => prev.map(r => r.saleId === saleId ? { ...r, amount: value } : r))
  }

  // ── Payment dialog — submit ───────────────────────────────────────────────
  async function recordPayment() {
    if (!customer) return
    if (totalPaymentsNum <= 0 && depositUseNum <= 0) { toast.error('Enter at least one payment amount'); return }
    if (isUnder) { toast.error('Over-allocated — reduce amounts or add more payment'); return }
    if (!allocRows.some(r => (parseFloat(r.amount) || 0) > 0)) { toast.error('Allocate to at least one order'); return }

    // Validate real payment entries
    for (const e of realPaymentEntries) {
      if (!e.amount || parseFloat(e.amount) <= 0) continue
      if (e.method === 'bank' && !e.bankId) { toast.error('Select a bank for bank transfer'); return }
    }

    // Validate store credit amount doesn't exceed available balance
    if (depositUseNum > availableDeposit + 0.01) {
      toast.error(`Store credit used (${fmtKES(depositUseNum)}) exceeds available balance (${fmtKES(availableDeposit)})`); return
    }

    // Build payments[] — real money only (store_credit routes to depositAllocations)
    const payments = realPaymentEntries
      .filter(e => (parseFloat(e.amount) || 0) > 0)
      .map(e => {
        const isCustom = e.method.startsWith('custom:')
        const method   = isCustom ? 'custom' : e.method
        const cid      = isCustom ? e.method.split(':')[1] : e.customMethodId
        const cname    = cid ? (customMethods.find(m => m._id === cid)?.name || '') : e.customMethodName
        const bname    = e.bankId ? (bankProviders.find(b => b._id === e.bankId)?.name || '') : e.bankName
        return {
          method,
          amount: parseFloat(e.amount),
          ...(method === 'mobile_money' && e.mpesaCode    ? { mpesaCode: e.mpesaCode }         : {}),
          ...(method === 'mobile_money' && e.mpesaPhone   ? { mpesaPhone: e.mpesaPhone }       : {}),
          ...(method === 'bank' && e.bankId               ? { bankProviderId: e.bankId, bankProviderName: bname } : {}),
          ...(method === 'custom' && cid                  ? { customMethodId: cid, customMethodName: cname }     : {}),
        }
      })

    // Build order allocations
    const activeAllocs = allocRows
      .filter(r => (parseFloat(r.amount) || 0) > 0)
      .map(r => ({ saleId: r.saleId, amount: parseFloat(r.amount) }))

    // Build deposit allocations from store_credit entries — FIFO across
    // active deposits. NO saleId: the SERVER decides which unsettled orders
    // each draw settles (oldest first, capped per order's remaining debt).
    const depositAllocs: Array<{ depositId: string; amount: number }> = []
    if (depositUseNum > 0 && activeDeposits.length > 0) {
      let remaining = depositUseNum
      for (const dep of activeDeposits) {
        if (remaining <= 0) break
        if (!dep.balance || dep.balance <= 0) continue          // skip zero-balance deposits
        const draw = Math.round(Math.min(remaining, dep.balance) * 100) / 100
        if (draw <= 0) continue                                  // never push a zero-amount entry
        depositAllocs.push({ depositId: dep._id, amount: draw })
        remaining = Math.round((remaining - draw) * 100) / 100
      }
    }

    const apiPayload: any = {
      payments,
      note:        payNote || undefined,
      allocations: activeAllocs,
    }
    if (depositAllocs.length > 0) apiPayload.depositAllocations = depositAllocs
    if (isExcess) apiPayload.excess = unallocatedNum

    setPaying(true)
    try {
      const res = await fetch(`/api/customers/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(apiPayload),
      })
      if (res.ok) {
        toast.success(isExcess ? `Payment recorded — KES ${unallocatedNum.toLocaleString()} added to store credit` : 'Payment recorded')
        setShowPay(false)
        load()
      } else {
        toast.error((await res.json()).error || 'Failed to record payment')
      }
    } catch { toast.error('Failed to record payment') }
    setPaying(false)
  }

  // ── Attach-to-order dialog — open ─────────────────────────────────────────
  function openAttach(entry: LedgerEntry) {
    const entryAmt = Math.abs(entry.amount)
    const unsettled = [...sales]
      .filter(s => settlementStatus(s) !== 'settled')
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

    setAttachEntry(entry)
    setAttachAllocRows(unsettled.map(s => ({
      saleId:      s._id,
      orderNumber: s.orderNumber,
      orderDate:   s.createdAt,
      currentDebt: saleBalance(s),
      amount:      '',
    })))
    setAttachExcess('')
    setAttaching(false)
  }

  // ── Attach-to-order dialog — tally ────────────────────────────────────────
  const attachAllocTotal = useMemo(
    () => attachAllocRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0),
    [attachAllocRows]
  )
  const attachEntryAmt  = attachEntry ? Math.abs(attachEntry.amount) : 0
  const attachExcessNum = parseFloat(attachExcess) || 0
  const attachUsed      = Math.round((attachAllocTotal + attachExcessNum) * 100) / 100
  const attachRemaining = Math.round((attachEntryAmt - attachUsed) * 100) / 100
  const canSubmitAttach = attachEntry !== null &&
    attachUsed > 0 &&
    Math.abs(attachRemaining) <= 0.01 &&
    attachAllocRows.some(r => (parseFloat(r.amount) || 0) > 0)

  // ── Attach-to-order dialog — submit ──────────────────────────────────────
  async function submitAttach() {
    if (!attachEntry || !canSubmitAttach) return
    const activeAllocs = attachAllocRows
      .filter(r => (parseFloat(r.amount) || 0) > 0)
      .map(r => ({ saleId: r.saleId, amount: parseFloat(r.amount) }))

    const payload: any = { allocations: activeAllocs }
    if (attachExcessNum > 0.005) payload.excess = attachExcessNum

    setAttaching(true)
    try {
      const res = await fetch(`/api/customers/${id}/ledger/${attachEntry._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (res.ok) {
        toast.success(attachExcessNum > 0
          ? `Payment attributed — KES ${attachExcessNum.toLocaleString()} added to store credit`
          : 'Payment attached to order'
        )
        setAttachEntry(null)
        load()
      } else {
        toast.error((await res.json()).error || 'Failed to attach payment')
      }
    } catch { toast.error('Failed to attach payment') }
    setAttaching(false)
  }

  // ── Edit ──────────────────────────────────────────────────────────────────
  function openEdit() {
    if (!customer) return
    setEditName(customer.name); setEditPhone(customer.phone || '')
    setEditEmail(customer.email || ''); setEditIdNumber(customer.idNumber || '')
    setEditCreditLimit(String(customer.creditLimit))
    setShowEdit(true)
  }
  async function updateCustomer() {
    if (!editName.trim()) { toast.error('Name is required'); return }
    setEditing(true)
    try {
      const res = await fetch(`/api/customers/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName, phone: editPhone, email: editEmail, idNumber: editIdNumber, creditLimit: parseFloat(editCreditLimit) || 0 }),
      })
      if (res.ok) { toast.success('Customer updated'); setShowEdit(false); load() }
      else toast.error((await res.json()).error || 'Failed to update customer')
    } catch { toast.error('Failed to update customer') }
    setEditing(false)
  }

  // ── Ledger adjustment ─────────────────────────────────────────────────────
  function openAdjust() {
    setAdjustTrack('credit')
    setAdjustSign(customer && customer.creditBalance > 0 ? 'subtract' : 'add')
    setAdjustAmount('')
    setAdjustReason('')
    setAdjustDepositId('')
    setShowAdjust(true)
  }

  async function submitAdjust() {
    const amt = parseFloat(adjustAmount)
    if (!amt || amt <= 0) { toast.error('Enter a valid positive amount'); return }
    if (!adjustReason.trim()) { toast.error('Reason is required'); return }

    const signedAmount = adjustSign === 'subtract' ? -amt : amt

    const body: any = {
      track:  adjustTrack,
      amount: signedAmount,
      reason: adjustReason.trim(),
    }
    if (adjustTrack === 'deposit' && adjustDepositId) {
      body.depositId = adjustDepositId
    }

    setAdjusting(true)
    try {
      const res = await fetch(`/api/customers/${id}/adjust`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      })
      const data = await res.json()
      if (res.ok) {
        const trackLabel  = adjustTrack === 'credit' ? 'debt' : 'deposit'
        const signLabel   = adjustSign === 'subtract' ? 'reduced' : 'increased'
        toast.success(`${customer?.name}'s ${trackLabel} balance ${signLabel} by KES ${amt.toLocaleString()}`)
        setShowAdjust(false)
        load()
      } else {
        toast.error(data.error || 'Adjustment failed')
      }
    } catch { toast.error('Adjustment failed') }
    setAdjusting(false)
  }

  // ── WhatsApp ──────────────────────────────────────────────────────────────
  function sendAccountWhatsApp() {
    if (!customer?.phone) { toast.error('No phone number for this customer'); return }
    const phone = formatPhone(customer.phone)
    if (phone.length < 12) { toast.error('Invalid phone number format'); return }
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(buildAccountWhatsApp(customer, shopSettings?.general?.shopName || 'Our Business'))}`, '_blank')
    toast.success('Opening WhatsApp…')
  }
  function sendOrderWhatsApp(sale: Sale) {
    if (!customer?.phone) { toast.error('No phone number for this customer'); return }
    const phone = formatPhone(customer.phone)
    if (phone.length < 12) { toast.error('Invalid phone number format'); return }
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(buildOrderWhatsApp(sale, customer, shopSettings?.general?.shopName || 'Our Business'))}`, '_blank')
    toast.success('Opening WhatsApp…')
  }

  // ── Derived stats ─────────────────────────────────────────────────────────
  const totalBilled  = useMemo(() => sales.reduce((s, sale) => s + sale.total, 0), [sales])
  const totalPaid    = useMemo(() => sales.reduce((s, sale) => s + (sale.total - saleBalance(sale)), 0), [sales])
  const outstanding  = customer?.creditBalance ?? 0

  const salesBranchIds = useMemo(
    () => [...new Set(sales.map(s => s.branchId).filter(Boolean))] as string[],
    [sales]
  )
  const showBranchFilter = salesBranchIds.length > 1

  const filteredSales = useMemo(() => {
    let result = sales
    if (branchFilter !== 'all')        result = result.filter(s => s.branchId === branchFilter)
    if (historyFilter === 'unsettled') result = result.filter(s => settlementStatus(s) !== 'settled')
    if (historyFilter === 'paid')      result = result.filter(s => settlementStatus(s) === 'settled')
    return result
  }, [sales, historyFilter, branchFilter])

  const shopName = shopSettings?.general?.shopName || shopSettings?.shopName || ''

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">

      <button onClick={() => router.push('/dashboard/customers')}
        className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors">
        <ArrowLeft size={15} /> Back to Customers
      </button>

      <LoadingOrOffline isLoading={loading} isOffline={isOffline} onRetry={load}
        loadingText="Loading customer…"
        offlineMessage="Unable to load customer details. Check your connection.">
        {customer && (
          <div className="space-y-4">

            {/* ── Header card ─────────────────────────────────────────────── */}
            <div className={`bg-white rounded-lg border overflow-hidden ${
              customer.creditBalance > 0 ? 'border-red-200' : customer.depositBalance > 0 ? 'border-teal-200' : 'border-gray-200'
            }`}>
              <div className="flex items-center gap-3 px-4 py-3">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                  customer.creditBalance > 0 ? 'bg-red-100' : customer.depositBalance > 0 ? 'bg-teal-100' : 'bg-gray-100'
                }`}>
                  <User size={18} className={customer.creditBalance > 0 ? 'text-red-500' : customer.depositBalance > 0 ? 'text-teal-600' : 'text-gray-500'} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-base text-gray-900">{customer.name}</p>
                  <div className="flex flex-wrap items-center gap-3 mt-0.5">
                    {customer.phone && (
                      <a href={`tel:${customer.phone}`} className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-700 transition-colors">
                        <Phone size={10} />{customer.phone}
                      </a>
                    )}
                    {customer.email && (
                      <span className="flex items-center gap-1 text-xs text-gray-400 truncate max-w-[180px]">
                        <Mail size={10} />{customer.email}
                      </span>
                    )}
                    {customer.idNumber && <span className="text-xs text-gray-400">ID: {customer.idNumber}</span>}
                  </div>
                </div>
                <div className="flex flex-col gap-1 items-end shrink-0">
                  {customer.creditBalance > 0
                    ? <span className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-2 py-0.5 whitespace-nowrap">Owes {fmtKES(customer.creditBalance)}</span>
                    : <span className="text-xs font-medium text-green-600 bg-green-50 border border-green-200 rounded px-2 py-0.5">Clear</span>
                  }
                  {customer.depositBalance > 0 && (
                    <button onClick={() => setShowDepositsDialog(true)}
                      className="text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200 rounded px-2 py-0.5 whitespace-nowrap hover:bg-teal-100 transition-colors">
                      +{fmtKES(customer.depositBalance)} store credit
                    </button>
                  )}
                </div>
                <button onClick={openEdit} className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors shrink-0" title="Edit customer">
                  <Edit2 size={15} />
                </button>
              </div>

              {/* Action bar */}
              <div className="flex flex-wrap gap-2 px-4 pb-3 pt-0">
                {(customer.creditBalance > 0 || customer.depositBalance > 0) && (
                  <button onClick={openPay}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-green-600 hover:bg-green-700 text-white transition-colors">
                    <Banknote size={13} /> Record Payment
                  </button>
                )}
                {canTakeDeposits && (
                  <button onClick={() => setShowDeposit(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-700 transition-colors">
                    <Wallet size={13} /> Take Deposit
                  </button>
                )}
                {customer.depositBalance > 0 && (
                  <button onClick={() => setShowDepositsDialog(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-teal-200 bg-white hover:bg-teal-50 text-teal-600 transition-colors">
                    <CreditCard size={13} /> Manage Deposits
                  </button>
                )}
                {customer.phone && (
                  <button onClick={sendAccountWhatsApp}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 transition-colors">
                    <MessageCircle size={13} /> WhatsApp
                  </button>
                )}
                {isOwner && (
                  <button onClick={openAdjust}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-700 transition-colors"
                    title="Post a manual balance correction">
                    <SlidersHorizontal size={13} /> Adjust Balance
                  </button>
                )}
                {customer.creditLimit > 0 && (
                  <span className="flex items-center px-3 py-1.5 text-xs text-gray-400 border border-gray-100 rounded-lg bg-gray-50">
                    Credit limit: {fmtKES(customer.creditLimit)}
                  </span>
                )}
              </div>
            </div>

            {/* ── Summary strip ────────────────────────────────────────────── */}
            <div className="flex flex-wrap gap-3">
              <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 min-w-[110px]">
                <p className="text-xs text-blue-600 font-medium">Total Billed</p>
                <p className="text-base font-bold text-blue-900">{fmtKES(totalBilled)}</p>
              </div>
              <div className="bg-green-50 border border-green-200 rounded-lg px-4 py-2.5 min-w-[110px]">
                <p className="text-xs text-green-600 font-medium">Total Paid</p>
                <p className="text-base font-bold text-green-900">{fmtKES(totalPaid)}</p>
              </div>
              <div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-2.5 min-w-[80px]">
                <p className="text-xs text-gray-500 font-medium">Orders</p>
                <p className="text-base font-bold text-gray-800">{sales.length}</p>
              </div>
              {outstanding > 0 && (
                <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 min-w-[110px]">
                  <p className="text-xs text-red-500 font-medium">Outstanding</p>
                  <p className="text-base font-bold text-red-700">{fmtKES(outstanding)}</p>
                </div>
              )}
              {customer.depositBalance > 0 && (
                <div className="bg-teal-50 border border-teal-200 rounded-lg px-4 py-2.5 min-w-[110px]">
                  <p className="text-xs text-teal-600 font-medium">Store Credit</p>
                  <p className="text-base font-bold text-teal-900">{fmtKES(customer.depositBalance)}</p>
                </div>
              )}
            </div>

            {/* ── Tabs ─────────────────────────────────────────────────────── */}
            <div className="flex flex-wrap gap-x-0 border-b border-gray-200">
              {([
                { key: 'orders',      label: 'Orders',               count: sales.length },
                { key: 'unallocated', label: 'Unallocated Payments', count: unallocatedCount },
                { key: 'deposits',    label: 'Store Credit',         count: depositsCount },
                { key: 'adjustments', label: 'Adjustments',          count: adjustmentsCount },
              ] as { key: PageTab; label: string; count: number }[]).map(tab => (
                <button key={tab.key} onClick={() => {
                    setActiveTab(tab.key)
                    // Load ledger lazily the first time Unallocated/Adjustments
                    // tabs are opened — both read the embedded ledger array.
                    if (tab.key === 'unallocated' || tab.key === 'adjustments') loadLedger()
                  }}
                  className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
                    activeTab === tab.key
                      ? 'border-green-600 text-green-700'
                      : 'border-transparent text-gray-500 hover:text-gray-700'
                  }`}>
                  {tab.label}
                  {tab.count > 0 && (
                    <span className={`text-xs px-1.5 py-0.5 rounded-full font-semibold ${
                      tab.key === 'unallocated' ? 'bg-amber-100 text-amber-700' :
                      tab.key === 'deposits'    ? 'bg-teal-100 text-teal-700'   :
                      tab.key === 'adjustments' ? 'bg-orange-100 text-orange-700' :
                                                  'bg-gray-100 text-gray-600'
                    }`}>{tab.count}</span>
                  )}
                </button>
              ))}
            </div>

            {/* ══════════════════════════════════════════════════════════════
                TAB: Orders
            ══════════════════════════════════════════════════════════════ */}
            {activeTab === 'orders' && (
              <div>
                <div className="flex items-center justify-between mb-2 gap-3 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    {showBranchFilter && (
                      <select value={branchFilter} onChange={e => setBranchFilter(e.target.value)}
                        className="text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 bg-white text-gray-600 focus:outline-none focus:ring-1 focus:ring-gray-300">
                        <option value="all">All Branches</option>
                        {salesBranchIds.map(bid => {
                          const branch = branches.find(b => b._id === bid)
                          return <option key={bid} value={bid}>{branch?.name || bid.slice(-6)}</option>
                        })}
                      </select>
                    )}
                    <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs font-medium">
                      {(['all', 'unsettled', 'paid'] as HistoryFilter[]).map(f => (
                        <button key={f} onClick={() => setHistoryFilter(f)}
                          className={`px-3 py-1.5 transition-colors ${historyFilter === f ? 'bg-gray-800 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>
                          {f === 'unsettled' ? 'Unsettled' : f === 'paid' ? 'Settled' : 'All'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {filteredSales.length === 0 ? (
                  <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
                    <ShoppingBag size={32} className="mx-auto mb-3 text-gray-300" />
                    <p className="font-medium">
                      {historyFilter === 'all' ? 'No purchases yet' : `No ${historyFilter === 'unsettled' ? 'unsettled' : 'settled'} orders`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredSales.map(sale => {
                      const isOpen    = expanded === sale._id
                      const status    = settlementStatus(sale)
                      const staffName = resolveStaffName(sale.staffId)
                      const payLabel  = resolvePaymentLabel(sale)
                      const bal       = saleBalance(sale)
                      const itemSummary = sale.items.length <= 2
                        ? sale.items.map(i => `${i.productName} ×${i.quantity}`).join(', ')
                        : `${sale.items[0].productName} ×${sale.items[0].quantity} +${sale.items.length - 1} more`

                      return (
                        <div key={sale._id} className={`bg-white rounded-lg border overflow-hidden hover:shadow-sm transition-shadow ${
                          status === 'unpaid' ? 'border-red-200' : status === 'partial' ? 'border-amber-200' : 'border-gray-200'
                        }`}>
                          <div className="flex items-center gap-3 px-4 py-3">
                            <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center shrink-0">
                              <ShoppingBag size={14} className="text-gray-500" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-sm text-gray-900">{sale.orderNumber}</span>
                                <span className="text-xs text-gray-400">{fmtDate(sale.createdAt)}</span>
                              </div>
                              <p className="text-xs text-gray-400 truncate mt-0.5">{itemSummary}</p>
                            </div>
                            <div className="hidden sm:flex flex-col items-end gap-0.5 shrink-0 min-w-[100px]">
                              <span className="text-xs text-gray-500 truncate max-w-[130px]">{staffName}</span>
                              <span className="text-xs text-gray-400">{payLabel}</span>
                            </div>
                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <span className="text-sm font-bold text-gray-900">{fmtKES(sale.total)}</span>
                              <span className={`text-xs font-medium border rounded px-1.5 py-0.5 ${settlementBadgeClass(status)}`}>
                                {settlementLabel(status)}
                              </span>
                            </div>
                            <button onClick={() => setExpanded(isOpen ? null : sale._id)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors shrink-0">
                              {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            </button>
                          </div>

                          {isOpen && (
                            <div className="border-t border-gray-100 bg-gray-50 px-4 py-3 space-y-3">
                              <div className="flex flex-wrap gap-4 sm:hidden text-xs text-gray-500">
                                <span>Served by: <span className="font-medium text-gray-700">{staffName}</span></span>
                                <span>Payment: <span className="font-medium text-gray-700">{payLabel}</span></span>
                              </div>
                              <div className="flex flex-wrap gap-4 text-xs text-gray-400">
                                <span>{fmtDate(sale.createdAt)} at {fmtTime(sale.createdAt)}</span>
                                {sale.branchName && (
                                  <span className="flex items-center gap-1"><Store size={10} />{sale.branchName}</span>
                                )}
                              </div>

                              <div className="rounded-md overflow-hidden border border-gray-200 bg-white">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="border-b border-gray-100 bg-gray-50">
                                      <th className="text-left px-3 py-2 font-medium text-gray-500">Item</th>
                                      <th className="text-center px-2 py-2 font-medium text-gray-500">Qty</th>
                                      <th className="text-right px-3 py-2 font-medium text-gray-500">Price</th>
                                      <th className="text-right px-3 py-2 font-medium text-gray-500">Total</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {sale.items.map((item, i) => {
                                      const disc = item.discount || 0
                                      const lineTotal = (item.price - disc) * item.quantity
                                      return (
                                        <tr key={i} className="border-b border-gray-50 last:border-0">
                                          <td className="px-3 py-2 text-gray-800">{item.productName}</td>
                                          <td className="px-2 py-2 text-center text-gray-600">{item.quantity}</td>
                                          <td className="px-3 py-2 text-right text-gray-600">
                                            {fmtKES(item.price)}
                                            {disc > 0 && <span className="text-orange-500 ml-1">−{fmtKES(disc)}</span>}
                                          </td>
                                          <td className="px-3 py-2 text-right font-medium text-gray-800">{fmtKES(lineTotal)}</td>
                                        </tr>
                                      )
                                    })}
                                  </tbody>
                                  <tfoot>
                                    {(sale.discount || 0) > 0 && (
                                      <tr className="border-t border-gray-100">
                                        <td colSpan={3} className="px-3 py-1.5 text-right text-gray-500">Order Discount</td>
                                        <td className="px-3 py-1.5 text-right text-orange-500 font-medium">−{fmtKES(sale.discount || 0)}</td>
                                      </tr>
                                    )}
                                    <tr className="border-t border-gray-200 bg-gray-50">
                                      <td colSpan={3} className="px-3 py-2 text-right font-semibold text-gray-700">Total</td>
                                      <td className="px-3 py-2 text-right font-bold text-gray-900">{fmtKES(sale.total)}</td>
                                    </tr>
                                    {bal > 0 && (
                                      <tr>
                                        <td colSpan={3} className="px-3 py-1.5 text-right text-xs text-gray-500">Paid so far</td>
                                        <td className="px-3 py-1.5 text-right text-xs font-medium text-green-700">{fmtKES(sale.total - bal)}</td>
                                      </tr>
                                    )}
                                    {bal > 0 && (
                                      <tr>
                                        <td colSpan={3} className="px-3 py-1.5 text-right text-xs text-red-500">Balance due</td>
                                        <td className="px-3 py-1.5 text-right text-xs font-semibold text-red-600">{fmtKES(bal)}</td>
                                      </tr>
                                    )}
                                  </tfoot>
                                </table>
                              </div>

                              {sale.returns && sale.returns.length > 0 && (
                                <p className="text-xs text-orange-600 bg-orange-50 border border-orange-100 rounded px-3 py-1.5">
                                  Returns: {sale.returns.map(r => `${r.productName} ×${r.quantity}`).join(', ')}
                                </p>
                              )}

                              {/* Exchange history */}
                              {sale.exchanges && sale.exchanges.filter(ex => ex.status === 'approved').length > 0 && (
                                <div className="space-y-2">
                                  {sale.exchanges.filter(ex => ex.status === 'approved').map((ex, ei) => {
                                    const retItems = ex.returnedItems && ex.returnedItems.length > 0
                                      ? ex.returnedItems
                                      : ex.returnedProductName
                                      ? [{ productName: ex.returnedProductName, quantity: ex.quantityReturned ?? 0 }]
                                      : []
                                    const newItems = ex.newItems && ex.newItems.length > 0
                                      ? ex.newItems
                                      : ex.newProductName
                                      ? [{ productName: ex.newProductName, quantity: ex.quantityReceived ?? 0, effectivePrice: 0 }]
                                      : []

                                    // Resolve payment label
                                    let pmtLabel = ''
                                    if (ex.exchangePayments && ex.exchangePayments.length > 0) {
                                      pmtLabel = ex.exchangePayments.map(p => {
                                        if (p.method === 'credit') return 'Credit'
                                        if (p.method === 'cash') return 'Cash'
                                        if (p.method === 'mobile_money') return 'M-Pesa'
                                        if (p.method === 'card') return 'Card'
                                        if (p.method === 'bank') return p.bankProviderName || 'Bank'
                                        if (p.method === 'custom') return p.customMethodName || 'Custom'
                                        return p.method
                                      }).filter((v, i, a) => a.indexOf(v) === i).join(' + ')
                                    } else if (ex.paymentMethod) {
                                      pmtLabel = ex.customMethodName || ex.bankProviderName || ex.paymentMethod
                                    }

                                    const exDate = ex.approvedAt || ex.processedAt

                                    return (
                                      <div key={ei} className="rounded-md border border-blue-200 bg-blue-50/40 overflow-hidden">
                                        <div className="px-3 py-1.5 bg-blue-100/60 border-b border-blue-200 flex items-center justify-between">
                                          <span className="text-xs font-semibold text-blue-700">Exchange #{ei + 1}</span>
                                          <span className="text-xs text-blue-500">{exDate ? fmtDate(exDate) : ''}</span>
                                        </div>
                                        <div className="px-3 py-2 space-y-2 text-xs">
                                          {/* Returned */}
                                          <div>
                                            <p className="text-gray-400 font-medium mb-0.5">Returned</p>
                                            {retItems.map((r, i) => (
                                              <p key={i} className="text-gray-700">{r.productName} ×{r.quantity}</p>
                                            ))}
                                          </div>
                                          {/* Received */}
                                          <div>
                                            <p className="text-gray-400 font-medium mb-0.5">Received</p>
                                            {newItems.map((n, i) => (
                                              <p key={i} className="text-gray-700">{n.productName} ×{n.quantity}
                                                {n.effectivePrice > 0 && <span className="text-gray-400 ml-1">@ {fmtKES(n.effectivePrice)}</span>}
                                              </p>
                                            ))}
                                          </div>
                                          {/* Financials */}
                                          <div className="border-t border-blue-100 pt-1.5 flex flex-wrap gap-x-4 gap-y-0.5">
                                            {ex.priceDifference !== 0 && (
                                              <span className={ex.priceDifference > 0 ? 'text-orange-600 font-semibold' : 'text-green-600 font-semibold'}>
                                                {ex.priceDifference > 0
                                                  ? `Customer paid extra ${fmtKES(ex.priceDifference)}`
                                                  : `Credit back ${fmtKES(Math.abs(ex.priceDifference))}`}
                                              </span>
                                            )}
                                            {ex.priceDifference === 0 && (
                                              <span className="text-gray-500">1:1 swap — no price difference</span>
                                            )}
                                            {pmtLabel && (
                                              <span className="text-gray-500">via {pmtLabel}</span>
                                            )}
                                            {(ex.creditAmount ?? 0) > 0 && (
                                              <span className="text-red-600 font-medium">{fmtKES(ex.creditAmount!)} on account</span>
                                            )}
                                            {ex.reason && (
                                              <span className="text-gray-400 w-full">Reason: {ex.reason}</span>
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    )
                                  })}
                                </div>
                              )}

                              <button onClick={() => sendOrderWhatsApp(sale)} disabled={!customer.phone}
                                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-green-700 border border-green-300 bg-green-50 hover:bg-green-100 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                                <MessageCircle size={12} /> Send Receipt via WhatsApp
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ══════════════════════════════════════════════════════════════
                TAB: Adjustments (manual balance corrections)
            ══════════════════════════════════════════════════════════════ */}
            {activeTab === 'adjustments' && (
              <div>
                {ledgerLoading ? (
                  <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
                    <p>Loading adjustment history…</p>
                  </div>
                ) : adjustmentEntries.length === 0 ? (
                  <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
                    <SlidersHorizontal size={32} className="mx-auto mb-3 text-gray-300 rotate-90" />
                    <p className="font-medium">No manual adjustments</p>
                    <p className="text-xs mt-1">
                      Balance corrections posted by the owner will appear here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {adjustmentEntries.map(entry => {
                      const isDepositTrack =
                        entry.adjustTrack === 'deposit' || (!!entry.depositId && entry.adjustTrack !== 'credit')
                      const reduced = (entry.amount ?? 0) < 0
                      return (
                        <div key={entry._id || entry.date} className="bg-white rounded-lg border border-orange-200 overflow-hidden">
                          <div className="flex items-start gap-3 px-4 py-3">
                            <div className="w-8 h-8 rounded-full bg-orange-100 flex items-center justify-center shrink-0">
                              <SlidersHorizontal size={14} className="text-orange-600 rotate-90" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-semibold text-gray-900">
                                  {isDepositTrack ? 'Deposit balance' : 'Debt balance'} correction
                                </span>
                                <span className={`text-xs font-semibold rounded px-1.5 py-0.5 ${
                                  reduced
                                    ? 'bg-green-50 text-green-700 border border-green-200'
                                    : 'bg-orange-50 text-orange-700 border border-orange-200'
                                }`}>
                                  {reduced ? '−' : '+'}KES {Math.abs(entry.amount ?? 0).toLocaleString()}
                                </span>
                              </div>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {fmtDate(entry.date)} at {fmtTime(entry.date)}
                                {entry.collectedByName && <> · by {entry.collectedByName}</>}
                              </p>
                              {entry.note ? (
                                <p className="text-xs text-gray-600 mt-1.5 bg-gray-50 border border-gray-100 rounded px-2.5 py-1.5">
                                  {entry.note}
                                </p>
                              ) : null}
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-[10px] uppercase tracking-wide text-gray-400 font-semibold">
                                Balance after
                              </p>
                              <p className={`text-sm font-bold ${isDepositTrack ? 'text-teal-700' : (entry.balance ?? 0) > 0 ? 'text-red-600' : 'text-green-600'}`}>
                                KES {(entry.balance ?? 0).toLocaleString()}
                              </p>
                            </div>
                          </div>
                        </div>
                      )
                    })}

                    {isOwner && (
                      <button
                        onClick={() => router.push('/dashboard/reports/adjustments')}
                        className="w-full py-2 text-xs font-semibold text-orange-600 hover:text-orange-700 hover:bg-orange-50 rounded-lg border border-dashed border-orange-300 transition-colors"
                      >
                        View all adjustments across all customers →
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ══════════════════════════════════════════════════════════════
                TAB: Unallocated Payments
            ══════════════════════════════════════════════════════════════ */}
            {activeTab === 'unallocated' && (
              <div>
                {ledgerLoading ? (
                  <div className="py-16 text-center text-sm text-gray-400">
                    <Clock size={28} className="mx-auto mb-3 text-gray-300 animate-pulse" />
                    <p>Loading payment history…</p>
                  </div>
                ) : unallocatedPayments.length === 0 ? (
                  <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
                    <Link2 size={32} className="mx-auto mb-3 text-gray-300" />
                    <p className="font-medium">No unallocated payments</p>
                    <p className="text-xs mt-1">All payments are attributed to specific orders.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {unallocatedPayments.map(entry => (
                      <div key={entry._id} className="bg-white rounded-lg border border-amber-200 overflow-hidden">
                        <div className="flex items-center gap-3 px-4 py-3">
                          <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
                            <Banknote size={14} className="text-amber-600" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm text-gray-900">{fmtKES(Math.abs(entry.amount))}</span>
                              <span className="text-xs text-gray-400">{fmtDate(entry.date)} at {fmtTime(entry.date)}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 mt-0.5">
                              {entry.paymentMethod && (
                                <span className="text-xs text-gray-500">{methodLabel(entry.paymentMethod)}</span>
                              )}
                              {entry.collectedByName && (
                                <span className="text-xs text-gray-400">{entry.collectedByName}</span>
                              )}
                              {entry.note && (
                                <span className="text-xs text-gray-400 truncate max-w-[200px]">{entry.note}</span>
                              )}
                            </div>
                          </div>
                          <button
                            onClick={() => openAttach(entry)}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-700 transition-colors shrink-0">
                            <Link2 size={12} /> Attach to Order
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ══════════════════════════════════════════════════════════════
                TAB: Deposits / Store Credit
            ══════════════════════════════════════════════════════════════ */}
            {activeTab === 'deposits' && (
              <div>
                {activeDeposits.length === 0 ? (
                  <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
                    <PiggyBank size={32} className="mx-auto mb-3 text-gray-300" />
                    <p className="font-medium">No store credit history</p>
                    <p className="text-xs mt-1">Prepayments and store credit will appear here.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeDeposits.map(dep => {
                      const isActive = dep.status === 'active' || dep.status === 'partial'
                      return (
                        <div key={dep._id} className={`bg-white rounded-lg border overflow-hidden ${isActive ? 'border-teal-200' : 'border-gray-200'}`}>
                          <div className="flex items-center gap-3 px-4 py-3">
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${isActive ? 'bg-teal-100' : 'bg-gray-100'}`}>
                              <PiggyBank size={14} className={isActive ? 'text-teal-600' : 'text-gray-400'} />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-sm text-gray-900">{dep.receiptNo}</span>
                                <span className="text-xs text-gray-400">{fmtDate(dep.createdAt)}</span>
                                <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${
                                  dep.status === 'active'   ? 'bg-green-100 text-green-700' :
                                  dep.status === 'partial'  ? 'bg-amber-100 text-amber-700' :
                                  dep.status === 'used'     ? 'bg-gray-100 text-gray-500'   :
                                  dep.status === 'refunded' ? 'bg-orange-100 text-orange-600' :
                                                              'bg-gray-100 text-gray-400'
                                }`}>{dep.status}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1">
                                <span className="text-xs text-gray-500">
                                  Original: {fmtKES(dep.amount)}
                                </span>
                                <span className="text-xs font-medium text-gray-700">
                                  {depositMethodLabel(dep)}
                                </span>
                                {dep.paymentReference && (
                                  <span className="text-xs text-gray-400">Ref: {dep.paymentReference}</span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5">
                                {dep.createdByName && (
                                  <span className="text-xs text-gray-400">
                                    By: <span className="text-gray-600 font-medium">{dep.createdByName}</span>
                                  </span>
                                )}
                                {dep.branchName && (
                                  <span className="text-xs text-gray-400">
                                    Branch: <span className="text-gray-600 font-medium">{dep.branchName}</span>
                                  </span>
                                )}
                              </div>
                              {dep.note && (
                                <p className="text-xs text-gray-400 mt-0.5 italic">{dep.note}</p>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <p className={`text-sm font-bold ${isActive ? 'text-teal-700' : 'text-gray-400'}`}>{fmtKES(dep.balance)}</p>
                              <p className="text-xs text-gray-400">{isActive ? 'remaining' : 'balance'}</p>
                            </div>
                          </div>
                          {/* Consumptions history */}
                          {dep.consumptions && dep.consumptions.length > 0 && (
                            <div className="border-t border-gray-100 bg-gray-50 px-4 py-2">
                              <p className="text-xs font-medium text-gray-500 mb-1.5">Usage history</p>
                              <div className="space-y-1">
                                {dep.consumptions.map((c: any, i: number) => (
                                  <div key={i} className="flex items-center justify-between text-xs">
                                    <span className="text-gray-500">
                                      {c.date ? fmtDate(c.date) : '—'}
                                      {c.note ? ` · ${c.note}` : ''}
                                    </span>
                                    <span className="font-medium text-gray-700">−{fmtKES(c.amount)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {/* Refunds history */}
                          {dep.refunds && dep.refunds.length > 0 && (
                            <div className="border-t border-gray-100 bg-orange-50 px-4 py-2">
                              <p className="text-xs font-medium text-orange-600 mb-1.5">Refunds</p>
                              <div className="space-y-1">
                                {dep.refunds.map((r: any, i: number) => (
                                  <div key={i} className="flex items-center justify-between text-xs">
                                    <span className="text-gray-500">{r.date ? fmtDate(r.date) : '—'}</span>
                                    <span className="font-medium text-orange-600">−{fmtKES(r.amount)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {activeDeposits.some(d => d.status === 'active' || d.status === 'partial') && (
                      <p className="text-xs text-gray-400 pt-1 text-center">
                        Use store credit when recording a payment via "Record Payment"
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

          </div>
        )}
      </LoadingOrOffline>

      {/* ════════════════════════════════════════════════════════════════════
          Record Payment dialog
      ════════════════════════════════════════════════════════════════════ */}
      <Dialog open={showPay} onOpenChange={v => { if (!v) setShowPay(false) }}>
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col">
          <DialogTitle>Record Payment — {customer?.name}</DialogTitle>

          <div className="flex-1 overflow-y-auto space-y-4 mt-2 pr-1">

            {/* ── Payment methods list ───────────────────────────────────── */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-gray-700">Payment Received</p>
                <button
                  onClick={() => setPaymentEntries(prev => [...prev, makePayEntry('cash')])}
                  className="text-xs text-green-700 font-semibold hover:text-green-800 flex items-center gap-1"
                >
                  + Add method
                </button>
              </div>

              {paymentEntries.map((entry, idx) => {
                const isCustom = entry.method.startsWith('custom:')
                const resolvedMethod = isCustom ? 'custom' : entry.method
                const isStoreCredit = entry.method === 'store_credit'
                const creditAmt = parseFloat(entry.amount) || 0
                const overCredit = isStoreCredit && creditAmt > availableDeposit + 0.01
                return (
                  <div key={entry.id} className={`rounded-lg border px-3 py-2.5 space-y-2 ${isStoreCredit ? 'border-teal-200 bg-teal-50' : 'border-gray-200 bg-gray-50'}`}>
                    <div className="flex items-center gap-2">
                      {/* Method selector */}
                      <select
                        value={entry.method}
                        onChange={e => updatePayEntry(entry.id, { method: e.target.value, mpesaCode: '', mpesaPhone: '', bankId: '', bankName: '' })}
                        className={`flex-1 border rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 bg-white ${isStoreCredit ? 'border-teal-300 focus:ring-teal-500' : 'border-gray-300 focus:ring-green-500'}`}
                      >
                        <optgroup label="Standard">
                          <option value="cash">Cash</option>
                          <option value="mobile_money">M-Pesa / Mobile Money</option>
                          <option value="card">Card</option>
                          {bankProviders.length > 0 && <option value="bank">Bank Transfer</option>}
                        </optgroup>
                        {availableDeposit > 0 && (
                          <optgroup label="Store Credit">
                            <option value="store_credit">Store Credit (KES {availableDeposit.toLocaleString()} available)</option>
                          </optgroup>
                        )}
                        {customMethods.length > 0 && (
                          <optgroup label="Custom">
                            {customMethods.map(m => (
                              <option key={m._id} value={`custom:${m._id}`}>{m.name}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      {/* Amount */}
                      <div className="w-32 shrink-0">
                        <Input
                          type="number"
                          value={entry.amount}
                          onChange={e => {
                            if (isStoreCredit) {
                              const v = parseFloat(e.target.value) || 0
                              if (v > availableDeposit) return
                            }
                            updatePayEntry(entry.id, { amount: e.target.value })
                          }}
                          placeholder="0"
                          className={`text-right text-sm ${overCredit ? 'border-red-400' : ''}`}
                          autoFocus={idx === 0}
                        />
                      </div>
                      {/* Remove */}
                      {paymentEntries.length > 1 && (
                        <button
                          onClick={() => removePayEntry(entry.id)}
                          className="text-gray-400 hover:text-red-500 transition-colors shrink-0"
                          title="Remove"
                        >
                          <span className="text-lg leading-none">×</span>
                        </button>
                      )}
                    </div>

                    {/* Store credit available hint */}
                    {isStoreCredit && (
                      <p className={`text-xs ${overCredit ? 'text-red-500' : 'text-teal-600'}`}>
                        {overCredit
                          ? `Exceeds available balance of ${fmtKES(availableDeposit)}`
                          : `Available: ${fmtKES(availableDeposit)}`}
                      </p>
                    )}

                    {/* M-Pesa fields */}
                    {resolvedMethod === 'mobile_money' && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-xs text-gray-500">M-Pesa Code</label>
                          <Input className="mt-0.5 text-sm" value={entry.mpesaCode}
                            onChange={e => updatePayEntry(entry.id, { mpesaCode: e.target.value })}
                            placeholder="e.g. SG7XK3M9" />
                        </div>
                        <div>
                          <label className="text-xs text-gray-500">Phone</label>
                          <Input className="mt-0.5 text-sm" value={entry.mpesaPhone}
                            onChange={e => updatePayEntry(entry.id, { mpesaPhone: e.target.value })}
                            placeholder="0712345678" />
                        </div>
                      </div>
                    )}

                    {/* Bank selector */}
                    {resolvedMethod === 'bank' && (
                      <div>
                        <label className="text-xs text-gray-500">Bank *</label>
                        <select
                          value={entry.bankId}
                          onChange={e => updatePayEntry(entry.id, { bankId: e.target.value })}
                          className="mt-0.5 w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 bg-white"
                        >
                          <option value="">Select bank</option>
                          {bankProviders.map(b => <option key={b._id} value={b._id}>{b.name}</option>)}
                        </select>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* ── Note ──────────────────────────────────────────────────── */}
            <div>
              <label className="text-sm font-medium text-gray-700">Note (optional)</label>
              <Input className="mt-1" value={payNote} onChange={e => setPayNote(e.target.value)} placeholder="e.g. Partial settlement" />
            </div>

            {/* ── Order allocation list ──────────────────────────────────── */}
            <div>
              <p className="text-sm font-semibold text-gray-700 mb-2">Allocate to Orders</p>
              {allocRows.length === 0 ? (
                <div className="text-center py-6 text-sm text-gray-400 bg-gray-50 rounded-lg border border-gray-200">
                  No unsettled orders found for this customer.
                </div>
              ) : (
                <div className="space-y-2">
                  {allocRows.map(row => {
                    const entered = parseFloat(row.amount) || 0
                    const overPay = entered > row.currentDebt + 0.01
                    return (
                      <div key={row.saleId} className={`rounded-lg border px-3 py-2.5 bg-white ${overPay ? 'border-red-300' : 'border-gray-200'}`}>
                        <div className="flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-gray-900">{row.orderNumber}</p>
                            <p className="text-xs text-gray-400">{fmtDate(row.orderDate)} · Balance: <span className="text-red-600 font-medium">{fmtKES(row.currentDebt)}</span></p>
                          </div>
                          <div className="w-32 shrink-0">
                            <Input type="number" value={row.amount}
                              onChange={e => setAllocAmount(row.saleId, e.target.value)}
                              placeholder="0"
                              className={`text-right text-sm ${overPay ? 'border-red-400 focus:ring-red-400' : ''}`} />
                          </div>
                        </div>
                        {overPay && (
                          <p className="text-xs text-red-500 mt-1 flex items-center gap-1">
                            <AlertCircle size={11} /> Exceeds order balance of {fmtKES(row.currentDebt)}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* ── Running tally ─────────────────────────────────────────── */}
            {totalIncoming > 0 && (
              <div className={`rounded-lg border px-3 py-2.5 text-sm ${
                isExcess ? 'bg-blue-50 border-blue-200' :
                !isUnder  ? 'bg-green-50 border-green-200' :
                            'bg-amber-50 border-amber-200'
              }`}>
                {paymentEntries.filter(e => (parseFloat(e.amount) || 0) > 0).map(e => {
                  const isStoreCredit = e.method === 'store_credit'
                  const isC = e.method.startsWith('custom:')
                  const m = isC ? 'custom' : e.method
                  const label = isStoreCredit ? 'Store Credit'
                    : m === 'cash' ? 'Cash'
                    : m === 'mobile_money' ? 'M-Pesa'
                    : m === 'card' ? 'Card'
                    : m === 'bank' ? (bankProviders.find(b => b._id === e.bankId)?.name || 'Bank')
                    : m === 'custom' ? (customMethods.find(cm => `custom:${cm._id}` === e.method)?.name || 'Custom')
                    : m
                  return (
                    <div key={e.id} className={`flex justify-between ${isStoreCredit ? 'text-teal-700' : ''}`}>
                      <span className={isStoreCredit ? 'text-teal-600' : 'text-gray-600'}>{label}</span>
                      <span className="font-semibold">{fmtKES(parseFloat(e.amount) || 0)}</span>
                    </div>
                  )
                })}
                <div className="flex justify-between mt-1 pt-1 border-t border-gray-200">
                  <span className="text-gray-600">Total incoming</span>
                  <span className="font-semibold text-gray-900">{fmtKES(totalIncoming)}</span>
                </div>
                <div className="flex justify-between mt-0.5">
                  <span className="text-gray-600">Allocated to orders</span>
                  <span className="font-semibold text-gray-900">{fmtKES(cashAllocTotal)}</span>
                </div>
                {depositUseNum > 0 && (
                  <div className="flex justify-between mt-0.5 text-teal-700 font-semibold">
                    <span>Store credit drawn — settles orders</span>
                    <span>{fmtKES(depositUseNum)}</span>
                  </div>
                )}
                {isExcess && (
                  <div className="flex justify-between mt-0.5 text-blue-700 font-semibold">
                    <span>Excess → store credit</span>
                    <span>{fmtKES(unallocatedNum)}</span>
                  </div>
                )}
                {isUnder && (
                  <div className="flex justify-between mt-0.5 text-amber-700 font-semibold">
                    <span>Shortfall — add payment or store credit</span>
                    <span>{fmtKES(Math.max(0, Math.round((cashAllocTotal - totalIncoming) * 100) / 100))}</span>
                  </div>
                )}
                {!isExcess && !isUnder && (
                  <p className="text-xs text-green-600 mt-1">✓ Fully allocated — ready to submit</p>
                )}
                {isExcess && (
                  <p className="text-xs text-blue-600 mt-1">KES {unallocatedNum.toLocaleString()} will be added to store credit</p>
                )}
              </div>
            )}
          </div>

          <div className="flex gap-2 pt-3 border-t border-gray-100 mt-3">
            <button onClick={recordPayment} disabled={paying || !canSubmitPay}
              className="flex-1 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
              {paying ? 'Saving…' : isExcess ? 'Record Payment + Add Store Credit' : 'Record Payment'}
            </button>
            <button onClick={() => setShowPay(false)}
              className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
              Cancel
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ════════════════════════════════════════════════════════════════════
          Attach to Order dialog (unallocated payments tab)
      ════════════════════════════════════════════════════════════════════ */}
      <Dialog open={!!attachEntry} onOpenChange={v => { if (!v) setAttachEntry(null) }}>
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col">
          <DialogTitle>Attach Payment to Order</DialogTitle>
          {attachEntry && (
            <>
              {/* Payment summary */}
              <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 mt-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold text-amber-800">{fmtKES(Math.abs(attachEntry.amount))}</p>
                    <p className="text-xs text-amber-600 mt-0.5">
                      {fmtDate(attachEntry.date)} at {fmtTime(attachEntry.date)}
                      {attachEntry.collectedByName && ` · ${attachEntry.collectedByName}`}
                      {attachEntry.paymentMethod && ` · ${methodLabel(attachEntry.paymentMethod)}`}
                    </p>
                  </div>
                  <span className="text-xs bg-amber-200 text-amber-800 rounded px-2 py-0.5 font-medium">Unallocated</span>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-4 mt-3 pr-1">
                {/* Order allocation */}
                <div>
                  <p className="text-sm font-semibold text-gray-700 mb-2">Allocate to Orders</p>
                  {attachAllocRows.length === 0 ? (
                    <div className="text-center py-6 text-sm text-gray-400 bg-gray-50 rounded-lg border">
                      No unsettled orders to attach to.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {attachAllocRows.map(row => {
                        const entered = parseFloat(row.amount) || 0
                        const overPay = entered > row.currentDebt + 0.01
                        return (
                          <div key={row.saleId} className={`rounded-lg border px-3 py-2.5 bg-white ${overPay ? 'border-red-300' : 'border-gray-200'}`}>
                            <div className="flex items-center gap-3">
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-semibold text-gray-900">{row.orderNumber}</p>
                                <p className="text-xs text-gray-400">{fmtDate(row.orderDate)} · Balance: <span className="text-red-600 font-medium">{fmtKES(row.currentDebt)}</span></p>
                              </div>
                              <div className="w-32 shrink-0">
                                <Input type="number" value={row.amount}
                                  onChange={e => setAttachAllocRows(prev => prev.map(r => r.saleId === row.saleId ? { ...r, amount: e.target.value } : r))}
                                  placeholder="0"
                                  className={`text-right text-sm ${overPay ? 'border-red-400' : ''}`} />
                              </div>
                            </div>
                            {overPay && (
                              <p className="text-xs text-red-500 mt-1 flex items-center gap-1">
                                <AlertCircle size={11} /> Exceeds order balance of {fmtKES(row.currentDebt)}
                              </p>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Excess → store credit */}
                {attachAllocTotal > 0 && attachEntryAmt > attachAllocTotal + 0.01 && (
                  <div className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold text-blue-700">Remaining → Store Credit</p>
                        <p className="text-xs text-blue-500 mt-0.5">
                          Max: {fmtKES(attachEntryAmt - attachAllocTotal)}
                        </p>
                      </div>
                      <div className="w-28">
                        <Input type="number" value={attachExcess}
                          onChange={e => setAttachExcess(e.target.value)}
                          placeholder="0"
                          className="text-right text-sm border-blue-300 focus:ring-blue-500" />
                      </div>
                    </div>
                  </div>
                )}

                {/* Tally */}
                {attachAllocTotal > 0 && (
                  <div className={`rounded-lg border px-3 py-2.5 text-sm ${
                    Math.abs(attachRemaining) <= 0.01 ? 'bg-green-50 border-green-200' : 'bg-amber-50 border-amber-200'
                  }`}>
                    <div className="flex justify-between">
                      <span className="text-gray-600">Payment amount</span>
                      <span className="font-semibold">{fmtKES(attachEntryAmt)}</span>
                    </div>
                    <div className="flex justify-between mt-0.5">
                      <span className="text-gray-600">Allocated to orders</span>
                      <span className="font-semibold">{fmtKES(attachAllocTotal)}</span>
                    </div>
                    {attachExcessNum > 0 && (
                      <div className="flex justify-between mt-0.5 text-blue-700">
                        <span>→ Store credit</span>
                        <span className="font-semibold">{fmtKES(attachExcessNum)}</span>
                      </div>
                    )}
                    <div className={`flex justify-between mt-0.5 font-semibold ${Math.abs(attachRemaining) <= 0.01 ? 'text-green-700' : 'text-amber-700'}`}>
                      <span>Remaining</span>
                      <span>{fmtKES(Math.abs(attachRemaining))}</span>
                    </div>
                    {Math.abs(attachRemaining) <= 0.01 && (
                      <p className="text-xs text-green-600 mt-1">✓ Ready to submit</p>
                    )}
                  </div>
                )}
              </div>

              <div className="flex gap-2 pt-3 border-t border-gray-100 mt-3">
                <button onClick={submitAttach} disabled={attaching || !canSubmitAttach}
                  className="flex-1 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors">
                  {attaching ? 'Saving…' : 'Attach Payment'}
                </button>
                <button onClick={() => setAttachEntry(null)}
                  className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
                  Cancel
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Edit Customer Dialog ───────────────────────────────────────────── */}
      <Dialog open={showEdit} onOpenChange={v => { if (!v) setShowEdit(false) }}>
        <DialogContent className="max-w-sm">
          <DialogTitle>Edit Customer</DialogTitle>
          <div className="space-y-3 mt-2">
            <div>
              <label className="text-sm font-medium text-gray-700">Name *</label>
              <Input className="mt-1" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Full name" autoFocus />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Phone</label>
              <Input className="mt-1" value={editPhone} onChange={e => setEditPhone(e.target.value)} placeholder="e.g. 0712345678" />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Email</label>
              <Input className="mt-1" type="email" value={editEmail} onChange={e => setEditEmail(e.target.value)} placeholder="optional" />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">ID Number</label>
              <Input className="mt-1" value={editIdNumber} onChange={e => setEditIdNumber(e.target.value)} placeholder="National ID, Passport…" />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Credit Limit</label>
              <Input className="mt-1" type="number" value={editCreditLimit} onChange={e => setEditCreditLimit(e.target.value)} placeholder="0 for no credit" />
            </div>
            <div className="flex gap-2 pt-1">
              <button onClick={updateCustomer} disabled={editing}
                className="flex-1 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50">
                {editing ? 'Saving…' : 'Update Customer'}
              </button>
              <button onClick={() => setShowEdit(false)}
                className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
                Cancel
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Take Deposit Dialog ────────────────────────────────────────────── */}
      <DepositDialog
        customer={customer ? { _id: customer._id, name: customer.name, phone: customer.phone } : null}
        open={showDeposit}
        onOpenChange={setShowDeposit}
        bankProviders={bankProviders}
        customMethods={customMethods}
        onTaken={load}
        shopName={shopSettings?.general?.shopName || shopName}
        shopLogo={shopSettings?.general?.logo}
        shopPhone={shopSettings?.general?.phone}
        shopEmail={shopSettings?.general?.email}
        shopAddress={shopSettings?.general?.address}
      />

      {/* ── Customer Deposits Dialog ───────────────────────────────────────── */}
      <CustomerDepositsDialog
        customerId={customer?._id ?? null}
        customerName={customer?.name ?? ''}
        open={showDepositsDialog}
        onOpenChange={setShowDepositsDialog}
        bankProviders={bankProviders}
        customMethods={customMethods}
        onCustomerChanged={load}
        canRefund={canRefundDeposits}
      />

      {/* ── Ledger Adjustment Dialog (owner-only) ─────────────────────────── */}
      {isOwner && customer && (
        <AdjustmentDialog
          open={showAdjust}
          onOpenChange={setShowAdjust}
          customer={customer}
          activeDeposits={activeDeposits}
          track={adjustTrack}
          onTrackChange={t => { setAdjustTrack(t); setAdjustDepositId('') }}
          sign={adjustSign}
          onSignChange={setAdjustSign}
          amount={adjustAmount}
          onAmountChange={setAdjustAmount}
          reason={adjustReason}
          onReasonChange={setAdjustReason}
          depositId={adjustDepositId}
          onDepositIdChange={setAdjustDepositId}
          adjusting={adjusting}
          onSubmit={submitAdjust}
        />
      )}
    </div>
  )
}

// ─── Ledger Adjustment Dialog ─────────────────────────────────────────────────

function AdjustmentDialog({
  open, onOpenChange, customer, activeDeposits,
  track, onTrackChange,
  sign, onSignChange,
  amount, onAmountChange,
  reason, onReasonChange,
  depositId, onDepositIdChange,
  adjusting, onSubmit,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  customer: Customer
  activeDeposits: ActiveDeposit[]
  track: 'credit' | 'deposit'
  onTrackChange: (t: 'credit' | 'deposit') => void
  sign: 'add' | 'subtract'
  onSignChange: (s: 'add' | 'subtract') => void
  amount: string
  onAmountChange: (v: string) => void
  reason: string
  onReasonChange: (v: string) => void
  depositId: string
  onDepositIdChange: (v: string) => void
  adjusting: boolean
  onSubmit: () => void
}) {
  const amt = parseFloat(amount) || 0
  const signedDelta = sign === 'subtract' ? -amt : amt

  const currentBalance = track === 'credit'
    ? (customer.creditBalance ?? 0)
    : (customer.depositBalance ?? 0)

  const previewBalance = Math.max(0, Math.round((currentBalance + signedDelta) * 100) / 100)

  const balanceLabel   = track === 'credit' ? 'Debt balance' : 'Deposit balance'
  const trackColour    = track === 'credit' ? 'text-red-600' : 'text-teal-600'
  const previewColour  = track === 'credit'
    ? (previewBalance > 0 ? 'text-red-600' : 'text-green-600')
    : 'text-teal-600'

  const depositOptions = activeDeposits.filter(d => d.status === 'active' || d.status === 'partial')

  const canSubmit = amt > 0 && reason.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogTitle className="flex items-center gap-2">
          <SlidersHorizontal size={15} className="text-orange-500" />
          Adjust Balance — {customer.name}
        </DialogTitle>

        <p className="text-xs text-gray-500 -mt-1">
          Owner correction. Does not affect cash reports.
        </p>

        <div className="space-y-4 mt-1">

          {/* Track selector */}
          <div>
            <label className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
              Which balance
            </label>
            <div className="grid grid-cols-2 gap-2 mt-1.5">
              {(['credit', 'deposit'] as const).map(t => (
                <button
                  key={t}
                  onClick={() => onTrackChange(t)}
                  className={`py-2 rounded-lg border text-xs font-semibold transition-colors ${
                    track === t
                      ? t === 'credit'
                        ? 'border-red-400 bg-red-50 text-red-700'
                        : 'border-teal-400 bg-teal-50 text-teal-700'
                      : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300'
                  }`}
                >
                  {t === 'credit' ? 'Debt / Credit' : 'Deposit / Prepayment'}
                </button>
              ))}
            </div>
          </div>

          {/* Direction */}
          <div>
            <label className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
              Direction
            </label>
            <div className="grid grid-cols-2 gap-2 mt-1.5">
              <button
                onClick={() => onSignChange('subtract')}
                className={`py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  sign === 'subtract'
                    ? 'border-green-400 bg-green-50 text-green-700'
                    : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300'
                }`}
              >
                ↓ Reduce balance
              </button>
              <button
                onClick={() => onSignChange('add')}
                className={`py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  sign === 'add'
                    ? 'border-orange-400 bg-orange-50 text-orange-700'
                    : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300'
                }`}
              >
                ↑ Increase balance
              </button>
            </div>
          </div>

          {/* Deposit document picker (deposit track only) */}
          {track === 'deposit' && depositOptions.length > 0 && (
            <div>
              <label className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
                Specific deposit (optional)
              </label>
              <select
                value={depositId}
                onChange={e => onDepositIdChange(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-1 focus:ring-teal-400"
              >
                <option value="">— Customer balance only (no deposit doc) —</option>
                {depositOptions.map(d => (
                  <option key={d._id} value={d._id}>
                    {d.receiptNo} — KES {d.balance.toLocaleString()} remaining
                  </option>
                ))}
              </select>
              {!depositId && (
                <p className="text-[11px] text-amber-600 mt-1">
                  Without selecting a deposit, only the customer's total balance changes.
                </p>
              )}
            </div>
          )}

          {/* Amount */}
          <div>
            <label className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
              Amount (KES)
            </label>
            <Input
              type="number"
              min="0"
              step="0.01"
              className="mt-1.5"
              placeholder="e.g. 500"
              value={amount}
              onChange={e => onAmountChange(e.target.value)}
              autoFocus
            />
          </div>

          {/* Reason (mandatory) */}
          <div>
            <label className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
              Reason <span className="text-red-500">*</span>
            </label>
            <textarea
              className="mt-1.5 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-1 focus:ring-orange-400 resize-none"
              rows={2}
              placeholder="e.g. Deposit entered at wrong amount on 28 Dec, correcting from KES 5000 to KES 500"
              value={reason}
              onChange={e => onReasonChange(e.target.value)}
            />
          </div>

          {/* Balance preview */}
          {amt > 0 && (
            <div className="rounded-lg bg-gray-50 border border-gray-200 px-4 py-3 space-y-1">
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1.5">
                Preview
              </p>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Current {balanceLabel}</span>
                <span className={`font-semibold ${trackColour}`}>
                  KES {currentBalance.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Adjustment</span>
                <span className={`font-semibold ${signedDelta < 0 ? 'text-green-600' : 'text-orange-600'}`}>
                  {signedDelta < 0 ? '−' : '+'}KES {amt.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between text-sm border-t border-gray-200 pt-1 mt-1">
                <span className="text-gray-700 font-medium">New {balanceLabel}</span>
                <span className={`font-bold ${previewColour}`}>
                  KES {previewBalance.toLocaleString()}
                </span>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-2 pt-1">
            <button
              onClick={() => onOpenChange(false)}
              disabled={adjusting}
              className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={onSubmit}
              disabled={!canSubmit || adjusting}
              className="flex-1 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold disabled:opacity-40 transition-colors flex items-center justify-center gap-2"
            >
              {adjusting ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Saving…
                </>
              ) : (
                <>
                  <SlidersHorizontal size={13} />
                  Post Adjustment
                </>
              )}
            </button>
          </div>

        </div>
      </DialogContent>
    </Dialog>
  )
}
