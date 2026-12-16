'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Loader2, TrendingDown, TrendingUp, ExternalLink, AlertCircle, Building2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/hooks/use-auth'

// ── Types (mirrors lib/reports/branch-summary.ts) ────────────────────────────

interface EmployeeRow {
  staffId: string
  employeeName: string
  methods: Record<string, number>
  total: number
}

interface BranchSummary {
  branchId: string
  branchName: string
  branchCode: string
  methods: string[]
  employeeBreakdown: EmployeeRow[]
  totalsByMethod: Record<string, number>
  grandTotal: number
  totalExpenses: number
  expensesByMethod: Record<string, number>
  totalStockCashOut: number
  stockOutByMethod: Record<string, number>
  depositRefundsByMethod: Record<string, number>
  netByMethod: Record<string, number>
  netCash: number
  totalSales: number
  totalSalesAmount: number
  totalCollected: number
  creditIssued: number
  creditCollected: number
  pendingExpensesCount: number
  pendingExpensesTotal: number
}

interface CombinedSummary extends BranchSummary {
  grandTotalCollected: number
}

interface ReportData {
  isPeriod: boolean
  start: string
  end: string
  branches: BranchSummary[]
  combined: CombinedSummary | null
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return n.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
}

function today(): string {
  return new Date().toISOString().split('T')[0]
}

function firstOfMonth(): string {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0]
}

// ── Branch section component ──────────────────────────────────────────────────

function BranchSection({
  summary,
  isPeriod,
  currency,
}: {
  summary: BranchSummary
  isPeriod: boolean
  currency: string
}) {
  const methods = summary.methods

  // Build deduction rows — only show methods where there's something to show
  const allOutflowMethods = Array.from(
    new Set([
      ...Object.keys(summary.expensesByMethod),
      ...Object.keys(summary.stockOutByMethod),
      ...Object.keys(summary.depositRefundsByMethod),
    ])
  ).sort()

  return (
    <div className="border rounded-lg overflow-hidden bg-white dark:bg-card">
      {/* Branch header */}
      <div className="flex items-center justify-between px-4 py-3 bg-muted/40 border-b">
        <div className="flex items-center gap-2">
          <Building2 size={16} className="text-muted-foreground" />
          <span className="font-semibold text-sm">{summary.branchName}</span>
          <Badge variant="outline" className="text-[10px] px-1.5 py-0">{summary.branchCode}</Badge>
        </div>
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span>{summary.totalSales} sale{summary.totalSales !== 1 ? 's' : ''}</span>
          <span>{currency} {fmt(summary.totalSalesAmount)} revenue</span>
          <a
            href={`/dashboard/reports/end-of-day?branchId=${summary.branchId}`}
            className="flex items-center gap-1 text-blue-600 hover:underline"
          >
            Full report <ExternalLink size={11} />
          </a>
        </div>
      </div>

      {/* Employee payment breakdown table */}
      {methods.length === 0 ? (
        <div className="px-4 py-6 text-center text-sm text-muted-foreground">
          No transactions recorded
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b bg-muted/20">
                <th className="text-left px-4 py-2 font-medium text-muted-foreground w-40">Employee</th>
                {methods.map(m => (
                  <th key={m} className="text-right px-3 py-2 font-medium text-muted-foreground whitespace-nowrap">
                    {m}
                  </th>
                ))}
                <th className="text-right px-4 py-2 font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {summary.employeeBreakdown.map(row => (
                <tr key={row.staffId} className="border-b last:border-0 hover:bg-muted/10">
                  <td className="px-4 py-2 font-medium">{row.employeeName}</td>
                  {methods.map(m => (
                    <td key={m} className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                      {row.methods[m] ? fmt(row.methods[m]) : '—'}
                    </td>
                  ))}
                  <td className="px-4 py-2 text-right font-semibold tabular-nums">
                    {fmt(row.total)}
                  </td>
                </tr>
              ))}

              {/* Collected subtotal row */}
              <tr className="border-b bg-green-50 dark:bg-green-950/20 font-semibold">
                <td className="px-4 py-2 text-green-800 dark:text-green-300">Collected</td>
                {methods.map(m => (
                  <td key={m} className="px-3 py-2 text-right tabular-nums text-green-800 dark:text-green-300">
                    {summary.totalsByMethod[m] ? fmt(summary.totalsByMethod[m]) : '—'}
                  </td>
                ))}
                <td className="px-4 py-2 text-right tabular-nums text-green-800 dark:text-green-300">
                  {fmt(summary.grandTotal)}
                </td>
              </tr>

              {/* Credit issued — single-value row */}
              {summary.creditIssued > 0 && (
                <tr className="border-b">
                  <td className="px-4 py-2 text-muted-foreground">Credit Issued</td>
                  <td colSpan={methods.length} />
                  <td className="px-4 py-2 text-right tabular-nums text-orange-600">
                    -{fmt(summary.creditIssued)}
                  </td>
                </tr>
              )}

              {/* Expenses row */}
              {summary.totalExpenses > 0 && (
                <tr className="border-b">
                  <td className="px-4 py-2 text-muted-foreground">Expenses</td>
                  {methods.map(m => (
                    <td key={m} className="px-3 py-2 text-right tabular-nums text-red-600">
                      {summary.expensesByMethod[m] ? `-${fmt(summary.expensesByMethod[m])}` : '—'}
                    </td>
                  ))}
                  <td className="px-4 py-2 text-right tabular-nums font-medium text-red-600">
                    -{fmt(summary.totalExpenses)}
                  </td>
                </tr>
              )}

              {/* Stock out row */}
              {summary.totalStockCashOut > 0 && (
                <tr className="border-b">
                  <td className="px-4 py-2 text-muted-foreground">Stock out</td>
                  {methods.map(m => (
                    <td key={m} className="px-3 py-2 text-right tabular-nums text-red-600">
                      {summary.stockOutByMethod[m] ? `-${fmt(summary.stockOutByMethod[m])}` : '—'}
                    </td>
                  ))}
                  <td className="px-4 py-2 text-right tabular-nums font-medium text-red-600">
                    -{fmt(summary.totalStockCashOut)}
                  </td>
                </tr>
              )}

              {/* Net cash row */}
              <tr className={`font-bold ${summary.netCash >= 0 ? 'bg-blue-50 dark:bg-blue-950/20' : 'bg-red-50 dark:bg-red-950/20'}`}>
                <td className="px-4 py-2.5">Net Cash</td>
                {methods.map(m => (
                  <td key={m} className="px-3 py-2.5 text-right tabular-nums">
                    {summary.netByMethod[m] !== undefined ? fmt(summary.netByMethod[m]) : '—'}
                  </td>
                ))}
                <td className={`px-4 py-2.5 text-right tabular-nums text-base ${summary.netCash >= 0 ? 'text-blue-700 dark:text-blue-300' : 'text-red-700 dark:text-red-300'}`}>
                  {currency} {fmt(summary.netCash)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* Pending expenses note — daily only */}
      {!isPeriod && summary.pendingExpensesCount > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 bg-yellow-50 dark:bg-yellow-950/20 border-t text-xs text-yellow-800 dark:text-yellow-300">
          <AlertCircle size={12} />
          {summary.pendingExpensesCount} pending expense{summary.pendingExpensesCount !== 1 ? 's' : ''} totalling{' '}
          {currency} {fmt(summary.pendingExpensesTotal)} not included above
        </div>
      )}

      {/* Credit collected note */}
      {summary.creditCollected > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 bg-green-50/50 dark:bg-green-950/10 border-t text-xs text-green-700 dark:text-green-400">
          <TrendingUp size={12} />
          {currency} {fmt(summary.creditCollected)} credit collected (included in totals above)
        </div>
      )}
    </div>
  )
}

// ── Combined totals component ─────────────────────────────────────────────────

function CombinedSection({
  combined,
  branchCount,
  isPeriod,
  currency,
}: {
  combined: CombinedSummary
  branchCount: number
  isPeriod: boolean
  currency: string
}) {
  const methods = combined.methods

  return (
    <div className="border-2 border-primary/30 rounded-lg overflow-hidden bg-white dark:bg-card">
      <div className="flex items-center justify-between px-4 py-3 bg-primary/5 border-b">
        <div className="flex items-center gap-2">
          <span className="font-bold text-sm">All Branches Combined</span>
          <Badge className="text-[10px]">{branchCount} branches</Badge>
        </div>
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span>{combined.totalSales} total sales</span>
          <span>{currency} {fmt(combined.totalSalesAmount)} total revenue</span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b bg-muted/20">
              <th className="text-left px-4 py-2 font-medium text-muted-foreground w-40">Employee</th>
              {methods.map(m => (
                <th key={m} className="text-right px-3 py-2 font-medium text-muted-foreground whitespace-nowrap">
                  {m}
                </th>
              ))}
              <th className="text-right px-4 py-2 font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {combined.employeeBreakdown.map(row => (
              <tr key={row.staffId} className="border-b last:border-0 hover:bg-muted/10">
                <td className="px-4 py-2 font-medium">{row.employeeName}</td>
                {methods.map(m => (
                  <td key={m} className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {row.methods[m] ? fmt(row.methods[m]) : '—'}
                  </td>
                ))}
                <td className="px-4 py-2 text-right font-semibold tabular-nums">
                  {fmt(row.total)}
                </td>
              </tr>
            ))}

            {/* Collected subtotal */}
            <tr className="border-b bg-green-50 dark:bg-green-950/20 font-semibold">
              <td className="px-4 py-2 text-green-800 dark:text-green-300">Collected</td>
              {methods.map(m => (
                <td key={m} className="px-3 py-2 text-right tabular-nums text-green-800 dark:text-green-300">
                  {combined.totalsByMethod[m] ? fmt(combined.totalsByMethod[m]) : '—'}
                </td>
              ))}
              <td className="px-4 py-2 text-right tabular-nums text-green-800 dark:text-green-300">
                {fmt(combined.grandTotal)}
              </td>
            </tr>

            {/* Expenses */}
            {combined.totalExpenses > 0 && (
              <tr className="border-b">
                <td className="px-4 py-2 text-muted-foreground">Expenses</td>
                {methods.map(m => (
                  <td key={m} className="px-3 py-2 text-right tabular-nums text-red-600">
                    {combined.expensesByMethod[m] ? `-${fmt(combined.expensesByMethod[m])}` : '—'}
                  </td>
                ))}
                <td className="px-4 py-2 text-right tabular-nums font-medium text-red-600">
                  -{fmt(combined.totalExpenses)}
                </td>
              </tr>
            )}

            {/* Stock out */}
            {combined.totalStockCashOut > 0 && (
              <tr className="border-b">
                <td className="px-4 py-2 text-muted-foreground">Stock out</td>
                {methods.map(m => (
                  <td key={m} className="px-3 py-2 text-right tabular-nums text-red-600">
                    {combined.stockOutByMethod[m] ? `-${fmt(combined.stockOutByMethod[m])}` : '—'}
                  </td>
                ))}
                <td className="px-4 py-2 text-right tabular-nums font-medium text-red-600">
                  -{fmt(combined.totalStockCashOut)}
                </td>
              </tr>
            )}

            {/* Net cash */}
            <tr className={`font-bold text-sm ${combined.netCash >= 0 ? 'bg-blue-50 dark:bg-blue-950/20' : 'bg-red-50 dark:bg-red-950/20'}`}>
              <td className="px-4 py-3">Net Cash</td>
              {methods.map(m => (
                <td key={m} className="px-3 py-3 text-right tabular-nums">
                  {combined.netByMethod[m] !== undefined ? fmt(combined.netByMethod[m]) : '—'}
                </td>
              ))}
              <td className={`px-4 py-3 text-right tabular-nums text-base font-bold ${combined.netCash >= 0 ? 'text-blue-700 dark:text-blue-300' : 'text-red-700 dark:text-red-300'}`}>
                {currency} {fmt(combined.netCash)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Combined pending note */}
      {!isPeriod && combined.pendingExpensesCount > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 bg-yellow-50 dark:bg-yellow-950/20 border-t text-xs text-yellow-800 dark:text-yellow-300">
          <AlertCircle size={12} />
          {combined.pendingExpensesCount} pending expense{combined.pendingExpensesCount !== 1 ? 's' : ''} across all branches totalling{' '}
          {currency} {fmt(combined.pendingExpensesTotal)} not included above
        </div>
      )}
    </div>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

type Mode = 'today' | 'month' | 'custom'

export default function AllBranchesReportPage() {
  const { user, isBranchManager } = useAuth()
  const router = useRouter()

  const [mode, setMode]           = useState<Mode>('today')
  const [customStart, setCustomStart] = useState(firstOfMonth())
  const [customEnd, setCustomEnd]     = useState(today())
  const [loading, setLoading]     = useState(false)
  const [data, setData]           = useState<ReportData | null>(null)
  const [currency, setCurrency]   = useState('KSh')

  // Access check — only owner or branch managers should reach this page
  const canAccess = user?.type === 'user' || isBranchManager

  useEffect(() => {
    if (!user) return
    if (!canAccess) {
      router.replace('/dashboard')
      return
    }
    // Load currency setting
    fetch('/api/settings')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.settings) setCurrency(d.settings?.general?.currency || d.settings?.currency || 'KSh') })
      .catch(() => {})
  }, [user, canAccess])

  // Auto-load on mount and whenever mode/dates change
  useEffect(() => {
    if (!canAccess || !user) return
    fetchReport()
  }, [mode, canAccess, user])

  async function fetchReport() {
    setLoading(true)
    try {
      let url = '/api/reports/multi-branch'
      if (mode === 'today') {
        url += `?date=${today()}`
      } else if (mode === 'month') {
        url += `?startDate=${firstOfMonth()}&endDate=${today()}`
      } else {
        if (!customStart || !customEnd) return
        url += `?startDate=${customStart}&endDate=${customEnd}`
      }
      const res = await fetch(url)
      if (!res.ok) {
        const err = await res.json()
        toast.error(err.error || 'Failed to load report')
        return
      }
      setData(await res.json())
    } catch {
      toast.error('Failed to load report')
    } finally {
      setLoading(false)
    }
  }

  function handleCustomApply() {
    if (!customStart || !customEnd) {
      toast.error('Select both start and end dates')
      return
    }
    if (new Date(customStart) > new Date(customEnd)) {
      toast.error('Start date must be before end date')
      return
    }
    fetchReport()
  }

  if (!user) return null

  if (!canAccess) return (
    <div className="flex items-center justify-center h-64">
      <p className="text-muted-foreground text-sm">You do not have access to this page.</p>
    </div>
  )

  // ── Date range label ───────────────────────────────────────────────────────
  function dateLabel(): string {
    if (!data) return ''
    const s = new Date(data.start).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
    const e = new Date(data.end).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' })
    if (s === e) return s
    return `${s} – ${e}`
  }

  return (
    <div className="p-4 space-y-5 max-w-5xl mx-auto">
      {/* Header */}
      <div>
        <h1 className="text-lg font-bold">All Branches Report</h1>
        <p className="text-xs text-muted-foreground">
          {data ? dateLabel() : 'Financial summary across all your branches'}
        </p>
      </div>

      {/* Date controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex border rounded-md overflow-hidden text-sm">
          {(['today', 'month', 'custom'] as Mode[]).map(m => (
            <button
              key={m}
              onClick={() => { setMode(m); if (m !== 'custom') setData(null) }}
              className={`px-3 py-1.5 transition-colors ${
                mode === m
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {m === 'today' ? 'Today' : m === 'month' ? 'This Month' : 'Custom'}
            </button>
          ))}
        </div>

        {mode === 'custom' && (
          <div className="flex items-center gap-2">
            <Input
              type="date"
              value={customStart}
              max={today()}
              onChange={e => setCustomStart(e.target.value)}
              className="h-8 w-36 text-sm"
            />
            <span className="text-muted-foreground text-sm">–</span>
            <Input
              type="date"
              value={customEnd}
              max={today()}
              onChange={e => setCustomEnd(e.target.value)}
              className="h-8 w-36 text-sm"
            />
            <Button size="sm" onClick={handleCustomApply} className="h-8">
              Apply
            </Button>
          </div>
        )}

        {loading && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground ml-2">
            <Loader2 size={12} className="animate-spin" /> Loading…
          </span>
        )}
      </div>

      {/* Content */}
      {!data && !loading && (
        <div className="text-center py-16 text-muted-foreground text-sm">
          Select a period to load the report
        </div>
      )}

      {data && (
        <div className="space-y-6">
          {/* Per-branch sections */}
          {data.branches.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground text-sm">
              No active branches found
            </div>
          ) : (
            data.branches.map(branch => (
              <BranchSection
                key={branch.branchId}
                summary={branch}
                isPeriod={data.isPeriod}
                currency={currency}
              />
            ))
          )}

          {/* Combined totals */}
          {data.combined && data.branches.length > 1 && (
            <CombinedSection
              combined={data.combined}
              branchCount={data.branches.length}
              isPeriod={data.isPeriod}
              currency={currency}
            />
          )}
        </div>
      )}
    </div>
  )
}
