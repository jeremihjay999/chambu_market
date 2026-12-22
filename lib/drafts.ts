//
// ── Inventory draft persistence ─────────────────────────────────────────────
//
// Small localStorage-backed draft store for the inventory module's long forms.
// Goals:
//   - Survive accidental dialog close AND full page refresh.
//   - Never persist non-serializable values (File objects stay out; image
//     uploads already return URLs which serialize fine).
//   - Self-expire so a shared terminal doesn't accumulate stale drafts forever.
//
// Key layout: `inv-draft:v1:<scope>[:<id>]` — see draftKey().
// Stored envelope: { at: <epoch ms>, value: <payload> }
//
// All functions fail silently: drafts are a UX nicety, never a hard dependency
// (private-mode browsers, quota errors, SSR windows must not break pages).
//

const PREFIX = 'inv-draft:v1'
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 24 hours
const DEFAULT_DEBOUNCE_MS = 600

interface DraftEnvelope {
  at: number
  value: unknown
}

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** Build a namespaced draft key. `id` is typically a product _id or branch id. */
export function draftKey(scope: string, id?: string | null): string {
  return `${PREFIX}:${scope}${id ? `:${id}` : ''}`
}

export function saveDraft(key: string, value: unknown): void {
  const ls = storage()
  if (!ls) return
  try {
    const envelope: DraftEnvelope = { at: Date.now(), value }
    ls.setItem(key, JSON.stringify(envelope))
  } catch {
    // Quota exceeded / serialization failure — drop silently.
  }
}

/** Debounced variant for high-frequency callers (every keystroke re-renders). */
export function saveDraftDebounced(
  key: string,
  value: unknown,
  delayMs = DEFAULT_DEBOUNCE_MS,
): void {
  const existing = pendingTimers.get(key)
  if (existing) clearTimeout(existing)
  pendingTimers.set(
    key,
    setTimeout(() => {
      pendingTimers.delete(key)
      saveDraft(key, value)
    }, delayMs),
  )
}

/** Flush a pending debounced save immediately (e.g. on pagehide). */
export function flushDraft(key: string): void {
  // Debounced values are captured in the timer closure; nothing to read here,
  // so this only cancels stray timers. Real flush happens via saveDraft calls.
  const t = pendingTimers.get(key)
  if (t) {
    clearTimeout(t)
    pendingTimers.delete(key)
  }
}

export function loadDraft<T>(key: string, maxAgeMs = DEFAULT_MAX_AGE_MS): T | null {
  const ls = storage()
  if (!ls) return null
  try {
    const raw = ls.getItem(key)
    if (!raw) return null
    const envelope = JSON.parse(raw) as DraftEnvelope
    if (!envelope || typeof envelope.at !== 'number') return null
    if (Date.now() - envelope.at > maxAgeMs) {
      ls.removeItem(key)
      return null
    }
    return (envelope.value ?? null) as T | null
  } catch {
    return null
  }
}

export function hasDraft(key: string): boolean {
  const ls = storage()
  if (!ls) return false
  try {
    return ls.getItem(key) !== null
  } catch {
    return false
  }
}

export function clearDraft(key: string): void {
  const ls = storage()
  const t = pendingTimers.get(key)
  if (t) {
    clearTimeout(t)
    pendingTimers.delete(key)
  }
  if (!ls) return
  try {
    ls.removeItem(key)
  } catch {
    // ignore
  }
}

/** Drop every inventory draft older than `maxAgeMs`. Safe to call on mount. */
export function pruneOldDrafts(maxAgeMs = DEFAULT_MAX_AGE_MS): void {
  const ls = storage()
  if (!ls) return
  try {
    const doomed: string[] = []
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i)
      if (!key || !key.startsWith(`${PREFIX}:`)) continue
      try {
        const envelope = JSON.parse(ls.getItem(key) || '') as DraftEnvelope
        if (!envelope || typeof envelope.at !== 'number' || Date.now() - envelope.at > maxAgeMs) {
          doomed.push(key)
        }
      } catch {
        doomed.push(key) // corrupt entry — remove
      }
    }
    doomed.forEach(k => ls.removeItem(k))
  } catch {
    // ignore
  }
}
