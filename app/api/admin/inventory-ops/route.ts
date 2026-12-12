// ─── /api/admin/inventory-ops ────────────────────────────────────────────────
// Server-side inventory management operations for tenants whose Atlas cluster
// is reachable from the server but not from the dev machine directly.
//
// Authentication: admin session cookie OR Authorization: Bearer <ADMIN_SECRET_CODE>
//
// Operations (passed as ?op=<name>&subdomain=<subdomain>):
//
//   diagnostic          – read-only full inventory health check
//   sync-product-stock  – set Product.stock = sum of branch inventories (apply=true to write)
//   remove-legacy-field – $unset stock from products collection (apply=true to write)
//   migrate-inventory   – seed ProductInventory from Product.stock for tenants with no records
//   anchored-reconcile  – run anchored replay classification, return branch summaries + CSV data
//
// All mutating ops require apply=true in the query string.
// All ops are scoped to a single subdomain.
//
// Example (from PowerShell):
//   Invoke-WebRequest -Uri "http://localhost:3000/api/admin/inventory-ops?op=diagnostic&subdomain=allstarbikeshop" `
//     -Headers @{ Authorization = "Bearer @ChambuDIGITAL" } | Select -Expand Content

import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminSession } from '@/app/api/admin/auth/route'
import { connectAdminDB } from '@/lib/db'
import mongoose from 'mongoose'

const ADMIN_CODE = process.env.ADMIN_SECRET_CODE || '@ChambuDIGITAL'
const GAP_THRESHOLD = 5

// ── Auth ──────────────────────────────────────────────────────────────────────
async function isAuthorised(request: NextRequest): Promise<boolean> {
  // Cookie session (admin panel)
  if (await verifyAdminSession(request)) return true
  // Bearer token (scripts / Invoke-WebRequest)
  const auth = request.headers.get('authorization') || ''
  if (auth === `Bearer ${ADMIN_CODE}`) return true
  return false
}

// ── Tenant connection ─────────────────────────────────────────────────────────
/** Strips double-slash and leading-slash issues from MongoDB URIs */
function repairUri(uri: string): string {
  if (!uri) return uri
  const qIdx = uri.indexOf('?')
  const hostPart = qIdx >= 0 ? uri.slice(0, qIdx) : uri
  const queryPart = qIdx >= 0 ? uri.slice(qIdx) : ''
  const schemeEnd = hostPart.indexOf('//') + 2
  const pathStart = hostPart.indexOf('/', schemeEnd)
  if (pathStart < 0) return uri
  const authority = hostPart.slice(0, pathStart)
  // Strip ALL leading slashes and collapse multiple path segments to just the db name
  const rawPath = hostPart.slice(pathStart).replace(/^\/+/, '')
  if (!rawPath) return uri
  const dbName = rawPath.split('/').filter(Boolean).pop() || rawPath
  return `${authority}/${dbName}${queryPart}`
}

async function connectTenant(mongoUri: string, mongoUriFallback: string): Promise<mongoose.Connection> {
  const opts: mongoose.ConnectOptions = {
    serverSelectionTimeoutMS: 15000,
    socketTimeoutMS: 30000,
    family: 4,
  }
  try {
    return await mongoose.createConnection(repairUri(mongoUri), opts).asPromise()
  } catch {
    return await mongoose.createConnection(repairUri(mongoUriFallback), opts).asPromise()
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function pName(p: any): string {
  if (!p) return 'unknown'
  return [p.brand, p.model, p.variant, p.productName].filter(Boolean).join(' › ').substring(0, 55)
}

function keyOf(p: any, b: any) { return `${String(p)}:${String(b)}` }

// ── Operations ────────────────────────────────────────────────────────────────

async function opDiagnostic(db: any, ownerId: any) {
  const branches = await db.collection('branches').find({ userId: ownerId }).toArray()
  const productCount = await db.collection('products').countDocuments({ userId: ownerId })
  const withLegacy = await db.collection('products').countDocuments({ userId: ownerId, stock: { $exists: true } })
  const ledgerTotal = await db.collection('stock_ledger').countDocuments({ userId: ownerId })
  const ledgerNullBranch = await db.collection('stock_ledger').countDocuments({
    userId: ownerId, $or: [{ branchId: null }, { branchId: { $exists: false } }],
  })

  const allProducts = await db.collection('products')
    .find({ userId: ownerId })
    .project({ _id: 1, productName: 1, brand: 1, model: 1, variant: 1, stock: 1 })
    .toArray()
  const productMap = new Map(allProducts.map((p: any) => [p._id.toString(), p]))

  const negGlobal = allProducts.filter((p: any) => (p.stock ?? 0) < 0)
    .map((p: any) => ({ name: pName(p), stock: p.stock }))

  const allInventory = await db.collection('product_inventory')
    .find({ userId: ownerId }).toArray()
  const coveredIds = new Set(allInventory.map((i: any) => i.productId?.toString()))
  const noInventory = allProducts.filter((p: any) => !coveredIds.has(p._id.toString()))
    .map((p: any) => ({ name: pName(p), globalStock: p.stock ?? 0 }))

  const branchReports: any[] = []
  for (const branch of branches) {
    const branchInv = allInventory.filter(
      (i: any) => i.branchId?.toString() === branch._id.toString()
    )
    const negInv = branchInv.filter((i: any) => (i.stock ?? 0) < 0)
      .map((i: any) => ({ name: pName(productMap.get(i.productId?.toString())), stock: i.stock }))

    // Divergence: Product.stock vs ProductInventory.stock
    const diverged = branchInv
      .filter((i: any) => {
        const p = productMap.get(i.productId?.toString())
        return p && (p.stock ?? 0) !== (i.stock ?? 0)
      })
      .map((i: any) => {
        const p = productMap.get(i.productId?.toString())
        return { name: pName(p), productStock: p?.stock, invStock: i.stock, delta: (i.stock ?? 0) - (p?.stock ?? 0) }
      })

    // Movement type distribution
    const typeDist = await db.collection('stock_ledger').aggregate([
      { $match: { userId: ownerId, branchId: branch._id } },
      { $group: { _id: '$type', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]).toArray()
    const movementTypes: Record<string, number> = {}
    for (const t of typeDist) movementTypes[t._id ?? 'null'] = t.count

    branchReports.push({
      branchId: branch._id.toString(),
      branchName: branch.name,
      branchCode: branch.code || '',
      inventoryCount: branchInv.length,
      divergedCount: diverged.length,
      divergedSample: diverged.slice(0, 10),
      negativeInventoryCount: negInv.length,
      negativeInventory: negInv,
      movementTypes,
    })
  }

  return {
    productCount,
    withLegacyStockField: withLegacy,
    ledgerTotal,
    ledgerNullBranch,
    negativeGlobalStockCount: negGlobal.length,
    negativeGlobalStockSample: negGlobal.slice(0, 20),
    noInventoryRecordCount: noInventory.length,
    noInventoryRecordSample: noInventory.slice(0, 20),
    branchReports,
  }
}

async function opSyncProductStock(db: any, ownerId: any, apply: boolean) {
  const invAgg = await db.collection('product_inventory').aggregate([
    { $match: { userId: ownerId } },
    { $group: { _id: '$productId', totalStock: { $sum: '$stock' } } },
  ]).toArray()
  const invMap = new Map(invAgg.map((a: any) => [a._id.toString(), a.totalStock]))

  const products = await db.collection('products')
    .find({ userId: ownerId })
    .project({ _id: 1, productName: 1, brand: 1, model: 1, variant: 1, stock: 1 })
    .toArray()

  const changes: any[] = []
  let updated = 0
  for (const p of products) {
    const correctStock = invMap.get(p._id.toString())
    if (correctStock === undefined) continue
    const current = p.stock ?? 0
    if (current === correctStock) continue
    changes.push({ name: pName(p), before: current, after: correctStock })
    if (apply) {
      await db.collection('products').updateOne(
        { _id: p._id },
        { $set: { stock: correctStock, updatedAt: new Date() } }
      )
      updated++
    }
  }

  return {
    mode: apply ? 'APPLIED' : 'DRY_RUN',
    productsScanned: products.length,
    productsOutOfSync: changes.length,
    productsUpdated: apply ? updated : 0,
    sampleChanges: changes.slice(0, 20),
  }
}

async function opRemoveLegacyField(db: any, ownerId: any, apply: boolean) {
  const withStock = await db.collection('products').countDocuments({
    userId: ownerId, stock: { $exists: true },
  })

  if (withStock === 0) {
    return { mode: apply ? 'APPLIED' : 'DRY_RUN', alreadyRemoved: true, documentsUpdated: 0 }
  }

  let modifiedCount = 0
  if (apply) {
    const result = await db.collection('products').updateMany(
      { userId: ownerId, stock: { $exists: true } },
      { $unset: { stock: '' } }
    )
    modifiedCount = result.modifiedCount
  }

  const remaining = apply
    ? await db.collection('products').countDocuments({ userId: ownerId, stock: { $exists: true } })
    : withStock

  return {
    mode: apply ? 'APPLIED' : 'DRY_RUN',
    documentsWithField: withStock,
    documentsUpdated: modifiedCount,
    documentsRemaining: remaining,
    verified: apply ? remaining === 0 : null,
  }
}

async function opMigrateInventory(db: any, ownerId: any, apply: boolean) {
  const branches = await db.collection('branches')
    .find({ userId: ownerId, status: 'active' }).toArray()

  if (branches.length === 0) {
    return { mode: apply ? 'APPLIED' : 'DRY_RUN', error: 'No active branches found' }
  }

  const defaultBranch = branches.find((b: any) => b.isDefault) || branches[0]
  const products = await db.collection('products')
    .find({ userId: ownerId }).project({ _id: 1, productName: 1, stock: 1 }).toArray()

  const existingInv = await db.collection('product_inventory')
    .find({ userId: ownerId }).project({ productId: 1 }).toArray()
  const coveredIds = new Set(existingInv.map((i: any) => i.productId?.toString()))

  const toCreate = products.filter((p: any) => !coveredIds.has(p._id.toString()))
  let created = 0

  if (apply && toCreate.length > 0) {
    const docs = toCreate.map((p: any) => ({
      userId: ownerId,
      branchId: defaultBranch._id,
      productId: p._id,
      stock: p.stock ?? 0,
      reserved: 0,
      lastUpdated: new Date(),
      createdAt: new Date(),
    }))
    await db.collection('product_inventory').insertMany(docs, { ordered: false })
    created = docs.length
  }

  return {
    mode: apply ? 'APPLIED' : 'DRY_RUN',
    defaultBranch: { id: defaultBranch._id.toString(), name: defaultBranch.name },
    totalProducts: products.length,
    alreadyHaveInventory: coveredIds.size,
    needsSeeding: toCreate.length,
    recordsCreated: created,
    sampleSeeded: toCreate.slice(0, 10).map((p: any) => ({
      name: p.productName, stock: p.stock ?? 0,
    })),
  }
}

async function opAnchoredReconcile(db: any, ownerId: any) {
  const branches = await db.collection('branches').find({ userId: ownerId }).toArray()
  const products = await db.collection('products')
    .find({ userId: ownerId })
    .project({ _id: 1, productName: 1, brand: 1, model: 1, variant: 1 })
    .toArray()
  const productMap = new Map(products.map((p: any) => [p._id.toString(), p]))

  // Load all ledger rows grouped by product+branch
  const ledgerCursor = db.collection('stock_ledger')
    .find({ userId: ownerId })
    .project({ productId: 1, branchId: 1, type: 1, quantity: 1, previousStock: 1, newStock: 1, reason: 1, timestamp: 1, _id: 1 })
  const rowsByKey = new Map<string, any[]>()
  for await (const doc of ledgerCursor) {
    if (!doc.productId || !doc.branchId) continue
    const k = keyOf(doc.productId, doc.branchId)
    if (!rowsByKey.has(k)) rowsByKey.set(k, [])
    rowsByKey.get(k)!.push(doc)
  }
  for (const arr of rowsByKey.values()) {
    arr.sort((a: any, b: any) => {
      const ta = new Date(a.timestamp).getTime(), tb = new Date(b.timestamp).getTime()
      return ta !== tb ? ta - tb : String(a._id) < String(b._id) ? -1 : 1
    })
  }

  // Anchored replay
  const computed = new Map<string, { anchorUsed: boolean; expected: number }>()
  for (const [k, rows] of rowsByKey) {
    const isCountAdj = (r: any) => r.type === 'ADJUSTMENT' && /stock count/i.test(String(r.reason || ''))
    let anchorIdx = -1
    for (let i = rows.length - 1; i >= 0; i--) if (isCountAdj(rows[i])) { anchorIdx = i; break }
    let expected = anchorIdx >= 0 ? (Number(rows[anchorIdx].newStock) || 0) : 0
    const start = anchorIdx >= 0 ? anchorIdx + 1 : 0
    const seenDupe = new Set<string>()
    for (let i = start; i < rows.length; i++) {
      const r = rows[i]
      if (r.type === 'ADJUSTMENT') {
        const dk = `${r.quantity}|${r.previousStock}|${r.newStock}`
        if (seenDupe.has(dk)) continue
        seenDupe.add(dk)
      }
      expected += Number(r.quantity) || 0
    }
    computed.set(k, { anchorUsed: anchorIdx >= 0, expected })
  }

  const branchSummaries: any[] = []
  for (const branch of branches) {
    const invs = await db.collection('product_inventory')
      .find({ userId: ownerId, branchId: branch._id }).toArray()

    let reconciled = 0, flagged = 0, soldThrough = 0
    const flaggedRows: any[] = []

    for (const inv of invs) {
      const pid = inv.productId?.toString()
      const k = keyOf(inv.productId, branch._id)
      const sys = inv.stock ?? 0
      const comp = computed.get(k)

      if (!comp) {
        if (sys > 0) {
          flagged++
          flaggedRows.push({ pri: 'LOW', name: pName(productMap.get(pid)), productId: pid, sys, exp: 'no-history', gap: 'unknown', reason: 'no-ledger-history' })
        }
        continue
      }
      if (sys === 0 && comp.expected < 0) { reconciled++; soldThrough++; continue }
      const gap = sys - comp.expected
      if (Math.abs(gap) <= GAP_THRESHOLD) { reconciled++; continue }
      flagged++
      const ag = Math.abs(gap)
      flaggedRows.push({
        pri: ag > 200 ? 'HIGH' : ag > 50 ? 'MEDIUM' : 'LOW',
        name: pName(productMap.get(pid)),
        productId: pid,
        sys, exp: comp.expected, gap,
        reason: !comp.anchorUsed ? 'no-anchor-fallback' : 'residual-gap',
      })
    }

    const ord: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
    flaggedRows.sort((a: any, b: any) =>
      (ord[a.pri] ?? 3) - (ord[b.pri] ?? 3) || Math.abs(Number(b.gap) || 0) - Math.abs(Number(a.gap) || 0)
    )

    branchSummaries.push({
      branchId: branch._id.toString(),
      branchName: branch.name,
      branchCode: branch.code || '',
      checked: invs.length,
      reconciled,
      soldThrough,
      flagged,
      high: flaggedRows.filter((r: any) => r.pri === 'HIGH').length,
      medium: flaggedRows.filter((r: any) => r.pri === 'MEDIUM').length,
      low: flaggedRows.filter((r: any) => r.pri === 'LOW').length,
      flaggedItems: flaggedRows,  // full list for CSV generation on client
    })
  }

  return { branchSummaries, ledgerKeyGroups: rowsByKey.size }
}

// ── Main handler ──────────────────────────────────────────────────────────────
export async function GET(request: NextRequest) {
  if (!await isAuthorised(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const op = searchParams.get('op')
  const subdomain = searchParams.get('subdomain')?.toLowerCase()
  const apply = searchParams.get('apply') === 'true'

  if (!op) return NextResponse.json({ error: 'op parameter required. Options: diagnostic, sync-product-stock, remove-legacy-field, migrate-inventory, anchored-reconcile' }, { status: 400 })
  if (!subdomain) return NextResponse.json({ error: 'subdomain parameter required' }, { status: 400 })

  if (apply && !['sync-product-stock', 'remove-legacy-field', 'migrate-inventory'].includes(op)) {
    return NextResponse.json({ error: `op=${op} does not support apply=true` }, { status: 400 })
  }

  // Connect to admin DB and find tenant
  const adminConn = await connectAdminDB()
  const tenant = await adminConn.collection('tenants').findOne({ subdomain }) as any
  if (!tenant) return NextResponse.json({ error: `Tenant "${subdomain}" not found` }, { status: 404 })

  if (!tenant.mongoUri) return NextResponse.json({ error: 'Tenant has no mongoUri' }, { status: 500 })

  let tenantConn: mongoose.Connection | null = null
  try {
    tenantConn = await connectTenant(tenant.mongoUri, tenant.mongoUriFallback || '')
  } catch (err: any) {
    return NextResponse.json({ error: `Cannot connect to tenant DB: ${err.message}` }, { status: 503 })
  }

  try {
    const db = tenantConn.db
    const owner = await db.collection('users').findOne({ role: 'admin' }) as any
    if (!owner) return NextResponse.json({ error: 'No admin user found in tenant DB' }, { status: 404 })
    const ownerId = owner._id

    let result: any

    if (op === 'diagnostic') {
      result = await opDiagnostic(db, ownerId)
    } else if (op === 'sync-product-stock') {
      result = await opSyncProductStock(db, ownerId, apply)
    } else if (op === 'remove-legacy-field') {
      result = await opRemoveLegacyField(db, ownerId, apply)
    } else if (op === 'migrate-inventory') {
      result = await opMigrateInventory(db, ownerId, apply)
    } else if (op === 'anchored-reconcile') {
      result = await opAnchoredReconcile(db, ownerId)
    } else {
      return NextResponse.json({ error: `Unknown op: ${op}` }, { status: 400 })
    }

    return NextResponse.json({
      subdomain,
      shopName: tenant.shopName || '',
      op,
      apply,
      result,
    })
  } catch (err: any) {
    console.error(`[inventory-ops] op=${op} subdomain=${subdomain}:`, err)
    return NextResponse.json({ error: err.message || 'Operation failed' }, { status: 500 })
  } finally {
    if (tenantConn) { try { await tenantConn.close() } catch {} }
  }
}
