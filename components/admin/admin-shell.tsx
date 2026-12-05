'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { cn } from '@/lib/utils'
import {
  Building2,
  Boxes,
  CreditCard,
  Wallet,
  Package,
  LogOut,
  Menu,
  X,
  ShieldCheck,
} from 'lucide-react'

const NAV_SECTIONS = [
  {
    title: 'Platform',
    items: [
      { href: '/admin/tenants',  label: 'Tenants',  icon: Building2 },
      { href: '/admin/clusters', label: 'Clusters', icon: Boxes },
    ],
  },
  {
    title: 'Billing',
    accent: 'blue' as const,
    items: [
      { href: '/admin/billing/subscriptions', label: 'Subscriptions', icon: CreditCard },
      { href: '/admin/billing/collections',   label: 'Collections',   icon: Wallet },
      { href: '/admin/billing/packages',      label: 'Packages',      icon: Package },
    ],
  },
]

const ALL_ITEMS = NAV_SECTIONS.flatMap(s => s.items)

export function useAdminPageTitle(pathname: string) {
  const item = ALL_ITEMS.find(i => pathname === i.href || pathname.startsWith(i.href + '/'))
  if (pathname.startsWith('/admin/tenants/new')) return 'New Tenant'
  if (/^\/admin\/tenants\/[^/]+$/.test(pathname)) return 'Edit Tenant'
  return item?.label ?? 'Admin'
}

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  accent,
  onClick,
}: {
  href: string
  label: string
  icon: React.ComponentType<{ size?: number; className?: string }>
  active: boolean
  accent?: 'green' | 'blue'
  onClick?: () => void
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={cn(
        'group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
        active
          ? accent === 'blue'
            ? 'bg-blue-50 text-blue-700'
            : 'bg-emerald-50 text-emerald-700'
          : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
      )}
    >
      <Icon
        size={18}
        className={cn(
          'shrink-0 transition-colors',
          active
            ? accent === 'blue' ? 'text-blue-600' : 'text-emerald-600'
            : 'text-gray-400 group-hover:text-gray-600'
        )}
      />
      {label}
    </Link>
  )
}

function SidebarNav({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col">
      {/* Brand */}
      <div className="flex h-16 shrink-0 items-center px-5 border-b border-gray-200">
        <Link href="/admin/tenants" className="flex items-center gap-2.5" onClick={onNavigate}>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <ShieldCheck size={18} />
          </span>
          <div className="leading-tight">
            <p className="font-bold text-gray-900">Chambu Admin</p>
            <p className="text-[10px] font-medium uppercase tracking-widest text-gray-400">
              Control Center
            </p>
          </div>
        </Link>
      </div>

      {/* Nav */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-5">
        {NAV_SECTIONS.map(section => (
          <div key={section.title}>
            <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-widest text-gray-400">
              {section.title}
            </p>
            <div className="space-y-1">
              {section.items.map(({ href, label, icon }) => (
                <NavLink
                  key={href}
                  href={href}
                  label={label}
                  icon={icon}
                  accent={section.accent}
                  active={pathname === href || pathname.startsWith(href + '/')}
                  onClick={onNavigate}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer info */}
      <div className="border-t border-gray-200 p-4">
        <p className="text-[11px] text-gray-400 leading-relaxed">
          Signed in as platform administrator
        </p>
      </div>
    </div>
  )
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const title = useAdminPageTitle(pathname)

  const isLogin = pathname === '/admin/login'

  // Close drawer on route change
  useEffect(() => { setDrawerOpen(false) }, [pathname])

  // Lock body scroll while drawer is open
  useEffect(() => {
    document.body.style.overflow = drawerOpen ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [drawerOpen])

  // Login page renders without any admin chrome
  // (all hooks above must run unconditionally — Rules of Hooks)
  if (isLogin) return <>{children}</>

  async function logout() {
    await fetch('/api/admin/auth', { method: 'DELETE' })
    router.push('/admin/login')
  }

  return (
    <div className="flex min-h-screen bg-gray-50">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0">
        <div className="w-64 sticky top-0 h-screen bg-white border-r border-gray-200">
          <SidebarNav pathname={pathname} />
        </div>
      </aside>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-gray-900/50 backdrop-blur-sm"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-white shadow-2xl">
            <button
              onClick={() => setDrawerOpen(false)}
              className="absolute top-4 right-4 rounded-lg p-2 text-gray-400 hover:bg-gray-50 hover:text-gray-600"
              aria-label="Close menu"
            >
              <X size={18} />
            </button>
            <SidebarNav pathname={pathname} onNavigate={() => setDrawerOpen(false)} />
          </div>
        </div>
      )}

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="sticky top-0 z-40 flex h-16 items-center gap-3 border-b border-gray-200 bg-white/90 px-4 backdrop-blur sm:px-6 lg:px-8">
          <button
            onClick={() => setDrawerOpen(true)}
            className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-700 lg:hidden"
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>
          <h1 className="truncate text-base font-semibold text-gray-900 sm:text-lg">{title}</h1>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Operational
            </span>
            <button
              onClick={logout}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:bg-red-50 hover:text-red-600"
            >
              <LogOut size={16} className="hidden sm:block" />
              <span className="hidden sm:inline">Logout</span>
              <span className="sm:hidden" aria-label="Logout">→</span>
            </button>
          </div>
        </header>

        {/* Content */}
        <main className="flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          <div className="mx-auto w-full max-w-7xl">{children}</div>
        </main>
      </div>
    </div>
  )
}
