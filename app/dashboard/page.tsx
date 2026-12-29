'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ShoppingCart, ClipboardList, Package, ArrowLeftRight, BarChart2,
  Receipt, Users, Truck, UserCog, Settings, BedDouble, Pill,
  UtensilsCrossed, Repeat2, Building2, RefreshCcw, FileText,
  FlaskConical, CalendarDays, CreditCard, Layers, TrendingUp,
  ChefHat, Warehouse, ShoppingBag, LayoutDashboard,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useAuth } from '@/hooks/use-auth'
import { useTenantConfig } from '@/hooks/use-tenant-config'
import { visibleModules, type NavContext } from '@/lib/visible-nav'
import { apiGet } from '@/lib/api-client'

// ── Icon map (mirrors sidebar HREF_ICONS) ─────────────────────────────────────
const HREF_ICONS: Record<string, LucideIcon> = {
  '/dashboard/retail/sales':           ShoppingCart,
  '/dashboard/retail/orders':          ClipboardList,
  '/dashboard/retail/inventory':       Package,
  '/dashboard/retail/stock-movements': ArrowLeftRight,
  '/dashboard/retail/reports':         BarChart2,
  '/dashboard/retail/reports/all-branches': Building2,
  '/dashboard/retail/expenses':        Receipt,
  '/dashboard/customers':              Users,
  '/dashboard/suppliers':              Truck,
  '/dashboard/purchases':              ShoppingBag,
  '/dashboard/restocking':             RefreshCcw,
  '/dashboard/quotations':             FileText,
  '/dashboard/staff':                  UserCog,
  '/dashboard/stock-transfers':        Repeat2,
  '/dashboard/settings':               Settings,
  '/dashboard/online-orders':          ShoppingBag,
  '/dashboard/rental-services':        BedDouble,
  '/dashboard/rentals':                Building2,
  '/dashboard/pharmacy/pos':           Pill,
  '/dashboard/pharmacy/inventory':     FlaskConical,
  '/dashboard/pharmacy/patients':      Users,
  '/dashboard/pharmacy/appointments':  CalendarDays,
  '/dashboard/pharmacy/billing':       CreditCard,
  '/dashboard/hospitality/pos':        UtensilsCrossed,
  '/dashboard/hospitality/orders':     ClipboardList,
  '/dashboard/hospitality/menu':       Layers,
  '/dashboard/hospitality/inventory':  Warehouse,
  '/dashboard/hospitality/stock':      ArrowLeftRight,
  '/dashboard/hospitality/production': ChefHat,
  '/dashboard/hospitality/reports':    TrendingUp,
}

function FeatureIcon({ href, size = 20 }: { href: string; size?: number }) {
  const Icon = HREF_ICONS[href] ?? LayoutDashboard
  return <Icon size={size} className="shrink-0" />
}

// ── Module colour accents ─────────────────────────────────────────────────────
const MODULE_COLOURS: Record<string, { header: string; card: string; icon: string }> = {
  retail:       { header: 'bg-green-50 border-green-200',   card: 'hover:bg-green-50 hover:border-green-300',   icon: 'text-green-700' },
  rentals:      { header: 'bg-purple-50 border-purple-200', card: 'hover:bg-purple-50 hover:border-purple-300', icon: 'text-purple-700' },
  pharmacy:     { header: 'bg-blue-50 border-blue-200',     card: 'hover:bg-blue-50 hover:border-blue-300',     icon: 'text-blue-700' },
  hospitality:  { header: 'bg-emerald-50 border-emerald-200', card: 'hover:bg-emerald-50 hover:border-emerald-300', icon: 'text-emerald-700' },
  core:         { header: 'bg-gray-50 border-gray-200',     card: 'hover:bg-gray-50 hover:border-gray-300',     icon: 'text-gray-600' },
}

function colours(key: string) {
  return MODULE_COLOURS[key] ?? MODULE_COLOURS.core
}

// ── Today's summary strip ─────────────────────────────────────────────────────
interface TodayStats {
  totalOrders:  number
  totalRevenue: number
  bySource: { pos: number; bar: number; kds: number; rental: number; hospitality: number }
  byPayment: Record<string, number>
  creditIssued: number
  creditCollected: number
  depositsReceivedTotal: number
}

function TodaySummaryStrip({
  stats,
  showBar,
  showHospitality,
  showKds,
  showRentals,
}: {
  stats: TodayStats
  showBar: boolean
  showHospitality: boolean
  showKds: boolean
  showRentals: boolean
}) {
  function formatMethod(method: string): string {
    if (method === 'mobile_money') return 'M-Pesa'
    if (method === 'cash') return 'Cash'
    if (method === 'card') return 'Card'
    if (method === 'bank_transfer') return 'Bank Transfer'
    return method.charAt(0).toUpperCase() + method.slice(1)
  }

  return (
    <div className="rounded-lg border bg-amber-50 border-amber-200 px-4 py-3">
      <p className="text-xs font-semibold text-amber-700 mb-2 uppercase tracking-wide">Today's Summary</p>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <Link href="/dashboard/breakdown" className="text-gray-700 hover:underline">
          Orders: <strong>{stats.totalOrders}</strong>
        </Link>
        <Link href="/dashboard/breakdown" className="text-gray-700 hover:underline">
          Revenue: <strong>KES {stats.totalRevenue.toLocaleString()}</strong>
        </Link>

        {/* Revenue by source (only show non-zero) */}
        {stats.bySource.pos > 0 && (
          <Link href="/dashboard/breakdown?filter=source_pos" className="text-gray-600 hover:underline">
            POS: <strong>KES {stats.bySource.pos.toLocaleString()}</strong>
          </Link>
        )}
        {showBar && stats.bySource.bar > 0 && (
          <Link href="/dashboard/breakdown?filter=source_bar" className="text-green-700 hover:underline">
            Bar: <strong>KES {stats.bySource.bar.toLocaleString()}</strong>
          </Link>
        )}
        {showHospitality && stats.bySource.hospitality > 0 && (
          <Link href="/dashboard/breakdown?filter=source_hospitality" className="text-emerald-700 hover:underline">
            Hospitality: <strong>KES {stats.bySource.hospitality.toLocaleString()}</strong>
          </Link>
        )}
        {showKds && stats.bySource.kds > 0 && (
          <Link href="/dashboard/breakdown?filter=source_kds" className="text-blue-700 hover:underline">
            Kitchen: <strong>KES {stats.bySource.kds.toLocaleString()}</strong>
          </Link>
        )}
        {showRentals && stats.bySource.rental > 0 && (
          <Link href="/dashboard/breakdown?filter=source_rental" className="text-purple-700 hover:underline">
            Rentals: <strong>KES {stats.bySource.rental.toLocaleString()}</strong>
          </Link>
        )}

        {/* Payment methods — skip 'credit', show all others */}
        {Object.entries(stats.byPayment)
          .filter(([m]) => m.toLowerCase() !== 'credit')
          .map(([method, amt]) => (
            <Link
              key={method}
              href={`/dashboard/breakdown?filter=${encodeURIComponent(method)}`}
              className="text-gray-500 hover:underline"
            >
              {formatMethod(method)}: <strong>KES {(amt as number).toLocaleString()}</strong>
            </Link>
          ))}

        {/* Credit */}
        {stats.creditIssued > 0 && (
          <Link href="/dashboard/breakdown?filter=credit_issued" className="text-amber-600 hover:underline">
            Credit Issued: <strong>KES {stats.creditIssued.toLocaleString()}</strong>
          </Link>
        )}
        {stats.creditCollected > 0 && (
          <Link href="/dashboard/breakdown?filter=credit_collected" className="text-blue-600 hover:underline">
            Credit Collected: <strong>KES {stats.creditCollected.toLocaleString()}</strong>
          </Link>
        )}
      </div>
    </div>
  )
}

// ── Launcher card ─────────────────────────────────────────────────────────────
function FeatureCard({ href, label, moduleKey }: { href: string; label: string; moduleKey: string }) {
  const c = colours(moduleKey)
  return (
    <Link
      href={href}
      className={`flex items-center gap-3 p-4 rounded-lg border border-gray-200 bg-white transition-all ${c.card} group`}
    >
      <span className={`${c.icon} transition-colors`}>
        <FeatureIcon href={href} size={22} />
      </span>
      <span className="text-sm font-medium text-gray-800 group-hover:text-gray-900">{label}</span>
    </Link>
  )
}

// ── Empty state ───────────────────────────────────────────────────────────────
function EmptyLauncher() {
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-6 py-10 text-center">
      <p className="text-sm font-medium text-gray-500">No modules assigned.</p>
      <p className="text-xs text-gray-400 mt-1">Contact your manager to get access.</p>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function DashboardPage() {
  const { user, isLoading: authLoading, isAuthenticated } = useAuth()
  const { features, isLoading: featuresLoading } = useTenantConfig(isAuthenticated)

  const [todayStats, setTodayStats]   = useState<TodayStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [statsError,   setStatsError]   = useState(false)

  // Fetch today summary once on mount (60-second server-side cache handles repeats)
  useEffect(() => {
    if (!isAuthenticated) return
    setStatsLoading(true)
    setStatsError(false)
    apiGet<{ todayStats: TodayStats }>('/api/dashboard/today-summary', { timeout: 15000 })
      .then(result => {
        if (result.success && result.data) {
          setTodayStats(result.data.todayStats)
        } else {
          setStatsError(true)
        }
      })
      .catch(() => setStatsError(true))
      .finally(() => setStatsLoading(false))
  }, [isAuthenticated])

  const isLoading = authLoading || featuresLoading

  // Build nav context from already-cached auth + feature data
  const ctx: NavContext = {
    userType:      user?.type ?? null,
    features,
    permissions:   user?.permissions ?? {},
    isCashierMode: user?.isCashierMode ?? false,
    allowedRoutes: user?.allowedRoutes ?? [],
  }

  const { modules, coreFeatures } = visibleModules(ctx)

  // Source-visibility gates (same keys as the old dashboard page used)
  function can(key: string): boolean {
    if (ctx.userType === 'user') return features[key] === true
    return features[key] === true && ctx.permissions[key] === true
  }
  const showBar         = can('bar.tabs')
  const showHospitality = can('hospitality.pos') || can('hospitality.orders')
  const showKds         = can('kds.orders')
  const showRentals     = can('rentals.bookings') || can('rentals.manage')

  const hasAnyModule = modules.length > 0 || coreFeatures.length > 0

  if (isLoading) {
    return (
      <div className="space-y-4">
        {/* Skeleton strips */}
        <div className="h-16 rounded-lg bg-amber-50 border border-amber-200 animate-pulse" />
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-14 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">
          {user?.type === 'user' ? 'Business overview' : `Welcome, ${user?.name ?? 'Staff'}`}
        </p>
      </div>

      {/* ── TODAY'S SUMMARY strip ─────────────────────────────────────────── */}
      {statsLoading && (
        <div className="h-14 rounded-lg bg-amber-50 border border-amber-200 animate-pulse" />
      )}
      {!statsLoading && statsError && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          Unable to load today's summary.{' '}
          <button
            className="underline font-medium"
            onClick={() => {
              setStatsError(false)
              setStatsLoading(true)
              apiGet<{ todayStats: TodayStats }>('/api/dashboard/today-summary', { timeout: 15000 })
                .then(r => { if (r.success && r.data) setTodayStats(r.data.todayStats); else setStatsError(true) })
                .catch(() => setStatsError(true))
                .finally(() => setStatsLoading(false))
            }}
          >
            Retry
          </button>
        </div>
      )}
      {!statsLoading && !statsError && todayStats && (
        <TodaySummaryStrip
          stats={todayStats}
          showBar={showBar}
          showHospitality={showHospitality}
          showKds={showKds}
          showRentals={showRentals}
        />
      )}

      {/* ── Launcher grid ─────────────────────────────────────────────────── */}
      {!hasAnyModule && <EmptyLauncher />}

      {/* Module sections */}
      {modules.map(mod => (
        <div key={mod.key} className="space-y-2">
          <div className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold ${colours(mod.key).header}`}>
            {mod.label}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            {mod.features.map(f => (
              <FeatureCard key={f.href} href={f.href} label={f.label} moduleKey={mod.key} />
            ))}
          </div>
        </div>
      ))}

      {/* Core resources section */}
      {coreFeatures.length > 0 && (
        <div className="space-y-2">
          <div className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold ${colours('core').header}`}>
            Resources
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            {coreFeatures.map(f => (
              <FeatureCard key={f.href} href={f.href} label={f.label} moduleKey="core" />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
