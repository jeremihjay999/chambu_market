'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { Search, Plus, X, ChevronDown, ChevronUp, CreditCard, Mail, Phone, User, Calendar, MessageCircle, FileText, Edit2, GitMerge, AlertTriangle, ArrowRight, CheckCircle2, SlidersHorizontal } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { apiGet, apiPost, apiPut, apiPatch, handleApiError } from '@/lib/api-client'
import { LoadingOrOffline } from '@/components/offline-indicator'
import { CustomerInvoiceDialog } from '@/components/customers/customer-invoice-dialog'
import { DepositDialog } from '@/components/deposits/deposit-dialog'
import { CustomerDepositsDialog } from '@/components/deposits/customer-deposits-dialog'

interface LedgerEntry {
  date: string
  type: 'purchase' | 'payment' | 'adjustment' | 'deposit' | 'deposit_use' | 'deposit_refund' | 'deposit_return'
  amount: number
  balance: number
  note?: string
  paymentMethod?: string
}

interface Customer {
  _id: string
  name: string
  phone: string
  email?: string
  idNumber?: string
  creditBalance: number
  creditLimit: number
  depositBalance: number
  ledger?: LedgerEntry[]
  createdAt: string
  source?: 'pos' | 'online_store'
  // Branch-attributed figures — present only when the list response is
  // branch-scoped (branchScoped: true). Debt taken/collected at the selected
  // branch, and deposits received/used/refunded there, summed from the ledger.
  branchDebt?: number
  branchDeposits?: number
}

export default function CustomersPage() {
  return (
    <PermissionGuard requiredPermission="core.customers">
      <CustomersContent />
    </PermissionGuard>
  )
}

function CustomersContent() {
  const router = useRouter()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)
  const [isOffline, setIsOffline] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'debt' | 'credit' | 'clear'>('all')
  // Branch filter — '' means "All Permitted Branches". Options come from
  // /api/auth/me, which the server restricts to the branches this user may
  // access, so unauthorised branches never reach the client at all.
  const [branchFilter, setBranchFilter] = useState('')
  // Server-computed totals for the current query (accurate across pagination)
  const [summary, setSummary] = useState<{
    debtTotal: number
    depositTotal: number
    debtors: number
  } | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  // Pagination
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalCount, setTotalCount] = useState(0)
  const PAGE_SIZE = 50
  // Per-row ledger cache — fetched on demand when a row is expanded
  const [ledgerCache, setLedgerCache] = useState<Record<string, LedgerEntry[]>>({})

  // Add customer
  const [showAdd, setShowAdd] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newIdNumber, setNewIdNumber] = useState('')
  const [newCreditLimit, setNewCreditLimit] = useState('')
  const [saving, setSaving] = useState(false)

  // Pay credit — navigate to customer detail page instead of inline dialog
  // (removed inline pay dialog; use the full payment flow on the customer detail page)

  // Payment methods data (still needed for deposit dialogs)
  const [bankProviders, setBankProviders] = useState<Array<{ _id: string; name: string }>>([])
  const [customMethods, setCustomMethods] = useState<Array<{ _id: string; name: string }>>([])


  // Edit customer
  const [editCustomer, setEditCustomer] = useState<Customer | null>(null)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editIdNumber, setEditIdNumber] = useState('')
  const [editCreditLimit, setEditCreditLimit] = useState('')
  const [editing, setEditing] = useState(false)

  // Invoice dialog
  const [invoiceCustomer, setInvoiceCustomer] = useState<Customer | null>(null)
  const [shopSettings, setShopSettings] = useState<any>(null)

  // Permissions — the page-level PermissionGuard ensures core.customers, but the
  // deposit actions are finer-grained (pos.deposits.take / .refund). Owners
  // (type 'user') always have everything; staff need explicit grants.
  const [currentUser, setCurrentUser] = useState<any>(null)
  const isOwner = currentUser?.type === 'user'
  const canTakeDeposits = isOwner || !!currentUser?.permissions?.['pos.deposits.take']
  const canRefundDeposits = isOwner || !!currentUser?.permissions?.['pos.deposits.refund']

  // ── Branch scope (permission-scoped) ───────────────────────────────────────
  // currentUser.branches is already restricted server-side: owners get every
  // tenant branch, staff only their assigned / managed branches. A single-
  // branch user gets a read-only label instead of a dropdown.
  const permittedBranches: Array<{ _id: string; name: string }> =
    currentUser?.branches || []
  const branchScoped = branchFilter !== ''
  const branchName = permittedBranches.find(b => b._id === branchFilter)?.name
  // Branch-attributed figures when scoped; global figures otherwise.
  // Scoped debt/deposit is clamped to the customer's global balance so a
  // branch never shows more than the customer actually owes/holds.
  const clampBranch = (v: number | undefined, global: number) =>
    Math.min(Math.max(v ?? global, 0), Math.max(global, 0))
  const debtOf = (c: Customer) =>
    branchScoped ? clampBranch(c.branchDebt, c.creditBalance) : c.creditBalance
  const depositOf = (c: Customer) =>
    branchScoped ? clampBranch(c.branchDeposits, c.depositBalance ?? 0) : (c.depositBalance || 0)

  // Take deposit
  const [depositCustomer, setDepositCustomer] = useState<Customer | null>(null)
  const [showDeposit, setShowDeposit] = useState(false)

  // View / manage deposits (refund flow lives here)
  const [depositsCustomer, setDepositsCustomer] = useState<Customer | null>(null)
  const [showDepositsDialog, setShowDepositsDialog] = useState(false)

  // Merge customers (owner-only)
  const [mergeSource, setMergeSource] = useState<Customer | null>(null)   // the customer whose row was clicked
  const [mergeTarget, setMergeTarget] = useState<Customer | null>(null)   // the customer selected to merge with
  const [showMergePicker, setShowMergePicker] = useState(false)           // step 1: pick target
  const [showMergeConfirm, setShowMergeConfirm] = useState(false)         // step 2: confirm
  const [mergeWinner, setMergeWinner] = useState<'source' | 'target'>('source')
  const [merging, setMerging] = useState(false)

  // WhatsApp invoice sharing (legacy - keeping for compatibility)
  useEffect(() => { 
    load(1)
    fetchSettings()
    fetchBankProviders()
    fetchCustomMethods()
    fetchCurrentUser()
  }, [])

  async function fetchCurrentUser() {
    try {
      const res = await fetch('/api/auth/me')
      if (res.ok) {
        const data = await res.json()
        setCurrentUser(data.user || null)
      }
    } catch (error) {
      console.error('Failed to fetch current user:', error)
    }
  }

  async function load(pageNum = 1) {
    setLoading(true)
    setIsOffline(false)
    
    const params = new URLSearchParams({
      search: search,
      page: String(pageNum),
      limit: String(PAGE_SIZE),
    })
    if (filter === 'debt') params.set('withDebt', 'true')
    if (branchFilter) params.set('branchId', branchFilter)

    const result = await apiGet<{
      customers: Customer[]
      total: number
      pages: number
      summary?: { debtTotal: number; depositTotal: number; debtors: number }
    }>(`/api/customers?${params}`)

    if (result.success && result.data) {
      if (pageNum === 1) {
        setCustomers(result.data.customers || [])
      } else {
        setCustomers(prev => [...prev, ...(result.data!.customers || [])])
      }
      setTotalCount(result.data.total ?? 0)
      setTotalPages(result.data.pages ?? 1)
      setPage(pageNum)
      setSummary(result.data.summary ?? null)
    } else if (result.error) {
      setIsOffline(result.error.isOffline)
      if (!result.error.isOffline) {
        toast.error(handleApiError(result.error, 'Failed to load customers'))
      }
    }
    
    setLoading(false)
  }

  async function expandRow(id: string) {
    if (expanded === id) { setExpanded(null); return }
    setExpanded(id)
    if (ledgerCache[id]) return // already fetched
    try {
      const res = await fetch(`/api/customers/${id}`)
      if (res.ok) {
        const data = await res.json()
        setLedgerCache(prev => ({ ...prev, [id]: data.customer?.ledger ?? [] }))
      }
    } catch {
      // non-fatal — the row expands but ledger stays empty
    }
  }

  async function fetchSettings() {
    try {
      const res = await fetch('/api/settings')
      if (res.ok) {
        const data = await res.json()
        setShopSettings(data.settings || {})
      }
    } catch (error) {
      console.error('Failed to fetch settings:', error)
    }
  }

  async function fetchBankProviders() {
    try {
      const res = await fetch('/api/bank-providers')
      if (res.ok) {
        const data = await res.json()
        setBankProviders(data.providers || [])
      }
    } catch (error) {
      console.error('Failed to fetch bank providers:', error)
    }
  }

  async function fetchCustomMethods() {
    try {
      const res = await fetch('/api/payment-methods')
      if (res.ok) {
        const data = await res.json()
        setCustomMethods(data.methods || [])
      }
    } catch (error) {
      console.error('Failed to fetch payment methods:', error)
    }
  }

  useEffect(() => {
    const t = setTimeout(() => { setPage(1); load(1) }, 300)
    return () => clearTimeout(t)
  }, [search, filter, branchFilter])

  async function addCustomer() {
    if (!newName.trim()) { toast.error('Name is required'); return }
    setSaving(true)
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          name: newName, 
          phone: newPhone, 
          email: newEmail,
          idNumber: newIdNumber,
          creditLimit: parseFloat(newCreditLimit) || 0 
        }),
      })
      if (res.ok) {
        toast.success('Customer added')
        setShowAdd(false); setNewName(''); setNewPhone(''); setNewEmail(''); setNewIdNumber(''); setNewCreditLimit('')
        load()
      } else {
        const d = await res.json(); toast.error(d.error || 'Failed to add customer')
      }
    } catch { toast.error('Failed to add customer') }
    setSaving(false)
  }

  function openEditCustomer(customer: Customer) {
    setEditCustomer(customer)
    setEditName(customer.name)
    setEditPhone(customer.phone)
    setEditEmail(customer.email || '')
    setEditIdNumber(customer.idNumber || '')
    setEditCreditLimit(String(customer.creditLimit))
  }

  async function updateCustomer() {
    if (!editCustomer || !editName.trim()) { toast.error('Name is required'); return }
    setEditing(true)
    try {
      const res = await fetch(`/api/customers/${editCustomer._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          phone: editPhone,
          email: editEmail,
          idNumber: editIdNumber,
          creditLimit: parseFloat(editCreditLimit) || 0,
        }),
      })
      if (res.ok) {
        toast.success('Customer updated')
        setEditCustomer(null); setEditName(''); setEditPhone(''); setEditEmail(''); setEditIdNumber(''); setEditCreditLimit('')
        load()
      } else {
        const d = await res.json(); toast.error(d.error || 'Failed to update customer')
      }
    } catch { toast.error('Failed to update customer') }
    setEditing(false)
  }

  async function deleteCustomer(id: string, name: string) {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return
    try {
      await fetch(`/api/customers/${id}`, { method: 'DELETE' })
      toast.success('Customer deleted')
      load()
    } catch { toast.error('Failed to delete') }
  }

  function openMerge(customer: Customer) {
    setMergeSource(customer)
    setMergeTarget(null)
    setMergeWinner('source')
    setShowMergePicker(true)
  }

  function confirmMerge(target: Customer) {
    setMergeTarget(target)
    setShowMergePicker(false)
    setShowMergeConfirm(true)
  }

  async function executeMerge() {
    if (!mergeSource || !mergeTarget) return
    const winner = mergeWinner === 'source' ? mergeSource : mergeTarget
    const loser  = mergeWinner === 'source' ? mergeTarget : mergeSource
    setMerging(true)
    try {
      const res = await fetch(`/api/customers/${winner._id}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loserId: loser._id }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Merge failed'); setMerging(false); return }
      toast.success(`Merged "${loser.name}" into "${winner.name}"`)
      setShowMergeConfirm(false)
      setMergeSource(null)
      setMergeTarget(null)
      load()
    } catch { toast.error('Merge failed') }
    setMerging(false)
  }

  function formatPhone(phone: string): string {
    // Format Kenyan phone numbers for WhatsApp
    if (!phone) return ''
    let cleaned = phone.replace(/\D/g, '')
    
    // If starts with 0, replace with 254
    if (cleaned.startsWith('0')) {
      cleaned = '254' + cleaned.slice(1)
    }
    // If doesn't start with country code, add 254
    else if (!cleaned.startsWith('254')) {
      cleaned = '254' + cleaned
    }
    
    return cleaned
  }

  function shareInvoiceViaWhatsApp(customer: Customer) {
    if (!customer.phone) {
      toast.error('No phone number registered for this customer')
      return
    }

    const businessName = shopSettings?.general?.shopName || shopSettings?.shopName || 'Our Business'
    const phone = formatPhone(customer.phone)
    
    if (phone.length < 12) {
      toast.error('Invalid phone number format')
      return
    }

    // Create invoice message
    const message = `Hello ${customer.name},

Thank you for your business with ${businessName}!

${customer.creditBalance > 0 
  ? `Current Balance: KES ${customer.creditBalance.toLocaleString()}
${customer.creditLimit > 0 ? `Credit Limit: KES ${customer.creditLimit.toLocaleString()}` : ''}

Please contact us to settle your outstanding balance.`
  : 'Your account is in good standing. Thank you for your prompt payments!'}

For any inquiries, please contact us.

Thank you for choosing ${businessName}!`

    const whatsappUrl = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
    
    // Open WhatsApp in new window
    window.open(whatsappUrl, '_blank')
    toast.success('Opening WhatsApp...')
  }

  const totalDebt     = summary?.debtTotal    ?? customers.reduce((s, c) => s + debtOf(c), 0)
  const totalDeposits = summary?.depositTotal ?? customers.reduce((s, c) => s + depositOf(c), 0)

  // ── Filter + sort ─────────────────────────────────────────────────────────
  const counts = {
    all:    customers.length,
    debt:   customers.filter(c => debtOf(c) > 0).length,
    credit: customers.filter(c => depositOf(c) > 0).length,
    clear:  customers.filter(c => debtOf(c) === 0 && depositOf(c) === 0).length,
  }

  const displayedCustomers = (() => {
    let list = customers
    if (filter === 'debt')   list = list.filter(c => debtOf(c) > 0)
    if (filter === 'credit') list = list.filter(c => depositOf(c) > 0)
    if (filter === 'clear')  list = list.filter(c => debtOf(c) === 0 && depositOf(c) === 0)
    // Sort debt view by highest debt first — most useful for collections
    if (filter === 'debt') list = [...list].sort((a, b) => debtOf(b) - debtOf(a))
    return list
  })()

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Customers</h1>
          {totalDebt > 0 && (
            <p className="text-sm text-red-500 mt-0.5">
              Total outstanding credit{branchScoped && branchName ? ` — ${branchName}` : ''}: KES {totalDebt.toLocaleString()}
            </p>
          )}
          {totalDeposits > 0 && (
            <p className="text-sm text-teal-600 mt-0.5">Total customer deposits held: KES {totalDeposits.toLocaleString()}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isOwner && (
            <button
              onClick={() => router.push('/dashboard/reports/adjustments')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-700 text-sm font-semibold"
              title="Audit log of every manual balance correction"
            >
              <SlidersHorizontal size={15} className="rotate-90" /> Adjustment Log
            </button>
          )}
          <button
            onClick={() => setShowAdd(true)}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold"
          >
            <Plus size={15} /> Add Customer
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <Input
          className="pl-9"
          placeholder="Search by name or phone..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>

      {/* Filters */}
      <div className="flex gap-2 flex-wrap">
        {([
          { key: 'all',    label: 'All',          color: 'gray'  },
          { key: 'debt',   label: 'Has Debt',      color: 'red'   },
          { key: 'credit', label: 'Store Credit',  color: 'teal'  },
          { key: 'clear',  label: 'Clear',         color: 'green' },
        ] as { key: typeof filter; label: string; color: string }[]).map(f => {
          const count = counts[f.key]
          const active = filter === f.key
          const colorMap: Record<string, { active: string; inactive: string; badge: string }> = {
            gray:  { active: 'bg-gray-800 text-white border-gray-800',   inactive: 'bg-white text-gray-600 border-gray-200 hover:border-gray-400',   badge: active ? 'bg-gray-600 text-white' : 'bg-gray-100 text-gray-500' },
            red:   { active: 'bg-red-600 text-white border-red-600',     inactive: 'bg-white text-red-600 border-red-200 hover:border-red-400',       badge: active ? 'bg-red-400 text-white'  : 'bg-red-50 text-red-500'   },
            teal:  { active: 'bg-teal-600 text-white border-teal-600',   inactive: 'bg-white text-teal-600 border-teal-200 hover:border-teal-400',   badge: active ? 'bg-teal-400 text-white' : 'bg-teal-50 text-teal-600' },
            green: { active: 'bg-green-600 text-white border-green-600', inactive: 'bg-white text-green-600 border-green-200 hover:border-green-400', badge: active ? 'bg-green-400 text-white': 'bg-green-50 text-green-600'},
          }
          const c = colorMap[f.color]
          return (
            <button key={f.key} onClick={() => setFilter(f.key)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${active ? c.active : c.inactive}`}>
              {f.label}
              <span className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${c.badge}`}>{count}</span>
            </button>
          )
        })}

        {/* Branch filter — permission-scoped options only */}
        {permittedBranches.length > 1 ? (
          <select
            value={branchFilter}
            onChange={e => setBranchFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:border-gray-400 focus:outline-none focus:ring-1 focus:ring-gray-300"
            title="Filter customers by branch"
          >
            <option value="">All Permitted Branches</option>
            {permittedBranches.map(b => (
              <option key={b._id} value={b._id}>{b.name}</option>
            ))}
          </select>
        ) : permittedBranches.length === 1 ? (
          <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-gray-50 text-xs font-semibold text-gray-500">
            Branch: {permittedBranches[0].name}
          </span>
        ) : null}
      </div>

      {/* Customer Cards Grid */}
      <LoadingOrOffline
        isLoading={loading}
        isOffline={isOffline}
        onRetry={load}
        loadingText="Loading customers..."
        offlineMessage="Unable to load customers. Please check your connection."
      >
        {displayedCustomers.length === 0 ? (
          <div className="py-16 text-center text-gray-400 text-sm">
            {filter === 'debt' && branchScoped && branchName
              ? `No customers with debt in ${branchName}.`
              : branchScoped && branchName
                ? `No customers found in ${branchName}.`
                : search
                  ? 'No customers match your search.'
                  : filter !== 'all'
                    ? `No customers in this category.`
                    : 'No customers yet. Add your first one.'}
          </div>
        ) : (
          <div className="space-y-2">
            {displayedCustomers.map(c => {
              const hasCredit   = debtOf(c) > 0
              const hasDeposit = depositOf(c) > 0
              const isClear     = !hasCredit && !hasDeposit
              return (
                <div
                  key={c._id}
                  onClick={() => router.push(`/dashboard/customers/${c._id}`)}
                  className={`bg-white rounded-lg border overflow-hidden hover:shadow-sm transition-shadow cursor-pointer ${
                    hasCredit ? 'border-red-200' : hasDeposit ? 'border-teal-200' : 'border-gray-200'
                  }`}
                >
                  {/* Row */}
                  <div className="flex items-center gap-3 px-4 py-3">
                    {/* Avatar */}
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                      hasCredit ? 'bg-red-100' : hasDeposit ? 'bg-teal-100' : 'bg-gray-100'
                    }`}>
                      <User size={16} className={
                        hasCredit ? 'text-red-500' : hasDeposit ? 'text-teal-600' : 'text-gray-500'
                      } />
                    </div>

                    {/* Name + contact */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="font-semibold text-sm text-gray-900 truncate">{c.name}</p>
                        {c.source === 'online_store' && (
                          <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-600 border border-blue-200 uppercase tracking-wide">
                            Online
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                        {c.phone && (
                          <span className="flex items-center gap-1 text-xs text-gray-400">
                            <Phone size={10} />{c.phone}
                          </span>
                        )}
                        {c.email && (
                          <span className="text-xs text-gray-400 truncate max-w-[160px]">{c.email}</span>
                        )}
                        {!c.phone && !c.email && (
                          <span className="text-xs text-gray-400 italic">No contact info</span>
                        )}
                      </div>
                    </div>

                    {/* Credit limit — hidden on mobile */}
                    <div className="hidden sm:flex flex-col items-end gap-0.5 shrink-0 min-w-[90px]">
                      {c.creditLimit > 0 ? (
                        <span className="text-xs text-gray-400">Limit: KES {c.creditLimit.toLocaleString()}</span>
                      ) : (
                        <span className="text-xs text-gray-400 italic">No limit</span>
                      )}
                      {c.idNumber && (
                        <span className="text-xs text-gray-400">ID: {c.idNumber}</span>
                      )}
                    </div>

                    {/* Status badges */}
                    <div className="flex flex-col gap-1 shrink-0 items-end min-w-[90px]">
                      {isClear ? (
                        <span className="text-xs font-medium text-green-600 bg-green-50 border border-green-200 rounded px-2 py-0.5">Clear</span>
                      ) : (
                        <>
                          {hasCredit && (
                            <span className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-2 py-0.5 whitespace-nowrap">
                              Owes KES {debtOf(c).toLocaleString()}
                            </span>
                          )}
                          {hasDeposit && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setDepositsCustomer(c); setShowDepositsDialog(true) }}
                              className="text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200 rounded px-2 py-0.5 whitespace-nowrap hover:bg-teal-100 transition-colors"
                            >
                              +KES {depositOf(c).toLocaleString()}
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={(e) => { e.stopPropagation(); openEditCustomer(c) }}
                        className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors"
                        title="Edit"
                      >
                        <Edit2 size={14} />
                      </button>
                      {isOwner && (
                        <button
                          onClick={(e) => { e.stopPropagation(); openMerge(c) }}
                          className="p-1.5 rounded hover:bg-purple-50 text-gray-400 hover:text-purple-600 transition-colors"
                          title="Merge with another customer"
                        >
                          <GitMerge size={14} />
                        </button>
                      )}
                      {canTakeDeposits && (
                        <button
                          onClick={(e) => { e.stopPropagation(); setDepositCustomer(c); setShowDeposit(true) }}
                          className="p-1.5 rounded hover:bg-teal-50 text-teal-500 hover:text-teal-700 transition-colors"
                          title="Take deposit"
                        >
                          <CreditCard size={14} />
                        </button>
                      )}
                      {hasCredit ? (
                        <button
                          onClick={(e) => { e.stopPropagation(); router.push(`/dashboard/customers/${c._id}?action=pay`) }}
                          className="px-2.5 py-1 text-xs font-semibold rounded bg-green-600 hover:bg-green-700 text-white transition-colors"
                        >
                          Pay
                        </button>
                      ) : (
                        <button
                          onClick={(e) => { e.stopPropagation(); shareInvoiceViaWhatsApp(c) }}
                          disabled={!c.phone}
                          className="p-1.5 rounded hover:bg-green-50 text-green-500 hover:text-green-700 transition-colors disabled:opacity-40"
                          title="WhatsApp"
                        >
                          <MessageCircle size={14} />
                        </button>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); setExpanded(expanded === c._id ? null : c._id) }}
                        className="p-1.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors"
                      >
                        {expanded === c._id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Ledger */}
                  {expanded === c._id && (
                    <div className="px-4 pb-3 pt-2 bg-gray-50 border-t border-gray-100">
                      <p className="text-xs font-medium text-gray-600 mb-1.5">Transaction history</p>
                      {(ledgerCache[c._id] ?? c.ledger ?? []).length === 0 ? (
                        <p className="text-xs text-gray-400 py-1">No transactions</p>
                      ) : (
                        <div className="space-y-0.5 max-h-40 overflow-y-auto">
                          {[...(ledgerCache[c._id] ?? c.ledger ?? [])].reverse().map((entry, i) => {
                            let label = 'Adj'
                            let labelClass = 'text-gray-600'
                            let amountClass = entry.amount < 0 ? 'text-green-600' : 'text-red-500'
                            if (entry.type === 'payment') {
                              label = 'Payment'; labelClass = 'text-green-600'
                            } else if (entry.type === 'purchase') {
                              label = 'Purchase'; labelClass = 'text-gray-600'
                            } else if (entry.type === 'adjustment') {
                              label = 'Adjustment'; labelClass = 'text-orange-600'; amountClass = entry.amount < 0 ? 'text-green-600' : 'text-orange-600'
                            } else if (entry.type === 'deposit') {
                              label = 'Deposit'; labelClass = 'text-teal-700'; amountClass = 'text-teal-700'
                            } else if (entry.type === 'deposit_use') {
                              label = 'Used'; labelClass = 'text-cyan-700'; amountClass = 'text-cyan-700'
                            } else if (entry.type === 'deposit_refund') {
                              label = 'Refund'; labelClass = 'text-orange-600'; amountClass = 'text-orange-600'
                            } else if (entry.type === 'deposit_return') {
                              label = 'Return'; labelClass = 'text-teal-700'; amountClass = 'text-teal-700'
                            }
                            return (
                              <div key={i} className="flex items-center justify-between text-xs py-1 border-b border-gray-100 last:border-0">
                                <span className={labelClass}>{label}</span>
                                <div className="flex items-center gap-2">
                                  <span className={amountClass}>
                                    {entry.amount < 0 ? '-' : '+'}KES {Math.abs(entry.amount).toLocaleString()}
                                  </span>
                                  <span className="text-gray-300">{new Date(entry.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                      {hasCredit && (
                        <button
                          onClick={() => setInvoiceCustomer(c)}
                          disabled={!c.phone}
                          className="w-full mt-2 px-2 py-1 text-xs text-blue-600 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed font-medium flex items-center justify-center gap-1"
                        >
                          <FileText size={12} />
                          Send Invoice
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </LoadingOrOffline>

      {/* Add Customer Dialog */}
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-sm">
          <DialogTitle>Add Customer</DialogTitle>
          <div className="space-y-3 mt-2">
            <div>
              <label className="text-sm font-medium text-gray-700">Name *</label>
              <Input className="mt-1" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Full name" autoFocus />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Phone</label>
              <Input className="mt-1" value={newPhone} onChange={e => setNewPhone(e.target.value)} placeholder="e.g. 0712345678" />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Email</label>
              <Input className="mt-1" type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="optional" />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">ID Number</label>
              <Input 
                className="mt-1" 
                value={newIdNumber} 
                onChange={e => setNewIdNumber(e.target.value)} 
                placeholder="Required for credit (e.g. National ID, Passport)" 
              />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Credit Limit</label>
              <Input 
                className="mt-1" 
                type="number" 
                value={newCreditLimit} 
                onChange={e => setNewCreditLimit(e.target.value)} 
                placeholder="0 for no credit" 
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={addCustomer}
                disabled={saving}
                className="flex-1 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Add Customer'}
              </button>
              <button onClick={() => setShowAdd(false)} className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
                Cancel
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Customer Dialog */}
      <Dialog open={!!editCustomer} onOpenChange={v => !v && setEditCustomer(null)}>
        <DialogContent className="max-w-sm">
          <DialogTitle>Edit Customer</DialogTitle>
          {editCustomer && (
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
                <Input 
                  className="mt-1" 
                  value={editIdNumber} 
                  onChange={e => setEditIdNumber(e.target.value)} 
                  placeholder="Required for credit (e.g. National ID, Passport)" 
                />
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700">Credit Limit</label>
                <Input 
                  className="mt-1" 
                  type="number" 
                  value={editCreditLimit} 
                  onChange={e => setEditCreditLimit(e.target.value)} 
                  placeholder="0 for no credit" 
                />
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  onClick={updateCustomer}
                  disabled={editing}
                  className="flex-1 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {editing ? 'Saving...' : 'Update Customer'}
                </button>
                <button onClick={() => setEditCustomer(null)} className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
                  Cancel
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Customer Invoice Dialog */}
      <CustomerInvoiceDialog
        open={!!invoiceCustomer}
        onOpenChange={(open) => !open && setInvoiceCustomer(null)}
        customer={invoiceCustomer}
        shopName={shopSettings?.general?.shopName || 'Our Shop'}
        shopLogo={shopSettings?.general?.logo}
        shopPhone={shopSettings?.general?.phone}
        shopEmail={shopSettings?.general?.email}
        shopAddress={shopSettings?.general?.address}
        mpesaPaybill={shopSettings?.payment?.mpesaPaybill}
        mpesaAccountNumber={shopSettings?.payment?.mpesaAccountNumber}
        bankDetails={shopSettings?.payment?.bankDetails}
        issuedBy={currentUser?.name}
      />

      {/* Take Deposit Dialog */}
      <DepositDialog
        customer={depositCustomer}
        open={showDeposit}
        onOpenChange={setShowDeposit}
        bankProviders={bankProviders}
        customMethods={customMethods}
        onTaken={load}
        shopName={shopSettings?.general?.shopName || shopSettings?.shopName || ''}
        shopLogo={shopSettings?.general?.logo || shopSettings?.logo}
        shopPhone={shopSettings?.general?.phone}
        shopEmail={shopSettings?.general?.email}
        shopAddress={shopSettings?.general?.address}
        cashierName={currentUser?.name}
        paperSize={shopSettings?.receipt?.paperSize || '58mm'}
      />

      {/* Customer Deposits management dialog (view + refund) */}
      <CustomerDepositsDialog
        customerId={depositsCustomer?._id ?? null}
        customerName={depositsCustomer?.name ?? ''}
        open={showDepositsDialog}
        onOpenChange={setShowDepositsDialog}
        bankProviders={bankProviders}
        customMethods={customMethods}
        onCustomerChanged={load}
        canRefund={canRefundDeposits}
      />

      {/* ── Merge: Step 1 — pick the other customer ─────────────────────── */}
      <MergePickerDialog
        open={showMergePicker}
        onOpenChange={setShowMergePicker}
        source={mergeSource}
        allCustomers={customers}
        onSelect={confirmMerge}
      />

      {/* ── Merge: Step 2 — side-by-side preview + confirm ──────────────── */}
      <MergeConfirmDialog
        open={showMergeConfirm}
        onOpenChange={(v) => { if (!v) setShowMergeConfirm(false) }}
        source={mergeSource}
        target={mergeTarget}
        winner={mergeWinner}
        onWinnerChange={setMergeWinner}
        onBack={() => { setShowMergeConfirm(false); setShowMergePicker(true) }}
        onConfirm={executeMerge}
        merging={merging}
      />
    </div>
  )
}

// ─── Merge Step 1: Pick the other customer ────────────────────────────────────

function MergePickerDialog({
  open, onOpenChange, source, allCustomers, onSelect,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  source: Customer | null
  allCustomers: Customer[]
  onSelect: (c: Customer) => void
}) {
  const [search, setSearch] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) { setSearch(''); setTimeout(() => inputRef.current?.focus(), 80) }
  }, [open])

  const candidates = allCustomers.filter(c =>
    c._id !== source?._id &&
    (search === '' ||
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      (c.phone && c.phone.includes(search)))
  ).slice(0, 50)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle className="flex items-center gap-2">
          <GitMerge size={16} className="text-purple-600" />
          Merge "{source?.name}"
        </DialogTitle>
        <p className="text-xs text-gray-500 -mt-1">
          Search for the duplicate to merge it into this customer.
        </p>

        <div className="relative mt-1">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <Input
            ref={inputRef}
            className="pl-8 text-sm"
            placeholder="Search by name or phone…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>

        <div className="max-h-72 overflow-y-auto space-y-1 mt-1">
          {candidates.length === 0 ? (
            <p className="text-xs text-gray-400 py-4 text-center">No customers found</p>
          ) : candidates.map(c => (
            <button
              key={c._id}
              onClick={() => onSelect(c)}
              className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg hover:bg-purple-50 border border-transparent hover:border-purple-200 transition-colors text-left"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 truncate">{c.name}</p>
                <p className="text-xs text-gray-400">{c.phone || 'No phone'}</p>
              </div>
              <div className="shrink-0 text-right">
                {c.creditBalance > 0 && (
                  <span className="text-xs text-red-600 font-medium">
                    Owes {c.creditBalance.toLocaleString()}
                  </span>
                )}
                {c.depositBalance > 0 && (
                  <span className="text-xs text-teal-600 font-medium block">
                    Dep {c.depositBalance.toLocaleString()}
                  </span>
                )}
              </div>
              <ArrowRight size={13} className="shrink-0 text-purple-400" />
            </button>
          ))}
        </div>

        <button
          onClick={() => onOpenChange(false)}
          className="mt-2 w-full py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50"
        >
          Cancel
        </button>
      </DialogContent>
    </Dialog>
  )
}

// ─── Merge Step 2: Side-by-side preview + confirm ─────────────────────────────

function MergeConfirmDialog({
  open, onOpenChange, source, target, winner, onWinnerChange, onBack, onConfirm, merging,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  source: Customer | null
  target: Customer | null
  winner: 'source' | 'target'
  onWinnerChange: (v: 'source' | 'target') => void
  onBack: () => void
  onConfirm: () => void
  merging: boolean
}) {
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => { if (open) setConfirmed(false) }, [open])

  if (!source || !target) return null

  const winnerCustomer = winner === 'source' ? source : target
  const loserCustomer  = winner === 'source' ? target  : source

  const mergedDebt    = (source.creditBalance  ?? 0) + (target.creditBalance  ?? 0)
  const mergedDeposit = (source.depositBalance ?? 0) + (target.depositBalance ?? 0)

  // Warnings
  const warnings: string[] = []
  if (source.creditBalance > 0 && target.creditBalance > 0)
    warnings.push('Both customers have outstanding debt — balances will be combined.')
  if (source.depositBalance > 0 && target.depositBalance > 0)
    warnings.push('Both customers have deposit balances — these will be combined.')
  if (source.phone && target.phone && source.phone !== target.phone)
    warnings.push('Phone numbers differ — the winner\'s phone number will be kept.')
  if (source.email && target.email && source.email !== target.email)
    warnings.push('Email addresses differ — the winner\'s email will be kept.')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogTitle className="flex items-center gap-2">
          <GitMerge size={16} className="text-purple-600" />
          Confirm Merge
        </DialogTitle>

        {/* Side-by-side cards */}
        <div className="grid grid-cols-2 gap-3 mt-1">
          {(['source', 'target'] as const).map(side => {
            const c = side === 'source' ? source : target
            const isWinner = winner === side
            return (
              <button
                key={side}
                onClick={() => onWinnerChange(side)}
                className={`text-left rounded-xl border-2 p-3 transition-all ${
                  isWinner
                    ? 'border-purple-500 bg-purple-50'
                    : 'border-gray-200 bg-white hover:border-gray-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded ${
                    isWinner ? 'bg-purple-500 text-white' : 'bg-gray-100 text-gray-500'
                  }`}>
                    {isWinner ? 'Keep (winner)' : 'Delete (loser)'}
                  </span>
                  {isWinner && <CheckCircle2 size={14} className="text-purple-500" />}
                </div>
                <p className="font-semibold text-sm text-gray-900 truncate">{c.name}</p>
                {c.phone && <p className="text-xs text-gray-500 mt-0.5">{c.phone}</p>}
                {c.email && <p className="text-xs text-gray-400 truncate">{c.email}</p>}
                <div className="mt-2 space-y-0.5">
                  {c.creditBalance > 0 && (
                    <p className="text-xs text-red-600 font-medium">Debt: KES {c.creditBalance.toLocaleString()}</p>
                  )}
                  {c.depositBalance > 0 && (
                    <p className="text-xs text-teal-600 font-medium">Deposit: KES {c.depositBalance.toLocaleString()}</p>
                  )}
                  {c.creditBalance === 0 && c.depositBalance === 0 && (
                    <p className="text-xs text-gray-400">No balance</p>
                  )}
                </div>
              </button>
            )
          })}
        </div>

        <p className="text-xs text-gray-500 text-center -mt-1">
          Tap a card to choose which customer record to keep.
        </p>

        {/* Merged result preview */}
        <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 space-y-1">
          <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">After merge</p>
          <div className="flex items-center gap-2 text-sm">
            <User size={13} className="text-gray-400 shrink-0" />
            <span className="font-semibold text-gray-900">{winnerCustomer.name}</span>
            <span className="text-xs text-gray-400">(kept)</span>
          </div>
          {winnerCustomer.phone && (
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <Phone size={11} className="shrink-0" />{winnerCustomer.phone}
            </div>
          )}
          <div className="flex gap-4 mt-1.5 pt-1.5 border-t border-gray-200">
            <div>
              <p className="text-xs text-gray-500">Combined debt</p>
              <p className={`text-sm font-semibold ${mergedDebt > 0 ? 'text-red-600' : 'text-green-600'}`}>
                KES {mergedDebt.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Combined deposit</p>
              <p className={`text-sm font-semibold ${mergedDeposit > 0 ? 'text-teal-600' : 'text-gray-500'}`}>
                KES {mergedDeposit.toLocaleString()}
              </p>
            </div>
          </div>
          <p className="text-xs text-red-500 pt-1">
            "{loserCustomer.name}" will be permanently deleted.
          </p>
        </div>

        {/* Warnings */}
        {warnings.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-amber-700 text-xs font-semibold mb-1">
              <AlertTriangle size={13} /> Heads up
            </div>
            {warnings.map((w, i) => (
              <p key={i} className="text-xs text-amber-700">• {w}</p>
            ))}
          </div>
        )}

        {/* Irreversible confirmation checkbox */}
        <label className="flex items-start gap-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={e => setConfirmed(e.target.checked)}
            className="mt-0.5 accent-purple-600"
          />
          <span className="text-xs text-gray-600">
            I understand this merge is <strong>permanent and cannot be undone</strong>.
            All sales, deposits, and quotations from "{loserCustomer.name}" will be
            moved to "{winnerCustomer.name}".
          </span>
        </label>

        {/* Action buttons */}
        <div className="flex gap-2 pt-1">
          <button
            onClick={onBack}
            disabled={merging}
            className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50"
          >
            Back
          </button>
          <button
            onClick={onConfirm}
            disabled={!confirmed || merging}
            className="flex-1 py-2 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-sm font-semibold disabled:opacity-40 transition-colors flex items-center justify-center gap-2"
          >
            {merging ? (
              <>
                <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                Merging…
              </>
            ) : (
              <>
                <GitMerge size={14} />
                Merge Customers
              </>
            )}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
