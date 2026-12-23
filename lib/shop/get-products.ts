// Fetches published products from a tenant's DB
import mongoose from 'mongoose'
import { connectTenantDB } from '@/lib/db-tenant'
import { isMongoOfflineError } from '@/lib/tenant/get-db'

export interface ShopProduct {
  _id:          string
  productName:  string
  brand:        string
  model:        string
  variant:      string
  category:     string
  description:  string
  sellingPrice: number
  stock:        number
  images:       string[]
}

export async function getShopProducts(
  mongoUri: string,
  mongoUriFallback: string,
  params?: { category?: string; search?: string }
): Promise<ShopProduct[]> {
  // ── 1. Connect to tenant DB ───────────────────────────────────────────────
  let conn: mongoose.Connection
  try {
    conn = await connectTenantDB(mongoUri)
  } catch (err) {
    if (isMongoOfflineError(err) && mongoUriFallback) {
      console.warn('[shop/get-products] Primary URI failed, trying fallback...')
      conn = await connectTenantDB(mongoUriFallback)
    } else {
      throw err
    }
  }

  // ── 2. Resolve the owner userId from the users collection ─────────────────
  const owner = await conn.db.collection('users').findOne(
    { role: 'admin' },
    { projection: { _id: 1 } }
  ) as any

  if (!owner) {
    console.error('[shop/get-products] No admin user found in tenant DB')
    return []
  }

  const ownerId = owner._id

  // ── 3. Build product query ────────────────────────────────────────────────
  const query: any = { userId: ownerId, mergedInto: null }

  if (params?.category && params.category !== 'all') {
    query.category = params.category
  }

  if (params?.search) {
    query.$or = [
      { productName: { $regex: params.search, $options: 'i' } },
      { brand:       { $regex: params.search, $options: 'i' } },
      { model:       { $regex: params.search, $options: 'i' } },
    ]
  }

  // ── 4. Query products — never expose buyingPrice or wholeSale ─────────────
  const raw = await conn.db.collection('products')
    .find(query)
    .project({ buyingPrice: 0, wholeSale: 0 })
    .sort({ productName: 1 })
    .toArray()

  console.log(`[shop/get-products] found ${raw.length} products for tenant`)

  // ── 5. Availability from branch inventory sums (ProductInventory) ────────
  // The legacy product catalog no longer carries stock; aggregate per product.
  const invAgg = await conn.db.collection('product_inventory').aggregate([
    { $match: { userId: ownerId } },
    { $group: { _id: '$productId', stock: { $sum: '$stock' } } },
  ]).toArray() as any[]
  const stockById = new Map<string, number>(
    invAgg.map((a: any) => [a._id.toString(), a.stock])
  )

  return raw.map((p: any) => ({
    _id:          p._id.toString(),
    productName:  p.productName  || '',
    brand:        p.brand        || '',
    model:        p.model        || '',
    variant:      p.variant      || '',
    category:     p.category     || '',
    description:  p.description  || '',
    sellingPrice: p.sellingPrice || 0,
    stock:        stockById.get(p._id.toString()) ?? 0,
    images:       Array.isArray(p.images) ? p.images : [],
  }))
}
