'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { SlidersHorizontal, ChevronLeft, ChevronRight, ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { LoadingOrOffline } from '@/components/offline-indicator'

interface AdjustmentRow {
  _id: string
  customerId: string
  customerName: string
  date: string
  track: 'credit' | 'deposit'
  amount: number
  balanceAfter: number | null
  reason: string
  depositId: string | null
  branchId: string | null
  branchName: string | null
  postedBy: string | null
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}
function fmtTime(d: string) {
  return new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export default function AdjustmentsReportPage() {
  return (
    <PermissionGuard requiredPermission="core.customers">
      <AdjustmentsReportContent />
    </PermissionGuard>
  )
}

function AdjustmentsReportContent() {
  const router = useRouter()

  const [rows, setRows]         = useState<AdjustmentRow[]>([])
  const [loading, setLoading]   = useState(true)
  const [isOffline, setIsOffline] = useState(false)
  const [denied, setDenied]     = useState(false)
  const [page, setPage]         = useState(1)
  const [pages, setPages]       = useState(1)
  const [total, setTotal]        = useState(0)

  const load = useCallback(async (pageNum: number) => {
    setLoading(true)
    setIsOffline(false)
    try {
      const res = await fetch(`/api/customers/adjustments?page=${pageNum}&limit=50`)
      if (res.status === 403) { setDenied(true); setLoading(false); return }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        toast.error(data.error || 'Failed to load adjustments')
      } else {
        const data = await res.json()
        setRows(data.adjustments || [])
        setPages(data.pages ?? 1)
        setTotal(data.total ?? 0)
        setPage(data.page ?? pageNum)
      }
    } catch {
      setIsOffline(true)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load(1) }, [load])

  if (denied) {
    return (
      <div className="py-16 text-center">
        <SlidersHorizontal size={32} className="mx-auto mb-3 text-gray-300 rotate-90" />
        <p className="text-sm font-medium text-gray-600">Owner access only</p>
        <p className="text-xs text-gray-400 mt-1">
          The adjustment log is visible only to the account owner.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <button onClick={() => router.push('/dashboard/customers')}
        className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors">
        <ArrowLeft size={15} /> Back to Customers
      </button>

      <div>
        <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
          <SlidersHorizontal size={18} className="text-orange-500 rotate-90" />
          Adjustment Log
        </h1>
        <p className="text-sm text-gray-500 mt-0.5">
          Every manual balance correction posted across the business. {total > 0 && `(${total} total)`}
        </p>
      </div>

      <LoadingOrOffline isLoading={loading} isOffline={isOffline} onRetry={() => load(page)}
        loadingText="Loading adjustments…"
        offlineMessage="Unable to load adjustments. Please check your connection.">
        {rows.length === 0 ? (
          <div className="py-16 text-center text-sm text-gray-400 bg-white rounded-lg border border-gray-200">
            <p className="font-medium">No adjustments recorded</p>
            <p className="text-xs mt-1">
              Owner-posted balance corrections will appear here with their reason and audit trail.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {rows.map(a => {
              const reduced = (a.amount ?? 0) < 0
              const isDepositTrack = a.track === 'deposit'
              return (
                <div key={a._id} className="bg-white rounded-lg border border-orange-200 overflow-hidden">
                  <div className="flex items-start gap-3 px-4 py-3">
                    <div className="w-9 h-9 rounded-full bg-orange-100 flex items-center justify-center shrink-0">
                      <SlidersHorizontal size={15} className="text-orange-600 rotate-90" />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          onClick={() => router.push(`/dashboard/customers/${a.customerId}`)}
                          className="text-sm font-semibold text-gray-900 hover:text-blue-600 transition-colors truncate"
                        >
                          {a.customerName}
                        </button>
                        <span className={`text-xs font-semibold rounded px-1.5 py-0.5 border ${
                          isDepositTrack
                            ? 'bg-teal-50 text-teal-700 border-teal-200'
                            : 'bg-red-50 text-red-700 border-red-200'
                        }`}>
                          {isDepositTrack ? 'Deposit balance' : 'Debt balance'}
                        </span>
                        <span className={`text-xs font-semibold rounded px-1.5 py-0.5 border ${
                          reduced
                            ? 'bg-green-50 text-green-700 border-green-200'
                            : 'bg-orange-50 text-orange-700 border-orange-200'
                        }`}>
                          {reduced ? '−' : '+'}KES {Math.abs(a.amount ?? 0).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {fmtDate(a.date)} at {fmtTime(a.date)}
                        {a.postedBy && <> · posted by {a.postedBy}</>}
                        {a.branchName && <> · {a.branchName}</>}
                      </p>
                      {a.reason && (
                        <p className="text-xs text-gray-600 mt-1.5 bg-gray-50 border border-gray-100 rounded px-2.5 py-1.5">
                          {a.reason}
                        </p>
                      )}
                    </div>

                    <div className="text-right shrink-0 min-w-[90px]">
                      <p className="text-[10px] uppercase tracking-wide text-gray-400 font-semibold">
                        Balance after
                      </p>
                      <p className={`text-sm font-bold ${
                        a.balanceAfter == null ? 'text-gray-400' :
                        isDepositTrack ? 'text-teal-700' :
                        a.balanceAfter > 0 ? 'text-red-600' : 'text-green-600'
                      }`}>
                        {a.balanceAfter == null ? '—' : `KES ${a.balanceAfter.toLocaleString()}`}
                      </p>
                    </div>
                  </div>
                </div>
              )
            })}

            {pages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <button
                  onClick={() => load(Math.max(1, page - 1))}
                  disabled={page <= 1}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                >
                  <ChevronLeft size={13} /> Previous
                </button>
                <span className="text-xs text-gray-400">Page {page} of {pages}</span>
                <button
                  onClick={() => load(Math.min(pages, page + 1))}
                  disabled={page >= pages}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                >
                  Next <ChevronRight size={13} />
                </button>
              </div>
            )}
          </div>
        )}
      </LoadingOrOffline>
    </div>
  )
}
