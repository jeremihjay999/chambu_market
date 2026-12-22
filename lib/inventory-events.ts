'use client'

//
// ── Inventory BroadcastChannel event contract ────────────────────────────────
//
// All same-origin inventory windows (main + pop-outs) share one channel:
//   "chambu-inventory"
//
// Emitting and subscribing are side-effect-free helpers. The channel is lazily
// created so server-side renders (which have no window) never touch it.
//
// Event contract:
//
//   products-changed
//     Emitted after any mutation that affects the inventory list:
//     create, edit, bulk-edit, stock-in, stock-count, import.
//     hint:  'created' | 'updated' | 'stock' | 'deleted' (advisory only)
//     source: 'main' | 'popout' (advisory, for suppressing self-refresh)
//
//   branch-changed
//     Emitted when the active branch is switched via the sidebar selector.
//     Received by pop-out windows so they refetch with the new branch context.
//     branchId: string
//
// The receiver must NEVER rely on the payload for business logic — it is a
// presence signal only. Actual fresh data always comes from a re-fetch.
//

export type InventoryEventHint = 'created' | 'updated' | 'stock' | 'deleted'
export type InventoryEventSource = 'main' | 'popout'

export type InventoryEvent =
  | {
      type: 'products-changed'
      hint?: InventoryEventHint
      source?: InventoryEventSource
    }
  | {
      type: 'branch-changed'
      branchId: string
    }

const CHANNEL_NAME = 'chambu-inventory'

function getChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined') return null
  try {
    return new BroadcastChannel(CHANNEL_NAME)
  } catch {
    return null
  }
}

// ── Emit ─────────────────────────────────────────────────────────────────────

/** Post an event to all other same-origin inventory windows. Fire-and-forget. */
export function emitInventoryEvent(event: InventoryEvent): void {
  const ch = getChannel()
  if (!ch) return
  try {
    ch.postMessage(event)
  } catch {
    // Ignore — the channel may have been closed concurrently.
  } finally {
    ch.close()
  }
}

// ── Subscribe ────────────────────────────────────────────────────────────────

/**
 * Subscribe to inventory events for the lifetime of the calling component.
 * Returns a cleanup function; call it in a useEffect cleanup or on unmount.
 *
 * Example:
 *   useEffect(() => {
 *     return subscribeInventoryEvents(ev => {
 *       if (ev.type === 'products-changed') fetchProducts()
 *     })
 *   }, [])
 */
export function subscribeInventoryEvents(
  handler: (event: InventoryEvent) => void,
): () => void {
  const ch = getChannel()
  if (!ch) return () => {}
  const listener = (msg: MessageEvent) => {
    try {
      handler(msg.data as InventoryEvent)
    } catch {
      // Handler errors must not break the channel listener.
    }
  }
  ch.addEventListener('message', listener)
  return () => {
    ch.removeEventListener('message', listener)
    ch.close()
  }
}
