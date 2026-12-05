'use client'

import { useEffect, useState } from 'react'
import { branchFetch } from '@/lib/branch-fetch'

/**
 * Pending stock-transfer count for the user's current branch.
 *
 * Visibility-aware: fetches on subscribe (when visible), then polls every 60s
 * while the tab is visible and stops entirely while hidden — same pattern as
 * the notification bell, so idle terminals cost zero requests.
 */
export function usePendingTransfers(enabled: boolean): number {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled) {
      setCount(0)
      return
    }

    let interval: ReturnType<typeof setInterval> | null = null

    async function fetchCount() {
      try {
        const res = await branchFetch('/api/stock-transfers/pending-count')
        if (res.ok) {
          const data = await res.json()
          setCount(data.count || 0)
        }
      } catch {
        // Offline / transient — keep the last known count
      }
    }

    function start() {
      interval = setInterval(fetchCount, 60000)
    }

    function stop() {
      if (interval) {
        clearInterval(interval)
        interval = null
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        fetchCount()
        stop()
        start()
      } else {
        stop()
      }
    }

    if (document.visibilityState === 'visible') {
      fetchCount()
      start()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stop()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [enabled])

  return count
}
