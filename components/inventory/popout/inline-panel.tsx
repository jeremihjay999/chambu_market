'use client'

//
// ── InlinePanel ──────────────────────────────────────────────────────────────
// Chrome-free frame used by the inventory pop-out route
// (/dashboard/retail/inventory/popout?panel=…). It replaces the Radix Dialog
// wrapper that modal components normally render around their body, so the same
// component tree renders either as a dialog (main window) or as a full-page
// panel (second window) without duplicating form logic.
//
// Deliberately avoids Radix Dialog primitives (DialogTitle/Description require
// a Dialog context) — plain h2/p are used instead.
//

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { X } from 'lucide-react'

interface InlinePanelProps {
  title: string
  description?: string
  /** Renders a subtle "open in main window" hint link back to the inventory page. */
  children: ReactNode
  /** Defaults to closing the pop-out window. */
  onClose?: () => void
}

export function InlinePanel({ title, description, children, onClose }: InlinePanelProps) {
  const close = onClose ?? (() => window.close())

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4 border-b pb-4 mb-6">
          <div>
            <h2 className="text-xl font-bold">{title}</h2>
            {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
          </div>
          <Button variant="outline" size="sm" onClick={close}>
            <X size={16} className="mr-2" />
            Close window
          </Button>
        </div>
        <div>{children}</div>
      </div>
    </div>
  )
}
