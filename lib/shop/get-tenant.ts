// Resolves a subdomain → tenant info via the admin DB (tenants collection)
import { getAdminModels } from '@/lib/admin-models'

export interface ShopTenant {
  subdomain:        string
  shopName:         string
  mongoUri:         string
  mongoUriFallback: string
  isActive:         boolean
}

export async function getShopTenant(subdomain: string): Promise<ShopTenant | null> {
  try {
    const { Tenant } = await getAdminModels()
    const tenant = await Tenant.findOne({
      subdomain: subdomain.toLowerCase().trim(),
      isActive: true,
    }).lean() as any

    if (!tenant) return null

    return {
      subdomain:        tenant.subdomain,
      shopName:         tenant.shopName || subdomain,
      mongoUri:         tenant.mongoUri,
      mongoUriFallback: tenant.mongoUriFallback || '',
      isActive:         tenant.isActive,
    }
  } catch (err: any) {
    console.error('[shop/get-tenant] Failed to resolve tenant:', err.message)
    return null
  }
}
