'use client'

/**
 * useUnsavedGuard
 * ───────────────
 * Prevents inventory-style dialogs from silently discarding form work when the
 * user clicks the overlay or presses Escape (Radix Dialog defaults both to
 * onOpenChange(false)).
 *
 * Usage inside a modal component:
 *
 *   const guard = useUnsavedGuard({
 *     isDirty: () => rows.length > 0,   // or a boolean via isDirtyBool
 *     isBusy:  () => saving,
 *     onClose: () => onOpenChange(false),
 *   })
 *
 *   <Dialog open={open} onOpenChange={guard.guardedOnOpenChange}>…</Dialog>
 *   {guard.guardDialog}   // confirm AlertDialog rendered next to the Dialog
 *
 * Behaviour:
 *  - Close attempts while a mutation is in flight are ignored entirely.
 *  - Close attempts while the form is dirty open a confirm AlertDialog
 *    ("Discard changes?") instead of closing.
 *  - Clean forms close instantly, exactly as before.
 *
 * The guard also prevents Radix's outside-click / Escape close animations from
 * tearing down controlled state: because the parent keeps `open` truthy when we
 * refuse the change, the dialog stays mounted.
 */

import { useCallback, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

interface UnsavedGuardOptions {
  /** Return true when the dialog holds unsaved input. */
  isDirty: () => boolean
  /** Return true while a submit/import is in flight — closes are blocked. */
  isBusy?: () => boolean
  /** Perform the real close (e.g. () => onOpenChange(false) or onClose()). */
  onClose: () => void
  /** Optional copy overrides. */
  title?: string
  description?: string
}

export function useUnsavedGuard({
  isDirty,
  isBusy,
  onClose,
  title = 'Discard unsaved changes?',
  description = 'You have entered data that has not been saved yet. Closing this window will discard it.',
}: UnsavedGuardOptions) {
  const [confirmOpen, setConfirmOpen] = useState(false)

  const guardedOnOpenChange = useCallback(
    (open: boolean) => {
      if (open) return
      if (isBusy?.()) return          // never close mid-submit
      if (isDirty()) {
        setConfirmOpen(true)          // ask before discarding
        return
      }
      onClose()
    },
    [isDirty, isBusy, onClose],
  )

  const guardDialog = (
    <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <AlertDialogContent className="max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              setConfirmOpen(false)
              onClose()
            }}
          >
            Discard and close
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { guardedOnOpenChange, guardDialog, confirmOpen }
}
