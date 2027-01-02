'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import {
  CalendarClock, CalendarRange, FileText, ArrowRight, Building2,
  TrendingUp, TrendingDown, DollarSign, CreditCard, Receipt,
  Wallet, AlertCircle, ShoppingCart, Package, Percent, User,
  Calendar, BookOpen, X,
} from 'lucide-react'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { useAuth } from '@/hooks/use-auth'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { REPORT_DEFINITIONS } from '@/lib/report-definitions'

// ── Types (matches /api/reports/period response) ──────────────────────────────

interface PeriodSummary {
  branch: { _id: string; name: string }
  period: { startDate: string; endDate: string }
  generatedBy: { name: string; type: string }
  summary: {
    totalSales: number
    totalSalesAmount: number
    totalCollected: number
    totalCreditIssued: number
    totalCreditPaymentsReceived: number
    totalExpenses: number
    totalStockCashOut: number
    totalDepositsReceived: number
    netCash: number
    totalOutstandingPayables: number
    totalOutstandingAdvances: number
    netSupplierPosition: number
    totalOutstandingDeposits: number
    totalDiscount: number
    showCost: boolean
    totalCOGS: number | null
    grossProfit: number | null
    grossMarginPct: number | null
    netProfit: number | null
    netProfitMarginPct: number | null
  }
  paymentMethods: {
    methods: string[]
    employeeBreakdown: {
      staffId: string
      employeeName: string
      methods: Record<string, number>
      total: number
    }[]
    totalsByMethod: Record<string, number>
    countsByMethod?: Record<string, number>
    grandTotal: number
    expensesByMethod: Record<string, number>
    stockOutByMethod: Record<string, number>
    netByMethod: Record<string, number>
    depositRefundsByMethod: Record<string, number>
  }
  creditSales: any[]
  expensesFormatted: any[]
  expensesByCategory: Record<string, number>
  salesByDay: { date: string; count: number; revenue: number }[]
  sourceBreakdown?: Record<string, { count: number; revenue: number }>
  topProducts?: { name: string; quantity: number; revenue: number }[]
  inventory?: {
    total: number
    totalStock: number
    stockValue: number
    lowStockItems: number
    outOfStockItems: number
    stockValueAtCost?: number
    estimatedProfit?: number
  } | null
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmt(d: Date) { return d.toISOString().split('T')[0] }

function getPresetRange(preset: string): { start: string; end: string } {
  const today = new Date()
  if (preset === 'this_month') return {
    start: fmt(new Date(today.getFullYear(), today.getMonth(), 1)),
    end:   fmt(today),
  }
  if (preset === 'last_month') {
    const first = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const last  = new Date(today.getFullYear(), today.getMonth(), 0)
    return { start: fmt(first), end: fmt(last) }
  }
  if (preset === 'last_7') {
    const start = new Date(today); start.setDate(today.getDate() - 6)
    return { start: fmt(start), end: fmt(today) }
  }
  if (preset === 'last_30') {
    const start = new Date(today); start.setDate(today.getDate() - 29)
    return { start: fmt(start), end: fmt(today) }
  }
  if (preset === 'this_year') return {
    start: fmt(new Date(today.getFullYear(), 0, 1)),
    end:   fmt(today),
  }
  return { start: fmt(new Date(today.getFullYear(), today.getMonth(), 1)), end: fmt(today) }
}

function formatCurrency(n: number) {
  return `KES ${Math.round(n).toLocaleString()}`
}

function getMethodColor(m: string) {
  if (m === 'Cash')     return { card: 'bg-gray-50 border-gray-300',    label: 'text-gray-700',   val: 'text-gray-900' }
  if (m === 'M-Pesa')   return { card: 'bg-green-50 border-green-300',  label: 'text-green-700',  val: 'text-green-900' }
  if (m.includes('Equity') || m.includes('Bank'))
                        return { card: 'bg-blue-50 border-blue-300',    label: 'text-blue-700',   val: 'text-blue-900' }
  return                       { card: 'bg-purple-50 border-purple-300', label: 'text-purple-700', val: 'text-purple-900' }
}

// ── Definitions modal ─────────────────────────────────────────────────────────

function DefinitionsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null
  return (
    // Backdrop
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      {/* Panel — stop click propagation so clicks inside don't close */}
      <div
        className="relative bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <div className="flex items-center gap-2">
            <BookOpen size={18} className="text-green-700" />
            <h2 className="text-base font-bold">Report Terms Glossary</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-gray-100 transition-colors"
            aria-label="Close"
          >
            <X size={18} className="text-gray-500" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="overflow-y-auto px-5 py-4 space-y-7">
          {REPORT_DEFINITIONS.map(group => (
            <div key={group.group}>
              {/* Group header */}
              <div className="sticky top-0 bg-white pb-2 mb-3">
                <span className="inline-block text-xs font-bold uppercase tracking-widest text-green-700 border-b-2 border-green-200 pb-0.5">
                  {group.group}
                </span>
              </div>

              {/* Terms */}
              <div className="space-y-5">
                {group.terms.map(def => (
                  <div key={def.term}>
                    {/* Term name */}
                    <p className="text-sm font-semibold text-gray-900 mb-0.5">{def.term}</p>

                    {/* What it means */}
                    <p className="text-sm text-gray-600 leading-relaxed">{def.what}</p>

                    {/* Formula — only when present */}
                    {def.formula && (
                      <div className="mt-1.5 inline-flex items-center gap-1.5 bg-gray-100 rounded px-2.5 py-1">
                        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Formula</span>
                        <span className="text-xs font-mono text-gray-800">{def.formula}</span>
                      </div>
                    )}

                    {/* Example */}
                    <div className="mt-2 rounded-lg bg-green-50 border border-green-100 px-3 py-2">
                      <p className="text-xs text-green-700 font-semibold mb-0.5">Example</p>
                      <p className="text-xs text-green-800 leading-relaxed">{def.example}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="border-t px-5 py-3 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function StatsSkeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[...Array(4)].map((_, i) => <div key={i} className="h-24 rounded-lg bg-muted" />)}
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[...Array(4)].map((_, i) => <div key={i} className="h-16 rounded-lg bg-muted" />)}
      </div>
      <div className="h-32 rounded-lg bg-muted" />
    </div>
  )
}

// ── Main export ───────────────────────────────────────────────────────────────

export default function ReportsIndexPage() {
  return (
    <PermissionGuard requiredPermission="pos.reports">
      <ReportsIndex />
    </PermissionGuard>
  )
}

// ── Page body ─────────────────────────────────────────────────────────────────

function ReportsIndex() {
  const { user, isBranchManager } = useAuth()
  const canSeeAllBranches = user?.type === 'user' || isBranchManager

  // Definitions modal
  const [defsOpen, setDefsOpen] = useState(false)

  // Date range state
  const defaultRange = getPresetRange('this_month')
  const [startDate,    setStartDate]    = useState(defaultRange.start)
  const [endDate,      setEndDate]      = useState(defaultRange.end)
  const [activePreset, setActivePreset] = useState('this_month')

  // Report data state
  const [report,  setReport]  = useState<PeriodSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState(false)

  // Auto-fetch on mount and whenever the date range changes
  useEffect(() => { fetchReport() }, [startDate, endDate])

  async function fetchReport() {
    setLoading(true)
    setError(false)
    try {
      const res = await fetch(`/api/reports/period?startDate=${startDate}&endDate=${endDate}`)
      if (res.ok) {
        const data = await res.json()
        setReport(data.report)
      } else {
        setError(true)
      }
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  function applyPreset(preset: string) {
    const range = getPresetRange(preset)
    setStartDate(range.start)
    setEndDate(range.end)
    setActivePreset(preset)
  }

  function handleDateChange(field: 'start' | 'end', value: string) {
    if (field === 'start') setStartDate(value)
    else setEndDate(value)
    setActivePreset('custom')
  }

  const presets = [
    { key: 'this_month', label: 'This Month' },
    { key: 'last_month', label: 'Last Month' },
    { key: 'last_7',     label: 'Last 7 days' },
    { key: 'last_30',    label: 'Last 30 days' },
    { key: 'this_year',  label: 'This Year' },
  ]

  return (
    <div className="space-y-6">

      {/* ── Page heading ─────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold">Reports</h1>
          <p className="text-sm text-muted-foreground">Business performance overview</p>
        </div>
        <button
          onClick={() => setDefsOpen(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 hover:border-green-400 transition-colors text-sm text-gray-600 hover:text-green-700 shrink-0"
        >
          <BookOpen size={14} />
          Definitions
        </button>
      </div>

      <DefinitionsModal open={defsOpen} onClose={() => setDefsOpen(false)} />

      {/* ── Date range controls ───────────────────────────────────────────── */}
      <div className="bg-white rounded-lg border p-3 space-y-3">
        <div className="flex flex-wrap gap-2">
          {presets.map(p => (
            <button
              key={p.key}
              onClick={() => applyPreset(p.key)}
              className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                activePreset === p.key
                  ? 'bg-green-600 text-white border-green-600'
                  : 'bg-white text-gray-700 border-gray-300 hover:border-green-400'
              }`}
            >
              {p.label}
            </button>
          ))}
          {activePreset === 'custom' && (
            <span className="px-3 py-1 rounded-full text-xs font-medium border bg-amber-50 text-amber-700 border-amber-300">
              Custom
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Calendar size={14} className="text-muted-foreground" />
          <input
            type="date"
            value={startDate}
            onChange={e => handleDateChange('start', e.target.value)}
            className="border rounded px-2 py-1 text-sm h-8 w-36"
          />
          <span className="text-xs text-muted-foreground">to</span>
          <input
            type="date"
            value={endDate}
            onChange={e => handleDateChange('end', e.target.value)}
            className="border rounded px-2 py-1 text-sm h-8 w-36"
          />
        </div>
      </div>

      {/* ── Stats area ───────────────────────────────────────────────────── */}
      {loading && <StatsSkeleton />}

      {!loading && error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 flex items-center justify-between">
          <span>Failed to load stats.</span>
          <button onClick={fetchReport} className="underline font-medium ml-4">Retry</button>
        </div>
      )}

      {!loading && !error && report && (
        <div className="space-y-4">

          {/* ── Headline cards (4 across) ──────────────────────────────── */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="rounded-lg border bg-blue-50 border-blue-200 p-4">
              <div className="flex items-center gap-2 mb-1">
                <TrendingUp size={16} className="text-blue-600" />
                <p className="text-xs text-blue-700 font-medium">Total Sales</p>
              </div>
              <p className="text-2xl font-bold text-blue-900">{report.summary.totalSales}</p>
              <p className="text-xs text-blue-600">{formatCurrency(report.summary.totalSalesAmount)}</p>
            </div>

            <div className="rounded-lg border bg-green-50 border-green-200 p-4">
              <div className="flex items-center gap-2 mb-1">
                <DollarSign size={16} className="text-green-600" />
                <p className="text-xs text-green-700 font-medium">Total Collected</p>
              </div>
              <p className="text-2xl font-bold text-green-900">{formatCurrency(report.summary.totalCollected)}</p>
              <p className="text-xs text-green-600">Inc. credit payments</p>
            </div>

            <div className="rounded-lg border bg-amber-50 border-amber-200 p-4">
              <div className="flex items-center gap-2 mb-1">
                <CreditCard size={16} className="text-amber-600" />
                <p className="text-xs text-amber-700 font-medium">Credit Issued</p>
              </div>
              <p className="text-2xl font-bold text-amber-900">{formatCurrency(report.summary.totalCreditIssued)}</p>
              <p className="text-xs text-amber-600">{report.creditSales.length} sales</p>
            </div>

            <div className={`rounded-lg border p-4 ${report.summary.netCash >= 0 ? 'bg-green-50 border-green-300' : 'bg-red-50 border-red-300'}`}>
              <div className="flex items-center gap-2 mb-1">
                {report.summary.netCash >= 0
                  ? <TrendingUp size={16} className="text-green-600" />
                  : <TrendingDown size={16} className="text-red-600" />}
                <p className={`text-xs font-medium ${report.summary.netCash >= 0 ? 'text-green-700' : 'text-red-700'}`}>Net Cash</p>
              </div>
              <p className={`text-2xl font-bold ${report.summary.netCash >= 0 ? 'text-green-900' : 'text-red-900'}`}>
                {formatCurrency(report.summary.netCash)}
              </p>
              <p className={`text-xs ${report.summary.netCash >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                After expenses & stock
              </p>
            </div>
          </div>

          {/* ── Profitability panel (pos.buying-price only) ────────────── */}
          {report.summary.showCost && report.summary.grossProfit !== null && (
            <div className={`rounded-lg border-2 p-4 ${
              (report.summary.netProfit ?? 0) >= 0 ? 'bg-green-50 border-green-300' : 'bg-red-50 border-red-300'
            }`}>
              <div className="flex items-center gap-2 mb-3">
                {(report.summary.netProfit ?? 0) >= 0
                  ? <TrendingUp size={18} className="text-green-700" />
                  : <TrendingDown size={18} className="text-red-700" />}
                <h3 className={`text-sm font-bold ${(report.summary.netProfit ?? 0) >= 0 ? 'text-green-900' : 'text-red-900'}`}>
                  {(report.summary.netProfit ?? 0) >= 0 ? 'Profit' : 'Loss'} Summary
                </h3>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">Revenue</p>
                  <p className="font-semibold">{formatCurrency(report.summary.totalSalesAmount)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">COGS</p>
                  <p className="font-semibold text-red-600">− {formatCurrency(report.summary.totalCOGS ?? 0)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Gross Profit</p>
                  <p className={`font-semibold ${report.summary.grossProfit >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                    {formatCurrency(report.summary.grossProfit)}
                    <span className="text-xs font-normal ml-1 opacity-70">({report.summary.grossMarginPct}%)</span>
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Net Profit</p>
                  <p className={`font-bold text-lg ${(report.summary.netProfit ?? 0) >= 0 ? 'text-green-900' : 'text-red-900'}`}>
                    {/* Keep the loss sign visible: a negative net profit renders as "− KES x". */}
                    {(report.summary.netProfit ?? 0) < 0 ? '− ' : ''}
                    {formatCurrency(Math.abs(report.summary.netProfit ?? 0))}
                    {report.summary.netProfitMarginPct !== null && (
                      <span className="text-xs font-normal ml-1 opacity-70">({(report.summary.netProfitMarginPct ?? 0) < 0 ? '−' : ''}{Math.abs(report.summary.netProfitMarginPct ?? 0)}%)</span>
                    )}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ── Secondary stats row ────────────────────────────────────── */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="bg-teal-50 border border-teal-200 rounded-lg p-3">
              <p className="text-xs text-teal-700 font-medium mb-1">Deposits Received</p>
              <p className="text-lg font-bold text-teal-900">{formatCurrency(report.summary.totalDepositsReceived)}</p>
            </div>
            <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
              <p className="text-xs text-orange-700 font-medium mb-1">Stock Cash Out</p>
              <p className="text-lg font-bold text-orange-900">{formatCurrency(report.summary.totalStockCashOut)}</p>
            </div>
            <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3">
              <p className="text-xs text-indigo-700 font-medium mb-1">Credit Recovered</p>
              <p className="text-lg font-bold text-indigo-900">{formatCurrency(report.summary.totalCreditPaymentsReceived)}</p>
            </div>
            <div className="bg-red-50 border border-red-200 rounded-lg p-3">
              <p className="text-xs text-red-700 font-medium mb-1">Expenses</p>
              <p className="text-lg font-bold text-red-900">{formatCurrency(report.summary.totalExpenses)}</p>
            </div>
            <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
              <p className="text-xs text-purple-700 font-medium mb-1">Discounts</p>
              <p className="text-lg font-bold text-purple-900">{formatCurrency(report.summary.totalDiscount)}</p>
            </div>
          </div>

          {/* ── Revenue by source ──────────────────────────────────────── */}
          {report.sourceBreakdown && (
            <div className="bg-white rounded-lg border p-4">
              <h3 className="text-sm font-semibold text-gray-700 mb-3">Revenue by Source</h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {([
                  ['POS',          report.sourceBreakdown.pos],
                  ['Bar',          report.sourceBreakdown.bar],
                  ['Kitchen',      report.sourceBreakdown.kds],
                  ['Rentals',      report.sourceBreakdown.rental],
                ] as [string, { count: number; revenue: number } | undefined][])
                  .filter(([, src]) => (src?.revenue ?? 0) > 0)
                  .map(([label, src]) => (
                    <div key={label} className="rounded-lg border p-3 bg-gray-50">
                      <p className="text-xs text-muted-foreground">{label}</p>
                      <p className="font-bold text-base text-green-700">{formatCurrency(src?.revenue ?? 0)}</p>
                      <p className="text-xs text-muted-foreground">{src?.count ?? 0} order{(src?.count ?? 0) === 1 ? '' : 's'}</p>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* ── Stock Financial Position ───────────────────────────────── */}
          {((report.summary.totalOutstandingPayables > 0)
            || ((report.summary.totalOutstandingAdvances ?? 0) > 0)
            || (report.inventory && report.inventory.stockValue > 0)) && (
            <div className="bg-white rounded-lg border p-4">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Stock Financial Position</h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {report.inventory && (
                  <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                    <p className="text-xs text-blue-700 font-medium mb-1">Stock Value</p>
                    <p className="text-xl font-bold text-blue-900">{formatCurrency(report.inventory.stockValue)}</p>
                    <p className="text-xs text-blue-600">{report.inventory.total} products</p>
                  </div>
                )}
                {report.summary.totalStockCashOut > 0 && (
                  <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                    <p className="text-xs text-blue-700 font-medium mb-1">Invested This Period</p>
                    <p className="text-xl font-bold text-blue-900">{formatCurrency(report.summary.totalStockCashOut)}</p>
                    <p className="text-xs text-blue-600">Paid stock receipts</p>
                  </div>
                )}
                {report.summary.totalOutstandingPayables > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                    <p className="text-xs text-amber-700 font-medium mb-1">Owed to Suppliers</p>
                    <p className="text-xl font-bold text-amber-900">{formatCurrency(report.summary.totalOutstandingPayables)}</p>
                    <p className="text-xs text-amber-600">Unpaid receipts</p>
                  </div>
                )}
                {(report.summary.totalOutstandingAdvances ?? 0) > 0 && (
                  <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
                    <p className="text-xs text-purple-700 font-medium mb-1">Advances Out</p>
                    <p className="text-xl font-bold text-purple-900">{formatCurrency(report.summary.totalOutstandingAdvances ?? 0)}</p>
                    <p className="text-xs text-purple-600">Awaiting delivery</p>
                  </div>
                )}
                {((report.summary.totalOutstandingPayables > 0) || ((report.summary.totalOutstandingAdvances ?? 0) > 0)) && (
                  <div className={`rounded-lg border p-3 ${
                    (report.summary.netSupplierPosition ?? 0) > 0
                      ? 'bg-red-50 border-red-200'
                      : (report.summary.netSupplierPosition ?? 0) < 0
                        ? 'bg-green-50 border-green-200'
                        : 'bg-gray-50 border-gray-200'
                  }`}>
                    <p className={`text-xs font-medium mb-1 ${
                      (report.summary.netSupplierPosition ?? 0) > 0 ? 'text-red-700'
                      : (report.summary.netSupplierPosition ?? 0) < 0 ? 'text-green-700'
                      : 'text-gray-700'
                    }`}>Net Supplier Position</p>
                    <p className={`text-xl font-bold ${
                      (report.summary.netSupplierPosition ?? 0) > 0 ? 'text-red-900'
                      : (report.summary.netSupplierPosition ?? 0) < 0 ? 'text-green-900'
                      : 'text-gray-900'
                    }`}>
                      KES {Math.abs(report.summary.netSupplierPosition ?? 0).toLocaleString()}
                    </p>
                    <p className={`text-xs ${
                      (report.summary.netSupplierPosition ?? 0) > 0 ? 'text-red-600'
                      : (report.summary.netSupplierPosition ?? 0) < 0 ? 'text-green-600'
                      : 'text-gray-500'
                    }`}>
                      {(report.summary.netSupplierPosition ?? 0) > 0 ? 'You owe more'
                        : (report.summary.netSupplierPosition ?? 0) < 0 ? 'Suppliers owe you goods'
                        : 'Balanced'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Inventory quick stats ──────────────────────────────────── */}
          {report.inventory && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-lg border bg-white p-3">
                <p className="text-xs text-muted-foreground">Products</p>
                <p className="text-xl font-bold">{report.inventory.total}</p>
              </div>
              <div className="rounded-lg border bg-white p-3">
                <p className="text-xs text-muted-foreground">Low Stock</p>
                <p className={`text-xl font-bold ${report.inventory.lowStockItems > 0 ? 'text-red-600' : ''}`}>
                  {report.inventory.lowStockItems}
                </p>
              </div>
              <div className="rounded-lg border bg-white p-3">
                <p className="text-xs text-muted-foreground">Out of Stock</p>
                <p className={`text-xl font-bold ${report.inventory.outOfStockItems > 0 ? 'text-red-600' : ''}`}>
                  {report.inventory.outOfStockItems}
                </p>
              </div>
              {report.inventory.estimatedProfit !== undefined && (
                <div className="rounded-lg border bg-white p-3">
                  <p className="text-xs text-muted-foreground">Est. Stock Profit</p>
                  <p className="text-xl font-bold">{formatCurrency(report.inventory.estimatedProfit)}</p>
                </div>
              )}
            </div>
          )}

          {/* ── Payment methods ────────────────────────────────────────── */}
          {report.paymentMethods.methods.filter(m => m.toLowerCase() !== 'credit').length > 0 && (
            <div className="bg-white rounded-lg border p-4">
              <h3 className="text-sm font-semibold text-gray-700 mb-3">Payment Methods</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
                {Array.from(new Set([
                  ...report.paymentMethods.methods.filter(m => m.toLowerCase() !== 'credit'),
                  ...Object.keys(report.paymentMethods.expensesByMethod || {}),
                  ...Object.keys(report.paymentMethods.stockOutByMethod || {}),
                ])).sort().map(method => {
                  const collected  = report.paymentMethods.totalsByMethod[method] || 0
                  const expenses   = (report.paymentMethods.expensesByMethod || {})[method] || 0
                  const stockOut   = (report.paymentMethods.stockOutByMethod || {})[method] || 0
                  const net        = (report.paymentMethods.netByMethod || {})[method] ?? (collected - expenses - stockOut)
                  const hasOutflow = expenses > 0 || stockOut > 0
                  const colors     = getMethodColor(method)
                  return (
                    <div key={method} className={`${colors.card} border rounded p-2`}>
                      <p className={`text-xs font-semibold mb-1 ${colors.label}`}>{method}</p>
                      <div className="flex items-center justify-between text-xs mb-0.5">
                        <span className="text-muted-foreground">Collected</span>
                        <span className="font-medium">{formatCurrency(collected)}</span>
                      </div>
                      {expenses > 0 && (
                        <div className="flex items-center justify-between text-xs mb-0.5">
                          <span className="text-red-600">Expenses</span>
                          <span className="text-red-600 font-medium">− {formatCurrency(expenses)}</span>
                        </div>
                      )}
                      {stockOut > 0 && (
                        <div className="flex items-center justify-between text-xs mb-0.5">
                          <span className="text-red-600">Stock Out</span>
                          <span className="text-red-600 font-medium">− {formatCurrency(stockOut)}</span>
                        </div>
                      )}
                      {hasOutflow && <div className="border-t border-current opacity-20 my-1" />}
                      <div className="flex items-center justify-between">
                        <span className={`text-xs font-semibold ${colors.label}`}>{hasOutflow ? 'Net' : ''}</span>
                        <span className={`text-base font-bold ${net >= 0 ? colors.val : 'text-red-700'}`}>
                          {formatCurrency(net)}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* ── Top Products ───────────────────────────────────────────── */}
          {report.topProducts && report.topProducts.length > 0 && (
            <div className="bg-white rounded-lg border p-4">
              <h3 className="text-sm font-semibold text-gray-700 mb-3">Top Products</h3>
              <div className="space-y-2">
                {report.topProducts.slice(0, 10).map((p, i) => (
                  <div key={`${p.name}-${i}`} className="flex items-center justify-between text-sm border-b last:border-0 pb-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge variant="outline" className="w-5 h-5 flex items-center justify-center p-0 text-xs shrink-0">{i + 1}</Badge>
                      <span className="font-medium truncate">{p.name}</span>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 ml-3">
                      <span className="text-xs text-muted-foreground">{p.quantity} sold</span>
                      <span className="font-semibold text-green-700">{formatCurrency(p.revenue)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Customer deposits outstanding ──────────────────────────── */}
          {report.summary.totalOutstandingDeposits > 0 && (
            <div className="flex items-center gap-2 border rounded-lg p-3 bg-teal-50">
              <Wallet size={14} className="text-teal-600 flex-shrink-0" />
              <div>
                <p className="text-xs text-teal-700 font-medium">Customer Deposits Held</p>
                <p className="font-bold text-teal-900">{formatCurrency(report.summary.totalOutstandingDeposits)}</p>
                <p className="text-xs text-teal-600">Liability — owed back to customers</p>
              </div>
            </div>
          )}

        </div>
      )}

      {/* ── Divider before nav cards ──────────────────────────────────────── */}
      <Separator />

      {/* ── Report navigation cards (unchanged) ──────────────────────────── */}
      <div>
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Detailed Reports</p>
        <div className="space-y-3 max-w-xl">

          <Link href="/dashboard/reports/period">
            <div className="border border-green-200 bg-green-50/50 hover:bg-green-50 hover:border-green-300 transition-colors cursor-pointer rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-green-100 p-2">
                    <CalendarRange className="h-5 w-5 text-green-700" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-green-900">Financial Report</h3>
                    <p className="text-xs text-green-700">
                      Sales, collections, expenses &amp; credit — payment breakdown by employee
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-green-600 flex-shrink-0" />
              </div>
            </div>
          </Link>

          <Link href="/dashboard/reports/end-of-day">
            <div className="border border-blue-200 bg-blue-50/50 hover:bg-blue-50 hover:border-blue-300 transition-colors cursor-pointer rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-blue-100 p-2">
                    <CalendarClock className="h-5 w-5 text-blue-700" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-blue-900">End-of-Day Report</h3>
                    <p className="text-xs text-blue-700">
                      Full daily breakdown — payment methods, deposits, stock purchases &amp; pending expenses
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-blue-600 flex-shrink-0" />
              </div>
            </div>
          </Link>

          <Link href="/dashboard/reports/export">
            <div className="border border-gray-200 bg-gray-50/50 hover:bg-gray-50 hover:border-gray-300 transition-colors cursor-pointer rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-gray-100 p-2">
                    <FileText className="h-5 w-5 text-gray-700" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900">Data Export</h3>
                    <p className="text-xs text-gray-600">
                      Sales, inventory, profit, stock movements — download as JSON or CSV
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-gray-500 flex-shrink-0" />
              </div>
            </div>
          </Link>

          {canSeeAllBranches && (
            <Link href="/dashboard/reports/all-branches">
              <div className="border border-purple-200 bg-purple-50/50 hover:bg-purple-50 hover:border-purple-300 transition-colors cursor-pointer rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="rounded-full bg-purple-100 p-2">
                      <Building2 className="h-5 w-5 text-purple-700" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-purple-900">All Branches</h3>
                      <p className="text-xs text-purple-700">
                        Daily financial summary across all branches — collections, expenses, net cash by employee
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-purple-600 flex-shrink-0" />
                </div>
              </div>
            </Link>
          )}

        </div>
      </div>

    </div>
  )
}
