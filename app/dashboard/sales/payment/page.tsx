'use client'

import { useState, useEffect, useRef, Suspense } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Search, UserPlus, X, Plus, Trash2, CreditCard, Smartphone, Banknote, Building2, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { Receipt, ReceiptRef } from '@/components/sales/receipt'
import { OrderCompletionDialog } from '@/components/sales/order-completion-dialog'
import { isOnline, addPendingSale, addCachedSale, deductCachedStock, getCachedBankProviders, cacheBankProviders, getCachedPaymentMethods, cachePaymentMethods, searchCachedCustomers, getCachedCustomers, cacheCustomers } from '@/lib/indexeddb'
import { createBackupSnapshot, isBackupEnabled } from '@/lib/backup'

interface CartItem {
  productId: string
  productName: string
  brand?: string
  model?: string
  variant?: string
  sellingPrice: number
  quantity: number
  discount: number
  lotBreakdown?: Array<{ batchId: string; lotLabel: string; quantity: number }>
  // box-mode fields
  soldInBoxes?: boolean
  boxSize?: number
  boxUnit?: string
}

interface Customer {
  _id: string
  name: string
  phone: string
  creditBalance: number
  depositBalance: number  // prepayment we owe the customer (always >= 0)
}

interface PaymentEntry {
  id: string
  method: string // 'cash' | 'mpesa_stk' | 'mpesa_manual' | 'card' | 'bank' | 'credit' | 'custom' | 'deposit'
  amount: string
  mpesaPhone?: string
  mpesaCode?: string
  bankProviderId?: string
  bankProviderName?: string
  customMethodId?: string
  customMethodName?: string
  depositId?: string     // which customer prepayment this draws from (method === 'deposit')
  status?: 'pending' | 'completed' | 'failed'
}

interface BankProvider {
  _id: string
  name: string
}

interface PaymentMethod {
  _id: string
  name: string
  type: string
}

export default function PaymentPageNew() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <PaymentPageContent />
    </Suspense>
  )
}

function PaymentPageContent() {
  const router = useRouter()
  const receiptRef = useRef<ReceiptRef>(null)
  
  const [cart, setCart] = useState<CartItem[]>([])
  const [cartDiscount, setCartDiscount] = useState(0)
  const [saleEndpoint, setSaleEndpoint] = useState('/api/sales')
  const [returnUrl, setReturnUrl] = useState('/dashboard/sales')
  const [saleType, setSaleType] = useState<'retail' | 'wholesale'>('retail')
  const [onlineOrderId, setOnlineOrderId] = useState<string | null>(null)
  const [source, setSource] = useState<string>('pos')
  
  // Payment entries state
  const [paymentEntries, setPaymentEntries] = useState<PaymentEntry[]>([])
  const [nextPaymentId, setNextPaymentId] = useState(1)
  
  // Current payment being added
  const [selectedMethod, setSelectedMethod] = useState<string>('')
  const [paymentAmount, setPaymentAmount] = useState('')
  
  // M-Pesa specific
  const [mpesaPhone, setMpesaPhone] = useState('')
  const [mpesaCode, setMpesaCode] = useState('')
  const [stkProcessing, setStkProcessing] = useState(false)
  
  // Bank specific
  const [selectedBankId, setSelectedBankId] = useState('')
  const [showBankSelect, setShowBankSelect] = useState(false)
  
  // Custom method specific
  const [selectedCustomMethodId, setSelectedCustomMethodId] = useState('')
  
  const [processing, setProcessing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [lastSale, setLastSale] = useState<any>(null)
  const [userInfo, setUserInfo] = useState<{ shopName: string; name: string } | null>(null)
  const [shopSettings, setShopSettings] = useState<any>(null)
  const [activeBranch, setActiveBranch] = useState<{ name: string; phone?: string; address?: string; email?: string } | null>(null)
  // Branch details snapshot captured at cart submission — used for the receipt
  // when the network is unavailable so receipts never print blank.
  const [branchSnapshot, setBranchSnapshot] = useState<{ name: string; phone?: string; address?: string; email?: string } | null>(null)
  // Branch this sale will be attributed to — resolved in fetchUserInfo, sent in
  // the sale POST body so the server never has to guess from the cookie.
  const [saleBranchId, setSaleBranchId] = useState<string | null>(null)
  // One-time key minted when the cart was submitted; sent with every POST so
  // the backend can deduplicate retries caused by network errors or page refresh.
  const [idempotencyKey, setIdempotencyKey] = useState<string>('')
  const [showCompletionDialog, setShowCompletionDialog] = useState(false)

  // Customer state
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null)
  const [showCustomerSearch, setShowCustomerSearch] = useState(false)
  const [customerSearch, setCustomerSearch] = useState('')
  const [customers, setCustomers] = useState<Customer[]>([])
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false)
  const [showAddCustomer, setShowAddCustomer] = useState(false)
  const [newCustomerName, setNewCustomerName] = useState('')
  const [newCustomerPhone, setNewCustomerPhone] = useState('')

  // Customer deposits (active prepayments) for the selected customer.
  // Loaded lazily when the customer changes; used by the 'deposit' payment
  // method so the cashier can draw down store credit at checkout.
  const [customerDeposits, setCustomerDeposits] = useState<any[]>([])
  const [selectedDepositId, setSelectedDepositId] = useState<string>('')

  // Bank providers and custom methods
  const [bankProviders, setBankProviders] = useState<BankProvider[]>([])
  const [customMethods, setCustomMethods] = useState<PaymentMethod[]>([])
  
  // Add payment method dialog
  const [showAddPaymentMethod, setShowAddPaymentMethod] = useState(false)
  const [newMethodName, setNewMethodName] = useState('')
  const [newMethodType, setNewMethodType] = useState('other')

  useEffect(() => {
    const cartData = sessionStorage.getItem('pendingSale')
    if (cartData) {
      try {
        const data = JSON.parse(cartData)
        setCart(data.cart || [])
        setCartDiscount(data.cartDiscount || 0)
        if (data.saleEndpoint) setSaleEndpoint(data.saleEndpoint)
        if (data.returnUrl) setReturnUrl(data.returnUrl)
        if (data.saleType) setSaleType(data.saleType)
        if (data.branch?.name) setBranchSnapshot(data.branch)
        if (data.idempotencyKey) setIdempotencyKey(data.idempotencyKey)
        // Online order fields
        if (data.onlineOrderId) setOnlineOrderId(data.onlineOrderId)
        if (data.source) setSource(data.source)
        // Auto-select linked customer
        if (data.customerId) {
          fetch(`/api/customers/${data.customerId}`)
            .then(r => r.ok ? r.json() : null)
            .then(d => { if (d?.customer) setSelectedCustomer(d.customer) })
            .catch(() => {})
        }
        setLoading(false)
        fetchUserInfo(data.branchId || null, data.branch || null)
      } catch {
        router.push('/dashboard/sales')
      }
    } else {
      router.push('/dashboard/sales')
    }
    fetchBankProviders()
    fetchCustomMethods()
  }, [router])

  // The branch this sale is attributed to. Resolution priority:
  //   1. staff  → JWT branch (from /api/auth/me selectedBranch) — authoritative
  //   2. owner  → branchId captured at cart-submission time (pendingSale)
  //   3. both   → /api/auth/me selectedBranch (JWT reflects last switch)
  //   4. legacy → selected_branch cookie (old held orders only)
  // Never resolved from the cookie for staff — their JWT branch is the truth.
  async function fetchUserInfo(branchId: string | null = null, branchSnapshot?: { name: string; phone?: string; address?: string; email?: string } | null) {
    let meBranchId: string | null = null
    let isStaff = false
    try {
      const res = await fetch('/api/auth/me')
      if (res.ok) {
        const data = await res.json()
        setUserInfo({ shopName: data.user.shopName || 'Shop', name: data.user.name || 'Cashier' })
        isStaff = data.user?.type === 'staff'
        meBranchId = data.user?.selectedBranch?._id || null
      }
    } catch { setUserInfo({ shopName: 'Shop', name: 'Cashier' }) }
    try {
      const res = await fetch('/api/settings')
      if (res.ok) { const data = await res.json(); setShopSettings(data.settings) }
    } catch {}

    // ── Resolve the branch for THIS sale ────────────────────────────────────
    const saleBranchId = isStaff
      ? (meBranchId || branchId)                        // staff: JWT branch wins
      : (branchId || meBranchId)                        // owner: cart capture wins
    setSaleBranchId(saleBranchId)

    // ── Receipt details: snapshot first (works offline), network refines ─────
    if (branchSnapshot?.name) {
      setActiveBranch(branchSnapshot)
    } else {
      // No snapshot (older held order) — try the last-known details
      try {
        const cached = sessionStorage.getItem('lastBranchDetails')
        if (cached) setActiveBranch(JSON.parse(cached))
      } catch {}
    }

    const resolvedBranchId = saleBranchId || document.cookie
      .split('; ')
      .find(row => row.startsWith('selected_branch='))
      ?.split('=')[1]
    if (resolvedBranchId) {
      try {
        const res = await fetch(`/api/branches/${resolvedBranchId}`)
        if (res.ok) {
          const data = await res.json()
          const phones = (data.branch.phones || []).filter((p: string) => p.trim())
          const emails = (data.branch.emails || []).filter((e: string) => e.trim())
          setActiveBranch({
            name: data.branch.name,
            phone: phones.length > 0 ? phones.join(' / ') : (data.branch.phone || ''),
            address: data.branch.address || '',
            email: emails.length > 0 ? emails.join(' / ') : '',
          })
          // Snapshot for offline receipts — written once, read when offline
          try {
            sessionStorage.setItem('lastBranchDetails', JSON.stringify({
              name: data.branch.name,
              phone: phones.length > 0 ? phones.join(' / ') : (data.branch.phone || ''),
              address: data.branch.address || '',
              email: emails.length > 0 ? emails.join(' / ') : '',
            }))
          } catch {}
        }
      } catch {
        // Offline — the snapshot above (or last-known) already covers the receipt
      }
    }
  }

  async function fetchBankProviders() {
    // Load from IndexedDB first (instant, works offline)
    try {
      const cached = await getCachedBankProviders()
      if (cached.length > 0) setBankProviders(cached)
    } catch {}
    // Then try to refresh from server and update cache
    try {
      const res = await fetch('/api/bank-providers')
      if (res.ok) {
        const data = await res.json()
        const providers = data.providers || []
        setBankProviders(providers)
        await cacheBankProviders(providers).catch(() => {})
      }
    } catch {
      // Server unreachable — cached data already set above, continue offline
    }
  }

  async function fetchCustomMethods() {
    // Load from IndexedDB first (instant, works offline)
    try {
      const cached = await getCachedPaymentMethods()
      if (cached.length > 0) setCustomMethods(cached)
    } catch {}
    // Then try to refresh from server and update cache
    try {
      const res = await fetch('/api/payment-methods')
      if (res.ok) {
        const data = await res.json()
        const methods = data.methods || []
        setCustomMethods(methods)
        await cachePaymentMethods(methods).catch(() => {})
      }
    } catch {
      // Server unreachable — cached data already set above, continue offline
    }
  }

  async function addCustomPaymentMethod() {
    if (!newMethodName.trim()) {
      toast.error('Please enter payment method name')
      return
    }
    
    try {
      const res = await fetch('/api/payment-methods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          name: newMethodName.trim(),
          type: newMethodType 
        }),
      })
      
      if (res.ok) {
        const data = await res.json()
        setCustomMethods([...customMethods, data.method])
        setNewMethodName('')
        setNewMethodType('other')
        setShowAddPaymentMethod(false)
        toast.success('Payment method added')
      } else {
        const error = await res.json()
        toast.error(error.error || 'Failed to add payment method')
      }
    } catch {
      toast.error('Failed to add payment method')
    }
  }

  async function deleteCustomPaymentMethod(methodId: string) {
    if (!confirm('Delete this payment method?')) return
    
    try {
      const res = await fetch(`/api/payment-methods?id=${methodId}`, {
        method: 'DELETE',
      })
      
      if (res.ok) {
        setCustomMethods(customMethods.filter(m => m._id !== methodId))
        // Clear selection if deleted method was selected
        if (selectedCustomMethodId === methodId) {
          setSelectedCustomMethodId('')
          setSelectedMethod('')
        }
        toast.success('Payment method deleted')
      } else {
        const error = await res.json()
        toast.error(error.error || 'Failed to delete payment method')
      }
    } catch {
      toast.error('Failed to delete payment method')
    }
  }

  async function searchCustomers(q: string) {
    setCustomerSearchLoading(true)
    // Always show cached results immediately so offline search works
    try {
      const cached = await searchCachedCustomers(q)
      if (cached.length > 0) setCustomers(cached)
    } catch {}
    // Then try server to get fresher results + update cache
    try {
      const res = await fetch(`/api/customers?search=${encodeURIComponent(q)}`)
      if (res.ok) {
        const data = await res.json()
        const results = data.customers || []
        setCustomers(results)
        // If search is empty, update the full customers cache
        if (!q.trim()) await cacheCustomers(results).catch(() => {})
      }
    } catch {
      // Server unreachable — cached results already shown, continue offline
    }
    setCustomerSearchLoading(false)
  }

  useEffect(() => {
    if (showCustomerSearch) searchCustomers(customerSearch)
  }, [customerSearch, showCustomerSearch])

  // Load the selected customer's active deposits so the 'deposit' payment
  // method can draw down their store credit at checkout. Cleared on deselect.
  useEffect(() => {
    if (selectedCustomer?._id) {
      fetch(`/api/customers/${selectedCustomer._id}/deposits`)
        .then((r) => (r.ok ? r.json() : { deposits: [] }))
        .then((data) => {
          setCustomerDeposits(data.deposits || [])
          setSelectedDepositId((data.deposits && data.deposits[0]?._id) || '')
        })
        .catch(() => {
          setCustomerDeposits([])
          setSelectedDepositId('')
        })
    } else {
      setCustomerDeposits([])
      setSelectedDepositId('')
    }
  }, [selectedCustomer?._id])

  async function addNewCustomer() {
    if (!newCustomerName.trim()) return
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newCustomerName, phone: newCustomerPhone }),
      })
      if (res.ok) {
        const data = await res.json()
        setSelectedCustomer(data.customer)
        setShowAddCustomer(false)
        setShowCustomerSearch(false)
        setNewCustomerName('')
        setNewCustomerPhone('')
        toast.success('Customer added')
      }
    } catch { toast.error('Failed to add customer') }
  }

  // Calculate totals
  const subtotal = cart.reduce((sum, item) => sum + item.sellingPrice * item.quantity - item.discount, 0)
  const total = subtotal - cartDiscount
  // Apply totalRounding setting: 'ceil' rounds up to the nearest whole shilling.
  // Only affects the amount charged — stored prices and COGS remain exact.
  const chargeTotal = shopSettings?.receipt?.totalRounding === 'ceil'
    ? Math.ceil(total)
    : Math.round(total * 100) / 100  // default: round to 2dp (strips floating point dust)
  const totalPaid = paymentEntries.reduce((sum, p) => {
    const amt = parseFloat(p.amount) || 0
    return sum + (p.status !== 'failed' ? amt : 0)
  }, 0)
  // Round to 2dp before comparison to prevent floating point artifacts
  // (e.g. 0.000000004) from triggering the partial-payment warning on
  // a fully-paid sale.
  const remaining = Math.max(0, Math.round((chargeTotal - totalPaid) * 100) / 100)
  const changeDue = Math.max(0, Math.round((totalPaid - chargeTotal) * 100) / 100)

  // Select payment method
  function selectPaymentMethod(method: string) {
    setSelectedMethod(method)
    // For deposit: cap the default amount at the customer's available prepayment
    // (so we never propose drawing more than they have). Falls back to remaining.
    if (method === 'deposit') {
      const available = customerDeposits.reduce((s, d) => s + (d.balance || 0), 0)
      const capped = Math.min(available, remaining)
      setPaymentAmount(capped > 0 ? capped.toFixed(2) : '')
    } else if (method === 'credit') {
      // Credit means the customer is not paying now — leave blank so the field
      // shows the placeholder ("0 for full credit"). A blank or 0 means the full
      // sale goes on account; the cashier types a number only if paying partially.
      setPaymentAmount('')
    } else {
      setPaymentAmount(remaining > 0 ? remaining.toFixed(2) : '')
    }
    
    // Reset method-specific fields
    setMpesaPhone('')
    setMpesaCode('')
    setSelectedBankId('')
    setShowBankSelect(false)
    
    // Show additional inputs for specific methods
    if (method === 'bank') {
      setShowBankSelect(true)
    }
  }

  // Initiate STK Push for M-Pesa
  async function initiateSTKPush() {
    if (!mpesaPhone.trim()) {
      toast.error('Enter M-Pesa phone number')
      return
    }
    
    const amount = parseFloat(paymentAmount)
    if (!amount || amount <= 0) {
      toast.error('Enter payment amount')
      return
    }
    
    setStkProcessing(true)
    try {
      const res = await fetch('/api/mpesa/stk-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: mpesaPhone,
          amount: amount,
          orderReference: `ORD-${Date.now()}`,
        }),
      })
      const data = await res.json()
      
      if (data.ResponseCode === '0') {
        toast.success('STK Push sent - Customer should enter PIN')
        // Add as pending payment
        addPaymentEntry('mpesa_stk', 'pending')
      } else {
        toast.error(data.ResponseDescription || 'STK Push failed')
      }
    } catch {
      toast.error('STK Push failed')
    } finally {
      setStkProcessing(false)
    }
  }

  // Add payment entry to list
  function addPaymentEntry(methodOverride?: string, statusOverride?: string) {
    const method = methodOverride || selectedMethod
    const amount = parseFloat(paymentAmount) || 0
    
    if (!method) {
      toast.error('Select a payment method')
      return
    }
    
    // Validation: Amount required for all methods EXCEPT credit (credit can be 0 = full credit)
    if (method !== 'credit' && (!paymentAmount || amount <= 0)) {
      toast.error('Enter payment amount')
      return
    }
    
    // Amount must be non-negative for credit
    if (method === 'credit' && amount < 0) {
      toast.error('Amount cannot be negative')
      return
    }
    
    // Credit requires customer selection
    if (method === 'credit' && !selectedCustomer) {
      toast.error('Select a customer for credit payment')
      return
    }
    
    // Bank requires provider selection
    if (method === 'bank' && !selectedBankId) {
      toast.error('Select a bank provider')
      return
    }
    
    // Custom method requires selection
    if (method === 'custom' && !selectedCustomMethodId) {
      toast.error('Select a payment method')
      return
    }
    
    // Deposit requires a selected customer with an active prepayment to draw from
    if (method === 'deposit') {
      if (!selectedCustomer) {
        toast.error('Select a customer to use store credit')
        return
      }
      const chosenDeposit = customerDeposits.find((d) => d._id === selectedDepositId) || customerDeposits[0]
      if (!chosenDeposit) {
        toast.error('No active deposit available for this customer')
        return
      }
      if (amount > chosenDeposit.balance) {
        toast.error(`Deposit ${chosenDeposit.receiptNo} balance (KSh ${chosenDeposit.balance.toLocaleString()}) is less than the entered amount`)
        return
      }
    }
    
    const entry: PaymentEntry = {
      id: String(nextPaymentId),
      method,
      amount: amount.toFixed(2),
      status: (statusOverride as any) || 'completed',
    }
    
    // Add method-specific fields
    if (method === 'mpesa_stk' || method === 'mpesa_manual') {
      if (mpesaPhone) entry.mpesaPhone = mpesaPhone
      if (mpesaCode) entry.mpesaCode = mpesaCode
    }
    
    if (method === 'bank' && selectedBankId) {
      entry.bankProviderId = selectedBankId
      const provider = bankProviders.find(p => p._id === selectedBankId)
      if (provider) entry.bankProviderName = provider.name
    }
    
    if (method === 'custom' && selectedCustomMethodId) {
      entry.customMethodId = selectedCustomMethodId
      const customMethod = customMethods.find(m => m._id === selectedCustomMethodId)
      if (customMethod) entry.customMethodName = customMethod.name
    }
    
    // Deposit: link the entry to the chosen prepayment (FIFO default)
    if (method === 'deposit') {
      const chosenDeposit = customerDeposits.find((d) => d._id === selectedDepositId) || customerDeposits[0]
      if (chosenDeposit) entry.depositId = chosenDeposit._id
    }
    
    setPaymentEntries([...paymentEntries, entry])
    setNextPaymentId(nextPaymentId + 1)
    
    // Optimistic update: when drawing a deposit, reduce its local balance so a
    // second drawdown is capped correctly and the available display is accurate.
    // The server is the source of truth; this just keeps the UI honest until then.
    if (method === 'deposit' && entry.depositId) {
      setCustomerDeposits((prev) =>
        prev.map((d) =>
          d._id === entry.depositId ? { ...d, balance: Math.max(0, (d.balance || 0) - amount) } : d
        )
      )
      if (selectedCustomer) {
        setSelectedCustomer({
          ...selectedCustomer,
          depositBalance: Math.max(0, (selectedCustomer.depositBalance || 0) - amount),
        })
      }
    }
    
    // Reset form
    setSelectedMethod('')
    setPaymentAmount('')
    setMpesaPhone('')
    setMpesaCode('')
    setSelectedBankId('')
    setSelectedCustomMethodId('')
    setShowBankSelect(false)
    
    toast.success('Payment added')
  }

  // Remove payment entry
  function removePaymentEntry(id: string) {
    setPaymentEntries(paymentEntries.filter(p => p.id !== id))
  }

  // Update payment entry amount
  function updatePaymentAmount(id: string, newAmount: string) {
    setPaymentEntries(paymentEntries.map(p => 
      p.id === id ? { ...p, amount: newAmount } : p
    ))
  }

  // Get payment method display name
  function getPaymentMethodDisplay(entry: PaymentEntry): string {
    switch (entry.method) {
      case 'cash': return 'Cash'
      case 'mpesa_stk': return 'M-Pesa STK Push'
      case 'mpesa_manual': return 'M-Pesa Manual'
      case 'card': return 'Card'
      case 'credit': return 'Credit'
      case 'bank': return entry.bankProviderName || 'Bank'
      case 'custom': return entry.customMethodName || 'Custom'
      case 'deposit': return 'Store Credit'
      default: return entry.method
    }
  }

  async function completeSale() {
    // Validation
    if (paymentEntries.length === 0) {
      toast.error('Add at least one payment method')
      return
    }

    const completedPayments = paymentEntries.filter(p => p.status !== 'failed')
    if (completedPayments.length === 0) {
      toast.error('No valid payments recorded')
      return
    }

    const debt = remaining
    if (debt > 0 && !selectedCustomer) {
      toast.error('Select a customer for partial payments')
      return
    }

    setProcessing(true)

    try {
      const saleData: any = {
        // Branch captured at cart time (owner) or from the staff JWT — the
        // server validates and uses THIS branch for deduction/ledger/reports,
        // never the ambient cookie. Also rides into the offline queue so
        // offline sales sync under the branch where they were taken.
        ...(saleBranchId ? { branchId: saleBranchId } : {}),
        items: cart.map(item => ({
          productId:    item.productId,
          productName:  item.productName,
          brand:        item.brand,
          model:        item.model,
          variant:      item.variant,
          quantity:     item.quantity,
          price:        item.sellingPrice,
          discount:     item.discount,
          // lot breakdown — API uses this to decrement individual batches
          ...(item.lotBreakdown && { lotBreakdown: item.lotBreakdown }),
          // box-mode fields — API uses these for aggregate stock deduction
          ...(item.soldInBoxes && {
            soldInBoxes: true,
            boxSize: item.boxSize,
          }),
        })),
        subtotal,
        discount: cartDiscount,
        total: Math.max(0, chargeTotal),
        customerId: selectedCustomer?._id || null,
        customerName: selectedCustomer?.name || '',
        saleType,
        source: source || 'pos',
        ...(onlineOrderId ? { onlineOrderId } : {}),
        payments: completedPayments.map(p => ({
          method: p.method === 'mpesa_stk' || p.method === 'mpesa_manual' ? 'mobile_money' : 
                  p.method === 'custom' ? 'custom' : 
                  p.method === 'credit' ? 'credit' : 
                  p.method === 'deposit' ? 'deposit' : p.method,
          amount: parseFloat(p.amount),
          mpesaType: p.method === 'mpesa_stk' ? 'stk_push' : p.method === 'mpesa_manual' ? 'manual' : undefined,
          mpesaPhone: p.mpesaPhone || '',
          mpesaCode: p.mpesaCode || '',
          bankProviderId: p.bankProviderId || null,
          bankProviderName: p.bankProviderName || '',
          customMethodId: p.customMethodId || null,
          customMethodName: p.customMethodName || '',
          // Deposit drawdown: which prepayment this consumes (method === 'deposit')
          depositId: p.method === 'deposit' ? p.depositId || null : null,
          timestamp: new Date(),
        })),
      }

      // ── Offline-first: attempt online, fall back to local queue on network failure ──
      // We attempt the fetch regardless of navigator.onLine (which is unreliable —
      // it returns true whenever any network interface is up, even when the server
      // is unreachable). On a real network failure (TypeError: Failed to fetch) we
      // fall through to addPendingSale + local stock deduction. On a server-side
      // rejection (response.ok === false, e.g. invalid deposit, insufficient stock)
      // we still surface the error — those are real business errors, not connectivity.

      // Clear pendingSale BEFORE the network request so that a hard refresh
      // during or after a successful POST cannot resubmit the same cart.
      // The offline fallback re-queues via addPendingSale when needed.
      sessionStorage.removeItem('pendingSale')

      let onlineSaleSucceeded = false
      try {
        const response = await fetch(saleEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // Idempotency key minted once when the cashier hit "Complete Sale".
            // The API uses this to detect and reject duplicate submissions that
            // arrive from a network retry or a page refresh after a 500 error.
            ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
          },
          body: JSON.stringify(saleData),
        })

        if (!response.ok) {
          const err = await response.json().catch(() => ({}))
          const e = new Error(err.error || 'Failed to complete sale') as any
          e.httpStatus = response.status
          e.isOffline = err.offline === true || response.status === 503 || response.status === 500
          throw e
        }

        const result = await response.json()
        onlineSaleSucceeded = true
        const orderNumber = result.sale?.orderNumber || `ORD-${String(result.sale?._id ?? '').slice(-5).toUpperCase()}`

        setLastSale({
          saleId: result.sale._id,
          items: cart.map(item => ({
            productName: item.productName,
            brand: item.brand,
            model: item.model,
            variant: item.variant,
            quantity: item.quantity,
            price: item.sellingPrice,
            discount: item.discount,
            total: item.sellingPrice * item.quantity - item.discount,
            soldInBoxes: item.soldInBoxes,
            boxUnit: item.boxUnit,
          })),
          subtotal,
          discount: cartDiscount,
          total: Math.max(0, chargeTotal),
          amountPaid: totalPaid,
          paymentMethod: completedPayments.length === 1 ? completedPayments[0].method : 'multiple',
          customerName: selectedCustomer?.name || 'Cash Sale',
          customerPhone: selectedCustomer?.phone || '',
          date: new Date(),
          receiptNumber: orderNumber,
          creditBalance: selectedCustomer?.creditBalance,
          payments: completedPayments.map(p => ({
            method: p.method === 'mpesa_stk' || p.method === 'mpesa_manual' ? 'mobile_money' : 
                    p.method === 'custom' ? 'custom' : 
                    p.method === 'credit' ? 'credit' : p.method,
            amount: parseFloat(p.amount),
            mpesaType: p.method === 'mpesa_stk' ? 'stk_push' : p.method === 'mpesa_manual' ? 'manual' : undefined,
            mpesaPhone: p.mpesaPhone || '',
            mpesaCode: p.mpesaCode || '',
            customMethodName: p.customMethodName || '',
            timestamp: new Date(),
          })),
          cashPaid: totalPaid < chargeTotal ? totalPaid : undefined,
          debtCreated: debt > 0 ? debt : undefined,
          customerBalance: result.customerBalance,
          depositBalance: result.depositBalance,
          depositDrawn: result.paymentBreakdown?.depositDrawn,
        })

        toast.success('Payment completed successfully')
        setShowCompletionDialog(true)

        await addCachedSale({
          _id: result.sale._id,
          userId: userInfo?.shopName || 'unknown',
          items: saleData.items,
          subtotal: saleData.subtotal,
          discount: saleData.discount,
          total: saleData.total,
          paymentMethod: saleData.payments[0].method,
          createdAt: new Date().toISOString(),
          synced: true,
        })
      } catch (fetchError: any) {
        // If the online sale already succeeded, re-throw so the outer catch
        // surfaces the error (shouldn't happen, but be defensive).
        if (onlineSaleSucceeded) throw fetchError

        // Distinguish connectivity failure from a real business error.
        // - TypeError / "Failed to fetch": browser couldn't reach the server at all
        // - httpStatus 500: server reached but MongoDB was unreachable (internet down
        //   on the server side) — treat as offline, queue for later sync
        // - httpStatus 4xx: real business rejection (invalid deposit, insufficient
        //   stock, validation error) — surface as an error toast, do NOT queue
        const isNetworkFailure =
          fetchError instanceof TypeError ||
          fetchError?.isOffline === true ||
          fetchError?.message === 'Failed to fetch' ||
          fetchError?.message?.includes('network') ||
          fetchError?.message?.includes('fetch') ||
          fetchError?.message?.includes('offline') ||
          fetchError?.message?.includes('unavailable') ||
          fetchError?.httpStatus === 500 ||
          fetchError?.httpStatus === 503 ||
          fetchError?.httpStatus === 504

        if (!isNetworkFailure) throw fetchError

        // ── Offline path: queue locally + deduct stock from cache ─────────────
        await addPendingSale({ ...saleData, _endpoint: saleEndpoint })

        // Deduct stock from the IndexedDB products cache so subsequent offline
        // sales see accurate stock levels and can't sell already-queued items.
        // The sales page reads from IndexedDB on load, so the next page load
        // will reflect the correct stock without any further action here.
        await deductCachedStock(
          cart.map(item => ({
            productId: item.productId,
            // Convert boxes → base units so the IndexedDB cache stays accurate
            quantity: item.soldInBoxes && item.boxSize && item.boxSize > 1
              ? Math.round(item.quantity * item.boxSize)
              : item.quantity,
          }))
        ).catch(() => {})

        setLastSale({
          items: cart.map(item => ({
            productName: item.productName, brand: item.brand, model: item.model,
            variant: item.variant, quantity: item.quantity, price: item.sellingPrice,
            discount: item.discount, total: item.sellingPrice * item.quantity - item.discount,
            soldInBoxes: item.soldInBoxes, boxUnit: item.boxUnit,
          })),
          subtotal, discount: cartDiscount, total: Math.max(0, chargeTotal),
          paymentMethod: 'offline',
          customerName: selectedCustomer?.name || 'Cash Sale',
          customerPhone: selectedCustomer?.phone || '',
          date: new Date(), receiptNumber: `OFFLINE-${Date.now()}`,
          payments: completedPayments.map(p => ({
            method: p.method === 'mpesa_stk' || p.method === 'mpesa_manual' ? 'mobile_money' : 
                    p.method === 'custom' ? 'custom' : 
                    p.method === 'credit' ? 'credit' : p.method,
            amount: parseFloat(p.amount),
            mpesaPhone: p.mpesaPhone || '',
            mpesaCode: p.mpesaCode || '',
            customMethodName: p.customMethodName || '',
            timestamp: new Date(),
          })),
          cashPaid: totalPaid < chargeTotal ? totalPaid : undefined,
          debtCreated: debt > 0 ? debt : undefined,
        })
        toast.success('Sale saved offline — will sync when back online')
        setShowCompletionDialog(true)
      }

      if (isBackupEnabled() && userInfo) {
        try { await createBackupSnapshot(userInfo.shopName, userInfo.shopName, []) } catch {}
      }

      // pendingSale was already cleared before the fetch to prevent resubmission on refresh.
    } catch (error: any) {
      toast.error(error.message || 'Error processing payment')
    } finally {
      setProcessing(false)
    }
  }

  function cancelOrder() { 
    sessionStorage.removeItem('pendingSale')
    router.push(returnUrl)
  }

  function holdOrder() {
    if (cart.length === 0) return
    const heldKey = returnUrl.includes('bar') ? 'barHeldOrders' : 'heldOrders'
    const held = JSON.parse(localStorage.getItem(heldKey) || '[]')
    held.push({ id: `hold-${Date.now()}`, cart, cartDiscount, heldAt: new Date().toISOString() })
    localStorage.setItem(heldKey, JSON.stringify(held))
    sessionStorage.removeItem('pendingSale')
    router.push(returnUrl)
  }

  if (loading) return <div className="flex items-center justify-center h-screen"><div className="text-lg">Loading...</div></div>

  return (
    <div className="min-h-screen bg-gray-50 p-3">
      <div className="max-w-5xl mx-auto">
        <Card className="shadow-lg">
          <CardContent className="p-4">
            {/* Header */}
            <div className="flex justify-between items-center mb-3">
              <h1 className="text-xl font-bold">Payment</h1>
              <div className="text-right">
                <p className="text-xs text-gray-500">Total</p>
                <p className="text-2xl font-bold text-green-600">KSh {Math.max(0, chargeTotal).toLocaleString()}</p>
              </div>
            </div>

            <Separator className="my-3" />

            {/* Customer Selection */}
            <div className="mb-3">
              <Label className="text-xs font-medium mb-1 block">Customer (optional for partial payment)</Label>
              {selectedCustomer ? (
                <div className="flex items-center justify-between bg-green-50 border border-green-300 rounded px-3 py-2">
                  <div>
                    <p className="text-sm font-semibold text-green-800">{selectedCustomer.name}</p>
                    <p className="text-xs text-green-600">
                      {selectedCustomer.phone}
                      {selectedCustomer.creditBalance > 0 && ` · Owes KSh ${selectedCustomer.creditBalance.toLocaleString()}`}
                      {selectedCustomer.depositBalance > 0 && ` · Store credit KSh ${selectedCustomer.depositBalance.toLocaleString()}`}
                    </p>
                  </div>
                  <button onClick={() => setSelectedCustomer(null)} className="text-green-600 hover:text-red-500">
                    <X size={16} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowCustomerSearch(true)}
                  className="w-full flex items-center justify-center gap-2 bg-blue-50 border border-blue-200 hover:border-blue-400 rounded px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100"
                >
                  <Search size={14} /> Select Customer
                </button>
              )}
            </div>

            <Separator className="my-3" />

            {/* Payment Methods Grid */}
            <div className="mb-3">
              <h2 className="text-sm font-semibold mb-2">Payment Methods</h2>
              <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
                {/* Cash */}
                <button
                  onClick={() => selectPaymentMethod('cash')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'cash' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <Banknote className={`w-6 h-6 mb-1 ${selectedMethod === 'cash' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">Cash</span>
                </button>

                {/* M-Pesa STK Push */}
                <button
                  onClick={() => selectPaymentMethod('mpesa_stk')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'mpesa_stk' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <Smartphone className={`w-6 h-6 mb-1 ${selectedMethod === 'mpesa_stk' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">M-Pesa STK</span>
                </button>

                {/* M-Pesa Manual */}
                <button
                  onClick={() => selectPaymentMethod('mpesa_manual')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'mpesa_manual' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <Smartphone className={`w-6 h-6 mb-1 ${selectedMethod === 'mpesa_manual' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">M-Pesa Code</span>
                </button>

                {/* Card */}
                <button
                  onClick={() => selectPaymentMethod('card')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'card' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <CreditCard className={`w-6 h-6 mb-1 ${selectedMethod === 'card' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">Card</span>
                </button>

                {/* Bank */}
                <button
                  onClick={() => selectPaymentMethod('bank')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'bank' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <Building2 className={`w-6 h-6 mb-1 ${selectedMethod === 'bank' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">Bank</span>
                </button>

                {/* Credit */}
                <button
                  onClick={() => selectPaymentMethod('credit')}
                  className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                    selectedMethod === 'credit' 
                      ? 'border-green-500 bg-green-50' 
                      : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                  }`}
                >
                  <Wallet className={`w-6 h-6 mb-1 ${selectedMethod === 'credit' ? 'text-green-600' : 'text-gray-600'}`} />
                  <span className="text-xs font-medium">Credit</span>
                </button>

                {/* Store Credit / Deposit — only shown when the selected customer has a prepayment AND we are online.
                    Deposit validation requires the server (balance check against the Deposit collection) so we hide
                    this method offline to avoid queueing a potentially invalid drawdown. */}
                {selectedCustomer && selectedCustomer.depositBalance > 0 && isOnline() && (
                  <button
                    onClick={() => selectPaymentMethod('deposit')}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                      selectedMethod === 'deposit'
                        ? 'border-teal-500 bg-teal-50'
                        : 'border-gray-200 hover:border-teal-300 hover:bg-teal-50'
                    }`}
                  >
                    <Wallet className={`w-6 h-6 mb-1 ${selectedMethod === 'deposit' ? 'text-teal-600' : 'text-gray-600'}`} />
                    <span className="text-xs font-medium">Store Credit</span>
                  </button>
                )}

                {/* Custom Payment Methods */}
                {customMethods.map(method => (
                  <button
                    key={method._id}
                    onClick={() => {
                      selectPaymentMethod('custom')
                      setSelectedCustomMethodId(method._id)
                    }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg border transition-all ${
                      selectedMethod === 'custom' && selectedCustomMethodId === method._id
                        ? 'border-green-500 bg-green-50' 
                        : 'border-gray-200 hover:border-green-300 hover:bg-gray-50'
                    }`}
                  >
                    <Wallet className={`w-6 h-6 mb-1 ${selectedMethod === 'custom' && selectedCustomMethodId === method._id ? 'text-green-600' : 'text-gray-600'}`} />
                    <span className="text-xs font-medium text-center truncate w-full">{method.name}</span>
                  </button>
                ))}

                {/* Add Payment Method */}
                <button
                  onClick={() => setShowAddPaymentMethod(true)}
                  className="flex flex-col items-center justify-center p-2 rounded-lg border border-dashed border-gray-300 hover:border-green-400 hover:bg-green-50 transition-all"
                >
                  <Plus className="w-6 h-6 mb-1 text-gray-400" />
                  <span className="text-xs font-medium text-gray-600">Add</span>
                </button>
              </div>
            </div>

            {/* Payment Input Section */}
            {selectedMethod && (
              <div className="mb-3 p-3 border border-green-200 rounded-lg bg-green-50">
                <h3 className="text-sm font-semibold mb-2">Enter Details</h3>
                
                <div className="space-y-2">
                  {/* Credit Payment Info */}
                  {selectedMethod === 'credit' && !selectedCustomer && (
                    <div className="text-xs text-amber-700 bg-amber-50 border border-amber-300 rounded px-2 py-1.5">
                      ⚠️ Select a customer first to use credit payment
                    </div>
                  )}
                  
                  {selectedMethod === 'credit' && selectedCustomer && (
                    <div className="text-xs bg-blue-50 border border-blue-200 rounded px-2 py-1.5">
                      <p className="font-medium text-blue-800">{selectedCustomer.name}</p>
                      {selectedCustomer.creditBalance > 0 && (
                        <p className="text-blue-600">Current debt: KSh {selectedCustomer.creditBalance.toLocaleString()}</p>
                      )}
                    </div>
                  )}

                  {/* Deposit / Store Credit drawdown info */}
                  {selectedMethod === 'deposit' && selectedCustomer && (
                    <div className="text-xs bg-teal-50 border border-teal-200 rounded px-2 py-1.5 space-y-1">
                      <p className="font-medium text-teal-800">
                        {selectedCustomer.name} · Store credit available: KSh {customerDeposits.reduce((s, d) => s + (d.balance || 0), 0).toLocaleString()}
                      </p>
                      {customerDeposits.length > 1 && (
                        <div className="flex items-center gap-2">
                          <span className="text-teal-700">Draw from:</span>
                          <select
                            value={selectedDepositId}
                            onChange={(e) => {
                              setSelectedDepositId(e.target.value)
                              const d = customerDeposits.find((x) => x._id === e.target.value)
                              if (d) {
                                const capped = Math.min(d.balance, remaining)
                                setPaymentAmount(capped > 0 ? capped.toFixed(2) : '')
                              }
                            }}
                            className="flex-1 border border-teal-300 rounded px-2 py-1 text-xs bg-white"
                          >
                            {customerDeposits.map((d) => (
                              <option key={d._id} value={d._id}>
                                {d.receiptNo} — KSh {d.balance.toLocaleString()} ({d.method})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <p className="text-teal-600 text-[11px]">
                        This draws down the customer's prepayment. No new cash is collected.
                      </p>
                    </div>
                  )}

                  {/* Amount */}
                  <div>
                    <Label className="text-xs font-medium mb-1 block">
                      {selectedMethod === 'cash' ? 'Cash Received *' : 
                       selectedMethod === 'credit' ? 'Amount Paid Now (optional - leave blank for full credit)' : 
                       'Amount *'}
                    </Label>
                    <Input
                      type="number"
                      value={paymentAmount}
                      onChange={e => setPaymentAmount(e.target.value)}
                      placeholder={selectedMethod === 'credit' ? 'Leave blank = full credit' : 'Enter amount'}
                      step="0.01"
                      className="h-9 text-base font-semibold"
                      autoFocus
                    />
                    {selectedMethod === 'cash' && parseFloat(paymentAmount) > 0 && (
                      <div className={`mt-1 flex justify-between px-2 py-1 rounded text-xs font-semibold ${
                        (totalPaid + parseFloat(paymentAmount)) > chargeTotal ? 'bg-blue-50 text-blue-700' : 'bg-gray-50 text-gray-600'
                      }`}>
                        <span>Preview Change:</span>
                        <span>KSh {Math.max(0, (totalPaid + parseFloat(paymentAmount)) - chargeTotal).toFixed(2)}</span>
                      </div>
                    )}
                    {selectedMethod === 'credit' && selectedCustomer && (
                      <p className="text-xs text-blue-600 mt-1">
                        {paymentAmount && parseFloat(paymentAmount) > 0
                          ? `KSh ${(remaining - parseFloat(paymentAmount)).toFixed(2)} will be added to credit balance`
                          : `Full amount (KSh ${remaining.toFixed(2)}) will be added to credit balance`}
                      </p>
                    )}
                  </div>

                  {/* M-Pesa Phone (for both STK and Manual) */}
                  {(selectedMethod === 'mpesa_stk' || selectedMethod === 'mpesa_manual') && (
                    <div>
                      <Label className="text-xs font-medium mb-1 block">Phone (optional)</Label>
                      <Input
                        type="tel"
                        value={mpesaPhone}
                        onChange={e => setMpesaPhone(e.target.value)}
                        placeholder="0712345678"
                        className="h-9"
                      />
                    </div>
                  )}

                  {/* M-Pesa Manual Code */}
                  {selectedMethod === 'mpesa_manual' && (
                    <div>
                      <Label className="text-xs font-medium mb-1 block">Transaction Code (optional)</Label>
                      <Input
                        type="text"
                        value={mpesaCode}
                        onChange={e => setMpesaCode(e.target.value.toUpperCase())}
                        placeholder="QGH7XYZ"
                        className="uppercase h-9"
                      />
                    </div>
                  )}

                  {/* Bank Provider Selection */}
                  {showBankSelect && (
                    <div>
                      <Label className="text-xs font-medium mb-1 block">Bank *</Label>
                      <select
                        value={selectedBankId}
                        onChange={e => setSelectedBankId(e.target.value)}
                        className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded-md"
                      >
                        <option value="">Select Bank</option>
                        {bankProviders.map(bank => (
                          <option key={bank._id} value={bank._id}>{bank.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Action Buttons */}
                  <div className="flex gap-2">
                    {selectedMethod === 'mpesa_stk' ? (
                      <Button
                        onClick={initiateSTKPush}
                        disabled={stkProcessing}
                        className="flex-1 bg-green-600 hover:bg-green-700 h-9 text-sm"
                      >
                        {stkProcessing ? 'Sending...' : 'Send STK'}
                      </Button>
                    ) : (
                      <Button
                        onClick={() => addPaymentEntry()}
                        disabled={selectedMethod === 'credit' && !selectedCustomer}
                        className="flex-1 bg-green-600 hover:bg-green-700 h-9 text-sm"
                      >
                        Add Payment
                      </Button>
                    )}
                    <Button
                      onClick={() => {
                        setSelectedMethod('')
                        setPaymentAmount('')
                        setMpesaPhone('')
                        setMpesaCode('')
                        setSelectedBankId('')
                        setShowBankSelect(false)
                        setSelectedCustomMethodId('')
                      }}
                      variant="outline"
                      className="h-9 text-sm"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Payment Breakdown */}
            {paymentEntries.length > 0 && (
              <div className="mb-3">
                <h2 className="text-sm font-semibold mb-2">Payment Breakdown</h2>
                <div className="space-y-1.5">
                  {paymentEntries.map((entry) => (
                    <div key={entry.id} className="flex items-center gap-2 p-2 bg-white border border-gray-200 rounded">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{getPaymentMethodDisplay(entry)}</p>
                        {entry.mpesaCode && (
                          <p className="text-xs text-gray-500">Code: {entry.mpesaCode}</p>
                        )}
                      </div>
                      <Input
                        type="number"
                        value={entry.amount}
                        onChange={e => updatePaymentAmount(entry.id, e.target.value)}
                        className="w-24 text-right font-semibold h-8 text-sm"
                        step="0.01"
                      />
                      <button
                        onClick={() => removePaymentEntry(entry.id)}
                        className="p-1.5 text-red-500 hover:bg-red-50 rounded"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Separator className="my-3" />

            {/* Payment Summary */}
            <div className="bg-gradient-to-r from-green-50 to-blue-50 p-3 rounded-lg mb-3">
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <p className="text-xs text-gray-600">Sale Total</p>
                  <p className="text-lg font-bold">KSh {chargeTotal.toFixed(2)}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Paid</p>
                  <p className="text-lg font-bold text-green-600">KSh {totalPaid.toFixed(2)}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Balance</p>
                  <p className={`text-lg font-bold ${remaining > 0 ? 'text-red-600' : 'text-green-600'}`}>
                    KSh {remaining.toFixed(2)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-600">Change</p>
                  <p className="text-lg font-bold text-blue-600">KSh {changeDue.toFixed(2)}</p>
                </div>
              </div>

              {remaining > 0 && !selectedCustomer && paymentEntries.length > 0 && (
                <div className="mt-2 p-2 bg-amber-100 border border-amber-300 rounded text-xs text-amber-800">
                  ⚠️ Select a customer for partial payments
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex gap-2">
              <Button 
                variant="outline" 
                onClick={cancelOrder} 
                disabled={processing}
                className="flex-1 h-10 text-sm"
              >
                Cancel
              </Button>
              <Button 
                variant="secondary" 
                disabled={processing} 
                onClick={holdOrder}
                className="flex-1 h-10 text-sm"
              >
                Hold
              </Button>
              <Button 
                onClick={completeSale} 
                disabled={processing || paymentEntries.length === 0 || (remaining > 0 && !selectedCustomer)} 
                className="flex-[2] bg-green-600 hover:bg-green-700 text-white h-10 text-sm font-semibold"
              >
                {processing ? 'Processing...' : 'Complete Sale'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Customer Search Dialog */}
      <Dialog open={showCustomerSearch} onOpenChange={setShowCustomerSearch}>
        <DialogContent className="max-w-md">
          <DialogTitle>Select Customer</DialogTitle>
          <DialogDescription className="sr-only">Search for a customer</DialogDescription>
          <div className="space-y-3">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <Input
                className="pl-8"
                placeholder="Search by name or phone..."
                value={customerSearch}
                onChange={e => setCustomerSearch(e.target.value)}
                autoFocus
              />
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1">
              {customerSearchLoading && <p className="text-sm text-gray-400 text-center py-4">Searching...</p>}
              {!customerSearchLoading && customers.length === 0 && (
                <p className="text-sm text-gray-400 text-center py-4">No customers found</p>
              )}
              {customers.map(c => (
                <button
                  key={c._id}
                  onClick={() => { setSelectedCustomer(c); setShowCustomerSearch(false); setCustomerSearch('') }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-gray-50 border border-transparent hover:border-gray-200"
                >
                  <p className="text-sm font-medium">{c.name}</p>
                  <p className="text-xs text-gray-500">
                    {c.phone}
                    {c.creditBalance > 0 && <span className="text-red-500 ml-2">Owes KSh {c.creditBalance.toLocaleString()}</span>}
                    {c.depositBalance > 0 && <span className="text-teal-600 ml-2">Store credit KSh {c.depositBalance.toLocaleString()}</span>}
                  </p>
                </button>
              ))}
            </div>

            {!showAddCustomer ? (
              <button onClick={() => setShowAddCustomer(true)} className="flex items-center gap-2 text-sm text-green-600 hover:text-green-700">
                <UserPlus size={14} /> Add new customer
              </button>
            ) : (
              <div className="border border-gray-200 rounded-lg p-3 space-y-2">
                <p className="text-sm font-medium">New Customer</p>
                <Input placeholder="Name *" value={newCustomerName} onChange={e => setNewCustomerName(e.target.value)} />
                <Input placeholder="Phone" value={newCustomerPhone} onChange={e => setNewCustomerPhone(e.target.value)} />
                <div className="flex gap-2">
                  <Button size="sm" onClick={addNewCustomer} className="bg-green-600 hover:bg-green-700">Save</Button>
                  <Button size="sm" variant="outline" onClick={() => setShowAddCustomer(false)}>Cancel</Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Add Payment Method Dialog */}
      <Dialog open={showAddPaymentMethod} onOpenChange={setShowAddPaymentMethod}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Payment Method</DialogTitle>
            <DialogDescription>Create a custom payment method for your business</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-sm font-medium mb-2 block">Method Name *</Label>
              <Input
                placeholder="e.g., Airtel Money, Voucher"
                value={newMethodName}
                onChange={e => setNewMethodName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <Label className="text-sm font-medium mb-2 block">Category</Label>
              <select
                value={newMethodType}
                onChange={e => setNewMethodType(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md"
              >
                <option value="other">Other</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="bank">Bank</option>
                <option value="voucher">Voucher</option>
                <option value="card">Card</option>
              </select>
            </div>
            <div className="flex gap-2">
              <Button onClick={addCustomPaymentMethod} className="flex-1 bg-green-600 hover:bg-green-700">
                Add Method
              </Button>
              <Button variant="outline" onClick={() => { setShowAddPaymentMethod(false); setNewMethodName(''); setNewMethodType('other') }}>
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Order Completion Dialog */}
      {lastSale && (
        <OrderCompletionDialog
          open={showCompletionDialog}
          onOpenChange={(open) => {
            setShowCompletionDialog(open)
            if (!open) { 
              sessionStorage.removeItem('pendingSale')
              sessionStorage.removeItem('activeCart')
              sessionStorage.removeItem('activeCartDiscount')
              router.push(returnUrl)
            }
          }}
          orderNumber={lastSale.receiptNumber}
          totalAmount={lastSale.total}
          itemCount={lastSale.items.length}
          shopName={userInfo?.shopName}
          cashierName={userInfo?.name}
          items={lastSale.items}
          subtotal={lastSale.subtotal}
          discount={lastSale.discount}
          onPrintReceipt={() => receiptRef.current?.print()}
          customerPhone={lastSale.customerPhone}
          saleId={lastSale.saleId}
          publicBaseUrl={shopSettings?.general?.publicBaseUrl}
          onMakeNewSale={() => { 
            sessionStorage.removeItem('pendingSale')
            sessionStorage.removeItem('activeCart')
            sessionStorage.removeItem('activeCartDiscount')
            router.push(returnUrl)
          }}
        />
      )}

      {/* Hidden Receipt */}
      {lastSale && userInfo && (
        <Receipt
          ref={receiptRef}
          shopName={userInfo.shopName}
          shopLogo={shopSettings?.general?.logo}
          cashierName={userInfo.name}
          customerName={lastSale.customerName}
          items={lastSale.items}
          subtotal={lastSale.subtotal}
          discount={lastSale.discount}
          total={lastSale.total}
          paymentMethod={lastSale.paymentMethod}
          date={lastSale.date}
          receiptNumber={lastSale.receiptNumber}
          branchName={activeBranch?.name}
          shopPhone={activeBranch?.phone || shopSettings?.general?.phone}
          shopEmail={activeBranch?.email || shopSettings?.general?.email}
          shopAddress={activeBranch?.address || shopSettings?.general?.address}
          mpesaPaybill={shopSettings?.payment?.mpesaPaybill}
          mpesaAccountNumber={shopSettings?.payment?.mpesaAccountNumber}
          paperSize={shopSettings?.receipt?.paperSize || '58mm'}
          termsEnabled={shopSettings?.features?.termsEnabled}
          termsText={shopSettings?.features?.termsText}
          payments={lastSale.payments}
          cashPaid={lastSale.cashPaid}
          debtCreated={lastSale.debtCreated}
          customerBalance={lastSale.customerBalance}
          depositBalance={lastSale.depositBalance}
          depositDrawn={lastSale.depositDrawn}
        />
      )}
    </div>
  )
}