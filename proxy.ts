import { NextRequest, NextResponse } from 'next/server'

const ADMIN_HOSTNAME = process.env.ADMIN_HOSTNAME || 'adminpos.chambudigital.co.ke'

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const hostname = request.headers.get('host') || ''

  // ── Admin route protection ────────────────────────────────────────────────
  // In production, only allow /admin routes from the designated admin hostname.
  // In development (localhost), always allow.
  if (pathname.startsWith('/admin') || pathname.startsWith('/api/admin')) {
    const isLocalhost = hostname.includes('localhost') || hostname.includes('127.0.0.1')
    const isAdminHost = hostname === ADMIN_HOSTNAME

    if (!isLocalhost && !isAdminHost) {
      // Redirect to home — don't reveal the admin exists
      return NextResponse.redirect(new URL('/', request.url))
    }
  }

  // On the admin subdomain, redirect root to /admin/login
  if (hostname === ADMIN_HOSTNAME && pathname === '/') {
    return NextResponse.redirect(new URL('/admin/login', request.url))
  }

  return NextResponse.next()
}

// Only run middleware for admin routes — no need to intercept POS routes.
// All POS API auth is handled inside each route via getAuthPayload().
export const config = {
  matcher: ['/admin/:path*', '/api/admin/:path*'],
}
