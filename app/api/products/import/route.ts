import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { canSeeBuyingPrice, buyingPriceForbidden } from '@/lib/buying-price'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'

export async function POST(request: NextRequest) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canSeeBuyingPrice(payload)) return buyingPriceForbidden()

    const { models } = await getTenantDB(request)
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const formData = await request.formData()
    const file = formData.get('file') as File
    const mappingStr = formData.get('mapping') as string
    const branchId = (formData.get('branchId') as string) || null

    if (!branchId) {
      return NextResponse.json({ error: 'branchId is required' }, { status: 400 })
    }

    // Validate branch ownership
    const branch = await models.Branch.findOne({ _id: branchId, userId: ownerId, status: 'active' })
    if (!branch) {
      return NextResponse.json({ error: 'Branch not found or inactive' }, { status: 404 })
    }

    if (!file) return NextResponse.json({ error: 'No file provided' }, { status: 400 })

    let mapping: Record<string, string> = {}
    if (mappingStr) {
      try { mapping = JSON.parse(mappingStr) } catch { return NextResponse.json({ error: 'Invalid mapping format' }, { status: 400 }) }
    }

    const fileName = file.name.toLowerCase()
    let rows: Record<string, any>[] = []

    if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls')) {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const worksheet = workbook.Sheets[workbook.SheetNames[0]]
      const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][]
      if (!jsonData.length) return NextResponse.json({ error: 'Excel file is empty' }, { status: 400 })
      const headers = jsonData[0].map((h: any) => String(h || ''))
      rows = jsonData.slice(1).map(row => {
        const obj: Record<string, any> = {}
        headers.forEach((h: string, i: number) => { obj[h] = row[i] !== undefined ? String(row[i]) : '' })
        return obj
      })
    } else {
      const text = await file.text()
      await new Promise<void>((resolve, reject) => {
        Papa.parse(text, {
          header: true, skipEmptyLines: true,
          complete: (r) => { rows = r.data as any[]; resolve() },
          error: reject,
        })
      })
    }

    const products = rows.map(row => {
      const p: Record<string, any> = { userId: ownerId }
      Object.entries(mapping).forEach(([col, field]) => {
        if (field && field !== 'skip' && row[col] !== undefined && row[col] !== '') {
          p[field] = ['buyingPrice','sellingPrice','wholeSale','stock'].includes(field)
            ? (field === 'stock' ? parseFloat(row[col]) || 0 : Math.round((parseFloat(row[col]) || 0) * 100) / 100)
            : row[col]
        }
      })
      return p
    })

    const valid = products.filter(p => p.productName && p.category && p.buyingPrice !== undefined && p.sellingPrice !== undefined && p.stock !== undefined)
    if (!valid.length) return NextResponse.json({ error: 'No valid products found after mapping' }, { status: 400 })

    const uniqueCategories = [...new Set(valid.map(p => p.category))]
    const createdCategories: string[] = []
    for (const name of uniqueCategories) {
      const existing = await models.Category.findOne({ userId: ownerId, name })
      if (!existing) { await models.Category.create({ userId: ownerId, name, description: 'Auto-created from import', productCount: 0 }); createdCategories.push(name) }
    }

    // ── Duplicate detection ───────────────────────────────────────────────────
    // Canonical dedup key: userId + productName (case-insensitive) + brand +
    // model + variant — matches the POST /api/products handler and the planned
    // DB-level unique index. Empty/undefined fields treated as empty string.
    // Previously used name+category which diverged from the single-create path.
    const dupeCheckOrs = valid.map((p: any) => ({
      userId: ownerId,
      mergedInto: null,
      productName: { $regex: `^${(p.productName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
      brand:   p.brand   || '',
      model:   p.model   || '',
      variant: p.variant || '',
    }))
    const dupeCheck = await models.Product.find({ $or: dupeCheckOrs }).select('productName brand model variant').lean() as any[]

    // Build a lookup key from the DB results using the same normalisation
    function dedupKey(p: any) {
      return `${(p.productName || '').trim().toLowerCase()}|${p.brand || ''}|${p.model || ''}|${p.variant || ''}`
    }
    const dupeKeys = new Set(dupeCheck.map(dedupKey))
    const newProducts = valid.filter((p: any) => !dupeKeys.has(dedupKey(p)))
    const duplicates  = valid.filter((p: any) =>  dupeKeys.has(dedupKey(p)))

    let inserted: any[] = []
    // Strip the legacy stock field from catalog documents — branch inventory is
    // the sole stock store; capture the imported opening quantities separately.
    const openingStockById = new Map<string, number>()
    if (newProducts.length) {
      const docsForInsert = newProducts.map((p: any) => {
        const qty = Number(p.stock) || 0
        const doc = { ...p }
        delete doc.stock
        return { doc, qty }
      })
      inserted = await models.Product.insertMany(docsForInsert.map(d => d.doc))
      inserted.forEach((doc: any, i: number) => {
        openingStockById.set(doc._id.toString(), docsForInsert[i].qty)
      })
    }

    // Create / update branch-scoped inventory records for every inserted product
    // NEW products only: seed the branch record with the imported stock and
    // write an IMPORT ledger row so the opening balance is anchored in history.
    const importLedgerRows: any[] = []
    if (branchId && inserted.length) {
      const bulkOps = inserted.map((product: any) => ({
        updateOne: {
          filter: { userId: ownerId, branchId, productId: product._id },
          update: {
            $setOnInsert: {
              userId:    ownerId,
              branchId,
              productId:  product._id,
              stock:      openingStockById.get(product._id.toString()) ?? 0,
              reserved:   0,
              createdAt:   new Date(),
            },
            $set: { lastUpdated: new Date() },
          },
          upsert: true,
        },
      }))
      await models.ProductInventory.bulkWrite(bulkOps, { ordered: false })
      console.log(`[import] Upserted ${bulkOps.length} ProductInventory records for branch ${branchId}`)

      const branchOid = new Types.ObjectId(branchId)
      for (const product of inserted) {
        const qty = openingStockById.get(product._id.toString()) ?? 0
        if (qty <= 0) continue
        importLedgerRows.push({
          userId:       ownerId,
          branchId:     branchOid,
          productId:    product._id,
          type:         'IMPORT',
          quantity:     qty,
          previousStock: 0,
          newStock:     qty,
          reason:       'Product import opening balance',
          notes:        `Seeded from import file: ${file?.name || 'unnamed'}`,
          timestamp:    new Date(),
        })
      }
    }

    // Also bring products that already existed in the catalog (duplicates)
    // into this branch — WITHOUT overwriting their stock. If the product has
    // no branch record yet, seed it from the CSV value; otherwise leave the
    // existing inventory untouched. A re-import can therefore never reset a
    // branch's live inventory.
    let stockProtectedCount = 0
    if (branchId && duplicates.length) {
      const existingProducts = await models.Product.find({
        userId: ownerId,
        mergedInto: null,
        $or: duplicates.map((p: any) => ({
          productName: { $regex: `^${(p.productName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
          brand:   p.brand   || '',
          model:   p.model   || '',
          variant: p.variant || '',
        })),
      }).lean() as any[]

      if (existingProducts.length) {
        const dupIds = new Set(existingProducts.map((p: any) => p._id.toString()))
        // Which duplicates already have a branch inventory record?
        const existingInv = await models.ProductInventory.find({
          userId: ownerId,
          branchId,
          productId: { $in: existingProducts.map((p: any) => p._id) },
        }).select('productId').lean() as any[]
        const hasInv = new Set(existingInv.map((i: any) => i.productId.toString()))
        stockProtectedCount = [...dupIds].filter(id => hasInv.has(id)).length

        const dupBulkOps = existingProducts.map((product: any) => ({
          updateOne: {
            filter: { userId: ownerId, branchId, productId: product._id },
            update: {
              // Creation-only seed — existing records keep their live stock
              $setOnInsert: {
                userId:    ownerId,
                branchId,
                productId:  product._id,
                reserved:   0,
                createdAt:   new Date(),
                stock:      0, // existing branch record creation defaults to 0;
                                // owners seed via stock-in or stock count
              },
              $set: { lastUpdated: new Date() },
            },
            upsert: true,
          },
        }))
        await models.ProductInventory.bulkWrite(dupBulkOps, { ordered: false })
        console.log(`[import] Ensured ${dupBulkOps.length} ProductInventory records exist for existing products in branch ${branchId} (stock untouched)`)

        // Ledger anchors for duplicates that had no branch record before
        const branchOid = new Types.ObjectId(branchId)
        for (const p of existingProducts) {
          if (hasInv.has(p._id.toString())) continue
          importLedgerRows.push({
            userId:       ownerId,
            branchId:     branchOid,
            productId:    p._id,
            type:         'IMPORT',
            quantity:     0,
            previousStock: 0,
            newStock:     0,
            reason:       'Product import — branch inventory initialised (no opening stock)',
            notes:        `Catalogued from import file: ${file?.name || 'unnamed'}`,
            timestamp:    new Date(),
          })
        }
      }
    }

    // Persist any import anchors collected above
    if (importLedgerRows.length > 0) {
      await (models as any).StockLedger.insertMany(importLedgerRows)
      console.log(`[import] Wrote ${importLedgerRows.length} IMPORT ledger anchor rows`)
    }

    for (const name of uniqueCategories) {
      const count = await models.Product.countDocuments({ userId: ownerId, category: name })
      await models.Category.findOneAndUpdate({ userId: ownerId, name }, { productCount: count })
    }

    return NextResponse.json({
      message: `Successfully imported ${inserted.length} products`,
      count: inserted.length, products: inserted,
      duplicatesSkipped: duplicates.length, categoriesCreated: createdCategories.length, newCategories: createdCategories,
      existingBranchStockProtected: stockProtectedCount,
      importAnchorsWritten: importLedgerRows.length,
      stats: { total: valid.length, imported: inserted.length, duplicates: duplicates.length, categoriesCreated: createdCategories.length },
    }, { status: 201 })
  } catch (error: any) {
    console.error('[import] POST error:', error)
    // MongoDB duplicate-key error — happens when a concurrent insert races through
    // the application-level dedup check. Return a clear message rather than 500.
    if (error?.code === 11000) {
      return NextResponse.json(
        { error: 'One or more products already exist (duplicate detected during import)', duplicate: true },
        { status: 409 }
      )
    }
    return NextResponse.json({ error: 'Import failed' }, { status: 500 })
  }
}
