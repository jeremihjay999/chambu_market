import { NextRequest, NextResponse } from 'next/server'
import { getAdminModels } from '@/lib/admin-models'
import { verifyAdminSession } from '../../auth/route'

// GET /api/admin/billing/packages — list all packages
export async function GET(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { BillingPackage } = await getAdminModels()
    const packages = await BillingPackage.find().sort({ createdAt: -1 }).lean()
    return NextResponse.json({ packages })
  } catch (err) {
    console.error('[admin/billing/packages GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/admin/billing/packages — create a package
export async function POST(request: NextRequest) {
  if (!await verifyAdminSession(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { name, description, amountKes, billingType } = await request.json()
    if (!name || !amountKes || !billingType) {
      return NextResponse.json({ error: 'name, amountKes and billingType are required' }, { status: 400 })
    }
    if (!['one_time', 'monthly'].includes(billingType)) {
      return NextResponse.json({ error: 'billingType must be one_time or monthly' }, { status: 400 })
    }
    if (typeof amountKes !== 'number' || amountKes <= 0) {
      return NextResponse.json({ error: 'amountKes must be a positive number' }, { status: 400 })
    }
    const { BillingPackage } = await getAdminModels()
    const pkg = await BillingPackage.create({ name, description: description || '', amountKes, billingType })
    return NextResponse.json({ package: pkg }, { status: 201 })
  } catch (err) {
    console.error('[admin/billing/packages POST]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
