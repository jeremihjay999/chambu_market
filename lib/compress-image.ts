/**
 * Client-side image compression using the Canvas API.
 * Compresses any image file to a target size (default 100KB max).
 * Converts all formats to JPEG for maximum compression efficiency.
 * Transparent PNGs get a white background before conversion.
 *
 * Algorithm:
 * 1. Resize to max 1200px on longest side
 * 2. Try quality 0.85, reduce by 0.05 each iteration
 * 3. If still over target at quality 0.3, halve dimensions and retry
 * 4. Returns a File object ready to be appended to FormData
 */

const MAX_DIMENSION = 1200
const MAX_KB        = 100
const MAX_BYTES     = MAX_KB * 1024
const QUALITY_START = 0.85
const QUALITY_STEP  = 0.05
const QUALITY_FLOOR = 0.30

export async function compressImage(
  file: File,
  maxBytes = MAX_BYTES
): Promise<File> {
  // Skip compression if already small enough
  if (file.size <= maxBytes) return file

  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)

    img.onload = () => {
      URL.revokeObjectURL(url)

      try {
        const compressed = compress(img, file.name, maxBytes, 1.0)
        resolve(compressed)
      } catch (err) {
        reject(err)
      }
    }

    img.onerror = () => {
      URL.revokeObjectURL(url)
      // If we can't load it as an image, return as-is
      resolve(file)
    }

    img.src = url
  })
}

function compress(
  img: HTMLImageElement,
  originalName: string,
  maxBytes: number,
  dimensionScale: number
): File {
  const canvas   = document.createElement('canvas')
  const ctx      = canvas.getContext('2d')!

  // Apply dimension scale (used on second pass if still too large)
  const maxDim   = MAX_DIMENSION * dimensionScale
  let { width, height } = img

  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.round((height / width) * maxDim)
      width  = Math.round(maxDim)
    } else {
      width  = Math.round((width / height) * maxDim)
      height = Math.round(maxDim)
    }
  }

  canvas.width  = width
  canvas.height = height

  // White background for transparent images
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)

  // Try decreasing quality until under target
  let quality  = QUALITY_START
  let blob: Blob | null = null

  while (quality >= QUALITY_FLOOR) {
    // canvas.toBlob is async; use toDataURL for synchronous loop
    const dataUrl  = canvas.toDataURL('image/jpeg', quality)
    const byteStr  = atob(dataUrl.split(',')[1])
    const bytes    = byteStr.length

    if (bytes <= maxBytes) {
      // Convert dataUrl back to Blob
      const ab  = new ArrayBuffer(bytes)
      const ia  = new Uint8Array(ab)
      for (let i = 0; i < bytes; i++) ia[i] = byteStr.charCodeAt(i)
      blob = new Blob([ab], { type: 'image/jpeg' })
      break
    }

    quality = Math.round((quality - QUALITY_STEP) * 100) / 100
  }

  // If still over limit at quality floor, halve dimensions and retry once
  if (!blob) {
    if (dimensionScale > 0.5) {
      return compress(img, originalName, maxBytes, dimensionScale * 0.5)
    }
    // Last resort — just use lowest quality result
    const dataUrl = canvas.toDataURL('image/jpeg', QUALITY_FLOOR)
    const byteStr = atob(dataUrl.split(',')[1])
    const ab      = new ArrayBuffer(byteStr.length)
    const ia      = new Uint8Array(ab)
    for (let i = 0; i < byteStr.length; i++) ia[i] = byteStr.charCodeAt(i)
    blob = new Blob([ab], { type: 'image/jpeg' })
  }

  // Name the file with .jpg extension
  const name = originalName.replace(/\.[^.]+$/, '') + '.jpg'
  return new File([blob], name, { type: 'image/jpeg' })
}

/** Format bytes as human-readable string */
export function formatBytes(bytes: number): string {
  if (bytes < 1024)        return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
