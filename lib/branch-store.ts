'use client'

//
// ─── Branch Store: the single client-side source of branch truth ───────────────
//
// The branch is chosen ONCE (via the sidebar selector / the JWT at login) and
// lives here. Every page reads the branch from this store — never from the
// selected_branch cookie mid-session. The cookie (and the JWT it mirrors) is
// only a load-time hint used by `hydrate()`.
//
// Persisted to localStorage, so:
//   - a page reload rehydrates instantly (no network)
//   - branch details are available offline (receipt headers never blank)
//   - all tabs of the terminal share the same view
//

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useEffect } from 'react'

export interface BranchInfo {
  _id: string
  name: string
  code: string
  phone?: string
  phones?: string[]
  address?: string
  email?: string
  emails?: string[]
  pricingType?: 'retail' | 'wholesale'
  allowModeToggle?: boolean
  isDefault?: boolean
}

interface BranchState {
  branches: BranchInfo[]
  currentBranchId: string | null
  hydrated: boolean
  /** Load branch truth from the JWT (via /api/auth/me). Call once per app load. */
  hydrate: () => Promise<void>
  /** Set after a server-validated branch switch (select-branch succeeded). */
  setCurrentBranch: (id: string) => void
  clear: () => void
}

export const useBranchStore = create<BranchState>()(
  persist(
    (set) => ({
      branches: [],
      currentBranchId: null,
      hydrated: false,

      hydrate: async () => {
        try {
          const res = await fetch('/api/auth/me')
          if (!res.ok) {
            set({ hydrated: true })
            return
          }
          const data = await res.json()
          const u = data.user || {}
          const branches: BranchInfo[] = u.branches || []
          const selectedId: string | null =
            u.selectedBranch?._id || branches[0]?._id || null
          set({ branches, currentBranchId: selectedId, hydrated: true })
        } catch {
          // Offline / auth failure — keep whatever is persisted; mark hydrated
          // so callers don't loop.
          set({ hydrated: true })
        }
      },

      setCurrentBranch: (id) => set({ currentBranchId: id }),

      clear: () => set({ branches: [], currentBranchId: null, hydrated: false }),
    }),
    {
      name: 'chambu-branch-store',
      // Only the durable truth is persisted — not the transient hydrated flag
      partialize: (s) => ({ branches: s.branches, currentBranchId: s.currentBranchId }),
    }
  )
)

/** The full BranchInfo for the current branch, or null. */
export function useCurrentBranch(): BranchInfo | null {
  const branches = useBranchStore(s => s.branches)
  const currentBranchId = useBranchStore(s => s.currentBranchId)
  return branches.find(b => b._id === currentBranchId) || null
}

/** Hook: ensures the store is hydrated (safe to call from many components). */
export function useBranchHydration() {
  const hydrated = useBranchStore(s => s.hydrated)
  const hydrate = useBranchStore(s => s.hydrate)

  useEffect(() => {
    if (!hydrated) void hydrate()
  }, [hydrated, hydrate])

  return hydrated
}
