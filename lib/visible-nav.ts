/**
 * visible-nav.ts
 *
 * Single source of truth for which nav features a given user can see.
 * Both the Sidebar and the new launcher /dashboard consume this so the two
 * surfaces never drift apart.
 *
 * The logic is extracted verbatim from the sidebar's canSeeFeature /
 * canSeeStatic helpers — no behaviour changes, just lifted out so it can be
 * imported without pulling in the full sidebar React component.
 */

import { MODULES, CORE_MODULE, type ModuleFeature, type ModuleDefinition } from '@/lib/modules'

// ── Input shape ───────────────────────────────────────────────────────────────

export interface NavContext {
  /** 'user' = owner, 'staff' = employee, null = not yet loaded */
  userType: 'user' | 'staff' | null
  /** Normalised feature flags from useTenantConfig() */
  features: Record<string, boolean>
  /** Normalised staff permissions (empty for owners) */
  permissions: Record<string, boolean>
  /** True when staff is in cashier / kiosk mode */
  isCashierMode: boolean
  /** Explicit route allow-list for cashier mode */
  allowedRoutes: string[]
}

// ── Core predicate ────────────────────────────────────────────────────────────

/**
 * Returns true if the given feature should be visible to this user.
 * Mirrors the sidebar's canSeeFeature() exactly.
 */
export function canSeeFeature(f: ModuleFeature, ctx: NavContext): boolean {
  if (ctx.userType === null) return false
  if (ctx.userType === 'user') return ctx.features[f.key] === true
  // staff:
  if (ctx.isCashierMode) {
    return ctx.features[f.key] === true &&
      ctx.allowedRoutes.some(r => f.href === r || f.href.startsWith(r + '/'))
  }
  if (f.adminOnly) return false
  return ctx.features[f.key] === true && ctx.permissions[f.key] === true
}

// ── Per-module visible features ───────────────────────────────────────────────

export interface VisibleModule {
  key: string
  label: string
  /** Visible features within this module, in definition order */
  features: ModuleFeature[]
}

/**
 * Returns one entry per module (excluding 'core') that has at least one
 * visible feature, plus a separate core list.
 */
export function visibleModules(ctx: NavContext): {
  modules: VisibleModule[]
  coreFeatures: ModuleFeature[]
} {
  const modules: VisibleModule[] = []

  for (const mod of MODULES) {
    if (mod.key === 'core') continue
    const visible = mod.features.filter(f => canSeeFeature(f, ctx))
    if (visible.length > 0) {
      modules.push({ key: mod.key, label: mod.label, features: visible })
    }
  }

  const coreFeatures = CORE_MODULE.features.filter(f => canSeeFeature(f, ctx))

  return { modules, coreFeatures }
}

/**
 * Flat list of every visible feature across all modules (modules + core).
 * Useful for cashier-mode checks and unit-testing the full set.
 */
export function allVisibleFeatures(ctx: NavContext): ModuleFeature[] {
  return MODULES.flatMap(mod => mod.features.filter(f => canSeeFeature(f, ctx)))
}
