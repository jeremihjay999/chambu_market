'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Plus, Minus, X, Search, AlertCircle, Clock, Layers, ChevronDown, ChevronUp, ShoppingCart } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { FloatingCartButton } from '@/components/sales/floating-cart-button'
import { CartModal } from '@/components/sales/cart-modal'
import { Receipt, ReceiptRef } from '@/components/sales/receipt'
import { OrderCompletionDialog } from '@/components/sales/order-completion-dialog'
import { useOffline } from '@/hooks/use-offline'
import {
  cacheProducts,
  getCachedProducts,
  isOnline,
  cacheCustomers,
} from '@/lib/indexeddb'
import { initAutoSync } from '@/lib/sync'
import { useBranchStore, useBranchHydration } from '@/lib/branch-store'
import { useBarcodeScanner } from '@/hooks/use-barcode-scanner'
import { ScannerFeedback } from '@/components/barcode/scanner-feedback'
import { ManualBarcodeEntry } from '@/components/barcode/manual-barcode-entry'
import { CameraScanner } from '@/components/barcode/camera-scanner'
import { IntegratedCameraScanner } from '@/components/barcode/integrated-camera-scanner'
import { HeldOrders } from '@/components/sales/held-orders'
import { ProductImage } from '@/components/ui/product-image'
import { LotPickerModal } from '@/components/sales/lot-picker-modal'
import type { ScanResult } from '@/lib/barcode-scanner/types'
import { formatProductName } from '@/lib/format-product-name'

interface Product {
  _id: string
  productName: string
  category: string
  sellingPrice: number
  wholeSale: number
  stock: number
  brand?: string
  model?: string
  variant?: string
  barcode?: string
  images?: string[]
  trackLots?: boolean
  lotUnit?: string
  // box / container config (only relevant when trackLots is true)
  lotContainerName?: string  // e.g. "box", "carton", "roll"
  lotSize?: number           // base units per container
  lotPrice?: number          // selling price per whole container
}

interface CartItem {
  productId: string
  productName: string
  brand?: string
  model?: string
  variant?: string
  sellingPrice: number
  quantity: number
  discount: number
  // lot breakdown — only present when sold via the lot picker
  // carries the per-lot split for API batch deduction; invisible to cart display
  lotBreakdown?: Array<{ batchId: string; lotLabel: string; quantity: number }>
  // box-mode fields — set when the cashier sells in containers (boxes, cartons, etc.)
  // quantity = number of boxes (may be fractional e.g. 0.5)
  // lotBreakdown.quantity = base units for stock deduction (boxes × boxSize)
  soldInBoxes?: boolean
  boxSize?: number    // lotSize at time of sale — base units per box
  boxUnit?: string    // lotContainerName e.g. "box", "carton"
}

export default function SalesPage() {
  return (
    <PermissionGuard requiredPermission="pos.sales">
      <SalesPageContent />
    </PermissionGuard>
  )
}

function SalesPageContent() {
  const router = useRouter()
  const receiptRef = useRef<ReceiptRef>(null)
  const [products, setProducts] = useState<Product[]>([])
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([])
  const [cart, setCart] = useState<CartItem[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      // Check if coming from online order first
      const onlineHandoff = sessionStorage.getItem('pendingOnlineOrder')
      if (onlineHandoff) {
        const data = JSON.parse(onlineHandoff)
        // Do NOT remove here — the useEffect reads it too for context fields
        // Return the items so the cart is populated synchronously
        return (data.items || []) as CartItem[]
      }

      // Check if coming from quotation
      const quotationCart = sessionStorage.getItem('quotationCart')
      if (quotationCart) {
        const items = JSON.parse(quotationCart)
        sessionStorage.removeItem('quotationCart')
        return items
      }

      // Otherwise load active cart
      const saved = sessionStorage.getItem('activeCart')
      return saved ? JSON.parse(saved) : []
    } catch { return [] }
  })
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [categories, setCategories] = useState<string[]>([])
  const [cartDiscount, setCartDiscount] = useState<number>(() => {
    if (typeof window === 'undefined') return 0
    try {
      // Check if coming from quotation first
      const quotationDiscount = sessionStorage.getItem('quotationDiscount')
      if (quotationDiscount) {
        const discount = parseFloat(quotationDiscount)
        sessionStorage.removeItem('quotationDiscount') // Clear after loading
        return discount
      }
      
      // Otherwise load active discount
      const saved = sessionStorage.getItem('activeCartDiscount')
      return saved ? parseFloat(saved) : 0
    } catch { return 0 }
  })
  const [isWholesaleMode, setIsWholesaleMode] = useState(false)

  // Branch truth: hydrate the store (JWT-derived) if the sidebar hasn't yet,
  // and keep this page subscribed so a branch switch is reflected.
  useBranchHydration()
  const storeBranchId = useBranchStore(s => s.currentBranchId)

  // Branch the current cart was BUILT under. Set when recalling a held order
  // (the hold's original branch); null means "built here" (store branch).
  // The sale is attributed to this branch, so stock/price/cart always agree.
  const [heldBranchId, setHeldBranchId] = useState<string | null>(null)

  // ── Online order context ───────────────────────────────────────────────────
  // Set when this cart was opened via "Process in POS" from an online order.
  const [onlineOrderContext, setOnlineOrderContext] = useState<{
    onlineOrderId:   string
    reference:       string
    branchId:        string | null
    branchName:      string
    customerId:      string | null
    customerName:    string
    customerPhone:   string
    deliveryAddress: string
    orderNotes:      string
  } | null>(null)
  const [branchMismatch, setBranchMismatch] = useState(false)
  const [onlineCustomer, setOnlineCustomer] = useState<{ _id: string; name: string; phone: string } | null>(null)
  // Branch-level pricing config: pricingType drives the initial wholesale mode,
  // allowModeToggle controls whether the cashier can override it.
  const [branchPricingConfig, setBranchPricingConfig] = useState<{
    pricingType: 'retail' | 'wholesale'
    allowModeToggle: boolean
  }>({ pricingType: 'retail', allowModeToggle: true })
  const [loading, setLoading] = useState(true)
  const [userInfo, setUserInfo] = useState<{ shopName: string; name: string } | null>(null)
  const [shopSettings, setShopSettings] = useState<any>(null)
  const [activeBranch, setActiveBranch] = useState<{ name: string; phone?: string; address?: string; email?: string } | null>(null)
  const [isCartModalOpen, setIsCartModalOpen] = useState(false)
  const [showCompletionDialog, setShowCompletionDialog] = useState(false)
  const [lastSale, setLastSale] = useState<any>(null)
  const isOffline = useOffline()
  const cartRef = useRef<HTMLDivElement>(null)
  const productsRef = useRef<HTMLDivElement>(null)
  const productsRef2 = useRef<Product[]>([])
  const completeSaleButtonRef = useRef<HTMLButtonElement>(null)
  const quantityInputRefs = useRef<{ [key: string]: HTMLInputElement | null }>({})
  const discountInputRefs = useRef<{ [key: string]: HTMLInputElement | null }>({})
  const priceOverrideInputRefs = useRef<{ [key: string]: HTMLInputElement | null }>({})
  const validationTimerRef = useRef<{ [key: string]: ReturnType<typeof setTimeout> | null }>({})
  const searchInputRef = useRef<HTMLInputElement>(null)
  const productCardRefs = useRef<(HTMLDivElement | null)[]>([])
  
  // Track selected cart item index for keyboard navigation
  const [selectedCartIndex, setSelectedCartIndex] = useState<number>(-1)
  // Track highlighted product card index for arrow-key navigation from the search bar
  const [activeProductIndex, setActiveProductIndex] = useState<number>(-1)
  const [overrideItem, setOverrideItem] = useState<string | null>(null)
  const [overridePrice, setOverridePrice] = useState('')
  // Lot picker state
  const [lotPickerProduct, setLotPickerProduct] = useState<Product | null>(null)
  // Which multi-lot product groups are expanded in the cart
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  // Raw string values for quantity inputs while the user is typing.
  // Kept separate from cart state so mid-entry strings like "0." or "0.5"
  // don't immediately trigger validation / item removal.
  const [quantityDraftValues, setQuantityDraftValues] = useState<Record<string, string>>({})

  useEffect(() => { productsRef2.current = products }, [products])

  // Adjust selected index if it goes out of bounds
  useEffect(() => {
    // If selected index is out of bounds, adjust it
    if (selectedCartIndex >= cart.length && cart.length > 0) {
      setSelectedCartIndex(cart.length - 1)
    }
    // If cart becomes empty, reset selection
    if (cart.length === 0 && selectedCartIndex !== -1) {
      setSelectedCartIndex(-1)
    }
  }, [cart.length, selectedCartIndex])

  // Reset active product index when filtered results change
  useEffect(() => {
    setActiveProductIndex(-1)
  }, [filteredProducts])

  // Scroll highlighted product card into view
  useEffect(() => {
    if (activeProductIndex >= 0) {
      productCardRefs.current[activeProductIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeProductIndex])

  // ── Barcode Scanner ──────────────────────────────────────────────────────────
  function handleScanResult(result: ScanResult) {
    if (result.action === 'not_found' || !result.product) {
      toast.error(`Barcode not found: ${result.input.code}`)
      return
    }
    const local = productsRef2.current.find((p) => p._id === result.product._id) ?? result.product
    addToCart(local)
  }

  const { state: scannerState, lastResult, submitManual, enterEditing, exitEditing } =
    useBarcodeScanner({
      context: 'sales',
      onResult: handleScanResult,
    })

  useEffect(() => {
    sessionStorage.removeItem('sessionProducts')
    sessionStorage.removeItem('sessionProductsTs')
    fetchProducts()
    fetchUserInfo()
    initAutoSync()
    
    // Check if coming from online order handoff
    if (typeof window !== 'undefined') {
      const handoff = sessionStorage.getItem('pendingOnlineOrder')
      if (handoff) {
        try {
          const data = JSON.parse(handoff)
          sessionStorage.removeItem('pendingOnlineOrder')  // consume once
          setOnlineOrderContext(data)
          if (data.customerId) {
            fetch(`/api/customers/${data.customerId}`)
              .then(r => r.ok ? r.json() : null)
              .then(d => { if (d?.customer) setOnlineCustomer(d.customer) })
              .catch(() => {})
          }
        } catch { /* malformed handoff — ignore */ }
      }
    }

    // Check if coming from quotation
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      if (params.get('from') === 'quotation') {
        toast.success('Quotation items loaded! Review and proceed to payment.')
        // Clean up URL
        window.history.replaceState({}, '', '/dashboard/sales')
      }
    }
  }, [])

  // Re-fetch products when the tab regains focus so stock counts are fresh
  // after returning from the payment page. Only fires on actual visibility
  // change (tab switch / return from payment), NOT on every element focus.
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') {
        sessionStorage.removeItem('sessionProducts')
        sessionStorage.removeItem('sessionProductsTs')
        fetchProducts()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // Detect branch mismatch when online order context and store branch are both known
  useEffect(() => {
    if (onlineOrderContext?.branchId && storeBranchId) {
      setBranchMismatch(onlineOrderContext.branchId !== storeBranchId)
    } else {
      setBranchMismatch(false)
    }
  }, [onlineOrderContext?.branchId, storeBranchId])

  useEffect(() => {
    sessionStorage.setItem('activeCart', JSON.stringify(cart))
  }, [cart])

  useEffect(() => {
    sessionStorage.setItem('activeCartDiscount', String(cartDiscount))
  }, [cartDiscount])

  useEffect(() => {
    filterProducts()
  }, [search, categoryFilter, products])

  async function fetchProducts() {
    try {
      let prods: Product[] = []

      const cachedSessionProducts = sessionStorage.getItem('sessionProducts')
      if (cachedSessionProducts) {
        try {
          prods = JSON.parse(cachedSessionProducts)
          // Validate cache has the fields we need — bust if missing lotPrice/lotSize
          const hasRequiredFields = prods.length === 0 || (
            'images' in prods[0] &&
            'lotPrice' in prods[0]
          )
          if (prods.length > 0 && hasRequiredFields) {
            setProducts(prods)
            const cats = Array.from(new Set(prods.map((p: Product) => p.category))).sort()
            setCategories(cats as string[])
            setLoading(false)
            return
          }
          // Cache is stale — clear it and fetch fresh
          sessionStorage.removeItem('sessionProducts')
          sessionStorage.removeItem('sessionProductsTs')
          prods = []
        } catch (e) {
          console.error('Failed to parse session cache:', e)
        }
      } else if (cachedSessionProducts) {
        // Cache expired — clear it
        sessionStorage.removeItem('sessionProducts')
        sessionStorage.removeItem('sessionProductsTs')
      }

      if (isOnline()) {
        try {
          const controller = new AbortController()
          const timeoutId = setTimeout(() => controller.abort(), 10000)
          // Explicit branch from the store — the server honours this header
          // before the cookie, so the product list and stock numbers always
          // match the branch the cashier is actually in.
          const branchId = storeBranchId || useBranchStore.getState().currentBranchId
          const response = await fetch('/api/products', {
            signal: controller.signal,
            ...(branchId ? { headers: { 'X-Branch-Context': branchId } } : {}),
          })
          clearTimeout(timeoutId)

          if (response.ok) {
            const data = await response.json()
            prods = data.products || []
            const isDemo = prods.length > 0 && String(prods[0]._id).startsWith('demo_')
            if (!isDemo) {
              await cacheProducts(prods)
            }
            sessionStorage.setItem('sessionProducts', JSON.stringify(prods))
          } else {
            const cached = await getCachedProducts()
            prods = cached as Product[]
          }
        } catch (fetchError) {
          const cached = await getCachedProducts()
          prods = cached as Product[]
          if (prods.length === 0) {
            toast.warning('Network error. No cached products available.')
          }
        }
      } else {
        const cached = await getCachedProducts()
        prods = cached as Product[]
        if (prods.length === 0) {
          toast.warning('You are offline and no products are cached. Please go online to load products.')
        }
      }

      setProducts(prods)
      const cats = Array.from(new Set(prods.map((p: Product) => p.category))).sort()
      setCategories(cats as string[])
    } catch (error) {
      try {
        const cached = await getCachedProducts()
        setProducts(cached as Product[])
        const cats = Array.from(new Set((cached as Product[]).map((p: Product) => p.category))).sort()
        setCategories(cats as string[])
        if ((cached as Product[]).length > 0) {
          toast.warning('Loaded products from cache')
        } else {
          toast.error('No products available. Please go online and refresh.')
        }
      } catch {
        toast.error('Failed to load products. Please refresh the page.')
      }
    } finally {
      setLoading(false)
    }
  }

  async function fetchUserInfo() {
    try {
      const response = await fetch('/api/auth/me')
      if (response.ok) {
        const data = await response.json()
        setUserInfo({
          shopName: data.user.shopName || 'Shop',
          name: data.user.name || 'Cashier',
        })
      } else {
        setUserInfo({ shopName: 'Shop', name: 'Cashier' })
      }
    } catch {
      setUserInfo({ shopName: 'Shop', name: 'Cashier' })
    }
    
    // Fetch shop settings
    try {
      const res = await fetch('/api/settings')
      if (res.ok) {
        const data = await res.json()
        setShopSettings(data.settings)
      }
    } catch {
      // Ignore errors
    }
    // Branch details for receipt + pricing — from the STORE (offline-capable,
    // consistent), with a fetch fallback only when the store has no branch.
    try {
      const store = useBranchStore.getState()
      const branch = store.branches.find(b => b._id === store.currentBranchId)
      if (branch) {
        const phones = (branch.phones || []).filter((p: string) => p.trim())
        const emails = (branch.emails || []).filter((e: string) => e.trim())
        setActiveBranch({
          name: branch.name,
          phone: phones.length > 0 ? phones.join(' / ') : (branch.phone || ''),
          address: branch.address || '',
          email: emails.length > 0 ? emails.join(' / ') : (branch.email || ''),
        })
        // Apply branch-level pricing defaults
        const pricingType: 'retail' | 'wholesale' = branch.pricingType ?? 'retail'
        const allowModeToggle: boolean = branch.allowModeToggle ?? true
        setBranchPricingConfig({ pricingType, allowModeToggle })
        setIsWholesaleMode(pricingType === 'wholesale')
      } else {
        // Store not hydrated yet (rare) — fall back to the cookie branch
        const branchId = document.cookie
          .split('; ')
          .find(row => row.startsWith('selected_branch='))
          ?.split('=')[1]
        if (branchId) {
          const res = await fetch(`/api/branches/${branchId}`)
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
            const pricingType: 'retail' | 'wholesale' = data.branch.pricingType ?? 'retail'
            const allowModeToggle: boolean = data.branch.allowModeToggle ?? true
            setBranchPricingConfig({ pricingType, allowModeToggle })
            setIsWholesaleMode(pricingType === 'wholesale')
          }
        }
      }
    } catch {
      // Ignore errors
    }
    // Cache customers to IndexedDB so the payment page can search them offline.
    // Runs silently on mount — errors are non-fatal.
    try {
      const res = await fetch('/api/customers')
      if (res.ok) {
        const data = await res.json()
        await cacheCustomers(data.customers || []).catch(() => {})
      }
    } catch {
      // Ignore — customers will be available from a previous cache
    }
  }

  function filterProducts() {
    let filtered = products
    
    // Filter by category first
    if (categoryFilter !== 'all') {
      filtered = filtered.filter((p) => p.category === categoryFilter)
    }
    
    // Smart multi-word search
    if (search) {
      // Split search into individual words and clean them
      const searchTerms = search
        .toLowerCase()
        .trim()
        .split(/\s+/)  // Split by one or more spaces
        .filter(term => term.length > 0)  // Remove empty strings
      
      if (searchTerms.length > 0) {
        filtered = filtered.filter((p) => {
          // Combine all searchable fields into one string
          const combinedFields = [
            p.productName,
            p.brand,
            p.model,
            p.variant,
            p.category,
          ]
            .filter(Boolean)  // Remove undefined/null
            .join(' ')  // Join with space
            .toLowerCase()
          
          // Check if ALL search terms exist somewhere in the combined string
          return searchTerms.every(term => combinedFields.includes(term))
        })
      }
    }
    
    setFilteredProducts(filtered)
  }

  function addToCart(product: Product) {
    // Blur any focused input to prevent scanner keystrokes from leaking into fields
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }

    if (product.stock <= 0) {
      toast.error('Product out of stock')
      return
    }

    // Lot-tracked products: open the picker modal instead of adding directly
    if (product.trackLots) {
      setLotPickerProduct(product)
      // Clear search so the lot picker opens with a clean state
      setSearch('')
      setActiveProductIndex(-1)
      return
    }

    setCart((prevCart) => {
      const existingItemIndex = prevCart.findIndex((item) => item.productId === product._id)
      if (existingItemIndex !== -1) {
        const existingItem = prevCart[existingItemIndex]
        if (existingItem.quantity >= product.stock) {
          toast.error('Not enough stock')
          return prevCart
        }
        setSelectedCartIndex(existingItemIndex)
        return prevCart.map((item) =>
          item.productId === product._id
            ? { ...item, quantity: item.quantity + 1 }
            : item
        )
      }
      setSelectedCartIndex(prevCart.length)
      const priceToUse = isWholesaleMode && product.wholeSale > 0 ? product.wholeSale : product.sellingPrice
      return [
        ...prevCart,
        {
          productId: product._id,
          productName: product.productName,
          brand: product.brand,
          model: product.model,
          variant: product.variant,
          sellingPrice: priceToUse,
          quantity: 1,
          discount: 0,
        },
      ]
    })

    // Clear search bar and product highlight after adding
    setSearch('')
    setActiveProductIndex(-1)
    // Return focus to search input so the cashier can type the next item immediately
    setTimeout(() => searchInputRef.current?.focus(), 0)
  }

  // Called by LotPickerModal with a single CartItem carrying lotBreakdown
  function addToCartWithLots(item: CartItem) {
    setLotPickerProduct(null)
    setCart(prevCart => {
      // Only merge with an existing item if it has the same productId AND the
      // same sell mode (both boxes or both pieces). Mixed modes go on separate rows
      // to avoid quantity/price corruption.
      const existingIdx = prevCart.findIndex(
        c => c.productId === item.productId && !!c.soldInBoxes === !!item.soldInBoxes
      )
      if (existingIdx !== -1) {
        // Merge: add quantities, merge lot breakdowns
        return prevCart.map((c, i) => {
          if (i !== existingIdx) return c
          const existing = c.lotBreakdown || []
          const incoming = item.lotBreakdown || []
          // Merge by batchId
          const merged = [...existing]
          for (const lot of incoming) {
            const idx = merged.findIndex(l => l.batchId === lot.batchId)
            if (idx !== -1) {
              merged[idx] = { ...merged[idx], quantity: merged[idx].quantity + lot.quantity }
            } else {
              merged.push(lot)
            }
          }
          // Preserve box-mode metadata from incoming item if set
          return {
            ...c,
            quantity: c.quantity + item.quantity,
            lotBreakdown: merged,
            ...(item.soldInBoxes && {
              soldInBoxes: true,
              boxSize: item.boxSize,
              boxUnit: item.boxUnit,
            }),
          }
        })
      }
      setSelectedCartIndex(prevCart.length)
      return [...prevCart, item]
    })
  }

  // Keyboard shortcuts for quantity management and cart navigation
  useEffect(() => {
    function handleGlobalKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      
      // ── DIALOG CHECK: Don't intercept keys when dialog is open ──────────────
      // Check if target is inside a dialog OR if any dialog is currently open
      if (
        target.closest('[role="dialog"]') || 
        document.querySelector('[role="dialog"][data-state="open"]')
      ) {
        return // Let dialog handle its own keyboard navigation
      }
      
      // Check if any input, textarea, or select is focused
      const isTypingInField = 
        target.tagName === 'INPUT' || 
        target.tagName === 'TEXTAREA' || 
        target.tagName === 'SELECT'

      const selectedItem = selectedCartIndex >= 0 && selectedCartIndex < cart.length 
        ? cart[selectedCartIndex] 
        : null

      // Tab - move between cart section and Complete Sale button
      if (e.key === 'Tab') {
        // If Complete Sale button is focused, execute the sale (Tab = Enter on this button)
        if (target === completeSaleButtonRef.current) {
          e.preventDefault()
          completeSale()
          return
        }
        
        // If in cart section (or anywhere else), focus Complete Sale button
        if (cart.length > 0) {
          e.preventDefault()
          if (isTypingInField) {
            (target as HTMLInputElement).blur()
          }
          completeSaleButtonRef.current?.focus()
          return
        }
      }

      // Arrow Up - navigate to previous cart item (works everywhere, even in inputs)
      if (e.key === 'ArrowUp') {
        // If search is focused, let the search input's own keyDown handler manage this
        if (document.activeElement === searchInputRef.current) return
        e.preventDefault() // Prevent default increment in number inputs
        if (isTypingInField) {
          // Blur the input first
          (target as HTMLInputElement).blur()
        }
        if (cart.length > 0) {
          setSelectedCartIndex(prev => {
            const newIndex = prev <= 0 ? cart.length - 1 : prev - 1
            return newIndex
          })
        }
        return
      }

      // Arrow Down - navigate to next cart item (works everywhere, even in inputs)
      if (e.key === 'ArrowDown') {
        // If search is focused, let the search input's own keyDown handler manage this
        if (document.activeElement === searchInputRef.current) return
        e.preventDefault() // Prevent default decrement in number inputs
        if (isTypingInField) {
          // Blur the input first
          (target as HTMLInputElement).blur()
        }
        if (cart.length > 0) {
          setSelectedCartIndex(prev => {
            const newIndex = prev >= cart.length - 1 ? 0 : prev + 1
            return newIndex
          })
        }
        return
      }

      // Q key - focus selected item's quantity (works everywhere)
      if (e.key === 'q' || e.key === 'Q') {
        if (!isTypingInField) {
          e.preventDefault()
          if (selectedItem) {
            const input = quantityInputRefs.current[selectedItem.productId]
            if (input) {
              input.focus()
              input.select()
            }
          }
        }
        return
      }

      // D key - focus selected item's discount (works everywhere)
      if (e.key === 'd' || e.key === 'D') {
        if (!isTypingInField) {
          e.preventDefault()
          if (selectedItem) {
            const input = discountInputRefs.current[selectedItem.productId]
            if (input) {
              input.focus()
              input.select()
            }
          }
        }
        return
      }

      // P key - enter price override for selected item (works everywhere)
      if (e.key === 'p' || e.key === 'P') {
        if (!isTypingInField) {
          e.preventDefault()
          if (selectedItem) {
            setOverrideItem(selectedItem.productId)
            setOverridePrice(String(selectedItem.sellingPrice))
            // Focus the price override input on next render
            setTimeout(() => {
              const input = priceOverrideInputRefs.current[selectedItem.productId]
              if (input) {
                input.focus()
                input.select()
              }
            }, 0)
          }
        }
        return
      }

      // Enter - context-dependent behavior
      if (e.key === 'Enter') {
        // If in an input field, blur it and return to cart navigation
        if (isTypingInField) {
          e.preventDefault()
          ;(target as HTMLInputElement).blur()
          return
        }
        
        // If not in input and cart has items, focus Complete Sale button
        if (!isTypingInField && cart.length > 0) {
          e.preventDefault()
          completeSaleButtonRef.current?.focus()
          return
        }
      }

      // Escape - blur input without committing changes
      if (e.key === 'Escape' && isTypingInField) {
        e.preventDefault()
        ;(target as HTMLInputElement).blur()
        return
      }

      // Block remaining shortcuts when typing in a field
      if (isTypingInField) {
        return
      }

      // + or = key - increment quantity
      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        if (selectedItem) {
          const product = products.find(p => p._id === selectedItem.productId)
          if (product && selectedItem.quantity < product.stock) {
            updateQuantity(selectedItem.productId, selectedItem.quantity + 1)
          } else {
            toast.error('Not enough stock')
          }
        }
        return
      }

      // - key - decrement quantity
      if (e.key === '-') {
        e.preventDefault()
        if (selectedItem) {
          updateQuantity(selectedItem.productId, selectedItem.quantity - 1)
        }
        return
      }

      // Delete - remove selected item
      if (e.key === 'Delete') {
        e.preventDefault()
        if (selectedItem) {
          removeFromCart(selectedItem.productId)
          toast.info('Item removed from cart')
        }
        return
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [cart, products, selectedCartIndex])

  function updateQuantity(productId: string, quantity: number) {
    if (quantity <= 0) {
      removeFromCart(productId)
      return
    }
    
    // Clear existing validation timer for this product
    if (validationTimerRef.current[productId]) {
      clearTimeout(validationTimerRef.current[productId]!)
    }
    
    // Update cart immediately (optimistic update)
    setCart((prevCart) =>
      prevCart.map((item) =>
        item.productId === productId ? { ...item, quantity } : item
      )
    )
    
    // Debounced validation - only validate after 1 second of no typing
    validationTimerRef.current[productId] = setTimeout(() => {
      const product = products.find((p) => p._id === productId)
      if (product && quantity > product.stock) {
        toast.error('Not enough stock')
        // Revert to max available stock
        setCart((prevCart) =>
          prevCart.map((item) =>
            item.productId === productId ? { ...item, quantity: product.stock } : item
          )
        )
      }
      validationTimerRef.current[productId] = null
    }, 1000)
  }
  
  // Cleanup validation timers on unmount
  useEffect(() => {
    return () => {
      Object.values(validationTimerRef.current).forEach(timer => {
        if (timer) clearTimeout(timer)
      })
    }
  }, [])

  function updateDiscount(productId: string, discount: number) {
    setCart((prevCart) =>
      prevCart.map((item) =>
        item.productId === productId ? { ...item, discount } : item
      )
    )
  }

  function applyPriceOverride(productId: string) {
    const price = parseFloat(overridePrice)
    if (isNaN(price) || price < 0) { 
      toast.error('Invalid price')
      return 
    }
    setCart((prevCart) =>
      prevCart.map((item) =>
        item.productId === productId 
          ? { ...item, sellingPrice: price } 
          : item
      )
    )
    setOverrideItem(null)
    setOverridePrice('')
    toast.success('Price updated')
  }

  function removeFromCart(idOrBatchId: string) {
    setCart((prevCart) => prevCart.filter(
      (item) => item.productId !== idOrBatchId
    ))
    // Drop any pending draft for this item
    setQuantityDraftValues(prev => {
      const next = { ...prev }
      delete next[idOrBatchId]
      return next
    })
  }

  function scrollToCart() {
    // On mobile, open the cart modal instead of scrolling
    if (window.innerWidth < 768) { // md breakpoint
      setIsCartModalOpen(true)
    } else {
      cartRef.current?.scrollIntoView({ behavior: 'auto' })
    }
  }

  function scrollToTop() {
    productsRef.current?.scrollIntoView({ behavior: 'auto' })
  }

  function completeSale() {
    if (cart.length === 0) {
      toast.error('Cart is empty')
      return
    }
    // Save cart to session storage and navigate to payment page
    // Branch from the STORE (single client truth) — captured here so the
    // payment page and the sale POST always attribute the sale to the branch
    // the cart was actually built under. A branch details snapshot rides
    // along so the receipt prints correctly even fully offline.
    // Branch for this sale: the branch the cart was BUILT under (held order's
    // original branch if recalled, else the store's current branch). This is
    // the single stamp that flows to the payment page and the sale POST.
    const branchForSale = heldBranchId || useBranchStore.getState().currentBranchId
    const storeBranch = useBranchStore
      .getState()
      .branches.find(b => b._id === branchForSale)
    const branchSnapshot = storeBranch
      ? {
          name: storeBranch.name,
          phone: storeBranch.phone || (storeBranch.phones || []).filter((p: string) => p.trim()).join(' / '),
          address: storeBranch.address || '',
          email: storeBranch.email || (storeBranch.emails || []).filter((e: string) => e.trim()).join(' / '),
        }
      : null

    // Generate a one-time idempotency key for this cart submission.
    // The API will reject any second POST that carries the same key so
    // double-submits (network retry, page refresh) cannot create duplicates.
    const idempotencyKey = crypto.randomUUID()

    sessionStorage.setItem('pendingSale', JSON.stringify({
      cart,
      cartDiscount,
      saleEndpoint: '/api/sales',
      returnUrl: '/dashboard/sales',
      saleType: isWholesaleMode ? 'wholesale' : 'retail',
      branchId: branchForSale
        || document.cookie.split('; ').find(r => r.startsWith('selected_branch='))?.split('=')[1]
        || null,
      branch: branchSnapshot,
      idempotencyKey,
      // Online order fields — null for walk-in sales
      onlineOrderId: onlineOrderContext?.onlineOrderId || null,
      source:        onlineOrderContext ? 'online' : 'pos',
      customerId:    onlineCustomer?._id || null,
      customerName:  onlineCustomer?.name || '',
    }))
    router.push('/dashboard/sales/payment')
  }

  function handlePaymentComplete(saleData: any) {
    setLastSale(saleData)
    setShowCompletionDialog(true)
    // Clear cart
    setCart([])
    setCartDiscount(0)
    setHeldBranchId(null)
    setOnlineOrderContext(null)
    setOnlineCustomer(null)
    sessionStorage.removeItem('activeCart')
    sessionStorage.removeItem('activeCartDiscount')
  }

  function handleMakeNewSale() {
    setShowCompletionDialog(false)
    setLastSale(null)
    // Refresh products to get updated stock
    sessionStorage.removeItem('sessionProducts')
    sessionStorage.removeItem('sessionProductsTs')
    fetchProducts()
  }

  // Handle Enter key on Complete Sale button
  function handleCompleteSaleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      completeSale()
    }
  }

  // Hold current sale for later
  function holdSale() {
    if (cart.length === 0) {
      toast.error('Cart is empty')
      return
    }

    const held = JSON.parse(localStorage.getItem('heldOrders') || '[]')
    held.push({
      id: `hold-${Date.now()}`,
      cart,
      cartDiscount,
      // Stamp the branch the cart was built under — the stock/price data
      // belongs to THIS branch. On recall we can detect a branch mismatch
      // and on completion the sale is attributed here, not wherever we are now.
      branchId: heldBranchId || useBranchStore.getState().currentBranchId,
      heldAt: new Date().toISOString(),
    })
    localStorage.setItem('heldOrders', JSON.stringify(held))

    // Dispatch custom event to notify HeldOrders component
    window.dispatchEvent(new Event('heldOrderUpdated'))

    // Clear the cart
    setCart([])
    setCartDiscount(0)
    setHeldBranchId(null)
    sessionStorage.removeItem('activeCart')
    sessionStorage.removeItem('activeCartDiscount')

    toast.success('Sale held. Click "Held Orders" to recall.')
  }

  const subtotal = cart.reduce(
    (sum, item) => sum + item.sellingPrice * item.quantity - item.discount,
    0
  )
  const total = subtotal - cartDiscount

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[calc(100vh-200px)]">
        <Card className="w-full max-w-md">
          <CardContent className="pt-6">
            <div className="text-center space-y-4">
              <div className="mx-auto w-16 h-16 rounded-full bg-emerald-50 flex items-center justify-center">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className="animate-pulse">
                  <path d="M8 10V7a4 4 0 0 1 8 0v3" stroke="#059669" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  <path d="M5 10h14l-1.5 9.5a2 2 0 0 1-2 1.5H8.5a2 2 0 0 1-2-1.5L5 10z" fill="#d1fae5" stroke="#059669" strokeWidth="2" strokeLinejoin="round"/>
                </svg>
              </div>
              <div>
                <h3 className="font-semibold text-lg">Loading Products</h3>
                <p className="text-sm text-muted-foreground">Please wait while we fetch your inventory...</p>
              </div>
              <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
                <div className="bg-primary h-full rounded-full animate-pulse" style={{ width: '60%' }}></div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 h-[calc(100vh-200px)]">
        {/* Left Panel - Products */}
        <div className="md:col-span-2 flex flex-col space-y-4" ref={productsRef}>
          {isOffline && (
            <Alert className="bg-yellow-50 border-yellow-200">
              <AlertCircle className="h-4 w-4 text-yellow-600" />
              <AlertDescription className="text-yellow-700">
                You are offline. Sales will be saved locally and synced when you reconnect.
              </AlertDescription>
            </Alert>
          )}

          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-3xl font-bold">Make Sale</h1>
              <p className="text-muted-foreground">Search and add products to cart</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="hidden md:block text-xs text-muted-foreground bg-gray-50 px-3 py-1.5 rounded-lg border">
                <span className="font-semibold">Search:</span> <kbd className="px-1.5 py-0.5 bg-white border rounded">↑↓</kbd> pick product • <kbd className="px-1.5 py-0.5 bg-white border rounded">Enter</kbd> add &nbsp;|&nbsp; <span className="font-semibold">Cart:</span> <kbd className="px-1.5 py-0.5 bg-white border rounded">↑↓</kbd> select • <kbd className="px-1.5 py-0.5 bg-white border rounded">Tab</kbd> checkout • <kbd className="px-1.5 py-0.5 bg-white border rounded">Q</kbd> qty • <kbd className="px-1.5 py-0.5 bg-white border rounded">D</kbd> disc • <kbd className="px-1.5 py-0.5 bg-white border rounded">+/-</kbd> adjust • <kbd className="px-1.5 py-0.5 bg-white border rounded">Del</kbd> remove
              </div>
              <HeldOrders onRecall={(order) => {
                setCart(order.cart)
                setCartDiscount(order.cartDiscount)
                // Remember the branch this order was held under — the cart's
                // stock/price data belongs to it, and the completed sale must
                // be attributed there.
                const heldUnder = (order as any).branchId || null
                setHeldBranchId(heldUnder)
                if (heldUnder && heldUnder !== storeBranchId) {
                  const heldName = useBranchStore
                    .getState()
                    .branches.find(b => b._id === heldUnder)?.name || 'another branch'
                  toast.warning(
                    `This order was held at ${heldName}. You're currently at a different branch — the sale will still be attributed to ${heldName}. Verify stock there before completing.`,
                    { duration: 8000 }
                  )
                }
              }} />
            </div>
          </div>

          {/* Search and Filter */}
          <div className="flex gap-2 sticky top-0 bg-white z-30 pb-4">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground" size={20} />
              <Input
                ref={searchInputRef}
                placeholder="Search by name, brand, model, variant..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onFocus={enterEditing}
                onBlur={exitEditing}
                className="pl-10"
                onKeyDown={(e) => {
                  if (filteredProducts.length === 0) return
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setActiveProductIndex(prev =>
                      prev >= filteredProducts.length - 1 ? 0 : prev + 1
                    )
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setActiveProductIndex(prev =>
                      prev <= 0 ? filteredProducts.length - 1 : prev - 1
                    )
                  } else if (e.key === 'Enter' && activeProductIndex >= 0) {
                    e.preventDefault()
                    addToCart(filteredProducts[activeProductIndex])
                  } else if (e.key === 'Escape') {
                    setActiveProductIndex(-1)
                  }
                }}
              />
            </div>
            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categories.map((cat) => (
                  <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Wholesale Toggle - hidden when branch locks the pricing mode */}
            {branchPricingConfig.allowModeToggle ? (
              <button
                type="button"
                onClick={() => setIsWholesaleMode(!isWholesaleMode)}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border transition-all ${
                  isWholesaleMode
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'
                }`}
                title={isWholesaleMode ? 'Switch to Retail' : 'Switch to Wholesale'}
              >
                <span className="text-sm font-semibold">{isWholesaleMode ? 'W' : 'R'}</span>
                <div className={`w-7 h-4 rounded-full transition-colors ${
                  isWholesaleMode ? 'bg-blue-700' : 'bg-gray-300'
                } relative`}>
                  <div className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                    isWholesaleMode ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`} />
                </div>
              </button>
            ) : (
              /* Locked badge — shows enforced pricing type, no click */
              <div
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border cursor-default select-none ${
                  isWholesaleMode
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : 'bg-gray-50 text-gray-600 border-gray-200'
                }`}
                title={`${isWholesaleMode ? 'Wholesale' : 'Retail'} mode — locked by branch settings`}
              >
                <span className="text-sm font-semibold">{isWholesaleMode ? 'W' : 'R'}</span>
                <svg width="10" height="12" viewBox="0 0 10 12" fill="none" className="opacity-60">
                  <rect x="1" y="5" width="8" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.4"/>
                  <path d="M3 5V3.5a2 2 0 1 1 4 0V5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
                </svg>
              </div>
            )}
          </div>

          {/* Manual barcode entry */}
          <div className="flex gap-2">
            <div className="flex-1">
              <ManualBarcodeEntry
                onSubmit={submitManual}
                onFocus={enterEditing}
                onBlur={exitEditing}
              />
            </div>
            {/* Integrated Camera Scanner - Mobile/Tablet Only */}
            <div className="md:hidden">
              <IntegratedCameraScanner
                onScan={submitManual}
                cart={cart}
                cartDiscount={cartDiscount}
                onUpdateQuantity={updateQuantity}
                onUpdateDiscount={updateDiscount}
                onRemoveFromCart={removeFromCart}
                onUpdateCartDiscount={setCartDiscount}
                onCompleteSale={completeSale}
                onEnterEditing={enterEditing}
                onExitEditing={exitEditing}
              />
            </div>
          </div>

          {/* Products Grid */}
          <div className="flex-1 overflow-y-auto">
            {filteredProducts.length === 0 ? (
              <div className="flex items-center justify-center h-full text-muted-foreground">
                No products found
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredProducts.map((product, idx) => (
                  <Card
                    key={product._id}
                    ref={(el) => { productCardRefs.current[idx] = el }}
                    className={`hover:shadow-md transition-all cursor-pointer ${
                      activeProductIndex === idx
                        ? 'ring-2 ring-blue-500 bg-blue-50 border-blue-300'
                        : product.trackLots
                        ? 'hover:ring-2 hover:ring-blue-400'
                        : 'hover:ring-2 hover:ring-green-500'
                    }`}
                    onClick={() => addToCart(product)}
                  >
                    <CardContent className="p-3 flex gap-3 items-center">
                      <ProductImage
                        src={product.images?.[0]}
                        alt={formatProductName(product)}
                        size="md"
                        className="shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1">
                          <p className="font-semibold text-sm truncate leading-tight">
                            {formatProductName(product)}
                          </p>
                          {product.trackLots && (
                            <span title="Lot tracked — picker will open" className="inline-flex">
                              <Layers size={11} className="text-blue-500 shrink-0" />
                            </span>
                          )}
                        </div>
                        {product.model && (
                          <p className="text-xs text-muted-foreground truncate">{product.model}</p>
                        )}
                        <div className="flex items-center justify-between mt-1">
                          <p className="text-sm font-bold text-primary">
                            KSh {(isWholesaleMode && product.wholeSale > 0 ? product.wholeSale : product.sellingPrice).toLocaleString()}
                            {isWholesaleMode && product.wholeSale > 0 && (
                              <span className="ml-1 text-xs text-muted-foreground line-through">
                                {product.sellingPrice.toLocaleString()}
                              </span>
                            )}
                          </p>
                          <Badge
                            variant={product.stock > 0 ? 'default' : 'destructive'}
                            className={`text-[10px] px-1.5 py-0 ${product.trackLots && product.stock > 0 ? 'bg-blue-100 text-blue-800 hover:bg-blue-100 border-0' : ''}`}
                          >
                            {product.stock > 0 ? `${product.stock}` : '0'}
                            {product.trackLots && product.lotUnit && (
                              <span className="ml-0.5 opacity-75">{product.lotUnit}</span>
                            )}
                          </Badge>
                        </div>
                      </div>
                      <span className={`text-xl font-bold shrink-0 ${product.trackLots ? 'text-blue-500' : 'text-green-600'}`}>
                        {product.trackLots ? <Layers size={18} /> : '+'}
                      </span>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Panel - Cart */}
        <div className="flex flex-col space-y-4 md:pb-0 pb-32" ref={cartRef}>
          <Card className="flex flex-col">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-100">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M8 10V7a4 4 0 0 1 8 0v3" stroke="#059669" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                      <path d="M5 10h14l-1.5 9.5a2 2 0 0 1-2 1.5H8.5a2 2 0 0 1-2-1.5L5 10z" fill="#d1fae5" stroke="#059669" strokeWidth="2" strokeLinejoin="round"/>
                    </svg>
                  </span>
                  Cart ({cart.length})
                </CardTitle>
                {cart.length > 0 && (
                  <Button size="sm" variant="outline" onClick={scrollToTop} className="lg:hidden">
                    Add More Items
                  </Button>
                )}
              </div>
            </CardHeader>
            {/* ── Online Order banner ─────────────────────────────────── */}
            {onlineOrderContext && (
              <div className="px-4 pb-2 space-y-2">
                <div className="flex items-center justify-between gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShoppingCart size={14} className="text-blue-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-blue-800 truncate">
                        Online Order · {onlineOrderContext.reference}
                      </p>
                      <p className="text-[10px] text-blue-600 truncate">
                        {onlineOrderContext.customerName}
                        {onlineOrderContext.deliveryAddress && ` — ${onlineOrderContext.deliveryAddress}`}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setOnlineOrderContext(null); setOnlineCustomer(null); setBranchMismatch(false) }}
                    className="shrink-0 text-blue-400 hover:text-blue-700 transition-colors"
                    title="Detach online order link"
                  >
                    <X size={14} />
                  </button>
                </div>
                {branchMismatch && (
                  <Alert className="py-2 border-amber-200 bg-amber-50">
                    <AlertCircle size={14} className="text-amber-600" />
                    <AlertDescription className="text-xs text-amber-700 ml-1">
                      Order was for <strong>{onlineOrderContext.branchName}</strong> but you are on a different branch.
                      Stock will be deducted from your active branch.
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )}
            <CardContent className="max-h-[400px] overflow-y-auto space-y-3">
              {cart.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">Cart is empty</p>
              ) : (
                cart.map((item, index) => {
                  const hasLots    = item.lotBreakdown && item.lotBreakdown.length > 0
                  const isExpanded = expandedGroups.has(item.productId)

                  return (
                  <div
                    key={item.productId}
                    className={`border rounded-lg p-2.5 flex gap-2.5 transition-all ${
                      selectedCartIndex === index
                        ? 'ring-2 ring-blue-500 bg-blue-50 border-blue-300'
                        : 'hover:bg-gray-50'
                    }`}
                    onClick={() => setSelectedCartIndex(index)}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-start">
                        <div className="min-w-0 pr-1">
                          <p className="font-medium text-sm truncate leading-tight">
                            {formatProductName(item)}
                          </p>
                          {hasLots && (
                            <div className="flex items-center gap-1 mt-0.5">
                              <Layers size={10} className="text-blue-400 shrink-0" />
                              <span className="text-[10px] text-blue-600 font-medium">
                                {item.lotBreakdown!.length} lot{item.lotBreakdown!.length !== 1 ? 's' : ''}
                              </span>
                              {item.soldInBoxes && (
                                <span className="text-[10px] text-orange-500 font-medium ml-0.5">
                                  · {item.quantity} {item.boxUnit ?? 'box'}{item.quantity !== 1 ? 'es' : ''}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 w-6 p-0 shrink-0"
                          onClick={(e) => {
                            e.stopPropagation()
                            removeFromCart(item.productId)
                          }}
                        >
                          <X size={14} />
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        KSh {item.sellingPrice.toLocaleString()} {item.soldInBoxes ? `per ${item.boxUnit ?? 'box'}` : 'each'}
                      </p>
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 w-6 p-0"
                          onClick={(e) => {
                            e.stopPropagation()
                            updateQuantity(item.productId, item.quantity - 1)
                          }}
                        >
                          <Minus size={12} />
                        </Button>
                        <Input
                          ref={(el) => {
                            quantityInputRefs.current[item.productId] = el
                          }}
                          type="number"
                          step="any"
                          value={quantityDraftValues[item.productId] ?? String(item.quantity)}
                          onChange={(e) => {
                            // Store the raw string — don't call updateQuantity yet.
                            // This lets "0", "0.", "0.5" all coexist without
                            // triggering premature item removal.
                            setQuantityDraftValues(prev => ({ ...prev, [item.productId]: e.target.value }))
                          }}
                          onFocus={(e) => {
                            // Seed the draft with the current numeric value so the
                            // field is pre-populated and can be edited freely.
                            setQuantityDraftValues(prev => ({ ...prev, [item.productId]: String(item.quantity) }))
                            e.target.select()
                          }}
                          onBlur={() => {
                            const raw = quantityDraftValues[item.productId]
                            const parsed = raw !== undefined ? parseFloat(raw) : NaN
                            // Commit: valid positive number → update; anything else → revert to current
                            if (!isNaN(parsed) && parsed > 0) {
                              updateQuantity(item.productId, parsed)
                            }
                            // Clear the draft so the input shows the live cart value again
                            setQuantityDraftValues(prev => {
                              const next = { ...prev }
                              delete next[item.productId]
                              return next
                            })
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-10 h-6 text-center text-xs p-0 quantity-input"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 w-6 p-0"
                          onClick={(e) => {
                            e.stopPropagation()
                            updateQuantity(item.productId, item.quantity + 1)
                          }}
                        >
                          <Plus size={12} />
                        </Button>
                        <Input
                          ref={(el) => {
                            discountInputRefs.current[item.productId] = el
                          }}
                          type="number"
                          placeholder="Disc."
                          value={item.discount || ''}
                          onChange={(e) => updateDiscount(item.productId, parseFloat(e.target.value) || 0)}
                          onFocus={(e) => e.target.select()}
                          onClick={(e) => e.stopPropagation()}
                          className="w-16 h-6 text-xs discount-input"
                        />
                        {overrideItem === item.productId ? (
                          <div className="flex items-center gap-1 ml-auto">
                            <Input
                              ref={(el) => {
                                priceOverrideInputRefs.current[item.productId] = el
                              }}
                              type="number"
                              value={overridePrice}
                              onChange={(e) => setOverridePrice(e.target.value)}
                              className="w-20 text-xs border border-green-400 rounded px-1 py-0.5"
                              placeholder="Price per unit"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') applyPriceOverride(item.productId)
                                if (e.key === 'Escape') setOverrideItem(null)
                              }}
                              onClick={(e) => e.stopPropagation()}
                            />
                            <button
                              onClick={() => applyPriceOverride(item.productId)}
                              className="text-xs text-green-600 font-semibold hover:text-green-700"
                            >
                              OK
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              setOverrideItem(item.productId)
                              setOverridePrice(String(item.sellingPrice))
                            }}
                            className="text-xs font-semibold ml-auto whitespace-nowrap text-gray-900 hover:text-blue-600 cursor-pointer"
                          >
                            KSh {(item.sellingPrice * item.quantity - item.discount).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          </button>
                        )}
                        {/* Chevron — only for lot items */}
                        {hasLots && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setExpandedGroups(prev => {
                                const next = new Set(prev)
                                next.has(item.productId) ? next.delete(item.productId) : next.add(item.productId)
                                return next
                              })
                            }}
                            className="text-muted-foreground hover:text-foreground ml-0.5"
                          >
                            {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </button>
                        )}
                      </div>
                      {/* Lot breakdown — read-only, collapsible */}
                      {hasLots && isExpanded && (
                        <div className="mt-1.5 pt-1.5 border-t border-dashed space-y-0.5">
                          {item.lotBreakdown!.map(lot => (
                            <div key={lot.batchId} className="flex items-center gap-1 text-[10px] text-muted-foreground pl-1">
                              <Layers size={9} className="text-blue-300 shrink-0" />
                              <span className="text-blue-600 font-medium">{lot.lotLabel}</span>
                              <span className="ml-auto">
                                {lot.quantity}
                                {item.soldInBoxes && item.boxSize && item.boxSize > 1 && (
                                  <span className="ml-0.5 opacity-60">pcs</span>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  )
                })
              )}
            </CardContent>
          </Card>

          {/* Summary and Checkout */}
          <Card>
            <CardContent className="p-4 space-y-3">
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span>Subtotal:</span>
                  <span className="font-medium">KSh {subtotal.toLocaleString()}</span>
                </div>
                <div className="flex gap-2">
                  <Label htmlFor="discount" className="text-sm">Cart Discount:</Label>
                  <Input
                    id="discount"
                    type="number"
                    placeholder="Discount"
                    value={cartDiscount || ''}
                    onChange={(e) => setCartDiscount(parseFloat(e.target.value) || 0)}
                    onFocus={(e) => e.target.select()}
                    className="h-8 w-24"
                  />
                </div>
                <Separator />
                <div className="flex justify-between text-lg font-bold">
                  <span>Total:</span>
                  <span className="text-primary">KSh {Math.max(0, total).toLocaleString()}</span>
                </div>
              </div>
              <Button
                ref={completeSaleButtonRef}
                onClick={completeSale}
                onKeyDown={handleCompleteSaleKeyDown}
                disabled={cart.length === 0}
                className="w-full"
                size="lg"
              >
                Complete Sale
              </Button>
              <Button
                onClick={holdSale}
                disabled={cart.length === 0}
                variant="outline"
                className="w-full"
                size="lg"
              >
                <Clock className="h-4 w-4 mr-2" />
                Hold Sale
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Floating Cart Button - Mobile Only */}
      <FloatingCartButton itemCount={cart.length} onClick={scrollToCart} />

      {/* Cart Modal - Mobile Only (Fallback) */}
      <CartModal
        isOpen={isCartModalOpen}
        onClose={() => setIsCartModalOpen(false)}
        cart={cart}
        cartDiscount={cartDiscount}
        onUpdateQuantity={updateQuantity}
        onUpdateDiscount={updateDiscount}
        onRemoveFromCart={removeFromCart}
        onUpdateCartDiscount={setCartDiscount}
        onCompleteSale={completeSale}
        onEnterEditing={enterEditing}
        onExitEditing={exitEditing}
        onPriceOverride={(productId) => {
          setOverrideItem(productId)
          setOverridePrice(String(cart.find(i => i.productId === productId)?.sellingPrice || 0))
        }}
      />

      {/* Scanner feedback overlay */}
      <ScannerFeedback state={scannerState} lastResult={lastResult} />

      {/* Order Completion Dialog */}
      {lastSale && (
        <OrderCompletionDialog
          open={showCompletionDialog}
          onOpenChange={setShowCompletionDialog}
          orderNumber={lastSale.receiptNumber}
          totalAmount={lastSale.total}
          itemCount={lastSale.items.length}
          shopName={userInfo?.shopName}
          cashierName={userInfo?.name}
          items={lastSale.items}
          subtotal={lastSale.subtotal}
          discount={lastSale.discount}
          onPrintReceipt={() => receiptRef.current?.print()}
          onMakeNewSale={handleMakeNewSale}
          saleId={lastSale.saleId}
          publicBaseUrl={shopSettings?.general?.publicBaseUrl}
        />
      )}

      {/* Price Override Dialog */}
      <Dialog open={overrideItem !== null} onOpenChange={(open) => { if (!open) setOverrideItem(null) }}>
        <DialogContent className="max-w-sm">
          <DialogTitle>Override Price</DialogTitle>
          <DialogDescription className="sr-only">Enter a new price for this item</DialogDescription>
          <div className="space-y-4 mt-4">
            <div>
              <label className="text-xs font-semibold text-gray-700">New Price (KSh)</label>
              <input
                type="number"
                value={overridePrice}
                onChange={e => setOverridePrice(e.target.value)}
                className="w-full mt-2 px-3 py-2 border border-gray-300 rounded-lg text-lg font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                placeholder="0"
                autoFocus
                onKeyDown={e => { 
                  if (e.key === 'Enter') {
                    applyPriceOverride(overrideItem!); 
                  }
                  if (e.key === 'Escape') setOverrideItem(null)
                }}
              />
            </div>
            <div className="flex gap-2">
              <button 
                onClick={() => { applyPriceOverride(overrideItem!); setOverrideItem(null) }} 
                className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg"
              >
                Apply
              </button>
              <button 
                onClick={() => setOverrideItem(null)} 
                className="flex-1 py-2.5 border border-gray-300 text-gray-700 font-semibold rounded-lg"
              >
                Cancel
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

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
          shopPhone={activeBranch?.phone || shopSettings?.general?.phone}
          shopEmail={activeBranch?.email || shopSettings?.general?.email}
          shopAddress={activeBranch?.address || shopSettings?.general?.address}
          branchName={activeBranch?.name}
          mpesaPaybill={shopSettings?.payment?.mpesaPaybill}
          mpesaAccountNumber={shopSettings?.payment?.mpesaAccountNumber}
          paperSize={shopSettings?.receipt?.paperSize || '58mm'}
          customerBalance={lastSale.creditBalance}
          creditCleared={lastSale.creditCleared}
          cashPaid={lastSale.cashPaid}
          debtCreated={lastSale.debtCreated}
          depositBalance={lastSale.depositBalance}
          depositDrawn={lastSale.depositDrawn}
          payments={lastSale.payments}
          termsEnabled={shopSettings?.features?.termsEnabled}
          termsText={shopSettings?.features?.termsText}
        />
      )}

      {/* Powered by Footer - Mobile Only */}
      <div className="fixed bottom-0 left-0 right-0 bg-white border-t md:hidden py-2 px-4 text-center text-xs text-muted-foreground">
        Powered by{' '}
        <a
          href="https://www.chambudigital.co.ke/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline font-medium"
        >
          Chambu Digital
        </a>
      </div>

      {/* Lot Picker Modal — opens when a lot-tracked product card is clicked */}
      <LotPickerModal
        open={lotPickerProduct !== null}
        product={lotPickerProduct}
        isWholesaleMode={isWholesaleMode}
        onConfirm={addToCartWithLots}
        onCancel={() => setLotPickerProduct(null)}
      />
    </>
  )
}
