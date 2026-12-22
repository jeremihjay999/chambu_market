'use client'

//
// ── InlinePanel ──────────────────────────────────────────────────────────────
// Full-height chrome-free frame used by the inventory pop-out route.
//
// Layout: flex flex-col h-screen
//   • Sticky header  — title, subtitle, optional branch selector, close button
//   • Scrollable body — only the middle content scrolls (no double-scroll)
//   • Sticky footer  — optional slot for batch summaries / action buttons
//
// The header/footer are rendered here so the BatchProductForm only needs to
// expose its scrollable card list — it never manages its own outer scroll
// container.
//

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { X } from 'lucide-react'

interface InlinePanelProps {
  title: string
  description?: string
  children: ReactNode
  /** Rendered inside the sticky header, below the title row (e.g. branch selector). */
  headerExtra?: ReactNode
  /** Rendered in the sticky footer bar. */
  footer?: ReactNode
  /** Defaults to closing the pop-out window. */
  onClose?: () => void
}

export function InlinePanel({
  title,
  description,
  children,
  headerExtra,
  footer,
  onClose,
}: InlinePanelProps) {
  const close = onClose ?? (() => { try { window.close() } catch {} })

  return (
    <div className="flex flex-col h-screen bg-background overflow-hidden">
      {/* ── Sticky Header ──────────────────────────────────────────────── */}
      <div className="flex-none border-b bg-background z-10 px-4 py-3 sm:px-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold leading-tight truncate">{title}</h2>
            {description && (
              <p className="text-sm text-muted-foreground mt-0.5">{description}</p>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={close} className="shrink-0">
            <X size={15} className="mr-1.5" />
            Close window
          </Button>
        </div>
        {headerExtra && <div className="mt-3">{headerExtra}</div>}
      </div>

      {/* ── Scrollable Body ─────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">
        <div className="px-4 py-4 sm:px-6">{children}</div>
      </div>

      {/* ── Sticky Footer ───────────────────────────────────────────────── */}
      {footer && (
        <div className="flex-none border-t bg-background z-10 px-4 py-3 sm:px-6">
          {footer}
        </div>
      )}
    </div>
  )
}
