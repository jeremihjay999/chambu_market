'use client'

//
// ─── branchFetch: ambient requests carry the branch explicitly ────────────────
//
// Wraps fetch for dashboard reads (products, stats, orders, transfers…).
// Attaches the store's branch as X-Branch-Context, which the server checks
// FIRST in getBranchContext (after validating it's an active branch of the
// tenant) — so display data always matches the branch the user is actually
// in, and a lying cookie can no longer skew lists/reports.
//
// Also watches for the server's `branch_fallback` marker (set when the cookie
// branch was dead and the server silently resolved to the default branch) and
// surfaces it ONCE as a toast instead of letting the switch go unnoticed.
//

import { useBranchStore } from './branch-store'

let fallbackToastShown = false

export async function branchFetch(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const branchId = useBranchStore.getState().currentBranchId

  const headers = new Headers(init.headers || {})
  if (branchId) headers.set('X-Branch-Context', branchId)

  const response = await fetch(url, { ...init, headers })

  // Server had to fall back (dead branch in cookie) — tell the user once
  if (!fallbackToastShown) {
    try {
      const marker = document.cookie
        .split('; ')
        .find(r => r.startsWith('branch_fallback='))
        ?.split('=')[1]
      if (marker === '1') {
        fallbackToastShown = true
        import('sonner').then(({ toast }) => {
          toast.warning(
            'Your previous branch is no longer active — you were moved to the default branch.',
            { duration: 8000 }
          )
        })
        // Consume the marker (best effort)
        document.cookie = 'branch_fallback=; Max-Age=0; path=/'
      }
    } catch {}
  }

  return response
}
