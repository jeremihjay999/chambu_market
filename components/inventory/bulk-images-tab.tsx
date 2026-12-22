'use client'

import { useState, useMemo, useRef, useCallback, useEffect } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toast } from 'sonner'
import { resolveMediaUrl } from '@/lib/media-url'
import { compressImage, formatBytes } from '@/lib/compress-image'
import {
  Search, ChevronDown, ChevronUp, Plus, X,
  Loader2, ImagePlus, CheckCircle2, AlertCircle,
  Trash2, Info,
} from 'lucide-react'

// ── Types ─────────────────────────────────────────────────────────────────────

interface Product {
  _id:         string
  productName: string
  category:    string
  brand?:      string
  variant?:    string
  model?:      string
  images?:     string[]
  description?: string
}

interface BatchItem {
  product:     Product
  images:      string[]        // current images array (updated after upload)
  description: string
  status:      'idle' | 'saving' | 'saved' | 'error'
  dirty:       boolean         // has unsaved changes
}

interface Props {
  products:  Product[]
  onSuccess: () => void
  /** Notifies the hosting modal when unsaved batch work exists (dismissal guard). */
  onDirtyChange?: (dirty: boolean) => void
}

const MAX_BATCH = 10

// ── Helpers ───────────────────────────────────────────────────────────────────

function productLabel(p: Product) {
  return [p.brand, p.model, p.variant, p.productName].filter(Boolean).join(' · ')
}

function imageCount(p: Product) {
  return p.images?.length ?? 0
}

// ── Main component ────────────────────────────────────────────────────────────

export function BulkImagesTab({ products, onSuccess, onDirtyChange }: Props) {
  // ── Search / filter state ─────────────────────────────────────────────────
  const [search,   setSearch]   = useState('')
  const [category, setCategory] = useState('all')
  const [status,   setStatus]   = useState<'all' | 'no-images' | 'no-description' | 'has-images'>('all')

  // ── Batch state ───────────────────────────────────────────────────────────
  const [batch,    setBatch]    = useState<BatchItem[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)   // _id of open accordion item

  // ── Upload progress per product ───────────────────────────────────────────
  const [uploading, setUploading] = useState<Record<string, boolean>>({})
  const [isSavingAll, setIsSavingAll] = useState(false)

  // ── Category list ─────────────────────────────────────────────────────────
  const categories = useMemo(() => {
    const unique = Array.from(new Set(products.map(p => p.category).filter(Boolean))).sort()
    return ['all', ...unique]
  }, [products])

  // Report unsaved-work presence (batched products, dirty rows, active uploads)
  // so the hosting modal can guard against accidental dismissal.
  useEffect(() => {
    onDirtyChange?.(
      isSavingAll ||
        Object.values(uploading).some(Boolean) ||
        batch.length > 0 ||
        batch.some(b => b.dirty)
    )
  }, [batch, isSavingAll, uploading, onDirtyChange])

  // ── Filtered search results (excludes already-batched products) ───────────
  const batchIds = useMemo(() => new Set(batch.map(b => b.product._id)), [batch])

  const filtered = useMemo(() => {
    return products.filter(p => {
      if (batchIds.has(p._id)) return false
      if (category !== 'all' && p.category !== category) return false
      if (status === 'no-images'      && imageCount(p) > 0)  return false
      if (status === 'has-images'     && imageCount(p) === 0) return false
      if (status === 'no-description' && p.description?.trim()) return false
      if (search.trim()) {
        const q = search.toLowerCase()
        return (
          p.productName?.toLowerCase().includes(q) ||
          p.brand?.toLowerCase().includes(q)       ||
          p.model?.toLowerCase().includes(q)       ||
          p.variant?.toLowerCase().includes(q)     ||
          p.category?.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [products, batchIds, category, status, search])

  // ── Add product to batch ──────────────────────────────────────────────────
  function addToBatch(product: Product) {
    if (batch.length >= MAX_BATCH) {
      toast.error(`Maximum ${MAX_BATCH} products per batch`)
      return
    }
    setBatch(prev => [...prev, {
      product,
      images:      product.images ?? [],
      description: product.description ?? '',
      status:      'idle',
      dirty:       false,
    }])
    // Auto-expand newly added item
    setExpanded(product._id)
  }

  // ── Remove product from batch ─────────────────────────────────────────────
  function removeFromBatch(id: string) {
    setBatch(prev => prev.filter(b => b.product._id !== id))
    if (expanded === id) setExpanded(null)
  }

  // ── Toggle accordion (only one open at a time) ────────────────────────────
  function toggleExpand(id: string) {
    setExpanded(prev => prev === id ? null : id)
  }

  // ── Update description in batch state ─────────────────────────────────────
  function updateDescription(id: string, value: string) {
    setBatch(prev => prev.map(b =>
      b.product._id === id
        ? { ...b, description: value, dirty: true, status: 'idle' }
        : b
    ))
  }

  // ── Upload images for a product ───────────────────────────────────────────
  const uploadImages = useCallback(async (id: string, files: FileList | null) => {
    if (!files || files.length === 0) return
    setUploading(prev => ({ ...prev, [id]: true }))
    try {
      const formData = new FormData()
      for (const file of Array.from(files)) {
        const compressed = await compressImage(file)
        formData.append('media', compressed, compressed.name)
      }
      const res = await fetch(`/api/products/${id}/images`, {
        method: 'POST',
        body:   formData,
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || `Upload failed (${res.status})`)
      }
      const data = await res.json()
      setBatch(prev => prev.map(b =>
        b.product._id === id
          ? { ...b, images: data.images, dirty: true, status: 'idle' }
          : b
      ))
      toast.success(`${files.length} image${files.length !== 1 ? 's' : ''} uploaded`)
    } catch (err: any) {
      toast.error(err.message || 'Failed to upload images')
    } finally {
      setUploading(prev => ({ ...prev, [id]: false }))
    }
  }, [])

  // ── Remove a single image ─────────────────────────────────────────────────
  async function removeImage(productId: string, index: number) {
    try {
      const res = await fetch(`/api/products/${productId}/images`, {
        method:  'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ index }),
      })
      if (!res.ok) throw new Error((await res.json()).error || 'Delete failed')
      const data = await res.json()
      setBatch(prev => prev.map(b =>
        b.product._id === productId
          ? { ...b, images: data.images, dirty: true, status: 'idle' }
          : b
      ))
    } catch (err: any) {
      toast.error(err.message || 'Failed to remove image')
    }
  }

  // ── Save description for a single product ─────────────────────────────────
  async function saveItem(id: string) {
    const item = batch.find(b => b.product._id === id)
    if (!item) return

    setBatch(prev => prev.map(b =>
      b.product._id === id ? { ...b, status: 'saving' } : b
    ))

    try {
      const res = await fetch('/api/products/bulk-update', {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          items: [{ id, updates: { description: item.description } }],
        }),
      })
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed')

      setBatch(prev => prev.map(b =>
        b.product._id === id
          ? { ...b, status: 'saved', dirty: false }
          : b
      ))
      // Do NOT call onSuccess here — that closes the modal.
      // The parent will refresh when the modal is closed normally.
    } catch (err: any) {
      setBatch(prev => prev.map(b =>
        b.product._id === id ? { ...b, status: 'error' } : b
      ))
      toast.error(err.message || 'Failed to save description')
    }
  }

  // ── Save all dirty items ──────────────────────────────────────────────────
  async function saveAll() {
    const dirty = batch.filter(b => b.dirty)
    if (dirty.length === 0) { toast.info('No unsaved changes'); return }
    setIsSavingAll(true)
    for (const item of dirty) {
      await saveItem(item.product._id)
    }
    setIsSavingAll(false)
    toast.success(`${dirty.length} product${dirty.length !== 1 ? 's' : ''} saved`)
  }

  const dirtyCount = batch.filter(b => b.dirty).length

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full min-h-0">

      {/* ── Scrollable body ────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 pb-2">

      {/* ── Search + filters ───────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search products…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-9 text-sm"
          />
        </div>

        <select
          value={category}
          onChange={e => setCategory(e.target.value)}
          className="h-9 px-2 text-sm border rounded-md bg-background"
        >
          {categories.map(c => (
            <option key={c} value={c}>{c === 'all' ? 'All Categories' : c}</option>
          ))}
        </select>

        <select
          value={status}
          onChange={e => setStatus(e.target.value as typeof status)}
          className="h-9 px-2 text-sm border rounded-md bg-background"
        >
          <option value="all">All products</option>
          <option value="no-images">No images</option>
          <option value="has-images">Has images</option>
          <option value="no-description">No description</option>
        </select>

        <span className="h-9 flex items-center text-xs text-muted-foreground whitespace-nowrap">
          {filtered.length} result{filtered.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* ── Two-panel layout ───────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 min-h-0">

        {/* Left — search results ──────────────────────────────────────────── */}
        <div className="flex flex-col border rounded-md overflow-hidden">
          <div className="bg-muted px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center justify-between">
            <span>Search Results</span>
            <span className="font-normal">{batch.length}/{MAX_BATCH} in batch</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y">
            {filtered.length === 0 && (
              <p className="text-center text-xs text-muted-foreground py-8">No products match your filters</p>
            )}
            {filtered.map(p => (
              <div key={p._id} className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-accent/40 transition-colors">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium truncate">{productLabel(p)}</p>
                  <p className="text-[10px] text-muted-foreground">{p.category} · {imageCount(p)} image{imageCount(p) !== 1 ? 's' : ''}</p>
                </div>
                <button
                  onClick={() => addToBatch(p)}
                  disabled={batch.length >= MAX_BATCH}
                  className="shrink-0 w-7 h-7 rounded flex items-center justify-center bg-primary text-primary-foreground hover:opacity-80 disabled:opacity-30 transition-opacity"
                  aria-label={`Add ${p.productName} to batch`}
                >
                  <Plus size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Right — batch accordion ──────────────────────────────────────────── */}
        <div className="flex flex-col border rounded-md overflow-hidden">
          <div className="bg-muted px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center justify-between">
            <span>Batch ({batch.length}/{MAX_BATCH})</span>
          </div>

          <div className="flex-1 overflow-y-auto divide-y">
            {batch.length === 0 && (
              <p className="text-center text-xs text-muted-foreground py-8">
                Add products from the left panel (max {MAX_BATCH})
              </p>
            )}

            {batch.map(item => (
              <BatchRow
                key={item.product._id}
                item={item}
                isExpanded={expanded === item.product._id}
                isUploading={uploading[item.product._id] ?? false}
                onToggle={() => toggleExpand(item.product._id)}
                onRemove={() => removeFromBatch(item.product._id)}
                onDescriptionChange={v => updateDescription(item.product._id, v)}
                onUploadImages={files => uploadImages(item.product._id, files)}
                onRemoveImage={idx => removeImage(item.product._id, idx)}
              />
            ))}
          </div>

          {/* Info note */}
          <div className="px-3 py-2 border-t bg-muted/40 flex items-start gap-1.5">
            <Info size={12} className="shrink-0 text-muted-foreground mt-0.5" />
            <p className="text-[10px] text-muted-foreground leading-relaxed">
              Images upload instantly. Descriptions save when you click Save All below.
            </p>
          </div>
        </div>
      </div>{/* end two-panel grid */}

      </div>{/* end scrollable body */}

      {/* ── Save All footer bar ────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-3 pt-3 border-t shrink-0">
        <div className="text-xs text-muted-foreground">
          {isSavingAll ? (
            <span className="flex items-center gap-1.5">
              <Loader2 size={12} className="animate-spin" /> Saving descriptions…
            </span>
          ) : dirtyCount > 0 ? (
            <span className="text-amber-600 font-medium">
              {dirtyCount} product{dirtyCount !== 1 ? 's' : ''} with unsaved description{dirtyCount !== 1 ? 's' : ''}
            </span>
          ) : batch.some(b => b.status === 'saved') ? (
            <span className="text-green-600 font-medium flex items-center gap-1">
              <CheckCircle2 size={12} /> All descriptions saved
            </span>
          ) : (
            <span>Add products and fill in images &amp; descriptions</span>
          )}
        </div>
        <Button
          onClick={saveAll}
          disabled={dirtyCount === 0 || isSavingAll}
          size="sm"
        >
          {isSavingAll
            ? <><Loader2 size={13} className="mr-1.5 animate-spin" /> Saving…</>
            : <>Save Descriptions ({dirtyCount})</>
          }
        </Button>
      </div>

    </div>
  )
}

// ── Batch row (accordion item) ────────────────────────────────────────────────

interface BatchRowProps {
  item:               BatchItem
  isExpanded:         boolean
  isUploading:        boolean
  onToggle:           () => void
  onRemove:           () => void
  onDescriptionChange:(v: string) => void
  onUploadImages:     (files: FileList | null) => void
  onRemoveImage:      (index: number) => void
}

function BatchRow({
  item, isExpanded, isUploading,
  onToggle, onRemove, onDescriptionChange,
  onUploadImages, onRemoveImage,
}: BatchRowProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const statusIcon = {
    idle:   null,
    saving: <Loader2 size={13} className="animate-spin text-muted-foreground" />,
    saved:  <CheckCircle2 size={13} className="text-green-600" />,
    error:  <AlertCircle size={13} className="text-red-500" />,
  }[item.status]

  return (
    <div className={item.dirty && !isExpanded ? 'bg-amber-50/60' : ''}>
      {/* ── Row header ─────────────────────────────────────────────────── */}
      <div
        className="flex items-center gap-2 px-3 py-2.5 cursor-pointer hover:bg-accent/30 transition-colors select-none"
        onClick={onToggle}
      >
        <span className="text-muted-foreground">
          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </span>

        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium truncate">{productLabel(item.product)}</p>
          <p className="text-[10px] text-muted-foreground">
            {item.images.length} image{item.images.length !== 1 ? 's' : ''}
            {item.dirty ? ' · unsaved changes' : ''}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {statusIcon}
          {item.dirty && item.status !== 'saving' && (
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Unsaved changes" />
          )}
          <button
            onClick={e => { e.stopPropagation(); onRemove() }}
            className="text-muted-foreground hover:text-destructive transition-colors"
            aria-label="Remove from batch"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* ── Expanded content ────────────────────────────────────────────── */}
      {isExpanded && (
        <div className="px-3 pb-3 space-y-3 border-t bg-background">

          {/* Images section */}
          <div className="pt-3">
            <p className="text-xs font-semibold mb-2 text-muted-foreground uppercase tracking-wide">
              Images
            </p>

            {/* Image preview grid */}
            <div className="flex flex-wrap gap-2 mb-2">
              {item.images.map((img, i) => (
                <div key={i} className="relative group w-16 h-16 border rounded overflow-hidden bg-muted">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={resolveMediaUrl(img)}
                    alt={`Image ${i + 1}`}
                    className="w-full h-full object-cover"
                  />
                  {i === 0 && (
                    <span className="absolute bottom-0 left-0 right-0 text-[8px] font-bold text-center bg-black/60 text-white py-0.5">
                      MAIN
                    </span>
                  )}
                  <button
                    onClick={() => onRemoveImage(i)}
                    className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                    aria-label="Remove image"
                  >
                    <Trash2 size={9} />
                  </button>
                </div>
              ))}

              {/* Upload button */}
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className="w-16 h-16 border-2 border-dashed rounded flex flex-col items-center justify-center gap-1 text-muted-foreground hover:border-primary hover:text-primary transition-colors disabled:opacity-50"
                aria-label="Add images"
              >
                {isUploading
                  ? <Loader2 size={16} className="animate-spin" />
                  : <ImagePlus size={16} />
                }
                <span className="text-[9px]">{isUploading ? 'Uploading…' : 'Add'}</span>
              </button>
            </div>

            <p className="text-[10px] text-muted-foreground">
              Images compressed to max 100KB before upload. First image is the main photo.
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={e => onUploadImages(e.target.files)}
            />
          </div>

          {/* Description section */}
          <div>
            <p className="text-xs font-semibold mb-1.5 text-muted-foreground uppercase tracking-wide">
              Description
            </p>
            <Textarea
              value={item.description}
              onChange={e => onDescriptionChange(e.target.value)}
              placeholder="Add a product description — appears on your public store product page…"
              rows={3}
              className="text-xs resize-none"
            />
          </div>

        </div>
      )}
    </div>
  )
}
