'use client'

import { cn } from '@/lib/utils'

/* ── Page header: stacks on mobile, row with actions on sm+ ─────────────── */

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: React.ReactNode
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-lg font-bold text-gray-900 sm:text-xl">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-gray-500">{description}</p>}
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{children}</div>
      )}
    </div>
  )
}

/* ── Button variants (shared, responsive-friendly) ─────────────────────── */

const BUTTON = {
  primary:
    'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm',
  blue: 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm',
  secondary:
    'bg-white hover:bg-gray-50 text-gray-700 border border-gray-300',
  ghost: 'text-gray-500 hover:text-gray-700',
}

export function AdminButton({
  variant = 'primary',
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON }) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50',
        BUTTON[variant],
        className
      )}
    />
  )
}

/* ── Badge ──────────────────────────────────────────────────────────────── */

const BADGE_TONES = {
  green:  'bg-emerald-100 text-emerald-700',
  red:    'bg-red-100 text-red-700',
  amber:  'bg-amber-100 text-amber-700',
  gray:   'bg-gray-100 text-gray-500',
  blue:   'bg-blue-100 text-blue-700',
  purple: 'bg-purple-100 text-purple-700',
  orange: 'bg-orange-100 text-orange-700',
}

export function Badge({
  tone = 'gray',
  className,
  children,
}: {
  tone?: keyof typeof BADGE_TONES
  className?: string
  children: React.ReactNode
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium',
        BADGE_TONES[tone],
        className
      )}
    >
      {children}
    </span>
  )
}

/* ── Status pill (clickable toggle optional) ───────────────────────────── */

export function StatusPill({
  active,
  onClick,
  labelActive = 'Active',
  labelInactive = 'Inactive',
}: {
  active: boolean
  onClick?: () => void
  labelActive?: string
  labelInactive?: string
}) {
  return (
    <button
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
        active
          ? 'bg-emerald-100 text-emerald-700'
          : 'bg-gray-100 text-gray-500',
        onClick && 'cursor-pointer hover:opacity-80'
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-emerald-500' : 'bg-gray-400')} />
      {active ? labelActive : labelInactive}
    </button>
  )
}

/* ── Card ───────────────────────────────────────────────────────────────── */

export function Card({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('rounded-xl border border-gray-200 bg-white shadow-sm', className)}>
      {children}
    </div>
  )
}

/* ── Stat card (collections summary etc.) ───────────────────────────────── */

export function StatCard({
  label,
  value,
  sub,
  tone = 'gray',
}: {
  label: string
  value: string
  sub?: string
  tone?: 'green' | 'amber' | 'red' | 'gray'
}) {
  const valueTone = {
    green: 'text-emerald-700',
    amber: 'text-amber-700',
    red: 'text-red-600',
    gray: 'text-gray-800',
  }[tone]
  return (
    <Card className="px-4 py-4">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className={cn('mt-1 text-lg font-bold sm:text-xl', valueTone)}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-400">{sub}</p>}
    </Card>
  )
}

/* ── Table: desktop table + mobile stacked card list ────────────────────── */

export function AdminTable({
  head,
  children,
  rightHead,
}: {
  head: React.ReactNode[]
  children: React.ReactNode
  rightHead?: string
}) {
  return (
    <Card className="overflow-hidden">
      {/* Desktop table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead className="border-b border-gray-200 bg-gray-50">
            <tr>
              {head.map((h, i) => (
                <th key={i} className="px-4 py-3 text-left font-medium text-gray-600">
                  {h}
                </th>
              ))}
              {rightHead !== undefined && (
                <th className={cn('py-3 pr-4', head.length > 0 ? 'text-right' : '')}>
                  {rightHead}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">{children}</tbody>
        </table>
      </div>
    </Card>
  )
}

/* ── Empty state ────────────────────────────────────────────────────────── */

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: React.ReactNode
}) {
  return (
    <Card className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100 text-2xl">
        📦
      </div>
      <p className="font-medium text-gray-700">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-gray-500">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </Card>
  )
}

/* ── Skeleton loading ───────────────────────────────────────────────────── */

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <Card className="divide-y divide-gray-100 overflow-hidden">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-4">
          <div className="h-9 w-9 shrink-0 animate-pulse rounded-lg bg-gray-100" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-1/3 animate-pulse rounded bg-gray-100" />
            <div className="h-3 w-1/5 animate-pulse rounded bg-gray-100" />
          </div>
          <div className="h-5 w-16 animate-pulse rounded-full bg-gray-100" />
        </div>
      ))}
    </Card>
  )
}

/* ── Responsive filter pills (scrollable on mobile) ─────────────────────── */

export function FilterPills({
  options,
  value,
  onChange,
}: {
  options: { value: string; label: string }[]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div className="mb-4 -mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="flex items-center gap-2">
        {options.map(o => (
          <button
            key={o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              'whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
              value === o.value
                ? 'border-blue-600 bg-blue-600 text-white'
                : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300'
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}
