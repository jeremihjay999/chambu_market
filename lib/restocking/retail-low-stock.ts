/**
 * Shared retail low-stock query logic.
 *
 * Previously each call to GET /api/restocking/low-stock made an internal HTTP
 * request to GET /api/retail/restocking/low-stock — a full server-to-server
 * round-trip including re-authentication. This module exposes the same logic
 * as a plain async function so callers can invoke it in-process.
 *
 * Both the /api/retail/restocking/low-stock route handler and the aggregator
 * at /api/restocking/low-stock now import this function directly.
 */

export interface LowStockItem {
  moduleItemId: string
  name: string
  module: string
  category: string
  currentStock: number
  lowStockThreshold: number
  buyingPrice: number
  sellingPrice: number
  supplier: { id: string; name: string } | null
}

/**
 * Returns all low-stock retail products for the given owner + branch context.
 *
 * Branch path: fetches branch ProductInventory records, then product catalog,
 * filters in JS (small result set after branch scoping).
 *
 * No-branch path: single aggregation pipeline with the threshold comparison
 * pushed into MongoDB via $expr so only qualifying rows are returned —
 * avoids loading the full catalog into Node process memory.
 */
export async function getRetailLowStock(
  models: any,
  ownerId: string,
  branchContext: string | null
): Promise<LowStockItem[]> {
  let lowStockProducts: any[]

  if (branchContext) {
    // ── Branch path ───────────────────────────────────────────────────────────
    // Fetch only the inventory records for this branch, then the matching
    // products. Filter for low-stock in JS — the result set is already bounded
    // by branch, so this is acceptable.
    const inventories = await models.ProductInventory.find({
      userId: ownerId,
      branchId: branchContext,
    }).lean()

    if (inventories.length === 0) return []

    const inventoryMap = new Map(
      inventories.map((inv: any) => [inv.productId.toString(), inv])
    )
    const branchProductIds = inventories.map((inv: any) => inv.productId)

    const products = await models.Product.find({
      userId: ownerId,
      mergedInto: null,
      _id: { $in: branchProductIds },
    })
      .populate('supplierId', 'name')
      .lean()

    lowStockProducts = products
      .map((product: any) => ({
        ...product,
        stock: inventoryMap.get(product._id.toString())?.stock ?? 0,
      }))
      .filter((product: any) => (product.stock || 0) < (product.lowStockThreshold || 0))
  } else {
    // ── No-branch path ────────────────────────────────────────────────────────
    // Single aggregation: group inventory by product, join catalog, then filter
    // with $expr so only low-stock rows are returned from MongoDB.
    // The $match stage at the end avoids materialising the full catalog into
    // Node process memory before filtering.
    const lowRows: any[] = await models.ProductInventory.aggregate([
      { $match: { userId: ownerId } },
      { $group: { _id: '$productId', stock: { $sum: '$stock' } } },
      { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'prod' } },
      { $unwind: { path: '$prod', preserveNullAndEmptyArrays: false } },
      // Exclude soft-archived (merged) products
      { $match: { 'prod.mergedInto': null } },
      { $addFields: { threshold: { $ifNull: ['$prod.lowStockThreshold', 0] } } },
      { $match: { $expr: { $lt: ['$stock', '$threshold'] } } },
    ])

    if (lowRows.length === 0) return []

    // Fetch full product docs (with supplier) only for the qualifying products
    const lowIds = lowRows.map((r: any) => r._id)
    const stockById = new Map<string, number>(
      lowRows.map((r: any) => [r._id.toString(), r.stock ?? 0])
    )

    const products = await models.Product.find({
      userId: ownerId,
      mergedInto: null,
      _id: { $in: lowIds },
    })
      .populate('supplierId', 'name')
      .lean()

    lowStockProducts = products.map((product: any) => ({
      ...product,
      stock: stockById.get(product._id.toString()) ?? 0,
    }))
  }

  // Transform to the standard restocking item shape
  return lowStockProducts.map((product: any) => {
    const descriptor = [product.brand, product.model, product.variant]
      .filter(Boolean)
      .join(' ')

    return {
      moduleItemId: product._id.toString(),
      module: 'retail',
      name: descriptor ? `${product.productName} (${descriptor})` : product.productName,
      category: product.category || 'Uncategorized',
      currentStock: stockById.get(product._id.toString()) ?? 0,
      lowStockThreshold: product.lowStockThreshold || 0,
      buyingPrice: product.buyingPrice || 0,
      sellingPrice: product.sellingPrice || 0,
      supplier: product.supplierId
        ? {
            id: product.supplierId._id?.toString() || product.supplierId.toString(),
            name: product.supplierId.name || 'Unknown Supplier',
          }
        : null,
    }
  })
}
