import { notFound } from 'next/navigation'
import Image from 'next/image'
import { getShopTenant } from '@/lib/shop/get-tenant'
import { getShopProducts, type ShopProduct } from '@/lib/shop/get-products'

export const revalidate = 300 // rebuild cache every 5 minutes

interface Props {
  params: Promise<{ subdomain: string }>
}

function formatPrice(amount: number): string {
  return new Intl.NumberFormat('en-KE', {
    style: 'currency',
    currency: 'KES',
    minimumFractionDigits: 0,
  }).format(amount)
}

function ProductCard({ product }: { product: ShopProduct }) {
  const image = product.images[0] ?? null
  const isBase64 = image?.startsWith('data:')

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden flex flex-col">
      {/* Image */}
      <div className="relative aspect-square bg-gray-100">
        {image ? (
          <Image
            src={image}
            alt={product.productName}
            fill
            className="object-cover"
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            unoptimized={isBase64}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-gray-300">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
        )}
      </div>

      {/* Info */}
      <div className="p-3 flex flex-col flex-1">
        <p className="text-xs text-gray-400 uppercase tracking-wide mb-0.5">
          {product.category}
        </p>
        <h2 className="text-sm font-semibold text-gray-900 leading-snug line-clamp-2">
          {product.productName}
          {product.brand ? ` · ${product.brand}` : ''}
        </h2>
        {product.variant && (
          <p className="text-xs text-gray-500 mt-0.5">{product.variant}</p>
        )}

        <div className="mt-auto pt-3 flex items-center justify-between">
          <span className="text-base font-bold text-gray-900">
            {formatPrice(product.sellingPrice)}
          </span>
          <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
            product.stock > 0
              ? 'bg-green-50 text-green-700'
              : 'bg-red-50 text-red-500'
          }`}>
            {product.stock > 0 ? 'In stock' : 'Out of stock'}
          </span>
        </div>
      </div>
    </div>
  )
}

export default async function ShopPage({ params }: Props) {
  const { subdomain } = await params

  // ── Resolve tenant ──────────────────────────────────────────────────────────
  const tenant = await getShopTenant(subdomain)
  if (!tenant) notFound()

  // ── Fetch products ──────────────────────────────────────────────────────────
  let products: ShopProduct[] = []
  let error = false

  try {
    products = await getShopProducts(tenant.mongoUri, tenant.mongoUriFallback)
  } catch (err) {
    console.error(`[shop/${subdomain}] getShopProducts failed:`, err)
    error = true
  }

  const categories = Array.from(
    new Set(products.map(p => p.category).filter(Boolean))
  ).sort() as string[]

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b">
        <div className="max-w-6xl mx-auto px-4 py-4 flex items-center justify-between">
          <h1 className="text-xl font-bold text-gray-900">{tenant.shopName}</h1>
          {!error && (
            <span className="text-sm text-gray-500">{products.length} products</span>
          )}
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8">
        {error ? (
          <div className="text-center py-24 text-gray-400">
            <p className="text-lg font-medium">Unable to load products right now.</p>
            <p className="text-sm mt-1">Please try again shortly.</p>
          </div>
        ) : products.length === 0 ? (
          <div className="text-center py-24 text-gray-400">
            <p className="text-lg font-medium">No products yet.</p>
          </div>
        ) : (
          <>
            {/* Category pills */}
            {categories.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-8">
                {categories.map(cat => (
                  <span
                    key={cat}
                    className="px-3 py-1 rounded-full text-sm bg-white border border-gray-200 text-gray-700"
                  >
                    {cat}
                  </span>
                ))}
              </div>
            )}

            {/* Product grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {products.map(product => (
                <ProductCard key={product._id} product={product} />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
