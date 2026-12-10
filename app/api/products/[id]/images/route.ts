import { getTenantDB } from '@/lib/tenant/get-db'
import { getAuthPayload } from '@/lib/jwt'
import { uploadMediaFile } from '@/lib/media-upload'
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId

    const formData = await request.formData()
    const files = formData.getAll('media') as File[]
    if (!files.length) return NextResponse.json({ error: 'No images provided' }, { status: 400 })

    // Upload all files in parallel — avoids sequential CDN latency
    const urls = await Promise.all(
      files.map(async (file) => {
        const result = await uploadMediaFile(file)
        return result.path
      })
    )

    // Use findOneAndUpdate to avoid Mongoose VersionError (optimistic concurrency)
    const updated = await models.Product.findOneAndUpdate(
      { _id: new Types.ObjectId(id), userId: ownerId },
      {
        $push:  { images: { $each: urls } },
        $set:   { updatedAt: new Date() },
      },
      { new: true, select: 'images' }
    )
    if (!updated) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    return NextResponse.json({ images: updated.images })
  } catch (error: any) {
    console.error('[images] POST error:', error)
    return NextResponse.json({ error: error.message ?? 'Failed to upload images' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getAuthPayload()
    if (!payload) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { models } = await getTenantDB(request)
    const { id } = await params
    const ownerId = payload.type === 'staff' && payload.adminId ? payload.adminId : payload.userId
    const { index } = await request.json()

    const product = await models.Product.findOne({ _id: new Types.ObjectId(id), userId: ownerId })
    if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    product.images = (product.images || []).filter((_: string, i: number) => i !== index)
    product.updatedAt = new Date()
    await product.save()
    return NextResponse.json({ images: product.images })
  } catch (error) {
    console.error('[images] DELETE error:', error)
    return NextResponse.json({ error: 'Failed to delete image' }, { status: 500 })
  }
}
