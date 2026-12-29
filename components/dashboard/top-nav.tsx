'use client'

import { User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NotificationBell } from '@/components/notifications/notification-bell'
import { useAuth } from '@/hooks/use-auth'

export function TopNav() {
  // Reuses the React Query cache populated by the sidebar — no extra /api/auth/me fetch
  const { user, isLoading, logout } = useAuth()

  if (isLoading) {
    return (
      <header className="border-b border-border bg-background">
        <div className="flex items-center justify-between h-16 px-6">
          <div className="h-4 w-32 bg-muted rounded animate-pulse" />
        </div>
      </header>
    )
  }

  return (
    <header className="border-b border-border bg-background">
      <div className="relative flex items-center h-16 px-6">
        {/* Invisible spacer — keeps icons pinned to the right */}
        <div className="flex-1" />

        {/* Welcome text — centered absolutely. Mobile: shop name only. Desktop: full welcome */}
        <div className="absolute left-1/2 -translate-x-1/2 pointer-events-none">
          <h1 className="text-lg font-semibold whitespace-nowrap">
            <span className="hidden md:inline text-muted-foreground">Welcome, </span>
            <span className="text-foreground">{user?.shopName || user?.name || 'User'}</span>
          </h1>
        </div>

        {/* Icons — always on the right */}
        <div className="flex items-center gap-4 ml-auto">
          <NotificationBell />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full">
                <User size={20} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="flex flex-col gap-1">
                <p>{user?.name}</p>
                <p className="text-sm font-normal text-muted-foreground">{user?.email}</p>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <a href="/dashboard/settings">Settings</a>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={logout} className="text-red-600">
                Logout
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  )
}
