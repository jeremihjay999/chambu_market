// ─── Branch Context Helper ────────────────────────────────────────────────────
// Determines the current branch context for multi-branch operations
// - Staff: returns their assigned branchId from JWT
// - Owners: returns selected branch from header/cookie with fallback to default branch
//
// ── Request-scoped memoisation ──────────────────────────────────────────────
// getBranchContext performs up to three Branch.findOne validations for owners
// (header → cookie → default). Several API routes call it on the same request
// object (e.g. getTenantDB then getBranchContext in the route handler). The
// WeakMap below caches the resolved branch ID for the lifetime of a single
// NextRequest object so the DB lookups only happen once per request regardless
// of how many times getBranchContext is called.

import { getAuthPayload } from '@/lib/jwt'
import { getTenantDB } from '@/lib/tenant/get-db'
import { NextRequest } from 'next/server'
import { cookies } from 'next/headers'

// WeakMap is keyed on the request object itself — entries are automatically
// GC'd when the request is no longer referenced, so there is no memory leak
// and no cross-request contamination.
const _cache = new WeakMap<NextRequest, string | null>()

/**
 * Get branch context with intelligent fallback
 * 1. For staff: returns assigned branchId from JWT
 * 2. For owners: tries header → cookie → default branch (validates each is still active)
 * Returns null only if user has no branches at all
 *
 * Result is memoised per NextRequest object — repeated calls on the same
 * request return immediately from the WeakMap without hitting the DB again.
 */
export async function getBranchContext(request: NextRequest): Promise<string | null> {
  // ── Cache hit ────────────────────────────────────────────────────────────
  if (_cache.has(request)) {
    return _cache.get(request) ?? null
  }

  const result = await _resolveBranchContext(request)
  _cache.set(request, result)
  return result
}

async function _resolveBranchContext(request: NextRequest): Promise<string | null> {
  const payload = await getAuthPayload()
  if (!payload) return null

  // Staff users: use their assigned branch from JWT — no DB call needed
  if (payload.type === 'staff' && payload.branchId) {
    return payload.branchId
  }

  // Owner users: intelligent fallback chain
  if (payload.type === 'user') {
    const { models } = await getTenantDB(request)

    // 1. Try X-Branch-Context header first (explicit selection)
    const headerBranch = request.headers.get('X-Branch-Context')
    if (headerBranch) {
      const branch = await models.Branch.findOne({
        _id: headerBranch,
        userId: payload.userId,
        status: 'active',
      })
      if (branch) return headerBranch
      // Header branch is deleted or inactive - fall through
    }

    // 2. Try cookie (persistent selection)
    const cookieStore = await cookies()
    const cookieBranch = cookieStore.get('selected_branch')?.value
    if (cookieBranch) {
      const branch = await models.Branch.findOne({
        _id: cookieBranch,
        userId: payload.userId,
        status: 'active',
      })
      if (branch) return cookieBranch
      // Cookie branch is deleted or inactive — flag the silent fallback so the
      // client can tell the user (branch_fallback marker, 60s), clear, fall through
      clearBranchCookie()
      try {
        cookieStore.set('branch_fallback', '1', {
          httpOnly: false,
          sameSite: 'lax',
          maxAge: 60,
        })
      } catch {}
    }

    // 3. Fall back to default branch (last resort)
    const defaultBranch = await models.Branch.findOne({
      userId: payload.userId,
      isDefault: true,
      status: 'active',
    })
    if (defaultBranch) {
      setBranchCookie(defaultBranch._id.toString())
      return defaultBranch._id.toString()
    }

    // 4. If no default, return any active branch
    const anyBranch = await models.Branch.findOne({
      userId: payload.userId,
      status: 'active',
    }).sort({ createdAt: 1 })
    if (anyBranch) {
      setBranchCookie(anyBranch._id.toString())
      return anyBranch._id.toString()
    }
  }

  return null
}

/**
 * Get branch context synchronously (for non-async contexts)
 * Limited fallback - only checks header and cookie
 * Use getBranchContext() for full fallback chain
 */
export async function getBranchContextSync(request: NextRequest): Promise<string | null> {
  const payload = await getAuthPayload()
  if (!payload) return null

  if (payload.type === 'staff' && payload.branchId) {
    return payload.branchId
  }

  if (payload.type === 'user') {
    // Check header
    const headerBranch = request.headers.get('X-Branch-Context')
    if (headerBranch) return headerBranch

    // Check cookie
    const cookieStore = await cookies()
    const cookieBranch = cookieStore.get('selected_branch')?.value
    if (cookieBranch) return cookieBranch
  }

  return null
}

export async function setBranchCookie(branchId: string) {
  const cookieStore = await cookies()
  cookieStore.set('selected_branch', branchId, {
    httpOnly: false,  // Allow client-side access
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60,  // 30 days
  })
}

export async function clearBranchCookie() {
  const cookieStore = await cookies()
  cookieStore.delete('selected_branch')
}
