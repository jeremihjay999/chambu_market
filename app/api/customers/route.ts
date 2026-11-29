import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const { searchParams } = new URL(request.url)
    const search       = searchParams.get('search') || ''
    const withDebt     = searchParams.get('withDebt') === 'true'
    const page         = Math.max(1, parseInt(searchParams.get('page')  || '1'))
    const limit        = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    // Pass ?all=true to skip pagination (e.g. export, invoice, WhatsApp flow).
    // Pass ?includeLedger=true to include the embedded ledger array (expensive —
    // only use when you genuinely need ledger data, e.g. the row-expand flow).
    const all          = searchParams.get('all') === 'true'
    const includeLedger = searchParams.get('includeLedger') === 'true'

    const query: any = { userId: ownerId }
    if (search) query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { phone: { $regex: search, $options: 'i' } },
    ]
    if (withDebt) query.creditBalance = { $gt: 0 }

    // Always exclude the ledger array unless the caller explicitly needs it.
    // The ledger can be hundreds of subdocuments per customer — projecting it
    // away cuts response size dramatically for the list view.
    const projection = includeLedger ? {} : { ledger: 0 }

    if (all) {
      const customers = await models.Customer.find(query, projection).sort({ name: 1 }).lean()
      return NextResponse.json({ customers, total: customers.length, page: 1, pages: 1 })
    }

    const [customers, total] = await Promise.all([
      models.Customer.find(query, projection)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      models.Customer.countDocuments(query),
    ])

    return NextResponse.json({
      customers,
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    })
  } catch (error) {
    console.error('[customers] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch customers' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { name, phone, email, idNumber, creditLimit } = await request.json()

    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

    const customer = new models.Customer({ 
      userId: ownerId, 
      name, 
      phone, 
      email, 
      idNumber: idNumber || '',
      creditLimit: creditLimit || 0 
    })
    await customer.save()
    return NextResponse.json({ customer }, { status: 201 })
  } catch (error) {
    console.error('[customers] POST error:', error)
    return NextResponse.json({ error: 'Failed to create customer' }, { status: 500 })
  }
}
