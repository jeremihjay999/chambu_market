import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'
import { normalisePermissions } from '@/lib/modules'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)

    if (payload.type === 'user') {
      const user = await models.User.findById(payload.userId)
      if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

      // Get branches for this user
      const branches = await models.Branch.find({ userId: payload.userId, status: 'active' }).lean()
      
      // Get selected branch or default
      let selectedBranch = null
      if (payload.branchId) {
        selectedBranch = branches.find(b => b._id.toString() === payload.branchId)
      } else {
        selectedBranch = branches.find(b => b.isDefault) || branches[0] || null
      }

      return NextResponse.json({
        user: {
          id: user._id, email: user.email, name: user.shopName, shopName: user.shopName,
          role: user.role, type: 'user', position: (user as any).position || 'OWNER',
          firstName: (user as any).firstName || '', middleName: (user as any).middleName || '',
          lastName: (user as any).lastName || '', phone: (user as any).phone || '',
          nationalId: (user as any).nationalId || '', kraPin: (user as any).kraPin || '',
          createdAt: (user as any).createdAt,
          branches,
          selectedBranch,
          requiresBranchSetup: branches.length === 0,
        },
      })
    } else {
      const staff = await models.Staff.findById(payload.userId)
      if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })

      const adminUser = await models.User.findById(staff.userId)

      // Get branches for the admin (staff can only access branches assigned to them)
      const branches = await models.Branch.find({ userId: staff.userId, status: 'active' }).lean()

      // Permission scope: staff may only see branches they are assigned to
      // (primary branchId) or manage (managerOfBranches). Sources are the staff
      // document plus the JWT fields (set at login) — unioned so a stale token
      // never widens access beyond the DB assignment, and a DB change mid-token
      // lifetime does not hide the staff member's own branch.
      const permittedIds = new Set<string>()
      if (staff.branchId) permittedIds.add(staff.branchId.toString())
      for (const b of staff.managerOfBranches || []) {
        permittedIds.add(b.toString())
      }
      if (payload.branchId) permittedIds.add(payload.branchId.toString())
      for (const b of payload.managerOfBranches || []) {
        permittedIds.add(b.toString())
      }
      const scopedBranches = branches.filter((b: any) => permittedIds.has(b._id.toString()))

      // Get selected branch from JWT — resolved only within the permitted set
      let selectedBranch: any = null
      if (payload.branchId) {
        selectedBranch = scopedBranches.find(b => b._id.toString() === payload.branchId.toString()) || null
      }

      // Fallback only if no branchId in JWT
      if (!selectedBranch && !payload.branchId) {
        selectedBranch =
          scopedBranches.find(b => b.isDefault) || scopedBranches[0] || null
      }

      return NextResponse.json({
        user: {
          id: staff._id, 
          email: staff.email, 
          name: staff.firstName && staff.lastName 
            ? `${staff.firstName} ${staff.lastName}`.trim()
            : staff.name || staff.email || 'Staff',
          shopName: adminUser?.shopName || 'Shop',
          role: staff.role, type: 'staff',
          permissions: normalisePermissions(staff.permissions || {}),
          isCashierMode: payload.isCashierMode || false,
          allowedRoutes: payload.allowedRoutes || [],
          isBranchManager: payload.isBranchManager || false,
          managerOfBranches: payload.managerOfBranches || [],
          branches: scopedBranches,
          selectedBranch,
        },
      })
    }
  } catch (error) {
    console.error('[me] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch user' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (payload.type !== 'user') return NextResponse.json({ error: 'Access denied' }, { status: 403 })

    const { models } = await getTenantDB(request)
    const body = await request.json()
    const allowed = ['firstName', 'middleName', 'lastName', 'phone', 'nationalId', 'kraPin', 'shopName']
    const update: Record<string, string> = {}
    for (const key of allowed) {
      if (body[key] !== undefined) update[key] = body[key]
    }

    const user = await models.User.findByIdAndUpdate(payload.userId, { $set: update }, { new: true })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    return NextResponse.json({
      user: {
        id: user._id, email: user.email, name: user.shopName, shopName: user.shopName,
        role: user.role, type: 'user', position: (user as any).position || 'OWNER',
        firstName: (user as any).firstName || '', middleName: (user as any).middleName || '',
        lastName: (user as any).lastName || '', phone: (user as any).phone || '',
        nationalId: (user as any).nationalId || '', kraPin: (user as any).kraPin || '',
        createdAt: (user as any).createdAt,
      },
    })
  } catch (error) {
    console.error('[me] PATCH error:', error)
    return NextResponse.json({ error: 'Failed to update profile' }, { status: 500 })
  }
}
