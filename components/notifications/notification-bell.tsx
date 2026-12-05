'use client'

import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NotificationList } from './notification-list'
import { cn } from '@/lib/utils'

export function NotificationBell() {
  const [unreadCount, setUnreadCount] = useState(0)
  const [isOpen, setIsOpen] = useState(false)

  async function fetchUnreadCount() {
    try {
      const response = await fetch('/api/notifications?unreadOnly=true&limit=100')
      if (response.ok) {
        const data = await response.json()
        setUnreadCount(data.unreadCount || 0)
      }
    } catch (error) {
      console.error('Failed to fetch notification count:', error)
    }
  }

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null

    function startPolling() {
      // Poll every 60s while the tab is visible — someone can actually see the bell
      interval = setInterval(fetchUnreadCount, 60000)
    }

    function stopPolling() {
      // Tab hidden — nobody can see the badge, so don't waste requests
      if (interval) {
        clearInterval(interval)
        interval = null
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        fetchUnreadCount() // instant catch-up on return
        stopPolling()
        startPolling()
      } else {
        stopPolling()
      }
    }

    // Initial state
    if (document.visibilityState === 'visible') {
      fetchUnreadCount()
      startPolling()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  function handleNotificationUpdate() {
    fetchUnreadCount()
  }

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full relative"
        >
          <Bell size={20} />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-red-500 text-white text-xs flex items-center justify-center font-semibold">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-96 p-0">
        <NotificationList 
          onUpdate={handleNotificationUpdate}
          onClose={() => setIsOpen(false)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
