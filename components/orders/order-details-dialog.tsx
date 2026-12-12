'use client'

import React, { useState, useRef, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { CheckCircle2, ChevronDown, Printer, Edit, Package, ArrowRightLeft, Trash2 } from 'lucide-react'
import { ReturnModal } from '@/components/sales/return-modal'
import { ExchangeModal } from '@/components/sales/exchange-modal'
import { Receipt, ReceiptRef } from '@/components/sales/receipt'
import { toast } from 'sonner'

interface PaymentEntry {
  method: string
  amount: number
  mpesaPhone?: string
  mpesaCode?: string
  customMethodName?: string
  bankProviderName?: string
}

interface OrderItem {
  productId: {
    _id: string
    name: string
  }
  productName?: string
  brand?: string
  model?: string
  variant?: string
  quantity: number
  price: number
  discount: number
}

interface ReturnItem {
  _id?: string
  productId?: string
  productName: string
  quantity: number
  price: number
  condition: 'resellable' | 'damaged'
  reason: string
  notes?: string
  returnedBy?: {
    _id: string
    name: string
  }
  returnedAt: string
  status?: 'pending' | 'approved' | 'rejected'
  approvedBy?: string
  approvedAt?: string
  refundAmount?: number
  refundMethod?: string
  customMethodName?: string
  bankProviderName?: string
}

interface ExchangeItem {
  _id?: string
  // Legacy singular fields (old records)
  returnedProductName?: string
  newProductName?: string
  quantityReturned?: number
  quantityReceived?: number
  // Multi-item arrays (new records)
  returnedItems?: Array<{ productName: string; quantity: number; price: number }>
  newItems?: Array<{ productName: string; quantity: number; price: number; effectivePrice: number; overridePrice?: number | null; discount?: number }>
  priceDifference: number
  reason: string
  notes?: string
  processedAt: string
  status?: 'pending' | 'approved' | 'rejected'
  approvedBy?: string
  approvedAt?: string
  // Legacy flat payment fields (old records)
  paymentMethod?: string
  customMethodName?: string
  bankProviderName?: string
  // New split-payment fields
  exchangePayments?: Array<{
    method: string
    amount: number
    bankProviderName?: string
    customMethodName?: string
    mpesaCode?: string
    mpesaPhone?: string
  }>
  amountPaid?: number
  changeGiven?: number
}

interface OrderDetailsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  order: {
    _id: string
    items: OrderItem[]
    total: number
    subtotal?: number
    discount: number
    paymentMethod: string
    createdAt: string
    notes?: string
    staffId?: {
      name: string
    }
    status?: string
    returns?: ReturnItem[]
    exchanges?: ExchangeItem[]
    totalReturned?: number
    isPartiallyReturned?: boolean
    isFullyReturned?: boolean
    payments?: PaymentEntry[]
    // Customer info — stored on sale at checkout time
    customerName?: string
    customerPhone?: string
    // Debt tracking — stored on sale by the POST handler
    debt?: number
    amountPaid?: number
    paymentStatus?: 'paid' | 'partial' | 'unpaid'
  } | null
  canDeleteOrders?: boolean
  onOrderDeleted?: (orderId: string) => void
}

export function OrderDetailsDialog({ open, onOpenChange, order: initialOrder, canDeleteOrders = false, onOrderDeleted }: OrderDetailsDialogProps) {
  const [showNoteInput, setShowNoteInput] = useState(false)
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false)
  const [isExchangeModalOpen, setIsExchangeModalOpen] = useState(false)
  const [order, setOrder] = useState(initialOrder)
  const [refreshing, setRefreshing] = useState(false)
  const [settings, setSettings] = useState<any>(null)
  const [userInfo, setUserInfo] = useState<any>(null)
  const [userType, setUserType] = useState<'user' | 'staff' | null>(null)
  const [processingApproval, setProcessingApproval] = useState<string | null>(null)
  const receiptRef = useRef<ReceiptRef>(null)

  // Void order state
  const [isVoidDialogOpen, setIsVoidDialogOpen] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [isVoiding, setIsVoiding] = useState(false)

  // Fetch settings and user info
  useEffect(() => {
    Promise.all([
      fetch('/api/settings').then(r => r.ok ? r.json() : null),
      fetch('/api/auth/me').then(r => r.ok ? r.json() : null),
    ]).then(([settingsData, userData]) => {
      if (settingsData?.settings) {
        setSettings(settingsData.settings)
      }
      if (userData) {
        setUserInfo(userData)
        setUserType(userData.user?.type)
      }
    }).catch(err => console.error('Failed to fetch data:', err))
  }, [])

  // Sync order with prop changes
  React.useEffect(() => {
    setOrder(initialOrder)
  }, [initialOrder])

  // Refresh order data from API
  async function refreshOrder() {
    if (!order?._id) return
    
    setRefreshing(true)
    try {
      const response = await fetch(`/api/sales/${order._id}`)
      if (response.ok) {
        const data = await response.json()
        setOrder(data)
      }
    } catch (error) {
      console.error('Failed to refresh order:', error)
    } finally {
      setRefreshing(false)
    }
  }

  // Approve/reject return
  async function handleReturnApproval(returnId: string, status: 'approved' | 'rejected') {
    if (!order?._id) return

    const confirmed = window.confirm(
      `${status === 'approved' ? 'Approve' : 'Reject'} this return?\n\n` +
      `This action cannot be undone.`
    )

    if (!confirmed) return

    setProcessingApproval(returnId)
    try {
      const response = await fetch(`/api/sales/${order._id}/returns/${returnId}/approve`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })

      if (response.ok) {
        await refreshOrder()
      } else {
        const error = await response.json()
        alert(error.error || 'Failed to process approval')
      }
    } catch (error) {
      console.error('Failed to process return approval:', error)
      alert('Failed to process approval. Please try again.')
    } finally {
      setProcessingApproval(null)
    }
  }

  // Approve/reject exchange
  async function handleExchangeApproval(exchangeId: string, status: 'approved' | 'rejected') {
    if (!order?._id) return

    const confirmed = window.confirm(
      `${status === 'approved' ? 'Approve' : 'Reject'} this exchange?\n\n` +
      `This action cannot be undone.`
    )

    if (!confirmed) return

    setProcessingApproval(exchangeId)
    try {
      const response = await fetch(`/api/sales/${order._id}/exchanges/${exchangeId}/approve`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })

      if (response.ok) {
        await refreshOrder()
      } else {
        const error = await response.json()
        alert(error.error || 'Failed to process approval')
      }
    } catch (error) {
      console.error('Failed to process exchange approval:', error)
      alert('Failed to process approval. Please try again.')
    } finally {
      setProcessingApproval(null)
    }
  }

  // Void order
  async function handleVoidOrder() {
    if (!order?._id || !voidReason.trim()) return

    setIsVoiding(true)
    try {
      const response = await fetch(`/api/sales/${order._id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: voidReason.trim() }),
      })

      if (response.ok) {
        const data = await response.json()
        toast.success(`Order ${data.orderNumber || order._id.slice(-6).toUpperCase()} voided successfully`)
        setIsVoidDialogOpen(false)
        setVoidReason('')
        onOpenChange(false)
        onOrderDeleted?.(order._id)
      } else {
        const err = await response.json()
        toast.error(err.error || 'Failed to void order')
      }
    } catch (error) {
      console.error('Failed to void order:', error)
      toast.error('Failed to void order. Please try again.')
    } finally {
      setIsVoiding(false)
    }
  }

  if (!order) return null

  function formatDate(dateString: string) {
    const date = new Date(dateString)
    return date.toLocaleDateString('en-US', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    })
  }

  function formatTime(dateString: string) {
    const date = new Date(dateString)
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    })
  }

  function formatCurrency(amount: number) {
    return `KES ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }

  function getPaymentMethodName(method: string, payment?: PaymentEntry): string {
    if (payment?.method === 'custom' && payment.customMethodName) return payment.customMethodName
    if (payment?.method === 'bank' && payment.bankProviderName) return payment.bankProviderName
    const names: Record<string, string> = {
      'cash': 'Cash',
      'mobile_money': 'M-Pesa',
      'card': 'Card',
      'credit': 'Credit',
    }
    return names[method] || method.charAt(0).toUpperCase() + method.slice(1)
  }

  function consolidatePayments(paymentList: PaymentEntry[] | undefined) {
    if (!paymentList || paymentList.length === 0) return {}
    
    const consolidated: Record<string, number> = {}
    paymentList.forEach(payment => {
      // Use the resolved display name as the key so bank/custom methods show correctly
      const key = getPaymentMethodName(payment.method, payment)
      consolidated[key] = (consolidated[key] || 0) + payment.amount
    })
    return consolidated
  }

  const orderNumber = `SALE-${order._id.slice(-8).toUpperCase()}`
  const profits = (order.subtotal || order.total) - order.discount

  // Get staff name with proper firstName/lastName handling
  const staffName = (order.staffId as any)?.firstName
    ? `${(order.staffId as any).firstName} ${(order.staffId as any).lastName ?? ''}`.trim()
    : (order.staffId as any)?.name || 'Unknown Staff'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle className="text-2xl">Order Details</DialogTitle>
          </div>
        </DialogHeader>

        <div className="space-y-6">
          {/* Status Badge */}
          <div className="flex justify-center">
            <Badge className={`px-4 py-2 text-base ${
              order.status === 'refunded' || order.isFullyReturned
                ? 'bg-red-100 text-red-700 hover:bg-red-100'
                : order.status === 'partially_refunded' || order.isPartiallyReturned
                ? 'bg-yellow-100 text-yellow-700 hover:bg-yellow-100'
                : 'bg-green-100 text-green-700 hover:bg-green-100'
            }`}>
              <CheckCircle2 className="h-4 w-4 mr-2" />
              {order.status === 'refunded' || order.isFullyReturned
                ? 'Fully Refunded'
                : order.status === 'partially_refunded' || order.isPartiallyReturned
                ? 'Partially Refunded'
                : 'Completed'}
            </Badge>
          </div>

          {/* Order Info */}
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Order No:</span>
              <span className="ml-2 font-semibold">{orderNumber}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Time:</span>
              <span className="ml-2 font-semibold">{formatTime(order.createdAt)}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Date:</span>
              <span className="ml-2 font-semibold">{formatDate(order.createdAt)}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Order by:</span>
              <span className="ml-2 font-semibold">
                {staffName}
              </span>
            </div>
            {order.customerName && (
              <div className="col-span-2">
                <span className="text-muted-foreground">Customer:</span>
                <span className="ml-2 font-semibold">{order.customerName}</span>
                {order.customerPhone && (
                  <span className="ml-2 text-muted-foreground text-xs">{order.customerPhone}</span>
                )}
              </div>
            )}
            <div className="col-span-2">
              <span className="text-muted-foreground">Payment:</span>
              <div className="ml-2 font-semibold">
                {order.payments && order.payments.length > 0 ? (
                  <div className="space-y-2">
                    {Object.entries(consolidatePayments(order.payments)).map(([label, amount]) => (
                      <div key={label} className="text-sm flex justify-between gap-4">
                        <span>{label}:</span>
                        <span>{formatCurrency(amount)}</span>
                      </div>
                    ))}
                    <div className="border-t border-gray-300 pt-2 mt-2 text-sm">
                      <div className="flex justify-between gap-4 mb-1">
                        <span>Total Paid:</span>
                        <span className="font-bold">{formatCurrency(order.payments.reduce((sum, p) => sum + p.amount, 0))}</span>
                      </div>
                      {order.payments.reduce((sum, p) => sum + p.amount, 0) > order.total && (
                        <div className="flex justify-between gap-4 mb-1">
                          <span>Change:</span>
                          <span className="font-bold text-green-600">{formatCurrency(order.payments.reduce((sum, p) => sum + p.amount, 0) - order.total)}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-4 border-t border-gray-300 pt-1">
                        <span>Sale Total:</span>
                        <span className="font-bold">{formatCurrency(order.total)}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  getPaymentMethodName(order.paymentMethod)
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex gap-3">
            <Button 
              className="flex-1 bg-orange-600 hover:bg-orange-700 text-white"
              onClick={() => receiptRef.current?.print()}
            >
              <Printer className="h-4 w-4 mr-2" />
              Print Receipt
            </Button>
            {order.status !== 'refunded' && !order.isFullyReturned && order.status !== 'voided' && (
              <>
                <Button
                  className="flex-1"
                  variant="outline"
                  onClick={() => setIsExchangeModalOpen(true)}
                >
                  <ArrowRightLeft className="h-4 w-4 mr-2" />
                  Exchange
                </Button>
                <Button
                  className="flex-1"
                  variant="outline"
                  onClick={() => setIsReturnModalOpen(true)}
                >
                  <Package className="h-4 w-4 mr-2" />
                  Return Items
                </Button>
              </>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary">
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem>View Receipt</DropdownMenuItem>
                <DropdownMenuItem>Assign To Customer</DropdownMenuItem>
                {canDeleteOrders && order.status !== 'voided' && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-red-600 focus:text-red-600 focus:bg-red-50"
                      onClick={() => { setVoidReason(''); setIsVoidDialogOpen(true) }}
                    >
                      <Trash2 className="h-4 w-4 mr-2" />
                      Void Order
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <Separator />

          {/* Returns Section */}
          {order.returns && order.returns.length > 0 && (
            <>
              <div>
                <h3 className="font-semibold text-lg mb-4 text-red-600">Returned Items</h3>
                
                {/* Desktop Table */}
                <div className="hidden md:block border border-red-200 rounded-lg overflow-hidden bg-red-50/30">
                  <table className="w-full">
                    <thead className="bg-red-100/50">
                      <tr>
                        <th className="text-left p-3 font-medium">Item</th>
                        <th className="text-right p-3 font-medium">Qty</th>
                        <th className="text-right p-3 font-medium">Refund</th>
                        <th className="text-left p-3 font-medium">Status</th>
                        <th className="text-left p-3 font-medium">Date</th>
                        {userType === 'user' && <th className="text-center p-3 font-medium">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {order.returns.map((returnItem, index) => (
                        <tr key={index} className="border-t border-red-200">
                          <td className="p-3">
                            <div>
                              <p className="font-medium">{returnItem.productName}</p>
                              {returnItem.reason && (
                                <p className="text-xs text-muted-foreground mt-1">
                                  Reason: {returnItem.reason}
                                </p>
                              )}
                              <p className="text-xs text-muted-foreground mt-1">
                                Condition: {returnItem.condition === 'resellable' ? '✓ Resellable' : '✗ Damaged'}
                              </p>
                            </div>
                          </td>
                          <td className="p-3 text-right">{returnItem.quantity}</td>
                          <td className="p-3 text-right">
                            <div>
                              <p>{formatCurrency(returnItem.refundAmount || (returnItem.price * returnItem.quantity))}</p>
                              {returnItem.refundMethod && (
                                <p className="text-xs text-muted-foreground">
                                  via {returnItem.customMethodName || returnItem.bankProviderName || returnItem.refundMethod}
                                </p>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
                            <Badge variant={
                              returnItem.status === 'approved' ? 'default' :
                              returnItem.status === 'rejected' ? 'destructive' :
                              'secondary'
                            } className="text-xs">
                              {returnItem.status === 'approved' ? '✓ Approved' :
                               returnItem.status === 'rejected' ? '✗ Rejected' :
                               '⏳ Pending'}
                            </Badge>
                          </td>
                          <td className="p-3 text-sm">
                            {new Date(returnItem.returnedAt).toLocaleDateString('en-US', {
                              month: 'short',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </td>
                          {userType === 'user' && returnItem.status === 'pending' && (
                            <td className="p-3">
                              <div className="flex gap-2 justify-center">
                                <Button
                                  size="sm"
                                  variant="default"
                                  onClick={() => handleReturnApproval(returnItem._id!, 'approved')}
                                  disabled={processingApproval === returnItem._id}
                                  className="bg-green-600 hover:bg-green-700 text-xs"
                                >
                                  Approve
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => handleReturnApproval(returnItem._id!, 'rejected')}
                                  disabled={processingApproval === returnItem._id}
                                  className="text-xs"
                                >
                                  Reject
                                </Button>
                              </div>
                            </td>
                          )}
                          {userType === 'user' && returnItem.status !== 'pending' && (
                            <td className="p-3 text-center text-xs text-muted-foreground">
                              {returnItem.status === 'approved' ? 'Processed' : 'Rejected'}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Card Layout */}
                <div className="md:hidden space-y-3">
                  {order.returns.map((returnItem, index) => (
                    <div key={index} className="border border-red-200 rounded-lg p-4 space-y-2 bg-red-50/30">
                      <div className="flex justify-between items-start">
                        <div className="flex-1">
                          <p className="font-semibold text-sm">{returnItem.productName}</p>
                          {returnItem.reason && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Reason: {returnItem.reason}
                            </p>
                          )}
                        </div>
                        <Badge variant={returnItem.condition === 'resellable' ? 'default' : 'destructive'} className="text-xs">
                          {returnItem.condition === 'resellable' ? 'Restocked' : 'Damaged'}
                        </Badge>
                      </div>
                      
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <p className="text-muted-foreground">Qty</p>
                          <p className="font-semibold">{returnItem.quantity}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Value</p>
                          <p className="font-semibold">{formatCurrency(returnItem.price * returnItem.quantity)}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Date</p>
                          <p className="font-semibold text-xs">
                            {new Date(returnItem.returnedAt).toLocaleDateString('en-US', { month: 'short', day: '2-digit' })}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {order.totalReturned !== undefined && order.totalReturned > 0 && (
                  <div className="mt-3 p-3 bg-red-100/50 border border-red-200 rounded-lg">
                    <div className="flex justify-between items-center">
                      <span className="font-semibold text-red-700">Total Refunded Value:</span>
                      <span className="font-bold text-red-700 text-lg">
                        {formatCurrency(order.totalReturned)}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <Separator />
            </>
          )}

          {/* Exchanges Section */}
          {order.exchanges && order.exchanges.length > 0 && (
            <>
              <div>
                <h3 className="font-semibold text-lg mb-4 text-blue-600">Exchanged Items</h3>
                
                {/* Desktop Table */}
                <div className="hidden md:block border border-blue-200 rounded-lg overflow-hidden bg-blue-50/30">
                  <table className="w-full">
                    <thead className="bg-blue-100/50">
                      <tr>
                        <th className="text-left p-3 font-medium">Exchange</th>
                        <th className="text-right p-3 font-medium">Qty</th>
                        <th className="text-right p-3 font-medium">Difference</th>
                        <th className="text-left p-3 font-medium">Status</th>
                        <th className="text-left p-3 font-medium">Date</th>
                        {userType === 'user' && <th className="text-center p-3 font-medium">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {order.exchanges.map((exchange, index) => {
                        // Resolve item lists — prefer new arrays, fall back to legacy singular fields
                        const retItems = exchange.returnedItems && exchange.returnedItems.length > 0
                          ? exchange.returnedItems
                          : exchange.returnedProductName
                          ? [{ productName: exchange.returnedProductName, quantity: exchange.quantityReturned ?? 0, price: 0 }]
                          : []
                        const rcvItems = exchange.newItems && exchange.newItems.length > 0
                          ? exchange.newItems
                          : exchange.newProductName
                          ? [{ productName: exchange.newProductName, quantity: exchange.quantityReceived ?? 0, price: 0, effectivePrice: 0 }]
                          : []
                        const totalRetQty = retItems.reduce((s, i) => s + i.quantity, 0)
                        const totalRcvQty = rcvItems.reduce((s, i) => s + i.quantity, 0)

                        // Resolve payment display — prefer new exchangePayments[], fall back to legacy flat field
                        const hasExchangePayments = exchange.exchangePayments && exchange.exchangePayments.length > 0
                        const exchangePayments: Array<{ method: string; amount: number; bankProviderName?: string; customMethodName?: string; mpesaCode?: string; mpesaPhone?: string }> =
                          hasExchangePayments
                            ? exchange.exchangePayments!
                            : exchange.paymentMethod && exchange.priceDifference > 0
                            ? [{ method: exchange.paymentMethod, amount: exchange.priceDifference, bankProviderName: exchange.bankProviderName, customMethodName: exchange.customMethodName }]
                            : []

                        return (
                        <tr key={index} className="border-t border-blue-200">
                          <td className="p-3">
                            <div className="space-y-1">
                              <p className="text-xs text-muted-foreground font-medium">Returned:</p>
                              {retItems.map((ri, i) => (
                                <p key={i} className="text-sm font-medium">
                                  {ri.productName}
                                  {retItems.length > 1 && <span className="text-muted-foreground ml-1">×{ri.quantity}</span>}
                                </p>
                              ))}
                              <p className="text-xs text-muted-foreground font-medium mt-1.5">Received:</p>
                              {rcvItems.map((ri, i) => (
                                <p key={i} className="text-sm font-medium text-green-600">
                                  {ri.productName}
                                  {rcvItems.length > 1 && <span className="ml-1">×{ri.quantity}</span>}
                                  {(ri as any).overridePrice != null && (
                                    <span className="ml-1 text-xs text-orange-500">(price override)</span>
                                  )}
                                  {(ri as any).discount > 0 && (
                                    <span className="ml-1 text-xs text-muted-foreground">(-{(ri as any).discount} disc)</span>
                                  )}
                                </p>
                              ))}
                              {exchange.reason && (
                                <p className="text-xs text-muted-foreground mt-1">Reason: {exchange.reason}</p>
                              )}
                            </div>
                          </td>
                          <td className="p-3 text-right">
                            <div>
                              <p className="text-red-600">-{totalRetQty}</p>
                              <p className="text-green-600">+{totalRcvQty}</p>
                            </div>
                          </td>
                          <td className="p-3 text-right">
                            <div className="space-y-1">
                              <p className={exchange.priceDifference >= 0 ? 'text-orange-600 font-semibold' : 'text-green-600 font-semibold'}>
                                {exchange.priceDifference > 0 ? 'Customer paid extra' : exchange.priceDifference < 0 ? 'Customer credited' : '1:1 swap'}
                              </p>
                              <p className="font-bold">
                                {exchange.priceDifference !== 0 ? formatCurrency(Math.abs(exchange.priceDifference)) : '—'}
                              </p>
                              {/* Per-method breakdown */}
                              {exchangePayments.length > 0 && (
                                <div className="mt-1.5 space-y-0.5 text-left border-t border-blue-100 pt-1.5">
                                  {exchangePayments.map((p, pi) => {
                                    const label = p.customMethodName || p.bankProviderName ||
                                      ({ cash: 'Cash', mobile_money: 'M-Pesa', mpesa_stk: 'M-Pesa STK', mpesa_manual: 'M-Pesa Code', card: 'Card', bank: 'Bank', credit: 'Credit' } as Record<string, string>)[p.method] ||
                                      p.method
                                    return (
                                      <div key={pi} className="flex justify-between gap-3 text-xs text-muted-foreground">
                                        <span>{label}</span>
                                        <span className="font-medium tabular-nums">{formatCurrency(p.amount)}</span>
                                      </div>
                                    )
                                  })}
                                  {exchangePayments.length > 1 && (
                                    <div className="flex justify-between gap-3 text-xs font-semibold border-t border-blue-100 pt-0.5">
                                      <span>Total paid</span>
                                      <span className="tabular-nums">{formatCurrency(exchangePayments.reduce((s, p) => s + p.amount, 0))}</span>
                                    </div>
                                  )}
                                  {exchange.changeGiven! > 0 && (
                                    <div className="flex justify-between gap-3 text-xs font-semibold text-blue-600">
                                      <span>Change given</span>
                                      <span className="tabular-nums">{formatCurrency(exchange.changeGiven!)}</span>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
                            <Badge variant={
                              exchange.status === 'approved' ? 'default' :
                              exchange.status === 'rejected' ? 'destructive' :
                              'secondary'
                            } className="text-xs">
                              {exchange.status === 'approved' ? '✓ Approved' :
                               exchange.status === 'rejected' ? '✗ Rejected' :
                               '⏳ Pending'}
                            </Badge>
                          </td>
                          <td className="p-3 text-sm">
                            {new Date(exchange.processedAt).toLocaleDateString('en-US', {
                              month: 'short',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </td>
                          {userType === 'user' && exchange.status === 'pending' && (
                            <td className="p-3">
                              <div className="flex gap-2 justify-center">
                                <Button
                                  size="sm"
                                  variant="default"
                                  onClick={() => handleExchangeApproval(exchange._id!, 'approved')}
                                  disabled={processingApproval === exchange._id}
                                  className="bg-green-600 hover:bg-green-700 text-xs"
                                >
                                  Approve
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => handleExchangeApproval(exchange._id!, 'rejected')}
                                  disabled={processingApproval === exchange._id}
                                  className="text-xs"
                                >
                                  Reject
                                </Button>
                              </div>
                            </td>
                          )}
                          {userType === 'user' && exchange.status !== 'pending' && (
                            <td className="p-3 text-center text-xs text-muted-foreground">
                              {exchange.status === 'approved' ? 'Processed' : 'Rejected'}
                            </td>
                          )}
                        </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Card Layout */}
                <div className="md:hidden space-y-3">
                  {order.exchanges.map((exchange, index) => {
                    const retItems = exchange.returnedItems && exchange.returnedItems.length > 0
                      ? exchange.returnedItems
                      : exchange.returnedProductName
                      ? [{ productName: exchange.returnedProductName, quantity: exchange.quantityReturned ?? 0, price: 0 }]
                      : []
                    const rcvItems = exchange.newItems && exchange.newItems.length > 0
                      ? exchange.newItems
                      : exchange.newProductName
                      ? [{ productName: exchange.newProductName, quantity: exchange.quantityReceived ?? 0, price: 0, effectivePrice: 0 }]
                      : []

                    return (
                    <div key={index} className="border border-blue-200 rounded-lg p-4 space-y-3 bg-blue-50/30">
                      <div>
                        <p className="text-xs text-muted-foreground font-medium">Returned:</p>
                        {retItems.map((ri, i) => (
                          <p key={i} className="font-semibold text-sm">
                            {ri.productName}{retItems.length > 1 && ` ×${ri.quantity}`}
                          </p>
                        ))}
                        <p className="text-xs text-muted-foreground font-medium mt-2">Received:</p>
                        {rcvItems.map((ri, i) => (
                          <p key={i} className="font-semibold text-sm text-green-600">
                            {ri.productName}{rcvItems.length > 1 && ` ×${ri.quantity}`}
                          </p>
                        ))}
                        {exchange.reason && (
                          <p className="text-xs text-muted-foreground mt-2">Reason: {exchange.reason}</p>
                        )}
                      </div>
                      
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="text-xs text-muted-foreground">Price Difference</p>
                          <p className={`font-bold ${exchange.priceDifference >= 0 ? 'text-orange-600' : 'text-green-600'}`}>
                            {exchange.priceDifference !== 0 ? formatCurrency(Math.abs(exchange.priceDifference)) : '—'}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {exchange.priceDifference > 0 ? 'Customer paid extra' : exchange.priceDifference < 0 ? 'Customer credited' : '1:1 swap'}
                          </p>
                        </div>
                        <Badge variant={
                          exchange.status === 'approved' ? 'default' :
                          exchange.status === 'rejected' ? 'destructive' :
                          'secondary'
                        } className="text-xs">
                          {exchange.status === 'approved' ? 'Approved' :
                           exchange.status === 'rejected' ? 'Rejected' :
                           'Pending'}
                        </Badge>
                      </div>

                      {/* Payment breakdown (mobile) */}
                      {(() => {
                        const hasEP = exchange.exchangePayments && exchange.exchangePayments.length > 0
                        const eps: Array<{ method: string; amount: number; bankProviderName?: string; customMethodName?: string }> =
                          hasEP
                            ? exchange.exchangePayments!
                            : exchange.paymentMethod && exchange.priceDifference > 0
                            ? [{ method: exchange.paymentMethod, amount: exchange.priceDifference, bankProviderName: exchange.bankProviderName, customMethodName: exchange.customMethodName }]
                            : []
                        if (eps.length === 0) return null
                        return (
                          <div className="border border-blue-100 rounded-lg px-3 py-2 space-y-1 bg-white text-xs">
                            <p className="font-semibold text-muted-foreground mb-1">Payment breakdown</p>
                            {eps.map((p, pi) => {
                              const label = p.customMethodName || p.bankProviderName ||
                                ({ cash: 'Cash', mobile_money: 'M-Pesa', mpesa_stk: 'M-Pesa STK', mpesa_manual: 'M-Pesa Code', card: 'Card', bank: 'Bank', credit: 'Credit' } as Record<string, string>)[p.method] ||
                                p.method
                              return (
                                <div key={pi} className="flex justify-between">
                                  <span className="text-muted-foreground">{label}</span>
                                  <span className="font-medium tabular-nums">{formatCurrency(p.amount)}</span>
                                </div>
                              )
                            })}
                            {eps.length > 1 && (
                              <div className="flex justify-between font-semibold border-t border-blue-100 pt-1">
                                <span>Total paid</span>
                                <span className="tabular-nums">{formatCurrency(eps.reduce((s, p) => s + p.amount, 0))}</span>
                              </div>
                            )}
                            {exchange.changeGiven! > 0 && (
                              <div className="flex justify-between font-semibold text-blue-600">
                                <span>Change given</span>
                                <span className="tabular-nums">{formatCurrency(exchange.changeGiven!)}</span>
                              </div>
                            )}
                          </div>
                        )
                      })()}

                      {userType === 'user' && exchange.status === 'pending' && (
                        <div className="flex gap-2 pt-2">
                          <Button
                            size="sm"
                            variant="default"
                            onClick={() => handleExchangeApproval(exchange._id!, 'approved')}
                            disabled={processingApproval === exchange._id}
                            className="flex-1 bg-green-600 hover:bg-green-700"
                          >
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => handleExchangeApproval(exchange._id!, 'rejected')}
                            disabled={processingApproval === exchange._id}
                            className="flex-1"
                          >
                            Reject
                          </Button>
                        </div>
                      )}
                    </div>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {/* Product Order List */}
          <div>
            <h3 className="font-semibold text-lg mb-4">Product order list</h3>
            
            {/* Desktop Table */}
            <div className="hidden md:block border rounded-lg overflow-hidden">
              <table className="w-full">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left p-3 font-medium">#</th>
                    <th className="text-left p-3 font-medium">Item</th>
                    <th className="text-right p-3 font-medium">Quantity</th>
                    <th className="text-right p-3 font-medium">Price</th>
                    <th className="text-right p-3 font-medium">Discount</th>
                    <th className="text-right p-3 font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item, index) => {
                    const itemName = typeof item.productId === 'object' && item.productId?.name
                      ? item.productId.name
                      : (item as any).productName || 'Unknown Item'
                    
                    const itemDetails = [item.brand, item.model, item.variant].filter(Boolean).join(' - ')
                    
                    return (
                      <tr key={index} className="border-t">
                        <td className="p-3">{index + 1}</td>
                        <td className="p-3">
                          <div>
                            <div>{itemName}</div>
                            {itemDetails && (
                              <div className="text-xs text-muted-foreground mt-0.5">{itemDetails}</div>
                            )}
                          </div>
                        </td>
                        <td className="p-3 text-right">{item.quantity}</td>
                        <td className="p-3 text-right">
                          {formatCurrency(item.price)}
                        </td>
                        <td className="p-3 text-right">
                          {formatCurrency(item.discount)}
                        </td>
                        <td className="p-3 text-right">
                          {formatCurrency(item.price * item.quantity - item.discount)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Layout */}
            <div className="md:hidden space-y-3">
              {order.items.map((item, index) => {
                const itemName = typeof item.productId === 'object' && item.productId?.name
                  ? item.productId.name
                  : (item as any).productName || 'Unknown Item'
                
                const itemDetails = [item.brand, item.model, item.variant].filter(Boolean).join(' - ')
                
                return (
                  <div key={index} className="border rounded-lg p-4 space-y-2">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <p className="font-semibold text-sm">{itemName}</p>
                        {itemDetails && (
                          <p className="text-xs text-muted-foreground mt-0.5">{itemDetails}</p>
                        )}
                        <p className="text-xs text-muted-foreground mt-1">Item #{index + 1}</p>
                      </div>
                      <p className="font-bold text-sm">
                        {formatCurrency(item.price * item.quantity - item.discount)}
                      </p>
                    </div>
                    
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <p className="text-muted-foreground">Qty</p>
                        <p className="font-semibold">{item.quantity}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Price</p>
                        <p className="font-semibold">{formatCurrency(item.price)}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Discount</p>
                        <p className="font-semibold text-orange-600">{formatCurrency(item.discount)}</p>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Totals */}
          <div className="space-y-3">
            <div className="flex justify-between items-center py-2">
              <span className="font-medium">All Item/Services</span>
              <span className="font-semibold">{order.items.length}</span>
            </div>
            
            <Separator />
            
            <div className="flex justify-between items-center py-2">
              <span className="font-medium">Profits</span>
              <span className="font-semibold text-green-600">
                {formatCurrency(profits)}
              </span>
            </div>
            
            <div className="flex justify-between items-center py-2">
              <span className="font-medium">Discount</span>
              <span className="font-semibold">
                {formatCurrency(order.discount)}
              </span>
            </div>
            
            <Separator />
            
            <div className="flex justify-between items-center py-3">
              <span className="font-bold text-lg">Grand Total</span>
              <span className="font-bold text-lg text-orange-600">
                {formatCurrency(order.total)}
              </span>
            </div>
          </div>

          <Separator />

          {/* Notes Section */}
          <div>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold">Notes</h3>
              <Button 
                variant="outline" 
                size="sm"
                className="text-orange-600 border-orange-600 hover:bg-orange-50"
                onClick={() => setShowNoteInput(!showNoteInput)}
              >
                <Edit className="h-3 w-3 mr-1" />
                Add a Note
              </Button>
            </div>
            {order.notes ? (
              <p className="text-sm text-muted-foreground bg-muted/30 p-3 rounded-lg">
                {order.notes}
              </p>
            ) : showNoteInput ? (
              <textarea 
                className="w-full p-3 border rounded-lg text-sm"
                placeholder="Enter note..."
                rows={3}
              />
            ) : (
              <p className="text-sm text-muted-foreground italic">No notes added</p>
            )}
          </div>
        </div>

        {/* Return Modal */}
        <ReturnModal
          open={isReturnModalOpen}
          onOpenChange={setIsReturnModalOpen}
          sale={order as any}
          onSuccess={() => {
            refreshOrder()
          }}
        />

        {/* Exchange Modal */}
        <ExchangeModal
          open={isExchangeModalOpen}
          onOpenChange={setIsExchangeModalOpen}
          sale={order as any}
          onSuccess={() => {
            refreshOrder()
          }}
        />

        {/* Void Order Confirmation */}
        <AlertDialog open={isVoidDialogOpen} onOpenChange={setIsVoidDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-red-600 flex items-center gap-2">
                <Trash2 className="h-5 w-5" />
                Void Order
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-3">
                  <p>
                    You are about to void{' '}
                    <strong>{(order as any)?.orderNumber || `order ending in ${order?._id.slice(-6).toUpperCase()}`}</strong>{' '}
                    totalling <strong>KES {order?.total.toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong>.
                  </p>
                  <p className="text-sm">
                    This will reverse all stock movements and customer balances associated with this order.
                    This action cannot be undone.
                  </p>
                  <div className="pt-1">
                    <label className="text-sm font-medium text-gray-700 block mb-1.5">
                      Reason for voiding <span className="text-red-500">*</span>
                    </label>
                    <Textarea
                      value={voidReason}
                      onChange={e => setVoidReason(e.target.value)}
                      placeholder="e.g. Duplicate order, test transaction, customer cancelled..."
                      rows={3}
                      className="resize-none"
                    />
                  </div>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isVoiding}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={handleVoidOrder}
                disabled={isVoiding || !voidReason.trim()}
                className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
              >
                {isVoiding ? 'Voiding…' : 'Confirm Void'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Hidden Receipt for Printing */}
        {settings && userInfo && (
          <Receipt
            ref={receiptRef}
            shopName={settings.general?.shopName || userInfo.user?.shopName || 'My Shop'}
            shopLogo={settings.general?.logo}
            cashierName={staffName}
            items={order.items.map((item: any) => ({
              productName: typeof item.productId === 'object' && item.productId?.productName
                ? item.productId.productName
                : item.productName || 'Unknown Item',
              brand: item.brand,
              model: item.model,
              variant: item.variant,
              quantity: item.quantity,
              price: item.price,
              discount: item.discount,
              total: item.price * item.quantity - item.discount,
              quantityReturned: item.quantityReturned,
              returnCondition: item.returnCondition,
            }))}
            subtotal={order.subtotal || order.total}
            discount={order.discount}
            total={order.total}
            paymentMethod={order.paymentMethod}
            date={new Date(order.createdAt)}
            receiptNumber={orderNumber}
            shopPhone={settings.general?.phone}
            shopEmail={settings.general?.email}
            shopAddress={settings.general?.address}
            mpesaPaybill={settings.payment?.mpesaPaybill}
            mpesaAccountNumber={settings.payment?.mpesaAccountNumber}
            paperSize={settings.receipt?.paperSize || '80mm'}
            customerName={order.customerName}
            customerPhone={order.customerPhone}
            cashPaid={order.amountPaid != null ? order.amountPaid : order.payments?.reduce((s, p) => s + p.amount, 0)}
            debtCreated={order.debt && order.debt > 0 ? order.debt : undefined}
            returns={order.returns}
            totalReturned={order.totalReturned}
            isPartiallyReturned={order.isPartiallyReturned}
            isFullyReturned={order.isFullyReturned}
            payments={order.payments}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
