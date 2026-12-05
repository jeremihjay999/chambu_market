'use client'

import { useState } from 'react'
import { Check, Building2, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import type { Branch } from '@/hooks/use-auth'
import { useBranchStore } from '@/lib/branch-store'

interface BranchSelectorProps {
  branches: Branch[]
  selectedBranch: Branch | null
  isBranchManager?: boolean
  managerOfBranches?: string[]
}

export function BranchSelector({ branches, selectedBranch, isBranchManager, managerOfBranches }: BranchSelectorProps) {
  const [isChanging, setIsChanging] = useState(false)
  const setCurrentBranch = useBranchStore(s => s.setCurrentBranch)
  const storeBranchId = useBranchStore(s => s.currentBranchId)

  // The store is the truth once hydrated; the prop (JWT-derived) bootstraps it.
  const currentBranchId = storeBranchId || selectedBranch?._id || null
  const currentBranch = branches.find(b => b._id === currentBranchId) || selectedBranch

  async function handleBranchSelect(branch: Branch) {
    if (currentBranchId === branch._id) return

    // Switching branches is a server-validated operation — no network, no switch.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.error('Cannot switch branches while offline')
      return
    }

    // A cart built under the current branch's stock must not survive the switch.
    try {
      const activeCart = sessionStorage.getItem('activeCart')
      const cartItems = activeCart ? JSON.parse(activeCart) : []
      if (Array.isArray(cartItems) && cartItems.length > 0) {
        const ok = confirm(
          'Switching branch will clear the current cart (it was built under the other branch\'s stock). Continue?'
        )
        if (!ok) return
      }
    } catch {}

    setIsChanging(true)
    try {
      const response = await fetch('/api/auth/select-branch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: branch._id }),
      })

      if (response.ok) {
        // Server validated + updated JWT/cookie. Now the store follows.
        setCurrentBranch(branch._id)
        toast.success(`Switched to ${branch.name}`)

        // Reload to update data for new branch context
        setTimeout(() => {
          window.location.reload()
        }, 500)
      } else {
        const d = await response.json().catch(() => ({}))
        toast.error(d.error || 'Failed to switch branch')
      }
    } catch (error) {
      console.error('Failed to select branch:', error)
      toast.error('Failed to switch branch')
    } finally {
      setIsChanging(false)
    }
  }

  if (branches.length === 0) return null

  // For branch managers, filter to only show branches they manage
  let displayBranches = branches
  if (isBranchManager && managerOfBranches && managerOfBranches.length > 0) {
    displayBranches = branches.filter(b =>
      managerOfBranches.some(mid => mid === b._id || mid.toString() === b._id.toString())
    )
  }

  const activeBranches = displayBranches.filter(b => b.status === 'active')
  if (activeBranches.length === 0) return null

  const offline = typeof navigator !== 'undefined' && !navigator.onLine

  return (
    <div className="mb-4">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="w-full justify-start bg-[hsl(var(--sidebar-accent))] text-[hsl(var(--sidebar-accent-foreground))] hover:bg-[hsl(var(--sidebar-accent))]/80 hover:text-[hsl(var(--sidebar-accent-foreground))]"
            disabled={isChanging}
            title={offline ? 'Branch switching requires a connection' : currentBranch?.name}
          >
            {offline
              ? <WifiOff size={16} className="mr-2 shrink-0" />
              : <Building2 size={16} className="mr-2 shrink-0" />}
            <span className="truncate flex-1 text-left">
              {currentBranch?.name || 'Select Branch'}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56" align="start">
          <DropdownMenuLabel>Switch Branch</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {activeBranches.map(branch => (
            <DropdownMenuItem
              key={branch._id}
              onClick={() => handleBranchSelect(branch)}
              className={cn(
                'flex items-center justify-between cursor-pointer',
                currentBranchId === branch._id && 'bg-accent'
              )}
            >
              <div className="flex flex-col">
                <span className="font-medium">{branch.name}</span>
                <span className="text-xs text-muted-foreground">{branch.code}</span>
              </div>
              {currentBranchId === branch._id && (
                <Check size={16} className="text-primary" />
              )}
            </DropdownMenuItem>
          ))}
          {offline && (
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
              Reconnect to switch branches
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
