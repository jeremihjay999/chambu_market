/**
 * API client wrapper with network error detection and structured error handling
 */

import { isOnline, parseNetworkError, type NetworkError } from './network'
import { useBranchStore } from './branch-store'

export interface ApiResponse<T = any> {
  success: boolean
  data?: T
  error?: NetworkError
}

export interface ApiClientOptions extends RequestInit {
  /** Timeout in milliseconds (default: 30000) */
  timeout?: number
  /** Retry on network error (default: false) */
  retry?: boolean
  /** Number of retries (default: 1) */
  retries?: number
  /** Delay between retries in ms (default: 1000) */
  retryDelay?: number
}

// ── Branch context ─────────────────────────────────────────────────────────
// Every request through this client carries the branch store's current branch
// as X-Branch-Context. The server validates it and honours it BEFORE the
// cookie, so lists/reports always match the branch the user is in.
function withBranchHeader(headers?: HeadersInit): HeadersInit | undefined {
  try {
    const branchId = useBranchStore.getState()?.currentBranchId
    if (!branchId) return headers
    const h = new Headers(headers || undefined)
    h.set('X-Branch-Context', branchId)
    return h
  } catch {
    return headers
  }
}

// The server sets this when the cookie's branch was dead and it silently fell
// back to the default branch. Show it once, then consume the marker.
let branchFallbackToastShown = false
function checkBranchFallbackMarker() {
  if (branchFallbackToastShown) return
  try {
    const marker = document.cookie
      .split('; ')
      .find(r => r.startsWith('branch_fallback='))
      ?.split('=')[1]
    if (marker === '1') {
      branchFallbackToastShown = true
      document.cookie = 'branch_fallback=; Max-Age=0; path=/'
      import('sonner').then(({ toast }) => {
        toast.warning(
          'Your previous branch is no longer active — you were moved to the default branch.',
          { duration: 8000 }
        )
      })
    }
  } catch {}
}

/**
 * Custom fetch wrapper that handles network errors gracefully
 */
export async function apiFetch<T = any>(
  url: string,
  options: ApiClientOptions = {}
): Promise<ApiResponse<T>> {
  const {
    timeout = 30000,
    retry = false,
    retries = 1,
    retryDelay = 1000,
    ...fetchOptions
  } = options

  let lastError: unknown = null
  let lastResponse: Response | undefined

  // Check if offline before attempting
  if (!isOnline()) {
    return {
      success: false,
      error: parseNetworkError(new Error('No internet connection'))
    }
  }

  const attemptFetch = async (): Promise<ApiResponse<T>> => {
    try {
      // Create abort controller for timeout
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeout)

      const response = await fetch(url, {
        ...fetchOptions,
        headers: withBranchHeader(fetchOptions.headers),
        signal: controller.signal
      })

      clearTimeout(timeoutId)
      lastResponse = response

      // Surface a silent server-side branch fallback, if any
      checkBranchFallbackMarker()

      // Handle non-ok responses
      if (!response.ok) {
        const error = parseNetworkError(null, response)
        return {
          success: false,
          error
        }
      }

      // Parse JSON response
      let data: T
      const contentType = response.headers.get('content-type')
      if (contentType && contentType.includes('application/json')) {
        data = await response.json()
      } else {
        data = await response.text() as any
      }

      return {
        success: true,
        data
      }
    } catch (error) {
      lastError = error

      // Handle abort/timeout
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          success: false,
          error: {
            type: 'network',
            message: 'Request timed out. Please check your connection.',
            isOffline: !isOnline()
          }
        }
      }

      // Parse the error
      const networkError = parseNetworkError(error, lastResponse)
      return {
        success: false,
        error: networkError
      }
    }
  }

  // Try initial fetch
  let result = await attemptFetch()

  // Retry logic for network errors
  if (!result.success && retry && result.error?.type === 'network') {
    for (let i = 0; i < retries; i++) {
      // Wait before retry
      await new Promise(resolve => setTimeout(resolve, retryDelay))

      // Check if back online
      if (!isOnline()) {
        continue
      }

      result = await attemptFetch()
      if (result.success) {
        break
      }
    }
  }

  return result
}

/**
 * GET request
 */
export async function apiGet<T = any>(
  url: string,
  options?: ApiClientOptions
): Promise<ApiResponse<T>> {
  return apiFetch<T>(url, { ...options, method: 'GET' })
}

/**
 * POST request
 */
export async function apiPost<T = any>(
  url: string,
  data?: any,
  options?: ApiClientOptions
): Promise<ApiResponse<T>> {
  return apiFetch<T>(url, {
    ...options,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers
    },
    body: data ? JSON.stringify(data) : undefined
  })
}

/**
 * PUT request
 */
export async function apiPut<T = any>(
  url: string,
  data?: any,
  options?: ApiClientOptions
): Promise<ApiResponse<T>> {
  return apiFetch<T>(url, {
    ...options,
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers
    },
    body: data ? JSON.stringify(data) : undefined
  })
}

/**
 * PATCH request
 */
export async function apiPatch<T = any>(
  url: string,
  data?: any,
  options?: ApiClientOptions
): Promise<ApiResponse<T>> {
  return apiFetch<T>(url, {
    ...options,
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers
    },
    body: data ? JSON.stringify(data) : undefined
  })
}

/**
 * DELETE request
 */
export async function apiDelete<T = any>(
  url: string,
  options?: ApiClientOptions
): Promise<ApiResponse<T>> {
  return apiFetch<T>(url, { ...options, method: 'DELETE' })
}

/**
 * Helper to handle API response and show appropriate error messages
 */
export function handleApiError(error: NetworkError | undefined, defaultMessage = 'An error occurred'): string {
  if (!error) return defaultMessage
  
  if (error.isOffline) {
    return 'No internet connection. Please check your network and try again.'
  }
  
  return error.message || defaultMessage
}
