import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { getBranchContext } from '@/lib/branch-context'
import { canSeeBuyingPrice, buyingPriceForbidden, stripBuyingPrice } from '@/lib/buying-price'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

// ── Multi-token cross-field search ────────────────────────────────────────────
// Split the query into whitespace-delimited tokens and require every token to
// match at least one of the searchable text fields.  This means:
//   "cable amaya"  → token "cable" ∩ token "amaya"
//   "cable "       → trim → single token "cable"  (trailing space no-ops)
//   word order doesn't matter; each token is independently matched anywhere
// Returns undefined when the search string is blank (no filter applied).
const SEARCH_FIELDS = ['productName', 'brand', 'model', 'variant', 'barcode', 'category'] as const

function buildSearchFilter(search: string): object | undefined {
  const tokens = search.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return undefined
  // Each token must hit at least one field — AND across tokens, OR across fields.
  return {
    $and: tokens.map(tok => ({
      $or: SEARCH_FIELDS.map(field => ({
        [field]: { $regex: tok, $options: 'i' },
      })),
    })),
  }
}

export async function GET(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const { searchParams } = new URL(request.url)
    const category = searchParams.get('category')
    const search = searchParams.get('search')
    const namesOnly = searchParams.get('namesOnly') === 'true'
    const limitParam = parseInt(searchParams.get('limit') || '0')
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const branchContext = await getBranchContext(request)

    // ── namesOnly mode: lightweight name-search for pickers (no inventory join) ──
    // Used by components that only need a product label + _id (e.g. Product History
    // search). Skips the full ProductInventory scan, returns only display fields,
    // and uses a limit so the response is small. Fast even on large catalogs.
    if (namesOnly && search) {
      const nameQuery: any = {
        userId: ownerId,
        ...buildSearchFilter(search),
      }
      const products = await models.Product
        .find(nameQuery)
        .select('productName brand model variant barcode category buyingPrice sellingPrice stock')
        .limit(limitParam || 20)
        .lean()
      return NextResponse.json({ products })
    }

    let query: any = { userId: ownerId }
    if (category && category !== 'all') query.category = category
    if (search) {
      Object.assign(query, buildSearchFilter(search))
    }

    // Branch-specific inventory: only show products that exist in this branch
    if (branchContext) {
      // Get ProductInventory records for this branch
      const inventories = await models.ProductInventory.find({
        userId: ownerId,
        branchId: branchContext,
      }).lean()

      if (inventories.length === 0) {
        return NextResponse.json({ products: [] })
      }

      // Get product IDs that exist in this branch's inventory
      const branchProductIds = inventories.map(inv => inv.productId)
      
      // Add productId filter to query
      query._id = { $in: branchProductIds }

      const products = await models.Product.find(query).sort({ createdAt: -1 }).lean()

      // Map inventory data to products
      const inventoryMap = new Map(inventories.map(inv => [inv.productId.toString(), inv]))

      products.forEach((product: any) => {
        const inventory = inventoryMap.get(product._id.toString())
        product.stock = inventory?.stock || 0
        product.reserved = inventory?.reserved || 0
      })

      return NextResponse.json({ products: canSeeBuyingPrice(payload) ? products : stripBuyingPrice(products) })
    }

    // No branch context: catalog view — combine product fetch and inventory
    // aggregation into one pipeline to eliminate a separate round-trip.
    // ?page / ?limit enable optional server-side pagination for future callers
    // (e.g. admin catalog pages). Existing callers that don't send these params
    // continue to receive the full list, preserving all current behaviour.
    const pageParam  = parseInt(searchParams.get('page')  || '0', 10)
    const limitParam2 = parseInt(searchParams.get('limit') || '0', 10)
    const usePagination = pageParam > 0 && limitParam2 > 0

    // Build the aggregation: match products, join summed inventory, apply filters
    const matchStage: any = { userId: ownerId }
    if (category && category !== 'all') matchStage.category = category
    if (search) {
      Object.assign(matchStage, buildSearchFilter(search))
    }

    const pipeline: any[] = [
      { $match: matchStage },
      { $sort: { createdAt: -1 } },
      // Join summed branch inventory — one row per product
      { $lookup: {
          from: 'product_inventory',
          let: { pid: '$_id', uid: '$userId' },
          pipeline: [
            { $match: { $expr: { $and: [
              { $eq: ['$productId', '$$pid'] },
              { $eq: ['$userId', '$$uid'] },
            ]}}},
            { $group: { _id: null, stock: { $sum: '$stock' } } },
          ],
          as: '_inv',
        } },
      { $addFields: { stock: { $ifNull: [{ $arrayElemAt: ['$_inv.stock', 0] }, 0] } } },
      { $project: { _inv: 0 } },
    ]

    if (usePagination) {
      pipeline.push({ $skip: (pageParam - 1) * limitParam2 })
      pipeline.push({ $limit: limitParam2 })
    }

    const products = await models.Product.aggregate(pipeline)

    const response: any = { products: canSeeBuyingPrice(payload) ? products : stripBuyingPrice(products) }
    if (usePagination) {
      response.pagination = {
        page: pageParam,
        limit: limitParam2,
        total: await models.Product.countDocuments(matchStage),
      }
    }
    return NextResponse.json(response)
  } catch (error) {
    console.error('[products] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch products' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canSeeBuyingPrice(payload)) return buyingPriceForbidden()

    const { models } = await getTenantDB(request)
    const data = await request.json()
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { branchId, ...bodyData } = data

    if (!branchId) {
      return NextResponse.json({ error: 'branchId is required' }, { status: 400 })
    }

    const branch = await models.Branch.findOne({ _id: branchId, userId: ownerId, status: 'active' })
    if (!branch) {
      return NextResponse.json({ error: 'Branch not found or inactive' }, { status: 404 })
    }

    // Clean empty strings for ObjectId fields (convert to undefined)
    const cleanedData = { ...bodyData }
    if (cleanedData.supplierId === '') delete cleanedData.supplierId
    if (cleanedData.categoryId === '') delete cleanedData.categoryId
    if (cleanedData.branchId === '') delete cleanedData.branchId

    // Round prices to 2 decimal places — sub-cent values cause floating point
    // debt/overpayment artifacts at checkout.
    const r2 = (v: any) => v != null ? Math.round(parseFloat(v) * 100) / 100 : v
    if (cleanedData.sellingPrice != null) cleanedData.sellingPrice = r2(cleanedData.sellingPrice)
    if (cleanedData.buyingPrice  != null) cleanedData.buyingPrice  = r2(cleanedData.buyingPrice)
    if (cleanedData.wholeSale    != null) cleanedData.wholeSale    = r2(cleanedData.wholeSale)

    // ── Duplicate detection ───────────────────────────────────────────────────
    // A product is considered a duplicate when userId + productName + brand +
    // model + variant all match an existing record (case-insensitive on name,
    // exact match on brand/model/variant since they are identifiers).
    // Empty/undefined fields are treated as empty string for comparison.
    if (cleanedData.productName) {
      const dupQuery: any = {
        userId:      ownerId,
        productName: { $regex: `^${cleanedData.productName.trim()}$`, $options: 'i' },
        brand:       cleanedData.brand   || '',
        model:       cleanedData.model   || '',
        variant:     cleanedData.variant || '',
      }

      const existing = await models.Product.findOne(dupQuery).lean() as any
      if (existing) {
        return NextResponse.json(
          {
            error:      'Duplicate item detected',
            duplicate:  true,
            existingId: existing._id.toString(),
          },
          { status: 409 }
        )
      }
    }

    // Capture the opening stock for branch seeding BEFORE stripping the legacy
    // catalog field — Product documents no longer store stock.
    const openingQty = Number(cleanedData.stock) || 0
    delete cleanedData.stock

    // Create product catalog entry (branch inventory is the stock store)
    const product = new models.Product({
      ...cleanedData,
      userId: ownerId,
    })
    await product.save()

    // Create ProductInventory record for the specified branch
    await models.ProductInventory.create({
      userId: ownerId,
      branchId,
      productId: product._id,
      stock: openingQty,
      reserved: 0,
      lastUpdated: new Date(),
    })

    // Opening-balance ledger anchor so future reconciliation has a baseline
    if (openingQty > 0) {
      await (models as any).StockLedger.create({
        userId:       ownerId,
        branchId:     new Types.ObjectId(branchId),
        productId:    product._id,
        type:         'IMPORT',
        quantity:     openingQty,
        previousStock: 0,
        newStock:     openingQty,
        reason:       'Product creation opening balance',
        timestamp:    new Date(),
      })
    }

    return NextResponse.json(product, { status: 201 })
  } catch (error) {
    console.error('[products] POST error:', error)
    return NextResponse.json({ error: 'Failed to create product' }, { status: 500 })
  }
}
