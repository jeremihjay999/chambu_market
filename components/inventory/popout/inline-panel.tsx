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
      <div className="flex-none border-b bg-background z-10 px-4 py-2 sm:px-6 sm:py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold leading-tight truncate sm:text-lg">{title}</h2>
            {description && (
              <p className="hidden text-sm text-muted-foreground mt-0.5 sm:block">{description}</p>
            )}
          </div>
          {/* On mobile show only the X icon to save header space */}
          <Button variant="outline" size="sm" onClick={close} className="shrink-0 gap-1.5">
            <X size={15} />
            <span className="hidden sm:inline">Close window</span>
          </Button>
        </div>
        {headerExtra && <div className="mt-2 sm:mt-3">{headerExtra}</div>}
      </div>

      {/* ── Scrollable Body ─────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">
        <div className="px-3 py-3 sm:px-6 sm:py-4">{children}</div>
      </div>

      {/* ── Sticky Footer ───────────────────────────────────────────────── */}
      {footer && (
        <div className="flex-none border-t bg-background z-10 px-3 py-2 sm:px-6 sm:py-3">
          {footer}
        </div>
      )}
    </div>
  )
}
